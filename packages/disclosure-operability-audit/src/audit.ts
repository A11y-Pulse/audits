import {
	type BrowserAdaptor,
	type InterceptedRequest,
	PageUnresponsiveError,
	popupEscaped,
	RequestBlockingUnavailableError,
	releaseStashedElements,
	stashedElementSelectors,
	unsafeRequest,
} from "@a11y-pulse/browser-adaptor";
import { DEFAULT_RISKY_NAME_PATTERN, truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
import {
	type CollapsedTrigger,
	type CollectedTrigger,
	callDisclosureScript,
	type DisclosureAction,
	type DisclosureApi,
	type DisclosureCollection,
	type DisclosureReading,
	installDisclosureScript,
	isDisclosureInstalledScript,
} from "./browser-scripts.js";
import {
	classifyTrigger,
	type DisclosureAttempt,
	type DisclosureKey,
	type DisclosureObservation,
	type DisclosureRestore,
} from "./classify.js";
import type {
	DisclosureOperabilityResult,
	DisclosureSkipped,
	DisclosureTrigger,
} from "./result.js";

export const DEFAULT_TRIGGER_LIMIT = 20;
export const DEFAULT_ACTIVATION_TIMEOUT_MS = 250;

/** How many skipped triggers to list. */
const SKIP_LIMIT = 10;

/** Pages with more elements than this are not scanned for content appearing outside `aria-controls`. */
const SCAN_LIMIT = 5000;

const POLL_INTERVAL_MS = 25;

/**
 * The longest a trigger is given to finish what it started: a handler that ran but has not acted
 * yet, or a transition still playing. Pressing a key into a panel that is mid-transition is how a
 * working toggle gets reported as stuck.
 */
const SETTLE_LIMIT_MS = 1000;

/** How long the page is watched untouched, to tell a change the audit caused from one it did not. */
const IDLE_WATCH_MS = 50;

/** Keep blocking requests briefly after restoring focus to catch requests from focus handlers. */
const QUIET_AFTER_FINISH_MS = 100;

const STASH_KEY = "__a11yPulseDisclosure";

export type DisclosureOperabilityOptions = {
	/**
	 * Max triggers to operate. A page with more is sampled evenly from top to bottom. Defaults to
	 * 20.
	 */
	triggerLimit?: number;
	/**
	 * How long to wait, in milliseconds, for a key press to change something before deciding that it
	 * did nothing. Defaults to 250.
	 */
	activationTimeout?: number;
	/**
	 * Source of a case-insensitive pattern. A trigger whose accessible name matches is listed in
	 * `skipped` as `risky-name` and never activated. Defaults to `DEFAULT_RISKY_NAME_PATTERN`; pass
	 * null to operate every trigger whatever it is called.
	 */
	riskyNamePattern?: string | null;
	/**
	 * Also operate buttons that have `aria-controls` naming hidden content and no `aria-expanded`.
	 * Off by default: without `aria-expanded` nothing says the button is a disclosure, and
	 * operating it runs whatever its handler does.
	 */
	includeControlsOnly?: boolean;
	/**
	 * Skip triggers matching these selectors. Each selector must match exactly one element in the
	 * main document. Ignore invalid selectors and selectors with zero or multiple matches.
	 * The audit lists matching triggers as `excluded` and never interacts with them.
	 */
	exclude?: string | readonly string[];
	/**
	 * Require network request blocking before operating triggers. If unavailable, stop with
	 * `requests-unblockable`. If a popup escapes, stop with `popup-escaped`. By default, the audit
	 * continues with in-page guards when blocking is unavailable and flags escaped popups for review.
	 */
	requireRequestBlocking?: boolean;
};

/** Thrown by a probe when the document the audit started on has been replaced. */
export class DocumentReplacedError extends Error {
	constructor() {
		super("The document was replaced while a disclosure trigger was being operated");
		this.name = "DocumentReplacedError";
	}
}

/**
 * Include network reports since this trigger started. `escapes` counts detected popups
 * separately from blocked requests.
 */
export type ProbeReading = DisclosureReading & {
	blocked: DisclosureReading["blocked"] & { escapes?: number };
};

/** The browser-coupled seams the audit drives. Faked in unit tests. */
export type DisclosureProbe = {
	/** Record the page as it stands before trigger `index` is touched. */
	begin(index: number): Promise<ProbeReading>;
	/** Focus the trigger. Resolves to whether it took focus. */
	focus(index: number): Promise<boolean>;
	read(index: number): Promise<ProbeReading>;
	/** Whether a key press or a click on the trigger would land where it is meant to. */
	ready(index: number, action: DisclosureAction): Promise<boolean>;
	/** The other triggers that were expanded when trigger `index` was begun and are collapsed now. */
	collapsed(index: number): Promise<CollapsedTrigger[]>;
	blur(index: number): Promise<void>;
	pressKey(key: DisclosureKey | "Escape"): Promise<void>;
	/** A scripted click on the trigger. */
	click(index: number): Promise<void>;
	/** Scripted pointer events entering (`on`) or leaving the trigger. */
	hover(index: number, on: boolean): Promise<void>;
	/** Put scrolling back as it was when the trigger was begun. */
	end(index: number): Promise<void>;
	sleep(ms: number): Promise<void>;
};

type Exercise = {
	probe: DisclosureProbe;
	index: number;
	timeout: number;
	initial: DisclosureReading;
	/** False when the page changes by itself, so only the trigger's own attributes are trusted. */
	stable: boolean;
	/**
	 * The triggers operating this one collapsed that could not be expanded again, by index, with the
	 * selector the page gave those the host has none for. Absent while one of them is being
	 * expanded again, which is not watched for triggers of its own.
	 */
	leftCollapsed?: Map<number, string | null>;
};

/** A trigger that operating another collapsed and that could not be expanded again. */
type LeftCollapsed = { index: number; selector: string | null };

class TriggerRemoved extends Error {}

function pageDiff({ stable }: Exercise, reading: DisclosureReading): number {
	return stable ? (reading.appeared ?? 0) + (reading.disappeared ?? 0) : 0;
}

function contentChanged(exercise: Exercise, from: DisclosureReading, to: DisclosureReading) {
	return from.controlled !== to.controlled || pageDiff(exercise, from) !== pageDiff(exercise, to);
}

function differs(exercise: Exercise, from: DisclosureReading, to: DisclosureReading): boolean {
	return from.expanded !== to.expanded || contentChanged(exercise, from, to);
}

/** Whether the trigger's own state, its `aria-expanded` and `aria-controls` target, differs. */
function stateDiffers(from: DisclosureReading, to: DisclosureReading): boolean {
	return from.expanded !== to.expanded || from.controlled !== to.controlled;
}

/**
 * Read until `done` holds or the timeout runs out. Past the timeout it keeps reading for as long
 * as `extend` says the trigger is still busy, up to the settle limit. Resolves to the last reading.
 */
async function poll(
	exercise: Exercise,
	timeout: number,
	done: (reading: DisclosureReading) => boolean,
	extend?: (reading: DisclosureReading) => boolean,
): Promise<DisclosureReading> {
	const { probe, index } = exercise;
	let reading = await probe.read(index);

	for (let waited = 0; ; waited += POLL_INTERVAL_MS) {
		if (!reading.connected) {
			throw new TriggerRemoved();
		}

		if (done(reading)) {
			return reading;
		}

		if (waited >= timeout && !(waited < SETTLE_LIMIT_MS && extend?.(reading))) {
			return reading;
		}

		await probe.sleep(POLL_INTERVAL_MS);
		reading = await probe.read(index);
	}
}

/** Wait for a transition or a resizing panel to come to rest, so the next key is not swallowed. */
async function awaitSettled(exercise: Exercise): Promise<void> {
	const { probe, index } = exercise;
	let calm = 0;

	for (let waited = 0; waited < SETTLE_LIMIT_MS; waited += POLL_INTERVAL_MS) {
		const reading = await probe.read(index);

		if (!reading.connected) {
			throw new TriggerRemoved();
		}

		calm = reading.settling ? 0 : calm + 1;

		if (calm >= 2) {
			return;
		}

		await probe.sleep(POLL_INTERVAL_MS);
	}
}

/**
 * Wait for a key press or click to change the trigger. A state that flips before its panel has
 * begun to animate, or the reverse, is given the rest of the timeout to catch up. `clicksBefore`
 * is the trigger's click count before a key was pressed: once the key has clicked it, a handler is
 * known to have run and is given the settle limit to act.
 */
async function awaitChange(
	exercise: Exercise,
	timeout: number,
	clicksBefore: number | null = null,
): Promise<DisclosureReading> {
	const { initial } = exercise;
	const started = Date.now();
	const busy = (reading: DisclosureReading) =>
		reading.settling || (clicksBefore !== null && reading.clicks > clicksBefore);
	const first = await poll(
		exercise,
		timeout,
		(reading) => differs(exercise, initial, reading),
		busy,
	);

	// A trigger with no aria-expanded has no state to wait for.
	if (!differs(exercise, initial, first) || initial.expanded === null) {
		return first;
	}

	const both = (reading: DisclosureReading) =>
		reading.expanded !== initial.expanded && contentChanged(exercise, initial, reading);

	return poll(
		exercise,
		Math.max(0, timeout - (Date.now() - started)),
		both,
		(reading) => reading.settling,
	);
}

/**
 * Give the trigger keyboard focus and confirm it kept it. A page that hands focus elsewhere, as a
 * dialog's focus trap does, may do so a moment after the trigger is focused, so focus is checked
 * again after a pause. A key is only ever pressed when this resolves to true.
 */
async function focusForKey({ probe, index }: Exercise): Promise<boolean> {
	if (!(await probe.focus(index))) {
		return false;
	}

	await probe.sleep(POLL_INTERVAL_MS);

	return probe.ready(index, "key");
}

/**
 * Put a changed trigger back as it was found: with the key that changed it, then Escape, then a
 * click. Escape goes first when the popup has taken focus, since a key press would land in it.
 *
 * Enter and Space are only pressed while the trigger holds focus, and it is only clicked while
 * focus has not moved elsewhere and no modal dialog is in the way. When what opened keeps focus
 * to itself, Escape is all that is tried and the trigger is reported as not restored.
 */
async function restore(
	exercise: Exercise,
	first: DisclosureRestore,
): Promise<DisclosureRestore | null> {
	const { probe, index, initial, timeout } = exercise;
	const restored = (reading: DisclosureReading) => !differs(exercise, initial, reading);
	// Back itself while another trigger it collapsed is not: waiting will not bring that one back.
	const othersCollapsed = (reading: DisclosureReading) =>
		reading.collapsed > 0 && !reading.settling && !stateDiffers(initial, reading);

	/** Resolves to false when the step was not safe to take, and so was not taken. */
	const act = async (step: DisclosureRestore): Promise<boolean> => {
		if (step === "blur") {
			await probe.blur(index);
		} else if (step === "Escape") {
			await probe.pressKey("Escape");
		} else if (step === "click") {
			if (!(await probe.ready(index, "click"))) {
				return false;
			}

			await probe.click(index);
		} else {
			if (!(await focusForKey(exercise))) {
				return false;
			}

			await probe.pressKey(step);
		}

		return true;
	};

	const now = await probe.read(index);
	const order: DisclosureRestore[] =
		first === "Enter" || first === "Space"
			? now.focused
				? [first, "Escape", "click"]
				: ["Escape", first, "click"]
			: [first, "Escape", "click"];

	for (const step of new Set(order)) {
		const { clicks } = await probe.read(index);

		if (!(await act(step))) {
			continue;
		}

		// A click, or a key that clicked the trigger, ran a handler: give it time to act.
		const busy = (reading: DisclosureReading) =>
			reading.settling || step === "click" || reading.clicks > clicks;
		const reading = await poll(
			exercise,
			timeout,
			(next) => restored(next) || othersCollapsed(next),
			busy,
		);

		if (restored(reading)) {
			await awaitSettled(exercise);

			if (reading.collapsed > 0) {
				await expandCollapsed(exercise, first);
			}

			return step;
		}

		// Put back what it collapsed rather than operate this trigger again, which a click would do.
		if (othersCollapsed(reading)) {
			const outcome = await expandCollapsed(exercise, first);

			if (outcome !== "none") {
				const after = await probe.read(index);

				if (outcome === "left" ? !stateDiffers(initial, after) : restored(after)) {
					return step;
				}
			}
		}
	}

	return null;
}

/**
 * Expand again each trigger that was expanded and on show when this one was begun and is collapsed
 * now, as opening one item of an accordion that keeps a single panel open collapses another. Each
 * is put back as any trigger is, from Enter, or from a click where a click put this one back, once
 * its content and this trigger's have stopped moving: a page can ignore an action while a panel
 * animates. A trigger the audit skipped is never operated. Those still collapsed are added to
 * `leftCollapsed`.
 */
async function expandCollapsed(
	exercise: Exercise,
	first: DisclosureRestore,
): Promise<"none" | "expanded" | "left"> {
	const { probe, index, leftCollapsed } = exercise;

	if (leftCollapsed === undefined) {
		return "none";
	}

	const collapsed = await probe.collapsed(index);

	if (collapsed.length === 0) {
		return "none";
	}

	await awaitSettled(exercise);

	for (const other of collapsed) {
		if (
			!leftCollapsed.has(other.index) &&
			!(await expandAgain(exercise, other, first === "click" ? "click" : "Enter"))
		) {
			leftCollapsed.set(other.index, other.selector);
		}
	}

	return collapsed.some((other) => leftCollapsed.has(other.index)) ? "left" : "expanded";
}

/** Put back one trigger that operating another collapsed. Resolves to whether it was. */
async function expandAgain(
	{ probe, timeout }: Exercise,
	other: CollapsedTrigger,
	first: "Enter" | "click",
): Promise<boolean> {
	if (!other.operable) {
		return false;
	}

	try {
		const now = await probe.read(other.index);
		// Judged by its own state alone: the rest of the page is the operated trigger's to judge.
		const exercise: Exercise = {
			probe,
			index: other.index,
			timeout,
			initial: { ...now, expanded: "true", controlled: other.controlled },
			stable: false,
		};

		await awaitSettled(exercise);

		// Focused first, so that Enter is tried before Escape.
		if (first === "Enter") {
			await probe.focus(other.index);
		}

		return (await restore(exercise, first)) !== null;
	} catch (error) {
		if (error instanceof TriggerRemoved) {
			return false;
		}

		throw error;
	}
}

function keysFor(trigger: CollectedTrigger): DisclosureKey[] {
	// Space scrolls the page on a link rather than activating it.
	return trigger.link && !trigger.spaceExpected ? ["Enter"] : ["Enter", "Space"];
}

type Exercised = {
	observation: DisclosureObservation;
	keysTried: DisclosureKey[];
	/** Other triggers operating it collapsed that could not be expanded again. */
	leftCollapsed: LeftCollapsed[];
};

/** Operate one trigger with the keyboard, then with a pointer if the keyboard did nothing. */
async function exerciseTrigger(
	probe: DisclosureProbe,
	index: number,
	trigger: CollectedTrigger,
	timeout: number,
): Promise<Exercised> {
	const observation: DisclosureObservation = {
		focusable: false,
		inTabOrder: trigger.inTabOrder,
		inComposite: trigger.inComposite,
		spaceExpected: trigger.spaceExpected,
		openedOnFocus: null,
		attempts: [],
		pointer: { click: null, hover: null },
		blocked: { submit: false, navigation: false, request: false, escaped: false },
		removed: false,
		navigated: false,
		restored: true,
	};
	const attempts: DisclosureAttempt[] = [];
	const keysTried: DisclosureKey[] = [];
	const leftCollapsed = new Map<number, string | null>();
	const done = (): Exercised => ({
		observation: { ...observation, attempts },
		keysTried,
		leftCollapsed: [...leftCollapsed].map(([other, selector]) => ({ index: other, selector })),
	});

	const noteBlocked = ({ blocked }: ProbeReading): boolean => {
		const escaped = (blocked.escapes ?? 0) > 0;

		observation.blocked.submit ||= blocked.submits > 0;
		observation.blocked.navigation ||= blocked.navigations > 0;
		observation.blocked.request ||= blocked.requests > 0;
		observation.blocked.escaped ||= escaped;

		// A stopped request says nothing about whether the next key works, so only a submission, a
		// page load or a window that could not be stopped ends the trigger's attempts.
		return blocked.submits > 0 || blocked.navigations > 0 || escaped;
	};

	const operate = async (): Promise<void> => {
		const initial = await probe.begin(index);

		if (!initial.connected) {
			throw new TriggerRemoved();
		}

		const exercise: Exercise = { probe, index, timeout, initial, stable: true, leftCollapsed };

		await probe.sleep(IDLE_WATCH_MS);
		exercise.stable = pageDiff(exercise, await probe.read(index)) === 0;

		const changedFromInitial = (reading: DisclosureReading) => differs(exercise, initial, reading);
		const pointerTimeout = Math.min(timeout, 150);

		const tryHover = async (): Promise<void> => {
			await probe.hover(index, true);
			observation.pointer.hover = changedFromInitial(await awaitChange(exercise, pointerTimeout));
			await probe.hover(index, false);

			if (observation.pointer.hover) {
				const closed = await poll(
					exercise,
					timeout,
					(reading) => !changedFromInitial(reading),
					(reading) => reading.settling,
				);

				observation.restored =
					!changedFromInitial(closed) || (await restore(exercise, "Escape")) !== null;
			}
		};

		const tryPointer = async (): Promise<void> => {
			if (!(await probe.ready(index, "click"))) {
				return;
			}

			await probe.click(index);

			const clicked = await awaitChange(exercise, pointerTimeout);

			observation.pointer.click = changedFromInitial(clicked);

			if (noteBlocked(clicked)) {
				return;
			}

			if (observation.pointer.click) {
				await awaitSettled(exercise);
				observation.restored = (await restore(exercise, "click")) !== null;
				return;
			}

			await tryHover();
		};

		const exerciseKeys = async (): Promise<void> => {
			observation.focusable = await probe.focus(index);

			if (!observation.focusable) {
				await tryPointer();
				return;
			}

			const afterFocus = await poll(exercise, IDLE_WATCH_MS, changedFromInitial);

			if (changedFromInitial(afterFocus)) {
				observation.openedOnFocus = { expandedChanged: afterFocus.expanded !== initial.expanded };
				observation.restored = (await restore(exercise, "blur")) !== null;
				return;
			}

			/** Set when a key clicked the trigger and nothing came of it: a handler ran to no effect. */
			let clickedToNoEffect = false;

			for (const key of keysFor(trigger)) {
				// Never press a key that could land anywhere but on the trigger.
				if (!(await focusForKey(exercise))) {
					return;
				}

				const { clicks, blocked } = await probe.read(index);

				keysTried.push(key);
				await probe.pressKey(key);

				const after = await awaitChange(exercise, timeout, clicks);
				const attempt: DisclosureAttempt = {
					key,
					expandedBefore: initial.expanded,
					expandedAfter: after.expanded,
					contentChanged: contentChanged(exercise, initial, after),
					restoredBy: null,
					requestBlocked: after.blocked.requests > blocked.requests,
				};

				attempts.push(attempt);

				const stopped = noteBlocked(after);

				if (changedFromInitial(after)) {
					await awaitSettled(exercise);
					attempt.restoredBy = await restore(exercise, key);

					if (attempt.restoredBy === null) {
						observation.restored = false;
						return;
					}
				} else if (after.clicks > clicks) {
					// The other key, and a scripted click, would only run the same handler again.
					clickedToNoEffect = true;
				}

				if (stopped) {
					return;
				}

				if (clickedToNoEffect) {
					break;
				}
			}

			if (attempts.some((attempt) => attempt.restoredBy !== null)) {
				return;
			}

			if (clickedToNoEffect) {
				// The key already clicked it, so what a click does is known.
				observation.pointer.click = false;
				await tryHover();
			} else {
				await tryPointer();
			}
		};

		await exerciseKeys();

		// A change that arrived after the audit stopped waiting for it would otherwise be left
		// behind unreported. Only the trigger's own state is trusted this late.
		const last = await probe.read(index);

		if (!last.connected) {
			throw new TriggerRemoved();
		}

		noteBlocked(last);

		if (observation.restored && stateDiffers(initial, last)) {
			observation.restored = (await restore(exercise, keysTried.at(-1) ?? "click")) !== null;
		}

		// One left collapsed may have come back since, by a slow handler or a later key.
		if (leftCollapsed.size > 0) {
			const still = new Set((await probe.collapsed(index)).map((other) => other.index));

			for (const other of leftCollapsed.keys()) {
				if (!still.has(other)) {
					leftCollapsed.delete(other);
				}
			}
		}
	};

	try {
		await operate();
	} catch (error) {
		if (error instanceof TriggerRemoved) {
			observation.removed = true;

			// The trigger cannot be operated again, so Escape is the one thing left that may close
			// whatever it opened.
			try {
				await probe.pressKey("Escape");
			} catch {
				// Best effort.
			}
		} else if (error instanceof DocumentReplacedError) {
			observation.navigated = true;
		} else {
			throw error;
		}
	}

	if (!observation.navigated) {
		try {
			await probe.end(index);
		} catch (error) {
			if (!(error instanceof DocumentReplacedError)) {
				throw error;
			}

			observation.navigated = true;
		}
	}

	return done();
}

export type DisclosureLoopResult = {
	exercised: Exercised[];
	stopped: DisclosureOperabilityResult["stopped"];
};

/**
 * The engine-neutral loop over the collected triggers. With `stopOnEscape`, a window the adaptor
 * could not stop ends the loop. Exported for unit testing with a fake probe.
 */
export async function runDisclosureLoop(
	probe: DisclosureProbe,
	triggers: readonly CollectedTrigger[],
	timeout: number,
	stopOnEscape = false,
): Promise<DisclosureLoopResult> {
	const exercised: Exercised[] = [];

	for (const [index, trigger] of triggers.entries()) {
		const outcome = await exerciseTrigger(probe, index, trigger, timeout);

		exercised.push(outcome);

		if (outcome.observation.navigated) {
			return { exercised, stopped: "navigated" };
		}

		if (stopOnEscape && outcome.observation.blocked.escaped) {
			return { exercised, stopped: "popup-escaped" };
		}
	}

	return { exercised, stopped: null };
}

/** Request reports in arrival order and the starting offset for each trigger. */
type NetworkBlocks = { requests: InterceptedRequest[]; starts: number[] };

/** Return the first network report for trigger `index`. */
function firstBlocked(network: NetworkBlocks, index: number): InterceptedRequest | null {
	const start = network.starts[index];
	const end = network.starts[index + 1] ?? network.requests.length;

	return start !== undefined && start < end ? network.requests[start]! : null;
}

/**
 * Abort requests that could change something, and page loads, until the returned function is
 * called, adding each to `blocked`. Null when the adaptor cannot block them on this page.
 */
async function blockUnsafeRequests(
	adaptor: BrowserAdaptor,
	blocked: InterceptedRequest[],
): Promise<(() => Promise<void>) | null> {
	if (!adaptor.blockRequests) {
		return null;
	}

	try {
		return await adaptor.blockRequests(unsafeRequest, (request) => {
			blocked.push(request);
		});
	} catch (error) {
		if (error instanceof RequestBlockingUnavailableError) {
			return null;
		}

		throw error;
	}
}

function createAdaptorProbe(adaptor: BrowserAdaptor, network: NetworkBlocks): DisclosureProbe {
	let since = 0;

	// Count blocked navigations and requests alongside the in-page guard's counts.
	// Track escaped popups separately because their requests may have reached the server.
	const withNetwork = (reading: DisclosureReading): ProbeReading => {
		const reported = network.requests.slice(since);
		const navigations = reported.filter(({ navigation }) => navigation).length;
		const escapes = reported.filter(popupEscaped).length;

		return {
			...reading,
			blocked: {
				submits: reading.blocked.submits,
				navigations: reading.blocked.navigations + navigations,
				requests: reading.blocked.requests + reported.length - navigations - escapes,
				escapes,
			},
		};
	};

	const call = async <T>(method: keyof DisclosureApi, ...args: unknown[]): Promise<T> => {
		let answer: unknown;

		try {
			answer = await adaptor.evaluate(callDisclosureScript, STASH_KEY, method, ...args);
		} catch (error) {
			if (error instanceof PageUnresponsiveError) {
				throw error;
			}

			// A navigation in flight fails the call outright. Tell that apart from a real error by
			// asking the page, once it has settled, whether the audit's functions survived.
			await new Promise((resolve) => setTimeout(resolve, 100));

			let installed = false;

			try {
				installed = await adaptor.evaluate(isDisclosureInstalledScript, STASH_KEY);
			} catch {
				// Still navigating.
			}

			if (installed) {
				throw error;
			}

			throw new DocumentReplacedError();
		}

		if (answer !== null && typeof answer === "object" && "gone" in answer) {
			throw new DocumentReplacedError();
		}

		return answer as T;
	};

	return {
		begin: async (index) => {
			since = network.requests.length;
			network.starts[index] = since;

			return withNetwork(await call("begin", index));
		},
		focus: (index) => call("focus", index),
		read: async (index) => withNetwork(await call("read", index)),
		ready: (index, action) => call("ready", index, action),
		collapsed: () => call("collapsed"),
		blur: (index) => call("blur", index),
		pressKey: (key) => adaptor.pressKey(key),
		click: (index) => call("click", index),
		hover: (index, on) => call("hover", index, on),
		end: (index) => call("end", index),
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	};
}

async function selectorsFor(
	adaptor: BrowserAdaptor,
	collection: DisclosureCollection,
): Promise<{ triggers: string[]; controls: (string | null)[]; skipped: string[] }> {
	const count = collection.triggers.length;
	const all = await stashedElementSelectors(
		adaptor,
		STASH_KEY,
		Array.from({ length: count + collection.skipped.length }, (_, i) => i),
	);

	const withControls = collection.triggers.flatMap((trigger, i) =>
		trigger.hasControlled ? [i] : [],
	);
	const found = await stashedElementSelectors(adaptor, `${STASH_KEY}Controls`, withControls);
	const controls: (string | null)[] = collection.triggers.map(() => null);

	for (const [i, index] of withControls.entries()) {
		controls[index] = found[i]!;
	}

	return { triggers: all.slice(0, count), controls, skipped: all.slice(count) };
}

/**
 * Find the page's disclosure triggers and operate each with Enter and Space, checking that it
 * opens, reports the change through `aria-expanded` and closes again.
 *
 * This activates controls on the page. Links that leave the page, buttons that submit a form,
 * checkboxes, radio buttons and controls named for an action that cannot be undone are never
 * activated; a key is only pressed while the trigger holds focus; and form submissions and
 * navigations to another document are stopped for as long as the audit runs. Where the adaptor can,
 * requests other than `GET`, `HEAD` and `OPTIONS`, and page loads, are also aborted at the network
 * layer from before the page is touched until the audit finishes. Every trigger is put back as it
 * was found where the page allows it, along with focus and scrolling.
 */
export async function runDisclosureOperabilityAudit(
	adaptor: BrowserAdaptor,
	options: DisclosureOperabilityOptions = {},
): Promise<DisclosureOperabilityResult> {
	const triggerLimit = options.triggerLimit ?? DEFAULT_TRIGGER_LIMIT;
	const timeout = options.activationTimeout ?? DEFAULT_ACTIVATION_TIMEOUT_MS;
	const riskyNamePattern =
		options.riskyNamePattern === undefined ? DEFAULT_RISKY_NAME_PATTERN : options.riskyNamePattern;

	if (riskyNamePattern !== null) {
		// Fail here, with the caller's pattern in the message, rather than inside the page.
		new RegExp(riskyNamePattern, "i");
	}

	// A trigger that opens on focus only does so on a page that has focus.
	await adaptor.ensureFocusReporting();

	const network: NetworkBlocks = { requests: [], starts: [] };
	const release = await blockUnsafeRequests(adaptor, network.requests);
	let stopped: DisclosureOperabilityResult["stopped"] = null;

	try {
		const collection = await adaptor.evaluate(
			installDisclosureScript,
			STASH_KEY,
			triggerLimit,
			SKIP_LIMIT,
			SCAN_LIMIT,
			{
				includeControlsOnly: options.includeControlsOnly ?? false,
				riskyNamePattern,
				exclude: options.exclude,
			},
		);

		// Resolved before anything is pressed: a trigger may not survive being operated.
		const selectors = await selectorsFor(adaptor, collection);

		// The page keeps its own references to the triggers, so the stashes can go now.
		await releaseStashedElements(adaptor, STASH_KEY);
		await releaseStashedElements(adaptor, `${STASH_KEY}Controls`);

		const loop: DisclosureLoopResult =
			release === null && options.requireRequestBlocking
				? { exercised: [], stopped: "requests-unblockable" }
				: await runDisclosureLoop(
						createAdaptorProbe(adaptor, network),
						collection.triggers,
						timeout,
						options.requireRequestBlocking,
					);

		stopped = loop.stopped;

		const failed: DisclosureTrigger[] = [];
		const needsReview: DisclosureTrigger[] = [];
		const passed: DisclosureTrigger[] = [];

		for (const [index, { observation, keysTried, leftCollapsed }] of loop.exercised.entries()) {
			const collected = collection.triggers[index]!;
			const { verdict, signals } = classifyTrigger(observation);
			const collapsed = leftCollapsed.map(
				(other) => selectors.triggers[other.index] ?? other.selector ?? "",
			);
			const trigger: DisclosureTrigger = {
				selector: selectors.triggers[index]!,
				html: truncateHtml(collected.html),
				role: collected.role,
				expanded: collected.expanded,
				controls: selectors.controls[index]!,
				signals,
				keysTried,
				attempts: [...observation.attempts],
				pointer: observation.pointer,
				openedOnFocus: observation.openedOnFocus !== null,
				restored:
					observation.restored &&
					!observation.removed &&
					!observation.navigated &&
					collapsed.length === 0,
				...(collapsed.length > 0 && { leftCollapsed: collapsed }),
				blockedRequest: firstBlocked(network, index),
			};

			(verdict === "failed" ? failed : verdict === "review" ? needsReview : passed).push(trigger);
		}

		const skipped: DisclosureSkipped[] = collection.skipped.map(({ html, reason }, i) => ({
			selector: selectors.skipped[i]!,
			html: truncateHtml(html),
			reason,
		}));

		return {
			failed,
			needsReview,
			passed,
			skipped,
			stopped,
			requestBlocking: release === null ? "unavailable" : "held",
			summary: {
				checked: loop.exercised.length,
				failed: failed.length,
				needsReview: needsReview.length,
				passed: passed.length,
				skipped: collection.skippedTotal,
				unchecked: collection.eligible - loop.exercised.length,
			},
		};
	} finally {
		// Keep interception active during cleanup because restoring focus can trigger requests.
		try {
			if (stopped !== "navigated") {
				try {
					await adaptor.evaluate(callDisclosureScript, STASH_KEY, "finish");
				} catch {
					// The document went away after the last trigger: there is nothing left to tidy.
				}

				if (release) {
					await new Promise((resolve) => setTimeout(resolve, QUIET_AFTER_FINISH_MS));
				}
			}
		} finally {
			await release?.();
		}
	}
}
