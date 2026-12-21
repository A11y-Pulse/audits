import {
	type BrowserAdaptor,
	type InterceptedRequest,
	popupEscaped,
	RequestBlockingUnavailableError,
	unsafeRequest,
} from "@a11y-pulse/browser-adaptor";
import {
	DEFAULT_RISKY_NAME_PATTERN,
	nextPaintScript,
	truncateHtml,
} from "@a11y-pulse/browser-adaptor/dom";
import {
	DEFAULT_DISMISS_NAME_PATTERN,
	dialogPosition,
	observeDialogFocus,
	openDialog,
} from "./dialog-focus.js";
import {
	activateScript,
	type DialogPosition,
	dismissScript,
	escapeSafeScript,
	focusMovedScript,
	guardPopupsScript,
	locateScript,
	prepareCloseScript,
	putBackScript,
	releaseScript,
	reopenedScript,
	reopenOthersScript,
	restoreFocusAndScrollScript,
	restoreUrlScript,
	settleReopenedScript,
	settleSurfaceScript,
	snapshotScript,
	stateScript,
	surfaceSelectorScript,
	verifyScript,
} from "./page-scripts.js";
import { groupSignature } from "./signature.js";
import { pollState, QUIET_AFTER_CLOSE_MS, SETTLE_SURFACE_MS, sleep } from "./timing.js";
import {
	type ActivationTarget,
	type BlockedSideEffects,
	CONTROL_KINDS,
	type ControlCandidate,
	type ControlCoverage,
	type ControlKind,
	type ControlOutcome,
	type DismissStep,
	type ExplorationResult,
	type ExplorationStop,
	type ExploreControl,
	type ExploreControlOptions,
	type ExploreControlsOptions,
	type ExploreControlsResult,
	type ExploredControl,
	type Located,
	type OpenControl,
	type PageSnapshot,
	type PageState,
	type ReproductionStep,
	type RestoreMismatch,
	type TriggerInfo,
} from "./types.js";

export const DEFAULT_TIME_LIMIT_MS = 10_000;
export const MAX_DEFAULT_TIME_LIMIT_MS = 30_000;
export const MAX_BLOCKED_REQUESTS = 20;

export { POLL_INTERVAL_MS } from "./timing.js";
export { DEFAULT_DISMISS_NAME_PATTERN, QUIET_AFTER_CLOSE_MS, SETTLE_SURFACE_MS };

const SCROLL_TOLERANCE_PX = 1;
const STASH_KEY = "__a11yPulseStateExplorer";
const activeExplorations = new WeakSet<BrowserAdaptor>();

type Surface = Pick<PageState, "active" | "surfaceRendered" | "popover">;

/** The loop's result, with every request and popup recorded during the run, in or out of a window. */
type HeldResult<T> = ExploreControlsResult<T> & { all: BlockedSideEffects };

/** The kind a control without one is explored as, or null to take the kind its markup says. */
type DefaultKind = ControlKind | null;

/**
 * One way of putting a control back, given the state just read. Resolves to whether it acted: one
 * that did not is not polled.
 */
type CloseStep = (
	adaptor: BrowserAdaptor,
	state: PageState,
	keyboardDialog: boolean,
) => Promise<boolean>;

/** Activate the stashed `target`. Counts as acting even when the target has left the document. */
function activate(target: ActivationTarget): CloseStep {
	return async (adaptor) => {
		await adaptor.evaluate(activateScript, STASH_KEY, target);

		return true;
	};
}

/**
 * Press Escape for cleanup when the explorer can identify the open dialog safely.
 */
const pressEscape: CloseStep = async (adaptor, state, keyboardDialog) => {
	if (
		state.surfaceRendered !== true ||
		!(await adaptor.evaluate(escapeSafeScript, STASH_KEY, keyboardDialog))
	) {
		return false;
	}

	await adaptor.pressKey("Escape");

	return true;
};

/** Try one of a dialog's in-page close steps, which resolves to whether it found anything to do. */
function dismiss(step: DismissStep): CloseStep {
	return (adaptor, _state, keyboardDialog) =>
		adaptor.evaluate(dismissScript, STASH_KEY, step, DEFAULT_DISMISS_NAME_PATTERN, keyboardDialog);
}

