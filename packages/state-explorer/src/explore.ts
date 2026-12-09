import {
	type BrowserAdaptor,
	type InterceptedRequest,
	popupEscaped,
	RequestBlockingUnavailableError,
	unsafeRequest,
} from "@a11y-pulse/browser-adaptor";
import { nextPaintScript, truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
import {
	activateScript,
	guardPopupsScript,
	locateScript,
	releaseScript,
	restoreFocusAndScrollScript,
	snapshotScript,
	stateScript,
	verifyScript,
} from "./page-scripts.js";
import { groupSignature } from "./signature.js";
import {
	type ActivationTarget,
	type BlockedSideEffects,
	type ControlCoverage,
	type ControlKind,
	type ControlOutcome,
	type DisclosureCandidate,
	type ExplorationResult,
	type ExplorationStop,
	type ExploreControl,
	type ExploreDisclosureOptions,
	type ExploreDisclosuresOptions,
	type ExploreDisclosuresResult,
	type ExploredControl,
	type Located,
	type PageSnapshot,
	type PageState,
	RESTORE_CHECKS,
	type ReproductionStep,
	type TriggerInfo,
} from "./types.js";

export const DEFAULT_TIME_LIMIT_MS = 10_000;
export const MAX_DEFAULT_TIME_LIMIT_MS = 30_000;
export const POLL_INTERVAL_MS = 25;
export const MAX_BLOCKED_REQUESTS = 20;

/** Keep blocking requests from delayed click handlers during restoration. */
export const QUIET_AFTER_CLOSE_MS = 100;

const OPEN_TIMEOUT_MS = 1_000;
const SCROLL_TOLERANCE_PX = 1;
const STASH_KEY = "__a11yPulseStateExplorer";
const activeExplorations = new WeakSet<BrowserAdaptor>();

type Surface = Pick<PageState, "active" | "surfaceRendered">;

/** The loop's result, with every request and popup recorded during the run, in or out of a window. */
type HeldResult<T> = ExploreDisclosuresResult<T> & { all: BlockedSideEffects };

/** One way of putting a control back. Resolves to whether it acted: one that did not is not polled. */
type CloseStep = (adaptor: BrowserAdaptor) => Promise<boolean>;

/** Activate the stashed `target`. Counts as acting even when the target has left the document. */
function activate(target: ActivationTarget): CloseStep {
	return async (adaptor) => {
		await adaptor.evaluate(activateScript, STASH_KEY, target);

		return true;
	};
}

/**
 * How each kind is put back: steps tried in order while the control is not settled. Only
 * disclosures are explored so far, so the other kinds have none, are never open and never settled.
 */
const CLOSE_STEPS: Readonly<Record<ControlKind, readonly CloseStep[]>> = {
	disclosure: [activate("trigger")],
	tab: [],
	dialog: [],
};

/** Whether the control shows its surface. */
function isOpen(kind: ControlKind, state: Surface): boolean {
	switch (kind) {
		case "disclosure":
			return state.active === "true" && state.surfaceRendered !== false;
		default:
			return false;
	}
}

/** Whether the control is as it was at the snapshot, before its first activation. */
function isSettled(kind: ControlKind, state: Surface, before: Surface): boolean {
	switch (kind) {
		case "disclosure":
			return state.active === before.active && state.surfaceRendered === before.surfaceRendered;
		default:
			return false;
	}
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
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

/** A selected candidate as a control to explore, carrying what it was selected by. */
export function controlFromCandidate(candidate: DisclosureCandidate): ExploreControl {
	return {
		selector: candidate.selector,
		expect: { groupSignature: candidate.groupSignature, name: candidate.name },
	};
}

/** Read the page's state every `POLL_INTERVAL_MS` until `settled` accepts it or `OPEN_TIMEOUT_MS` passes. */
async function pollState(
	read: () => Promise<PageState>,
	settled: (state: PageState) => boolean,
): Promise<PageState> {
	const until = performance.now() + OPEN_TIMEOUT_MS;
	let state = await read();

	while (!settled(state) && performance.now() < until) {
		await sleep(POLL_INTERVAL_MS);
		state = await read();
	}

	return state;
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
	const { selector, name } = trigger;

	return {
		action: "open",
		selector,
		name,
		text: `Open ${name || selector}.`,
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

function coverageOf(control: ExploreControl, result: ExplorationResult<unknown>): ControlCoverage {
	return {
		selector: control.selector,
		groupSignature: control.expect?.groupSignature ?? result.trigger?.groupSignature ?? null,
		name: control.expect?.name ?? result.trigger?.name ?? null,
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

function refuseAll<T>(controls: readonly ExploreControl[]): HeldResult<T> {
	return {
		controls: controls.map((control) => {
			const result = emptyResult<T>();
			result.stopped = { reason: "requests-unblockable" };

			return { control, result, coverage: coverageOf(control, result) };
		}),
		blocked: nothingBlocked(),
		all: nothingBlocked(),
	};
}

async function exploreHeld<T>(
	adaptor: BrowserAdaptor,
	options: ExploreDisclosuresOptions<T>,
): Promise<HeldResult<T>> {
	const { controls } = options;
	const deadline = performance.now() + (options.timeLimit ?? defaultTimeLimit(controls.length));
	const spent = (): boolean => performance.now() >= deadline;
	const outside = nothingBlocked();
	const all = nothingBlocked();
	const entries: ExploredControl<T>[] = [];
	// The result of the control whose window is open: from its click until its restoration ends.
	let inWindow: ExplorationResult<T> | null = null;

	if (!adaptor.blockRequests) {
		return refuseAll(controls);
	}

	const exploreOne = async (control: ExploreControl, result: ExplorationResult<T>) => {
		const stop = (reason: ExplorationStop): void => {
			result.stopped ??= reason;
		};
		const escaped = (): boolean => result.stopped?.reason === "popup-escaped";
		// Every control is explored as a disclosure until the other kinds can be.
		const kind: ControlKind = "disclosure";
		let before: PageSnapshot | null = null;
		let clicked = false;

		const readState = async (): Promise<PageState> => {
			const state = await adaptor.evaluate(stateScript, STASH_KEY);
			result.blocked.popups = state.popups - (before?.popups ?? state.popups);

			return state;
		};

		const openAndScan = async (): Promise<void> => {
			const located = await adaptor.evaluate(locateScript, control.selector, STASH_KEY, kind);

			if (located.found === "one") {
				const { selector, html, name, role } = located.trigger;
				const signature = groupSignature(located.trigger.groupKey, kind);
				const trigger = { selector, html, name, groupSignature: signature };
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

			clicked = true;
			inWindow = result;
			await adaptor.evaluate(activateScript, STASH_KEY, "trigger");
			await pollState(readState, (state) => isOpen(kind, state));
			await adaptor.evaluate(nextPaintScript);

			if (escaped()) {
				return;
			}

			const opened = await readState();

			if (!isOpen(kind, opened)) {
				stop({ reason: "did-not-open" });

				return;
			}

			if (result.step) {
				result.step.panelId = opened.surfaceId;
			}

			if (spent()) {
				stop({ reason: "time-limit" });

				return;
			}

			try {
				result.scan = await options.scan();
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
			const settled = (state: PageState) => isSettled(kind, state, snapshot);

			for (const step of CLOSE_STEPS[kind]) {
				try {
					if (settled(await readState())) {
						break;
					}

					if (await step(adaptor)) {
						await pollState(readState, settled);
					}
				} catch {}
			}

			try {
				await adaptor.evaluate(
					restoreFocusAndScrollScript,
					STASH_KEY,
					snapshot.scrollX,
					snapshot.scrollY,
				);
				await adaptor.evaluate(nextPaintScript);
			} catch {}

			// Closing the panel can schedule focus or scroll changes after the next paint.
			await sleep(QUIET_AFTER_CLOSE_MS);

			try {
				const mismatches = await adaptor.evaluate(
					verifyScript,
					STASH_KEY,
					snapshot,
					SCROLL_TOLERANCE_PX,
				);
				result.restoration = { restored: mismatches.length === 0, mismatches };
			} catch {
				result.restoration = { restored: false, mismatches: [...RESTORE_CHECKS] };
			}

			try {
				await readState();
			} catch {}
		};

		try {
			await openAndScan();
		} finally {
			try {
				if (before && clicked) {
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

		return refuseAll(controls);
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

			entries.push({ control, result, coverage: coverageOf(control, result) });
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
		throw new Error("A disclosure exploration is already active on this adaptor");
	}

	activeExplorations.add(adaptor);

	try {
		return await explore();
	} finally {
		activeExplorations.delete(adaptor);
	}
}

/**
 * Explore each control in the order given, under one request block and popup guard, and give each
 * a coverage record. A request blocked in a control's window, from its click until its restoration
 * ends, belongs to that control; one blocked outside every window goes in the result's `blocked`.
 * A control that was not put back, or let a popup escape, stops the loop: no later control is
 * located or clicked.
 */
export async function exploreDisclosures<T>(
	adaptor: BrowserAdaptor,
	options: ExploreDisclosuresOptions<T>,
): Promise<ExploreDisclosuresResult<T>> {
	const { controls, blocked } = await holding(adaptor, () => exploreHeld(adaptor, options));

	return { controls, blocked };
}

/**
 * Open the disclosure matching `selector`, run `scan` while it is open, then restore and
 * check the page state. Request and popup guards remain active through restoration.
 * An escaped popup stops exploration because its first request may have reached the server.
 * The explorer records successful blocks and continues scanning.
 *
 * If the adaptor cannot block requests, the explorer returns before interacting with the page.
 * It attempts restoration only if it clicked the trigger. Concurrent explorations on the
 * same adaptor or page throw.
 */
export async function exploreDisclosure<T>(
	adaptor: BrowserAdaptor,
	options: ExploreDisclosureOptions<T>,
): Promise<ExplorationResult<T>> {
	const { selector, scan, timeLimit } = options;
	const { controls, all } = await holding(adaptor, () =>
		exploreHeld(adaptor, { controls: [{ selector }], scan, timeLimit }),
	);
	const [only] = controls;

	return { ...only!.result, blocked: all };
}