/**
 * How each kind is put back: steps tried in order while the control is not closed. A tab is put
 * back by activating the tab that was selected before. A dialog is closed by the first step that
 * works: Escape, its own `close()` with `hidePopover()` on any popover opened since the snapshot,
 * its trigger while that is expanded, then a control inside it that dismisses it. Escape, `close()`
 * and the dismissing control need the dialog to be shown, and the trigger is only clicked while it
 * is shown or before it has been seen.
 */
const CLOSE_STEPS: Readonly<Record<ControlKind, readonly CloseStep[]>> = {
	disclosure: [activate("trigger")],
	tab: [activate("restorer")],
	dialog: [
		pressEscape,
		dismiss("native-close"),
		dismiss("expanded-trigger"),
		dismiss("dismiss-control"),
	],
};

/** The checks each kind's restoration is verified by, in report order, all reported when verifying throws. */
const CHECKS_BY_KIND: Readonly<Record<ControlKind, readonly RestoreMismatch[]>> = {
	disclosure: ["expanded", "panel", "others", "focus", "scroll", "url"],
	tab: ["selected", "panel", "others", "focus", "scroll", "url"],
	dialog: ["expanded", "dialog", "background", "others", "focus", "scroll", "url"],
};

/** Whether the control shows its surface. A dialog shows it whatever its trigger says. */
function isOpen(kind: ControlKind, state: Surface): boolean {
	return kind === "dialog"
		? state.surfaceRendered === true
		: state.active === "true" && state.surfaceRendered !== false;
}

/**
 * Whether the control needs no more close steps. A disclosure's state is exactly as it was at the
 * snapshot. A tab's is as it was, a missing `aria-selected` counting as `"false"` and a missing
 * panel as a hidden one. A dialog is closed once none is shown that was not at the snapshot, no
 * popover is open that was not open then, and its trigger has no `aria-expanded="true"` it did not
 * have then.
 */
function isClosed(kind: ControlKind, state: Surface, before: Surface): boolean {
	switch (kind) {
		case "disclosure":
			return state.active === before.active && state.surfaceRendered === before.surfaceRendered;
		case "tab":
			return (
				(state.active === "true") === (before.active === "true") &&
				(state.surfaceRendered === true) === (before.surfaceRendered === true)
			);
		case "dialog":
			return (
				state.surfaceRendered !== true &&
				state.popover !== true &&
				(state.active !== "true" || before.active === "true")
			);
	}
}

function nothingBlocked(): BlockedSideEffects {
	return { requests: [], requestCount: 0, popups: 0 };
}

function record(blocked: BlockedSideEffects, request: InterceptedRequest): void {
	blocked.requestCount += 1;

	if (blocked.requests.length < MAX_BLOCKED_REQUESTS) {
		blocked.requests.push(request);
	}
}

function emptyResult<T>(): ExplorationResult<T> {
	return {
		trigger: null,
		step: null,
		scan: null,
		stopped: null,
		restoration: { restored: true, mismatches: [] },
		blocked: nothingBlocked(),
	};
}

/** `DEFAULT_TIME_LIMIT_MS` for each control, at most `MAX_DEFAULT_TIME_LIMIT_MS`. */
export function defaultTimeLimit(controlCount: number): number {
	return Math.min(controlCount * DEFAULT_TIME_LIMIT_MS, MAX_DEFAULT_TIME_LIMIT_MS);
}

/** A selected candidate as a control to explore, carrying its kind and what it was selected by. */
export function controlFromCandidate(candidate: ControlCandidate): ExploreControl {
	return {
		selector: candidate.selector,
		kind: candidate.kind,
		expect: { groupSignature: candidate.groupSignature, name: candidate.name },
	};
}

/** Why a located trigger may not be opened, or null when it may. */
function locatedStop(located: Located): ExplorationStop | null {
	if (located.found === "none") {
		return { reason: "not-found" };
	}

	if (located.found === "many") {
		return { reason: "ambiguous", count: located.count };
	}

	return located.ineligible ? { reason: "not-eligible", detail: located.ineligible } : null;
}

/** The step a person follows to reach the open state, before its window has closed. */
function reproductionStep(trigger: TriggerInfo, role: string | null): ReproductionStep {
	const { selector, name, kind } = trigger;
	const select = kind === "tab";

	return {
		action: select ? "select" : "open",
		kind,
		selector,
		name,
		text: select
			? name
				? `Select the ${name} tab.`
				: `Select ${selector}.`
			: `Open ${name || selector}.`,
		groupSignature: trigger.groupSignature,
		role,
		panelId: null,
		requestsBlocked: { count: 0, first: null },
	};
}

/** What a control's result means for its coverage. The first match wins. */
function outcomeOf(result: ExplorationResult<unknown>): ControlOutcome {
	const reason = result.stopped?.reason;

	if (reason === "target-changed") {
		return "target-changed";
	}

	if (
		reason === "page-left-changed" ||
		reason === "after-popup-escaped" ||
		(reason === "time-limit" && result.trigger === null)
	) {
		return "not-reached";
	}

	if (reason === "popup-escaped") {
		return "popup-escaped";
	}

	if (!result.restoration.restored) {
		return "not-restored";
	}

	return result.scan !== null ? "explored" : "not-opened";
}

function coverageOf(
	control: ExploreControl,
	result: ExplorationResult<unknown>,
	defaultKind: DefaultKind,
): ControlCoverage {
	return {
		selector: control.selector,
		groupSignature: control.expect?.groupSignature ?? result.trigger?.groupSignature ?? null,
		name: control.expect?.name ?? result.trigger?.name ?? null,
		kind: result.trigger?.kind ?? control.kind ?? defaultKind,
		outcome: outcomeOf(result),
		stopped: result.stopped,
	};
}

/** Why no later control may be touched, from the first control that left the page unsafe. */
function haltedBy(entries: readonly ExploredControl<unknown>[]): ExplorationStop | null {
	for (const { control, coverage } of entries) {
		if (coverage.outcome === "not-restored") {
			return { reason: "page-left-changed", by: control.selector };
		}

		if (coverage.outcome === "popup-escaped") {
			return { reason: "after-popup-escaped", by: control.selector };
		}
	}

	return null;
}

function refuseAll<T>(
	controls: readonly ExploreControl[],
	defaultKind: DefaultKind,
): HeldResult<T> {
	return {
		controls: controls.map((control) => {
			const result = emptyResult<T>();
			result.stopped = { reason: "requests-unblockable" };

			return { control, result, coverage: coverageOf(control, result, defaultKind) };
		}),
		blocked: nothingBlocked(),
		all: nothingBlocked(),
	};
}

/** Refuse, before touching the page, a control whose kind the explorer does not know. */
function checkKinds(controls: readonly ExploreControl[]): void {
	for (const { kind } of controls) {
		if (kind !== undefined && !CONTROL_KINDS.includes(kind)) {
			throw new RangeError(`kind must be one of ${CONTROL_KINDS.join(", ")}, not ${kind}.`);
		}
	}
}

async function exploreHeld<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlsOptions<T>,
	defaultKind: DefaultKind,
): Promise<HeldResult<T>> {
	const { controls } = options;
	const deadline = performance.now() + (options.timeLimit ?? defaultTimeLimit(controls.length));
	const spent = (): boolean => performance.now() >= deadline;
	const outside = nothingBlocked();
	const all = nothingBlocked();
	const entries: ExploredControl<T>[] = [];
	// Blocked requests belong to the active control from the first interaction through restoration.
	let inWindow: ExplorationResult<T> | null = null;

	if (!adaptor.blockRequests) {
		return refuseAll(controls, defaultKind);
	}

	const exploreOne = async (control: ExploreControl, result: ExplorationResult<T>) => {
		const stop = (reason: ExplorationStop): void => {
			result.stopped ??= reason;
		};
		const escaped = (): boolean => result.stopped?.reason === "popup-escaped";
		// The kind it is located as. Restoration only runs once it has been.
		let kind: ControlKind = control.kind ?? defaultKind ?? "disclosure";
		let before: PageSnapshot | null = null;
		let touched = false;
		let dialog: DialogPosition | undefined;
		let keyboardDialog = false;
		const session = (url: string) => ({ adaptor, stashKey: STASH_KEY, url, deadline, escaped });

		const readState = async (): Promise<PageState> => {
			const state = await adaptor.evaluate(stateScript, STASH_KEY);
			result.blocked.popups = state.popups - (before?.popups ?? state.popups);

			return state;
		};

		const openAndScan = async (): Promise<void> => {
			const located = await adaptor.evaluate(
				locateScript,
				control.selector,
				STASH_KEY,
				control.kind ?? defaultKind,
			);

			if (located.found === "one") {
				const { selector, html, name, role } = located.trigger;
				kind = located.trigger.kind;
				const signature = groupSignature(located.trigger.groupKey, kind);
				const trigger = { selector, html, name, groupSignature: signature, kind };
				result.trigger = { ...trigger, html: truncateHtml(html) };
				result.step = reproductionStep(trigger, role);

				if (
					control.expect &&
					(control.expect.groupSignature !== signature || control.expect.name !== name)
				) {
					stop({ reason: "target-changed" });

					return;
				}
			}

			const ineligible = locatedStop(located);

			if (ineligible) {
				stop(ineligible);

				return;
			}

			before = await adaptor.evaluate(snapshotScript, STASH_KEY);

			if (spent()) {
				stop({ reason: "time-limit" });

				return;
			}

			touched = true;
			inWindow = result;
			keyboardDialog = options.dialogFocus === true && kind === "dialog";

			if (keyboardDialog) {
				if (located.found !== "one" || !(await openDialog(session(before.url), located.trigger))) {
					stop(
						spent()
							? { reason: "time-limit" }
							: { reason: "not-eligible", detail: "unsafe-keyboard-activation" },
					);

					return;
				}

				if (result.step) {
					result.step.key = "Enter";
					result.step.text = `Focus ${result.step.name || control.selector} and press Enter.`;
				}
			} else {
				await adaptor.evaluate(activateScript, STASH_KEY, "trigger");
			}

			await pollState(readState, (state) => isOpen(kind, state));
			await adaptor.evaluate(nextPaintScript);

			if (escaped()) {
				return;
			}

			let opened = await readState();

			if (!isOpen(kind, opened)) {
				stop({ reason: "did-not-open" });

				return;
			}

			await adaptor.evaluate(settleSurfaceScript, STASH_KEY, SETTLE_SURFACE_MS, "trigger");

			if (escaped()) {
				return;
			}

			opened = await readState();

			if (!isOpen(kind, opened)) {
				stop({ reason: "did-not-open" });

				return;
			}

			if (result.step) {
				result.step.panelId = opened.surfaceId;
			}

			if (keyboardDialog) {
				dialog = await dialogPosition(session(before.url), true).catch(() => undefined);
			}

			const surfaceSelector = await adaptor
				.evaluate(surfaceSelectorScript, STASH_KEY)
				.catch(() => null);
			const open: OpenControl = {
				kind,
				selector: control.selector,
				panelId: opened.surfaceId,
				surfaceSelector: surfaceSelector ?? null,
			};

			if (spent()) {
				stop({ reason: "time-limit" });

				return;
			}

			try {
				result.scan = await options.scan(open);
			} catch (error) {
				stop({
					reason: "scan-failed",
					message: error instanceof Error ? error.message : String(error),
				});
			}

			if (spent()) {
				stop({ reason: "time-limit" });
			}
		};

		const restore = async (snapshot: PageSnapshot): Promise<void> => {
			const closed = (state: PageState) => isClosed(kind, state, snapshot);
			let last: PageState | null = null;

			// A library can ignore a click made while it is animating, as Bootstrap's collapse does.
			try {
				await adaptor.evaluate(prepareCloseScript, STASH_KEY, SETTLE_SURFACE_MS);
			} catch {}

			if (keyboardDialog && !dialog && escaped() && result.step?.key) {
				await dialogPosition(session(snapshot.url), true).catch(() => undefined);
			}

			if (dialog) {
				result.dialogFocus = await observeDialogFocus(
					session(snapshot.url),
					control.selector,
					dialog,
				);
			}

			for (const step of CLOSE_STEPS[kind]) {
				if (step === pressEscape && result.dialogFocus?.keys.some(({ key }) => key === "Escape")) {
					if (result.dialogFocus.interrupted === "time-limit") {
						last = await pollState(readState, closed).catch(() => null);
					}

					continue;
				}

				try {
					last = await readState();

					if (closed(last)) {
						break;
					}

					if (await step(adaptor, last, keyboardDialog)) {
						last = await pollState(readState, closed);
					}
				} catch {}
			}

			const putBack = last !== null && closed(last);

			// A library can lift what a dialog locked behind it, and move focus, a while after the
			// dialog stops being shown, and render the first tab's panel a while after it is selected
			// again. A control left open is not waited for.
			if (kind !== "disclosure" && putBack) {
				try {
					await pollState(
						async () =>
							closed(await readState()) &&
							(await adaptor.evaluate(putBackScript, STASH_KEY)) === true,
						Boolean,
					);

					// Bootstrap fades the first tab's pane in again over 305ms, which the next control's
					// scan would otherwise see.
					if (kind === "tab") {
						await adaptor.evaluate(settleSurfaceScript, STASH_KEY, SETTLE_SURFACE_MS, "restorer");
					}
				} catch {}
			}

			// Opening the control can collapse another, as an accordion that keeps one item open does.
			// Each one the explorer may click is expanded again, and given time to settle, as the next
			// control's click could be ignored while it grows.
			if (putBack) {
				try {
					const clicked = await adaptor.evaluate(
						reopenOthersScript,
						STASH_KEY,
						SETTLE_SURFACE_MS,
						DEFAULT_RISKY_NAME_PATTERN,
					);

					if (clicked > 0) {
						await pollState(() => adaptor.evaluate(reopenedScript, STASH_KEY), Boolean);
						await adaptor.evaluate(settleReopenedScript, STASH_KEY, SETTLE_SURFACE_MS);
					}
				} catch {}
			}

			const putFocusBack = async (): Promise<void> => {
				try {
					await adaptor.evaluate(
						restoreFocusAndScrollScript,
						STASH_KEY,
						snapshot.scrollX,
						snapshot.scrollY,
						snapshot.url,
					);
					await adaptor.evaluate(nextPaintScript);
				} catch {}

				// Closing the panel can schedule focus or scroll changes after the next paint.
				await sleep(QUIET_AFTER_CLOSE_MS);
			};

			await putFocusBack();

			// A library can move focus later than it unlocks the page: Radix's dialog focuses its trigger
			// from a timer. Focus, and the scroll that can move with it, are put back once more, and a
			// page that moves focus again within the quiet period after is still reported.
			if (kind !== "disclosure") {
				let moved = false;

				try {
					moved = await adaptor.evaluate(focusMovedScript, STASH_KEY);
				} catch {}

				if (moved) {
					await putFocusBack();
				}
			}

			// A page can also write its URL in that time, after it was put back.
			try {
				await adaptor.evaluate(restoreUrlScript, snapshot.url);
			} catch {}

			try {
				const mismatches = await adaptor.evaluate(
					verifyScript,
					STASH_KEY,
					snapshot,
					SCROLL_TOLERANCE_PX,
				);
				result.restoration = { restored: mismatches.length === 0, mismatches };
			} catch {
				result.restoration = { restored: false, mismatches: [...CHECKS_BY_KIND[kind]] };
			}

			try {
				await readState();
			} catch {}
		};

		try {
			await openAndScan();
		} finally {
			try {
				if (before && touched) {
					await restore(before);
				}
			} finally {
				inWindow = null;
				const [first] = result.blocked.requests;

				if (result.step) {
					result.step.requestsBlocked = {
						count: result.blocked.requestCount,
						first: first
							? { method: first.method, url: first.url, navigation: first.navigation }
							: null,
					};
				}
			}
		}
	};

	let release: () => Promise<void>;

	try {
		release = await adaptor.blockRequests(unsafeRequest, (request) => {
			record(all, request);
			record(inWindow?.blocked ?? outside, request);

			// A request may have left, which outweighs any other reason to stop.
			if (inWindow && popupEscaped(request)) {
				inWindow.stopped = { reason: "popup-escaped" };
			}
		});
	} catch (error) {
		if (!(error instanceof RequestBlockingUnavailableError)) {
			throw error;
		}

		return refuseAll(controls, defaultKind);
	}

	let guarded = false;

	try {
		await adaptor.evaluate(guardPopupsScript, STASH_KEY);
		guarded = true;

		for (const control of controls) {
			const result = emptyResult<T>();
			const halt = haltedBy(entries);

			if (halt) {
				result.stopped = halt;
			} else if (spent()) {
				result.stopped = { reason: "time-limit" };
			} else {
				await exploreOne(control, result);
			}

			entries.push({ control, result, coverage: coverageOf(control, result, defaultKind) });
		}
	} finally {
		try {
			await release();
		} finally {
			if (guarded) {
				all.popups = await adaptor.evaluate(releaseScript, STASH_KEY);
				outside.popups =
					all.popups - entries.reduce((total, entry) => total + entry.result.blocked.popups, 0);
			}
		}
	}

	return { controls: entries, blocked: outside, all };
}

/** Run `explore` while holding the adaptor, refusing a second exploration on it. */
async function holding<R>(adaptor: BrowserAdaptor, explore: () => Promise<R>): Promise<R> {
	if (activeExplorations.has(adaptor)) {
		throw new Error("An exploration is already active on this adaptor");
	}

	activeExplorations.add(adaptor);

	try {
		return await explore();
	} finally {
		activeExplorations.delete(adaptor);
	}
}

/** `exploreControls` with `defaultKind` for a control that gives none. */
async function exploreMany<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlsOptions<T>,
	defaultKind: DefaultKind,
): Promise<ExploreControlsResult<T>> {
	checkKinds(options.controls);
	const { controls, blocked } = await holding(adaptor, () =>
		exploreHeld(adaptor, options, defaultKind),
	);

	return { controls, blocked };
}

/** `exploreControl` with `defaultKind` when the options give no kind. */
async function exploreOnly<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlOptions<T>,
	defaultKind: DefaultKind,
): Promise<ExplorationResult<T>> {
	const { selector, kind, scan, timeLimit, dialogFocus } = options;
	const control: ExploreControl = kind === undefined ? { selector } : { selector, kind };
	checkKinds([control]);
	const { controls, all } = await holding(adaptor, () =>
		exploreHeld(adaptor, { controls: [control], scan, timeLimit, dialogFocus }, defaultKind),
	);
	const [only] = controls;

	return { ...only!.result, blocked: all };
}

/**
 * Explore each control in the order given, under one request block and popup guard, and give each
 * a coverage record. A control without a `kind` is explored as the kind its markup says. A request
 * blocked in a control's window, from its activation until its restoration ends, belongs to that
 * control; one blocked outside every window goes in the result's `blocked`. A control that was not
 * put back, or let a popup escape, stops the loop: no later control is located or activated.
 */
export function exploreControls<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlsOptions<T>,
): Promise<ExploreControlsResult<T>> {
	return exploreMany(adaptor, options, null);
}

/** `exploreControls`, exploring a control without a `kind` as a disclosure. */
export function exploreDisclosures<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlsOptions<T>,
): Promise<ExploreControlsResult<T>> {
	return exploreMany(adaptor, options, "disclosure");
}

/**
 * Open the control matching `selector`, as `kind` or else the kind its markup says, run `scan`
 * while it is open, then restore and check the page state. Request and popup guards remain active
 * through restoration. An escaped popup stops exploration because its first request may have
 * reached the server. The explorer records successful blocks and continues scanning.
 *
 * If the adaptor cannot block requests, the explorer returns before interacting with the page.
 * It attempts restoration only if it activated the trigger. Concurrent explorations on the
 * same adaptor or page throw.
 */
export function exploreControl<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlOptions<T>,
): Promise<ExplorationResult<T>> {
	return exploreOnly(adaptor, options, null);
}

/** `exploreControl`, exploring the control as a disclosure unless `kind` says otherwise. */
export function exploreDisclosure<T>(
	adaptor: BrowserAdaptor,
	options: ExploreControlOptions<T>,
): Promise<ExplorationResult<T>> {
	return exploreOnly(adaptor, options, "disclosure");
}
