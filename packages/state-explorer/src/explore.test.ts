import {
	type BrowserAdaptor,
	type InterceptedRequest,
	type KeyName,
	type PageFunction,
	RequestBlockingUnavailableError,
} from "@a11y-pulse/browser-adaptor";
import { DEFAULT_RISKY_NAME_PATTERN } from "@a11y-pulse/browser-adaptor/dom";
import { asEvaluate } from "@a11y-pulse/integration-harness/fake-evaluate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	controlFromCandidate,
	DEFAULT_DISMISS_NAME_PATTERN,
	DEFAULT_TIME_LIMIT_MS,
	defaultTimeLimit,
	exploreControl,
	exploreControls,
	exploreDisclosure,
	exploreDisclosures,
	MAX_BLOCKED_REQUESTS,
	MAX_DEFAULT_TIME_LIMIT_MS,
	POLL_INTERVAL_MS,
	QUIET_AFTER_CLOSE_MS,
	SETTLE_SURFACE_MS,
} from "./explore.js";
import { groupSignature } from "./signature.js";
import type {
	ActivationTarget,
	ControlKind,
	DismissStep,
	ExplorationResult,
	ExploreControl,
	ExploreDisclosureOptions,
	Located,
	OpenControl,
	PageState,
	RestoreMismatch,
} from "./types.js";

const SELECTOR = "#ship-toggle";
const GROUP_KEY = "button||||body||ship";
const LOCATED = {
	selector: SELECTOR,
	html: '<button id="ship-toggle" aria-expanded="false" aria-controls="ship">',
	name: "Shipping",
	groupKey: GROUP_KEY,
	role: "button",
	kind: "disclosure" as const,
};
const TRIGGER = {
	selector: SELECTOR,
	html: LOCATED.html,
	name: "Shipping",
	groupSignature: groupSignature(GROUP_KEY),
	kind: "disclosure" as const,
};
const STEP = {
	action: "open",
	kind: "disclosure",
	selector: SELECTOR,
	name: "Shipping",
	text: "Open Shipping.",
	groupSignature: groupSignature(GROUP_KEY),
	role: "button",
	panelId: "ship",
	requestsBlocked: { count: 0, first: null },
};
const POST: InterceptedRequest = {
	method: "POST",
	url: "http://localhost/track",
	navigation: false,
};
const POPUP_REQUEST: InterceptedRequest = {
	method: "GET",
	url: "http://localhost/promo.html",
	navigation: false,
	popup: true,
};
const ESCAPED_POPUP: InterceptedRequest = { ...POPUP_REQUEST, prevented: false };
const NOTHING_BLOCKED = { requests: [], requestCount: 0, popups: 0 };
const SCAN_RESULT = { count: 1 };
const SLOW_SCAN_MS = 500;
const SHORT_LIMIT_MS = 100;
const SLOW_OPEN_POLLS = 3;
// The read that sees it open, the one after the paint and the one after it settles.
const READS_AFTER_OPENING = 3;

type FakePage = PageState & {
	block: (request: InterceptedRequest) => void;
	/** The selector last located. */
	selector: string;
	/** Something a dialog changed behind it, or a tab around it, is not put back yet. */
	locked?: boolean;
	/** Another control expanded at the snapshot is collapsed. */
	othersCollapsed?: boolean;
};

type FakeOptions = {
	/**
	 * What locating a selector finds, given the kind asked for or null to detect one. Defaults to
	 * the Shipping trigger at that selector.
	 */
	located?: Located | ((selector: string, kind: ControlKind | null) => Located);
	/** Runs when a selector is located. */
	onLocate?: (page: FakePage, selector: string) => void;
	/** Runs when the request block is released, before it resolves. */
	onRelease?: (page: FakePage) => void;
	/** Runs on each click. Toggles the disclosure by default. */
	onClick?: (page: FakePage, clicks: number) => void;
	/** Runs before each state read, with how many reads there have been. */
	onState?: (page: FakePage, reads: number) => void;
	/** Runs when focus and scrolling are put back. */
	onRestore?: (page: FakePage) => void;
	/** Whether focus has moved since it was put back. It has not by default. */
	focusMoved?: (page: FakePage) => boolean;
	/** Whether an Escape would go to the dialog. It would by default. */
	escapeSafe?: boolean;
	/** Runs just after the snapshot is taken. */
	onSnapshot?: (page: FakePage) => void;
	/** Runs on each wait for a paint, with how many there have been. */
	onPaint?: (page: FakePage, paints: number) => void;
	/** Runs on each wait for the surface to settle. */
	onSettle?: (page: FakePage) => void;
	/** Runs on each key the adaptor presses. */
	onKey?: (page: FakePage, key: KeyName) => void;
	/** Runs on each in-page close step for a dialog, and says whether it did anything. None does by default. */
	onDismiss?: (page: FakePage, step: DismissStep) => boolean;
	/**
	 * Runs when the controls the exploration collapsed are to be expanded again, and gives how many
	 * it clicked. By default it clicks one, expanding it, when one is collapsed.
	 */
	onReopen?: (page: FakePage) => number;
	verify?: RestoreMismatch[] | ((page: FakePage) => RestoreMismatch[]);
	unblockable?: boolean;
	releaseThrows?: boolean;
	verifyThrows?: boolean;
	/** What `blockRequests` rejects with instead of blocking. */
	declines?: Error;
	locateThrows?: boolean;
	/** Another exploration already holds the page. */
	guardThrows?: boolean;
	/** Reading a selector for the surface throws. */
	surfaceSelectorThrows?: boolean;
};

function toggle(page: FakePage): void {
	page.active = page.active === "true" ? "false" : "true";
	page.surfaceRendered = page.active === "true";
}

/** Simulate page scripts by name and record the call order. */
function fakeAdaptor(options: FakeOptions = {}) {
	const calls: string[] = [];
	/** What each activation activated, in order. */
	const targets: ActivationTarget[] = [];
	/** The kind each locate asked for, in order. */
	const kinds: (ControlKind | null)[] = [];
	/** Each key pressed, in order. */
	const keys: KeyName[] = [];
	/** Each in-page close step tried, with the dismiss name pattern it was given, in order. */
	const dismissed: [DismissStep, string][] = [];
	/** Whose surface each wait to settle was for, in order. */
	const settled: ActivationTarget[] = [];
	/** The settle limit and name pattern each attempt to expand the others again was given. */
	const reopens: [number, string][] = [];
	let onBlocked: (request: InterceptedRequest) => void = () => {};
	let clicks = 0;
	let reads = 0;
	let paints = 0;
	const page: FakePage = {
		active: "false",
		surfaceRendered: false,
		surfaceId: "ship",
		popups: 0,
		block: (request) => onBlocked(request),
		selector: "",
	};

	const answers: Record<string, (...args: unknown[]) => unknown> = {
		guardPopupsScript: () => {
			if (options.guardThrows) {
				throw new Error("A disclosure exploration is already active on this page");
			}
		},
		locateScript: (selector, _stashKey, kind) => {
			if (options.locateThrows) {
				throw new Error("not a valid selector");
			}

			page.selector = selector as string;
			kinds.push(kind as ControlKind | null);
			options.onLocate?.(page, page.selector);

			if (typeof options.located === "function") {
				return options.located(page.selector, kind as ControlKind | null);
			}

			return (
				options.located ?? {
					found: "one",
					trigger: { ...LOCATED, selector: page.selector },
					ineligible: null,
				}
			);
		},
		snapshotScript: () => {
			const snapshot = {
				active: page.active,
				surfaceRendered: page.surfaceRendered,
				scrollX: 0,
				scrollY: 0,
				popups: page.popups,
			};
			options.onSnapshot?.(page);

			return snapshot;
		},
		activateScript: (_stashKey, target) => {
			targets.push(target as ActivationTarget);
			clicks += 1;
			(options.onClick ?? toggle)(page, clicks);
		},
		stateScript: () => {
			reads += 1;
			options.onState?.(page, reads);

			return {
				active: page.active,
				surfaceRendered: page.surfaceRendered,
				surfaceId: page.surfaceId,
				popups: page.popups,
				popover: page.popover,
			};
		},
		putBackScript: () => !page.locked,
		focusMovedScript: () => options.focusMoved?.(page) ?? false,
		escapeSafeScript: () => options.escapeSafe ?? true,
		surfaceSelectorScript: () => {
			if (options.surfaceSelectorThrows) {
				throw new Error("page crashed");
			}

			return page.surfaceId ? `#${page.surfaceId}` : null;
		},
		dismissScript: (_stashKey, step, pattern) => {
			dismissed.push([step as DismissStep, pattern as string]);

			return options.onDismiss?.(page, step as DismissStep) ?? false;
		},
		reopenOthersScript: (_stashKey, limit, pattern) => {
			reopens.push([limit as number, pattern as string]);

			if (options.onReopen) {
				return options.onReopen(page);
			}

			const clicked = page.othersCollapsed ? 1 : 0;
			page.othersCollapsed = false;

			return clicked;
		},
		reopenedScript: () => !page.othersCollapsed,
		restoreFocusAndScrollScript: () => options.onRestore?.(page),
		settleSurfaceScript: (_stashKey, _limit, target) => {
			settled.push(target as ActivationTarget);
			options.onSettle?.(page);
		},
		nextPaintScript: () => {
			paints += 1;
			options.onPaint?.(page, paints);
		},
		verifyScript: () => {
			if (options.verifyThrows) {
				throw new Error("page crashed");
			}

			if (typeof options.verify === "function") {
				return options.verify(page);
			}

			return options.verify ?? (page.othersCollapsed ? ["others"] : []);
		},
		releaseScript: () => page.popups,
	};

	const adaptor: BrowserAdaptor = {
		evaluate: asEvaluate(async (fn: PageFunction, ...args: unknown[]) => {
			calls.push(fn.name);

			return answers[fn.name]?.(...args);
		}),
		evaluateHandle: vi.fn(async () => ({})),
		disposeRef: vi.fn(async () => undefined),
		pressTab: vi.fn(async () => undefined),
		pressEnter: vi.fn(async () => undefined),
		pressKey: vi.fn(async (key: KeyName) => {
			calls.push("pressKey");
			keys.push(key);
			options.onKey?.(page, key);
		}),
		screenshotClip: vi.fn(async () => new Uint8Array()),
		ensureFocusReporting: vi.fn(async () => undefined),
	};

	if (!options.unblockable) {
		adaptor.blockRequests = async (_shouldBlock, report) => {
			calls.push("blockRequests");

			if (options.declines) {
				throw options.declines;
			}

			onBlocked = report;

			return async () => {
				calls.push("release");
				options.onRelease?.(page);

				if (options.releaseThrows) {
					throw new Error("unroute failed");
				}
			};
		};
	}

	return {
		adaptor,
		calls,
		targets,
		kinds,
		keys,
		dismissed,
		settled,
		reopens,
		page,
		declined: !!options.declines,
		guarded: !options.guardThrows,
	};
}

function count(calls: string[], name: string): number {
	return calls.filter((call) => call === name).length;
}

/** Run the explorer to completion under fake timers, and check it let go of the page once. */
async function explore<T>(
	fake: ReturnType<typeof fakeAdaptor>,
	options: Partial<ExploreDisclosureOptions<T>> = {},
): Promise<ExplorationResult<T>> {
	const scan = options.scan ?? (async () => SCAN_RESULT as T);
	const pending = exploreDisclosure(fake.adaptor, { selector: SELECTOR, ...options, scan });
	const settled = pending.then(
		(result) => ({ result }),
		(error: unknown) => ({ error }),
	);
	await vi.runAllTimersAsync();
	const outcome = await settled;

	if (fake.calls.includes("blockRequests") && !fake.declined) {
		expect(count(fake.calls, "release")).toBe(1);
		expect(count(fake.calls, "releaseScript")).toBe(fake.guarded ? 1 : 0);
	}

	if ("error" in outcome) {
		throw outcome.error;
	}

	return outcome.result;
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("exploreDisclosure", () => {
	it("scans once while open and returns the step", async () => {
		const fake = fakeAdaptor();
		const scan = vi.fn(async () => {
			expect(fake.page.active).toBe("true");

			return SCAN_RESULT;
		});
		const result = await explore(fake, { scan });

		expect(scan).toHaveBeenCalledTimes(1);
		expect(result).toEqual({
			trigger: TRIGGER,
			step: STEP,
			scan: SCAN_RESULT,
			stopped: null,
			restoration: { restored: true, mismatches: [] },
			blocked: NOTHING_BLOCKED,
		});
		expect(fake.page.active).toBe("false");
	});

	it("truncates the trigger's html", async () => {
		const long = `<button data-x="${"a".repeat(400)}">`;
		const fake = fakeAdaptor({
			located: { found: "one", trigger: { ...LOCATED, html: long }, ineligible: null },
		});
		const result = await explore(fake);

		expect(result.trigger?.html.length).toBeLessThan(long.length);
	});

	it("blocks before touching the page", async () => {
		const fake = fakeAdaptor();
		await explore(fake);

		expect(fake.calls[0]).toBe("blockRequests");
		expect(fake.calls[1]).toBe("guardPopupsScript");
		expect(fake.calls.indexOf("release")).toBeGreaterThan(fake.calls.indexOf("verifyScript"));
		expect(fake.calls.at(-1)).toBe("releaseScript");
	});

	it.each<[string, Located, Partial<ExplorationResult<unknown>>]>([
		["none", { found: "none" }, { stopped: { reason: "not-found" }, trigger: null, step: null }],
		[
			"many",
			{ found: "many", count: 2 },
			{ stopped: { reason: "ambiguous", count: 2 }, trigger: null },
		],
		[
			"not-eligible",
			{ found: "one", trigger: LOCATED, ineligible: "submits-form" },
			{ stopped: { reason: "not-eligible", detail: "submits-form" }, trigger: TRIGGER },
		],
	])("never clicks an ineligible trigger (%s)", async (_name, located, expected) => {
		const fake = fakeAdaptor({ located });
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(count(fake.calls, "activateScript")).toBe(0);
		expect(scan).not.toHaveBeenCalled();
		expect(result).toMatchObject({ ...expected, scan: null });
	});

	it("gives the step of a found but ineligible trigger", async () => {
		const fake = fakeAdaptor({ located: { found: "one", trigger: LOCATED, ineligible: "hidden" } });
		const result = await explore(fake);

		expect(result.step?.text).toBe("Open Shipping.");
	});

	it("refuses without blockRequests", async () => {
		const fake = fakeAdaptor({ unblockable: true });
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(result.stopped).toEqual({ reason: "requests-unblockable" });
		expect(fake.calls).toEqual([]);
		expect(scan).not.toHaveBeenCalled();
	});

	it("refuses when the adaptor declines to block, touching nothing", async () => {
		const fake = fakeAdaptor({ declines: new RequestBlockingUnavailableError() });
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(result.stopped).toEqual({ reason: "requests-unblockable" });
		expect(fake.calls).toEqual(["blockRequests"]);
		expect(scan).not.toHaveBeenCalled();
	});

	it("rethrows any other failure to block", async () => {
		const fake = fakeAdaptor({ declines: new Error("page closed") });

		await expect(explore(fake)).rejects.toThrow("page closed");
		expect(fake.calls).toEqual(["blockRequests"]);
	});

	it("records a popup raised while focus is put back, without stopping", async () => {
		const fake = fakeAdaptor({
			onRestore: (page) => {
				page.popups += 1;
			},
		});
		const result = await explore(fake);

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
		expect(result.blocked).toEqual({ ...NOTHING_BLOCKED, popups: 1 });
	});

	it("scans and closes a panel that opened though a request was blocked", async () => {
		const fake = fakeAdaptor({
			onClick: (page) => {
				page.block(POST);
				toggle(page);
			},
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).toHaveBeenCalledTimes(1);
		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(result.blocked.requests).toEqual([POST, POST]);
		expect(result.blocked.requestCount).toBe(2);
		expect(fake.page.active).toBe("false");
	});

	it("stops a control whose popup the adaptor saw but could not stop, without scanning, and restores it", async () => {
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				if (clicks === 1) {
					page.block(ESCAPED_POPUP);
				}

				toggle(page);
			},
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).not.toHaveBeenCalled();
		expect(result.scan).toBeNull();
		expect(result.stopped).toEqual({ reason: "popup-escaped" });
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(result.blocked.requests).toEqual([ESCAPED_POPUP]);
		expect(fake.page.active).toBe("false");
	});

	it("reports a popup that escaped while closing in place of any other reason, keeping the scan", async () => {
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				if (clicks === 2) {
					page.block(ESCAPED_POPUP);
				}

				toggle(page);
			},
		});
		const result = await explore(fake, {
			scan: async () => {
				await new Promise((resolve) => setTimeout(resolve, SLOW_SCAN_MS));

				return SCAN_RESULT;
			},
			timeLimit: SHORT_LIMIT_MS,
		});

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toEqual({ reason: "popup-escaped" });
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
	});

	it("carries on after a popup the adaptor stopped", async () => {
		const fake = fakeAdaptor({
			onClick: (page) => {
				page.block({ ...POPUP_REQUEST, prevented: true });
				toggle(page);
			},
		});
		const result = await explore(fake);

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
	});

	it("records every blocked request in order, up to the limit, and counts them all", async () => {
		const extra = 3;
		const total = MAX_BLOCKED_REQUESTS + extra;
		const requests = Array.from({ length: total }, (_, index) => ({
			...POST,
			url: `http://localhost/track/${index}`,
		}));
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				if (clicks === 1) {
					for (const request of requests) {
						page.block(request);
					}
				}

				toggle(page);
			},
		});
		const result = await explore(fake);

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.blocked.requests).toEqual(requests.slice(0, MAX_BLOCKED_REQUESTS));
		expect(result.blocked.requestCount).toBe(total);
	});

	it.each<[string, (page: FakePage) => void, Partial<ExplorationResult<unknown>["blocked"]>]>([
		[
			"window.open is stubbed",
			(page) => {
				page.popups += 1;
			},
			{ popups: 1 },
		],
		[
			"the adaptor reports a window opened",
			(page) => page.block(POPUP_REQUEST),
			{ requests: [POPUP_REQUEST], requestCount: 1 },
		],
	])("scans a panel that opened though a popup was blocked (%s)", async (_name, popup, blocked) => {
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				if (clicks === 1) {
					popup(page);
				}

				toggle(page);
			},
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).toHaveBeenCalledTimes(1);
		expect(result.stopped).toBeNull();
		expect(result.blocked).toEqual({ ...NOTHING_BLOCKED, ...blocked });
		expect(fake.page.active).toBe("false");
	});

	it("reports did-not-open with the blocked request when the panel never opens", async () => {
		const fake = fakeAdaptor({
			onClick: (page) => page.block(POST),
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).not.toHaveBeenCalled();
		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(result.blocked).toEqual({ ...NOTHING_BLOCKED, requests: [POST], requestCount: 1 });
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
	});

	it("waits the whole open timeout for a panel, whatever was blocked", async () => {
		const fake = fakeAdaptor({
			onClick: (page) => {
				page.block(POST);
				page.popups += 1;
				page.active = "true";
			},
			onState: (page, reads) => {
				if (reads > SLOW_OPEN_POLLS) {
					page.surfaceRendered = page.active === "true";
				}
			},
		});
		const result = await explore(fake);

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
	});

	it("records a request blocked while closing, without stopping", async () => {
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				if (clicks === 2) {
					page.block(POST);
				}

				toggle(page);
			},
		});
		const result = await explore(fake);

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(result.blocked).toEqual({ ...NOTHING_BLOCKED, requests: [POST], requestCount: 1 });
	});

	it("still opens a control after a request was blocked before the click", async () => {
		const fake = fakeAdaptor({ onSnapshot: (page) => page.block(POST) });
		const result = await explore(fake);

		expect(count(fake.calls, "activateScript")).toBe(2);
		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
		expect(result.blocked.requests).toEqual([POST]);
	});

	it("waits for the panel as well as aria-expanded", async () => {
		let readsAtScan = 0;
		const fake = fakeAdaptor({
			onClick: (page) => {
				page.active = "true";
			},
			onState: (page, reads) => {
				if (reads > SLOW_OPEN_POLLS) {
					page.surfaceRendered = page.active === "true";
				}
			},
		});
		await explore(fake, {
			scan: async () => {
				readsAtScan = count(fake.calls, "stateScript");

				return SCAN_RESULT;
			},
		});

		expect(readsAtScan).toBe(SLOW_OPEN_POLLS + READS_AFTER_OPENING);
	});

	it("does not scan when the panel closes again while waiting for a paint", async () => {
		const fake = fakeAdaptor({
			onPaint: (page, paints) => {
				if (paints === 1) {
					toggle(page);
				}
			},
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).not.toHaveBeenCalled();
		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(result.scan).toBeNull();
		expect(fake.page.active).toBe("false");
	});

	it.each<[string, (page: FakePage) => void]>([
		[
			"window.open is blocked",
			(page) => {
				page.popups += 1;
			},
		],
		["a request is blocked", (page) => page.block(POST)],
	])("still scans when %s while waiting for a paint", async (_name, change) => {
		const fake = fakeAdaptor({
			onPaint: (page, paints) => {
				if (paints === 1) {
					change(page);
				}
			},
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).toHaveBeenCalledTimes(1);
		expect(result.stopped).toBeNull();
		expect(result.blocked).not.toEqual(NOTHING_BLOCKED);
		expect(fake.page.active).toBe("false");
	});

	it("never clicks a disclosure the page changed before the explorer clicked it", async () => {
		const fake = fakeAdaptor({
			onSnapshot: (page) => {
				toggle(page);
				vi.advanceTimersByTime(SHORT_LIMIT_MS);
			},
		});
		const result = await explore(fake, { timeLimit: SHORT_LIMIT_MS });

		expect(result.stopped).toEqual({ reason: "time-limit" });
		expect(count(fake.calls, "activateScript")).toBe(0);
		expect(fake.page.active).toBe("true");
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
	});

	it("reports did-not-open", async () => {
		const fake = fakeAdaptor({ onClick: () => {} });
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan });

		expect(scan).not.toHaveBeenCalled();
		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(count(fake.calls, "activateScript")).toBe(1);
	});

	it("never restores during a scan", async () => {
		let callsAtScanStart = 0;
		let callsDuringScan: string[] = [];
		const fake = fakeAdaptor();
		const result = await explore(fake, {
			timeLimit: SHORT_LIMIT_MS,
			scan: () => {
				callsAtScanStart = fake.calls.length;

				return new Promise((resolve) => {
					setTimeout(() => {
						callsDuringScan = fake.calls.slice(callsAtScanStart);
						resolve(SCAN_RESULT);
					}, SLOW_SCAN_MS);
				});
			},
		});

		expect(callsDuringScan).toEqual([]);
		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toEqual({ reason: "time-limit" });
		expect(count(fake.calls.slice(callsAtScanStart), "restoreFocusAndScrollScript")).toBe(1);
	});

	it("skips the scan once the limit is spent", async () => {
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				if (clicks > 1) {
					toggle(page);
				}
			},
			onState: (page, reads) => {
				if (reads === SLOW_OPEN_POLLS + 1) {
					toggle(page);
				}
			},
		});
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await explore(fake, { scan, timeLimit: SLOW_OPEN_POLLS * POLL_INTERVAL_MS });

		expect(scan).not.toHaveBeenCalled();
		expect(result.stopped).toEqual({ reason: "time-limit" });
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(1);
		expect(count(fake.calls, "verifyScript")).toBe(1);
		expect(fake.page.active).toBe("false");
	});

	it("stops before clicking when the limit is already spent", async () => {
		const fake = fakeAdaptor();
		const result = await explore(fake, { timeLimit: 0 });

		expect(result.stopped).toEqual({ reason: "time-limit" });
		expect(count(fake.calls, "activateScript")).toBe(0);
	});

	it("restores when the scan throws", async () => {
		const fake = fakeAdaptor();
		const result = await explore(fake, {
			scan: async () => {
				throw new Error("axe crashed");
			},
		});

		expect(result.stopped).toEqual({ reason: "scan-failed", message: "axe crashed" });
		expect(result.scan).toBeNull();
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(1);
		expect(fake.page.active).toBe("false");
	});

	it("reports a mismatch as not restored", async () => {
		const fake = fakeAdaptor({ verify: ["panel"] });
		const result = await explore(fake);

		expect(result.restoration).toEqual({ restored: false, mismatches: ["panel"] });
		expect(result.scan).toEqual(SCAN_RESULT);
	});

	it("reports restoration as failed when verifying it throws", async () => {
		const fake = fakeAdaptor({ verifyThrows: true });
		const result = await explore(fake);

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.restoration).toEqual({
			restored: false,
			mismatches: ["expanded", "panel", "others", "focus", "scroll", "url"],
		});
	});

	it("puts window.open back when releasing the block throws", async () => {
		const fake = fakeAdaptor({ releaseThrows: true });

		await expect(explore(fake)).rejects.toThrow("unroute failed");
	});

	it("waits for a paint after opening and after putting focus back, then puts the URL back again", async () => {
		const fake = fakeAdaptor();
		await explore(fake);
		const restoredAt = fake.calls.indexOf("restoreFocusAndScrollScript");

		expect(fake.calls.indexOf("nextPaintScript")).toBeGreaterThan(
			fake.calls.indexOf("activateScript"),
		);
		expect(fake.calls.slice(restoredAt, restoredAt + 4)).toEqual([
			"restoreFocusAndScrollScript",
			"nextPaintScript",
			"restoreUrlScript",
			"verifyScript",
		]);
	});

	it("refuses a second exploration on the same adaptor while one runs", async () => {
		const fake = fakeAdaptor();
		const scan = async () => SCAN_RESULT;
		const first = exploreDisclosure(fake.adaptor, { selector: SELECTOR, scan });

		await expect(exploreDisclosure(fake.adaptor, { selector: SELECTOR, scan })).rejects.toThrow(
			"already active on this adaptor",
		);
		expect(count(fake.calls, "blockRequests")).toBe(1);

		await vi.runAllTimersAsync();
		await first;
		const again = exploreDisclosure(fake.adaptor, { selector: SELECTOR, scan });
		await vi.runAllTimersAsync();

		expect((await again).stopped).toBeNull();
	});

	it("leaves another exploration's guard alone when the page is already held", async () => {
		const fake = fakeAdaptor({ guardThrows: true });

		await expect(explore(fake)).rejects.toThrow("already active on this page");
		expect(count(fake.calls, "locateScript")).toBe(0);
	});

	it("rethrows an invalid selector after letting go of the page", async () => {
		const fake = fakeAdaptor({ locateThrows: true });

		await expect(explore(fake)).rejects.toThrow("not a valid selector");
		expect(count(fake.calls, "activateScript")).toBe(0);
	});
});

const FIRST = "#first";
const SECOND = "#second";
const THIRD = "#third";
const NAMED = [FIRST, SECOND, THIRD].map((selector) => ({ selector }));

/** Run `exploreDisclosures` to completion under fake timers. */
async function exploreMany(
	fake: ReturnType<typeof fakeAdaptor>,
	controls: readonly ExploreControl[] = NAMED,
	options: { scan?: () => Promise<unknown>; timeLimit?: number } = {},
) {
	const pending = exploreDisclosures(fake.adaptor, {
		controls,
		scan: options.scan ?? (async () => SCAN_RESULT),
		timeLimit: options.timeLimit,
	});
	await vi.runAllTimersAsync();

	return pending;
}

function located(fake: ReturnType<typeof fakeAdaptor>, calls: string[] = fake.calls): number {
	return count(calls, "locateScript");
}

describe("exploreDisclosures", () => {
	it("blocks and guards once for the whole loop", async () => {
		const fake = fakeAdaptor();
		await exploreMany(fake);

		for (const name of ["blockRequests", "guardPopupsScript", "release", "releaseScript"]) {
			expect(count(fake.calls, name)).toBe(1);
		}

		expect(located(fake)).toBe(3);
	});

	it("explores each control in the order given and returns one entry each", async () => {
		const order: string[] = [];
		const fake = fakeAdaptor({ onLocate: (_page, selector) => order.push(selector) });
		const { controls, blocked } = await exploreMany(fake);

		expect(order).toEqual([FIRST, SECOND, THIRD]);
		expect(controls.map(({ control, coverage }) => [control.selector, coverage.outcome])).toEqual([
			[FIRST, "explored"],
			[SECOND, "explored"],
			[THIRD, "explored"],
		]);
		expect(controls[1]?.coverage).toEqual({
			selector: SECOND,
			groupSignature: TRIGGER.groupSignature,
			name: "Shipping",
			kind: "disclosure",
			outcome: "explored",
			stopped: null,
		});
		expect(blocked).toEqual(NOTHING_BLOCKED);
	});

	it("attributes a blocked request to the control whose window it fell in and carries on", async () => {
		const fake = fakeAdaptor();
		const scan = async () => {
			if (fake.page.selector === SECOND) {
				fake.page.block(POST);
			}

			return SCAN_RESULT;
		};
		const { controls } = await exploreMany(fake, NAMED, { scan });
		const [first, second, third] = controls;

		expect(second?.result.blocked.requests).toEqual([POST]);
		expect(second?.result.step?.requestsBlocked).toEqual({
			count: 1,
			first: { method: "POST", url: POST.url, navigation: false },
		});
		expect(second?.result.stopped).toBeNull();
		expect(second?.result.scan).toEqual(SCAN_RESULT);
		expect(second?.coverage.outcome).toBe("explored");
		expect(first?.result.blocked).toEqual(NOTHING_BLOCKED);
		expect(third?.result.blocked).toEqual(NOTHING_BLOCKED);
		expect(third?.coverage.outcome).toBe("explored");
	});

	it("blocks work a control does after closing", async () => {
		const fake = fakeAdaptor({
			onRestore: (page) => {
				if (page.selector === FIRST) {
					page.block(POST);
				}
			},
		});
		const { controls } = await exploreMany(fake, NAMED.slice(0, 2));

		expect(controls[0]?.result.blocked.requestCount).toBe(1);
		expect(controls[0]?.result.step?.requestsBlocked.count).toBe(1);
		expect(controls[1]?.result.blocked).toEqual(NOTHING_BLOCKED);
		expect(controls[1]?.result.step?.requestsBlocked).toEqual({ count: 0, first: null });
	});

	it("keeps requests outside every window apart", async () => {
		const fake = fakeAdaptor({
			onLocate: (page, selector) => {
				if (selector === SECOND) {
					page.block(POST);
				}
			},
			onRelease: (page) => page.block(POST),
		});
		const { controls, blocked } = await exploreMany(fake, NAMED.slice(0, 2));

		expect(blocked.requestCount).toBe(2);

		for (const { result } of controls) {
			expect(result.blocked.requestCount).toBe(0);
			expect(result.step?.requestsBlocked.count).toBe(0);
		}
	});

	it("puts requests after the window in exploreDisclosure's blocked but not in its step", async () => {
		const fake = fakeAdaptor({ onRelease: (page) => page.block(POST) });
		const result = await explore(fake);

		expect(result.blocked.requests).toEqual([POST]);
		expect(result.step?.requestsBlocked).toEqual({ count: 0, first: null });
	});

	it("stops after a popup that escaped", async () => {
		const fake = fakeAdaptor({
			onClick: (page, clicks) => {
				toggle(page);

				if (page.selector === SECOND && clicks === 3) {
					page.block(ESCAPED_POPUP);
				}
			},
		});
		const { controls } = await exploreMany(fake);
		const callsAfterSecond = fake.calls.slice(fake.calls.lastIndexOf("verifyScript") + 1);

		expect(controls[1]?.result.stopped).toEqual({ reason: "popup-escaped" });
		expect(controls[1]?.coverage.outcome).toBe("popup-escaped");
		expect(controls[1]?.result.restoration.restored).toBe(true);
		expect(controls[2]?.result.stopped).toEqual({ reason: "after-popup-escaped", by: SECOND });
		expect(controls[2]?.coverage.outcome).toBe("not-reached");
		expect(callsAfterSecond).toEqual(["stateScript", "release", "releaseScript"]);
	});

	it("stops after a control it cannot put back", async () => {
		const fake = fakeAdaptor({ verify: (page) => (page.selector === SECOND ? ["panel"] : []) });
		const { controls } = await exploreMany(fake);
		const callsAfterSecond = fake.calls.slice(fake.calls.lastIndexOf("verifyScript") + 1);

		expect(controls[1]?.coverage.outcome).toBe("not-restored");
		expect(controls[1]?.result.scan).toEqual(SCAN_RESULT);
		expect(controls[2]?.result.stopped).toEqual({ reason: "page-left-changed", by: SECOND });
		expect(controls[2]?.coverage.outcome).toBe("not-reached");
		expect(callsAfterSecond).toEqual(["stateScript", "release", "releaseScript"]);
	});

	it("marks controls past the deadline as not reached", async () => {
		const fake = fakeAdaptor();
		const scan = async () => {
			await new Promise((resolve) => setTimeout(resolve, SLOW_SCAN_MS));

			return SCAN_RESULT;
		};
		const { controls } = await exploreMany(fake, NAMED.slice(0, 2), {
			scan,
			timeLimit: SHORT_LIMIT_MS,
		});

		expect(controls[0]?.result.scan).toEqual(SCAN_RESULT);
		expect(controls[0]?.result.stopped).toEqual({ reason: "time-limit" });
		expect(controls[0]?.coverage.outcome).toBe("explored");
		expect(controls[1]?.result.stopped).toEqual({ reason: "time-limit" });
		expect(controls[1]?.coverage.outcome).toBe("not-reached");
		expect(located(fake)).toBe(1);
	});

	it("gives not-opened to a control located before the deadline whose click is due after it", async () => {
		const fake = fakeAdaptor({ onSnapshot: () => vi.advanceTimersByTime(SHORT_LIMIT_MS) });
		const { controls } = await exploreMany(fake, NAMED.slice(0, 1), { timeLimit: SHORT_LIMIT_MS });

		expect(controls[0]?.result.stopped).toEqual({ reason: "time-limit" });
		expect(controls[0]?.coverage.outcome).toBe("not-opened");
		expect(count(fake.calls, "activateScript")).toBe(0);
	});

	it.each([
		["signature", { groupSignature: groupSignature("other"), name: "Shipping" }],
		["name", { groupSignature: TRIGGER.groupSignature, name: "Billing" }],
	])("does not touch a control whose %s changed", async (_field, expect_) => {
		const fake = fakeAdaptor();
		const { controls } = await exploreMany(fake, [
			{ selector: FIRST, expect: expect_ },
			{ selector: SECOND },
		]);
		const clicksBeforeSecond = count(
			fake.calls.slice(0, fake.calls.lastIndexOf("locateScript")),
			"activateScript",
		);

		expect(controls[0]?.result.stopped).toEqual({ reason: "target-changed" });
		expect(controls[0]?.coverage).toMatchObject({
			outcome: "target-changed",
			groupSignature: expect_.groupSignature,
			name: expect_.name,
		});
		expect(clicksBeforeSecond).toBe(0);
		expect(controls[1]?.coverage.outcome).toBe("explored");
	});

	it("never reports a named control as changed", async () => {
		const fake = fakeAdaptor({
			located: (selector) => ({
				found: "one",
				trigger: { ...LOCATED, selector, groupKey: `any-${selector}` },
				ineligible: null,
			}),
		});
		const { controls } = await exploreMany(fake, NAMED.slice(0, 1));

		expect(controls[0]?.coverage.outcome).toBe("explored");
	});

	it("refuses every control without blockRequests", async () => {
		const fake = fakeAdaptor({ unblockable: true });
		const { controls } = await exploreMany(fake);

		expect(fake.calls).toEqual([]);
		expect(
			controls.map(({ result, coverage }) => [result.stopped?.reason, coverage.outcome]),
		).toEqual(Array(3).fill(["requests-unblockable", "not-opened"]));
	});

	it("waits the quiet period only after a click", async () => {
		const ineligible = fakeAdaptor({
			located: { found: "one", trigger: LOCATED, ineligible: "hidden" },
		});
		const startedAt = performance.now();
		await exploreMany(ineligible, NAMED.slice(0, 1));

		expect(performance.now() - startedAt).toBe(0);

		const clicked = fakeAdaptor();
		const clickedAt = performance.now();
		await exploreMany(clicked, NAMED.slice(0, 1));

		expect(performance.now() - clickedAt).toBeGreaterThanOrEqual(QUIET_AFTER_CLOSE_MS);
	});

	it("records the trigger's role and panel on the step", async () => {
		const withPanel = await exploreMany(fakeAdaptor(), NAMED.slice(0, 1));

		expect(withPanel.controls[0]?.result.step).toMatchObject({ role: "button", panelId: "ship" });

		const fake = fakeAdaptor();
		fake.page.surfaceId = null;
		const withoutPanel = await exploreMany(fake, NAMED.slice(0, 1));

		expect(withoutPanel.controls[0]?.result.step?.panelId).toBeNull();
	});
});

describe("defaultTimeLimit", () => {
	it("gives the default per control, capped", () => {
		expect(defaultTimeLimit(1)).toBe(DEFAULT_TIME_LIMIT_MS);
		expect(defaultTimeLimit(2)).toBe(2 * DEFAULT_TIME_LIMIT_MS);
		expect(defaultTimeLimit(5)).toBe(MAX_DEFAULT_TIME_LIMIT_MS);
		expect(defaultTimeLimit(6)).toBe(MAX_DEFAULT_TIME_LIMIT_MS);
	});
});

describe("controlFromCandidate", () => {
	it("carries the selector, signature and name", () => {
		expect(
			controlFromCandidate({
				kind: "disclosure",
				selector: "#q3",
				html: "<button>",
				name: "Question 3",
				groupKey: "k",
				groupSignature: groupSignature("k"),
				groupSize: 4,
				place: { landmark: "main", heading: "FAQ" },
			}),
		).toEqual({
			selector: "#q3",
			kind: "disclosure",
			expect: { groupSignature: groupSignature("k"), name: "Question 3" },
		});
	});
});

const TAB_SELECTOR = "#specs";
const TAB_KEY = "@tab|button||div|tablist|div||1";
const LOCATED_TAB = {
	selector: TAB_SELECTOR,
	html: '<button id="specs" role="tab" aria-selected="false">',
	name: "Specs",
	groupKey: TAB_KEY,
	role: "tab",
	kind: "tab" as const,
};

/** The page as a tab's markup would be read: a tab detected, else whatever kind was asked for. */
function tabPage(selector: string, kind: ControlKind | null): Located {
	if (kind === null || kind === "tab") {
		return { found: "one", trigger: { ...LOCATED_TAB, selector }, ineligible: null };
	}

	return {
		found: "one",
		trigger: { ...LOCATED_TAB, selector, groupKey: "button|tab||||div||", kind },
		ineligible: "not-collapsed",
	};
}

/** Run `exploreControl` on the tab to completion under fake timers. */
async function exploreTab<T>(
	fake: ReturnType<typeof fakeAdaptor>,
	options: Partial<ExploreDisclosureOptions<T>> = {},
): Promise<ExplorationResult<T>> {
	const pending = exploreControl(fake.adaptor, {
		selector: TAB_SELECTOR,
		scan: async () => SCAN_RESULT as T,
		...options,
	});
	await vi.runAllTimersAsync();

	return pending;
}

describe("kinds", () => {
	it("explores a tab: settles its panel before the scan and selects the restorer to put it back", async () => {
		const fake = fakeAdaptor({ located: tabPage });
		const result = await exploreTab(fake);
		const settledAt = fake.calls.indexOf("settleSurfaceScript");

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(fake.targets).toEqual(["trigger", "restorer"]);
		expect(settledAt).toBeGreaterThan(fake.calls.indexOf("nextPaintScript"));
		expect(fake.calls[settledAt + 1]).toBe("stateScript");
		expect(result.trigger).toEqual({
			selector: TAB_SELECTOR,
			html: LOCATED_TAB.html,
			name: "Specs",
			groupSignature: groupSignature(TAB_KEY, "tab"),
			kind: "tab",
		});
		expect(result.step).toMatchObject({
			action: "select",
			kind: "tab",
			text: "Select the Specs tab.",
			groupSignature: groupSignature(TAB_KEY, "tab"),
			role: "tab",
		});
	});

	it("settles a disclosure's panel before the scan, and waits for it to stop moving before closing it", async () => {
		const fake = fakeAdaptor();
		let callsAtScan: string[] = [];
		await explore(fake, {
			scan: async () => {
				callsAtScan = [...fake.calls];

				return SCAN_RESULT;
			},
		});
		const closedAt = fake.calls.lastIndexOf("activateScript");

		expect(count(callsAtScan, "settleSurfaceScript")).toBe(1);
		expect(fake.calls.lastIndexOf("prepareCloseScript")).toBeLessThan(closedAt);
		expect(fake.calls.lastIndexOf("prepareCloseScript")).toBeGreaterThan(callsAtScan.length - 1);
		expect(count(fake.calls, "settleSurfaceScript")).toBe(1);
		expect(fake.targets).toEqual(["trigger", "trigger"]);
	});

	it("does not scan a tab whose panel closes while it settles", async () => {
		const fake = fakeAdaptor({ located: tabPage, onSettle: toggle });
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await exploreTab(fake, { scan });

		expect(scan).not.toHaveBeenCalled();
		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(fake.targets).toEqual(["trigger"]);
	});

	it("does not select the restorer when the tab was put back already", async () => {
		const fake = fakeAdaptor({ located: tabPage });
		const result = await exploreTab(fake, {
			scan: async () => {
				toggle(fake.page);

				return SCAN_RESULT;
			},
		});

		expect(result.restoration.restored).toBe(true);
		expect(fake.targets).toEqual(["trigger"]);
	});

	it("names the selector in a tab's step when the tab has no name", async () => {
		const fake = fakeAdaptor({
			located: (selector) => ({
				found: "one",
				trigger: { ...LOCATED_TAB, selector, name: "" },
				ineligible: null,
			}),
		});
		const result = await exploreTab(fake);

		expect(result.step?.text).toBe(`Select ${TAB_SELECTOR}.`);
	});

	it("reports every tab check when verifying throws", async () => {
		const fake = fakeAdaptor({ located: tabPage, verifyThrows: true });
		const result = await exploreTab(fake);

		expect(result.restoration).toEqual({
			restored: false,
			mismatches: ["selected", "panel", "others", "focus", "scroll", "url"],
		});
	});

	it("explores a tab without a kind as a disclosure from exploreDisclosure, and detects it from exploreControl", async () => {
		const asDisclosure = fakeAdaptor({ located: tabPage });
		const disclosure = await explore(asDisclosure, { selector: TAB_SELECTOR });

		expect(asDisclosure.kinds).toEqual(["disclosure"]);
		expect(disclosure.stopped).toEqual({ reason: "not-eligible", detail: "not-collapsed" });
		expect(disclosure.trigger?.kind).toBe("disclosure");
		expect(asDisclosure.targets).toEqual([]);

		const detected = fakeAdaptor({ located: tabPage });
		const tab = await exploreTab(detected);

		expect(detected.kinds).toEqual([null]);
		expect(tab.stopped).toBeNull();
		expect(tab.trigger?.kind).toBe("tab");
	});

	it("explores a control as the kind it gives, whichever function is used", async () => {
		const fake = fakeAdaptor({ located: tabPage });
		const { controls } = await exploreMany(fake, [
			{ selector: TAB_SELECTOR, kind: "tab" },
			{ selector: SECOND, kind: "disclosure" },
		]);

		expect(fake.kinds).toEqual(["tab", "disclosure"]);
		expect(controls.map(({ coverage }) => coverage.kind)).toEqual(["tab", "disclosure"]);

		const single = fakeAdaptor({ located: tabPage });
		await explore(single, { selector: TAB_SELECTOR, kind: "tab" });

		expect(single.kinds).toEqual(["tab"]);
	});

	it("checks the expected signature against the located kind's", async () => {
		const tabSignature = groupSignature(TAB_KEY, "tab");
		const fake = fakeAdaptor({ located: tabPage });
		const pending = exploreControls(fake.adaptor, {
			controls: [
				{ selector: TAB_SELECTOR, expect: { groupSignature: tabSignature, name: "Specs" } },
				{
					selector: TAB_SELECTOR,
					expect: { groupSignature: groupSignature(TAB_KEY), name: "Specs" },
				},
			],
			scan: async () => SCAN_RESULT,
		});
		await vi.runAllTimersAsync();
		const { controls } = await pending;

		expect(controls.map(({ coverage }) => coverage.outcome)).toEqual([
			"explored",
			"target-changed",
		]);
	});

	it("gives coverage the located kind, else the control's, else the default", async () => {
		const notFound = () => fakeAdaptor({ located: { found: "none" } });
		const detecting = notFound();
		const pending = exploreControls(detecting.adaptor, {
			controls: [{ selector: FIRST }, { selector: SECOND, kind: "tab" }],
			scan: async () => SCAN_RESULT,
		});
		await vi.runAllTimersAsync();

		expect((await pending).controls.map(({ coverage }) => coverage.kind)).toEqual([null, "tab"]);

		const { controls } = await exploreMany(notFound(), [{ selector: FIRST }]);

		expect(controls[0]?.coverage.kind).toBe("disclosure");
	});

	it.each<[string, unknown]>([
		["a kind in another case", "Dialog"],
		["an unknown kind", "menu"],
	])("refuses %s before touching the page", async (_name, kind) => {
		const fake = fakeAdaptor();
		const control = { selector: FIRST, kind } as ExploreControl;

		await expect(
			exploreControls(fake.adaptor, { controls: [control], scan: async () => SCAN_RESULT }),
		).rejects.toThrow(RangeError);
		await expect(
			exploreControl(fake.adaptor, { ...control, scan: async () => SCAN_RESULT }),
		).rejects.toThrow(RangeError);
		expect(fake.calls).toEqual([]);
	});
});

describe("controlFromCandidate with a tab", () => {
	it("carries the candidate's kind", () => {
		expect(
			controlFromCandidate({
				kind: "tab",
				selector: TAB_SELECTOR,
				html: "<button>",
				name: "Specs",
				groupKey: TAB_KEY,
				groupSignature: groupSignature(TAB_KEY, "tab"),
				groupSize: 1,
				place: { landmark: null, heading: null },
			}).kind,
		).toBe("tab");
	});
});

const DIALOG_SELECTOR = "#help";
const DIALOG_KEY = "@dialog|#help-dialog";
const LOCATED_DIALOG = {
	selector: DIALOG_SELECTOR,
	html: '<button id="help" aria-haspopup="dialog" aria-controls="help-dialog">',
	name: "Help",
	groupKey: DIALOG_KEY,
	role: "button",
	kind: "dialog" as const,
};
const DIALOG_CHECKS: RestoreMismatch[] = [
	"expanded",
	"dialog",
	"background",
	"others",
	"focus",
	"scroll",
	"url",
];

/** The page as a dialog opener's markup would be read: a dialog detected, else the kind asked for. */
function dialogPage(selector: string, kind: ControlKind | null): Located {
	if (kind === null || kind === "dialog") {
		return { found: "one", trigger: { ...LOCATED_DIALOG, selector }, ineligible: null };
	}

	return {
		found: "one",
		trigger: { ...LOCATED_DIALOG, selector, groupKey: "button||dialog|||div||help-dialog", kind },
		ineligible: "not-collapsed",
	};
}

/** Show the dialog, leaving the trigger's aria-expanded as it is, as most openers do. */
function showDialog(page: FakePage): void {
	page.surfaceRendered = true;
}

function hideDialog(page: FakePage): void {
	page.surfaceRendered = false;
}

/** A dialog opener with no aria-expanded whose click shows the dialog and whose Escape hides it. */
function dialogFake(options: FakeOptions = {}) {
	const fake = fakeAdaptor({
		located: dialogPage,
		onClick: showDialog,
		onKey: hideDialog,
		...options,
	});
	fake.page.active = null;
	fake.page.surfaceId = "help-dialog";

	return fake;
}

/** Run `exploreControl` on the dialog opener to completion under fake timers. */
async function exploreDialog<T>(
	fake: ReturnType<typeof fakeAdaptor>,
	options: Partial<ExploreDisclosureOptions<T>> = {},
): Promise<ExplorationResult<T>> {
	const pending = exploreControl(fake.adaptor, {
		selector: DIALOG_SELECTOR,
		scan: async () => SCAN_RESULT as T,
		...options,
	});
	await vi.runAllTimersAsync();

	return pending;
}

/** How many state reads come between the `from`th and `to`th of `calls` named. */
function readsBetween(calls: readonly string[], from: number, to: number): number {
	return count(calls.slice(from + 1, to), "stateScript");
}

describe("dialogs", () => {
	it("explores a dialog: settles it before the scan, then presses Escape once to close it", async () => {
		const fake = dialogFake();
		const result = await exploreDialog(fake);
		const settledAt = fake.calls.indexOf("settleSurfaceScript");

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.stopped).toBeNull();
		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(fake.keys).toEqual(["Escape"]);
		expect(fake.dismissed).toEqual([]);
		expect(fake.targets).toEqual(["trigger"]);
		expect(settledAt).toBeGreaterThan(fake.calls.indexOf("nextPaintScript"));
		expect(fake.calls[settledAt + 1]).toBe("stateScript");
		expect(fake.calls.indexOf("pressKey")).toBeLessThan(
			fake.calls.indexOf("restoreFocusAndScrollScript"),
		);
		expect(result.trigger).toEqual({
			selector: DIALOG_SELECTOR,
			html: LOCATED_DIALOG.html,
			name: "Help",
			groupSignature: groupSignature(DIALOG_KEY, "dialog"),
			kind: "dialog",
		});
		expect(result.step).toMatchObject({
			action: "open",
			kind: "dialog",
			text: "Open Help.",
			groupSignature: groupSignature(DIALOG_KEY, "dialog"),
			role: "button",
			panelId: "help-dialog",
		});
	});

	it("tries Escape, then each in-page step in order, stopping at the first that closes it", async () => {
		const fake = dialogFake({
			onKey: () => {},
			onDismiss: (page, step) => {
				if (step === "expanded-trigger") {
					hideDialog(page);

					return true;
				}

				return false;
			},
		});
		const result = await exploreDialog(fake);

		expect(result.restoration.restored).toBe(true);
		expect(fake.keys).toEqual(["Escape"]);
		expect(fake.dismissed).toEqual([
			["native-close", DEFAULT_DISMISS_NAME_PATTERN],
			["expanded-trigger", DEFAULT_DISMISS_NAME_PATTERN],
		]);
		expect(fake.calls.indexOf("pressKey")).toBeLessThan(fake.calls.indexOf("dismissScript"));
	});

	it("tries every step on a dialog that will not close, polling only after a step that did something", async () => {
		const fake = dialogFake({
			onKey: () => {},
			onDismiss: (_page, step) => step === "native-close",
			verify: ["dialog"],
		});
		const result = await exploreDialog(fake);
		const steps = fake.calls.flatMap((call, index) =>
			call === "pressKey" || call === "dismissScript" ? [index] : [],
		);
		const [escapeKey, nativeClose, expandedTrigger, dismissControl] = steps as [
			number,
			number,
			number,
			number,
		];
		const restoredAt = fake.calls.indexOf("restoreFocusAndScrollScript");
		// A step that did something is polled for the whole open timeout, then the next is read for.
		const polled = 1_000 / POLL_INTERVAL_MS;

		expect(result.scan).toEqual(SCAN_RESULT);
		expect(result.restoration).toEqual({ restored: false, mismatches: ["dialog"] });
		expect(fake.dismissed.map(([step]) => step)).toEqual([
			"native-close",
			"expanded-trigger",
			"dismiss-control",
		]);
		expect(steps).toHaveLength(4);
		expect(readsBetween(fake.calls, escapeKey, nativeClose)).toBeGreaterThanOrEqual(polled);
		expect(readsBetween(fake.calls, nativeClose, expandedTrigger)).toBeGreaterThanOrEqual(polled);
		expect(readsBetween(fake.calls, expandedTrigger, dismissControl)).toBe(1);
		expect(readsBetween(fake.calls, dismissControl, restoredAt)).toBe(0);
	});

	it("presses nothing and tries no step for a dialog that closed during the scan", async () => {
		const fake = dialogFake();
		const result = await exploreDialog(fake, {
			scan: async () => {
				hideDialog(fake.page);

				return SCAN_RESULT;
			},
		});

		expect(result.restoration.restored).toBe(true);
		expect(fake.keys).toEqual([]);
		expect(fake.dismissed).toEqual([]);
	});

	it("never presses a key or tries a dialog step for a disclosure or a tab", async () => {
		const disclosure = fakeAdaptor();
		await explore(disclosure);
		const tab = fakeAdaptor({ located: tabPage });
		await exploreTab(tab);

		for (const fake of [disclosure, tab]) {
			expect(fake.adaptor.pressKey).not.toHaveBeenCalled();
			expect(fake.dismissed).toEqual([]);
		}
	});

	it("does not scan a dialog that closes while it settles, and presses nothing", async () => {
		const fake = dialogFake({ onSettle: hideDialog });
		const scan = vi.fn(async () => SCAN_RESULT);
		const result = await exploreDialog(fake, { scan });

		expect(scan).not.toHaveBeenCalled();
		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(fake.keys).toEqual([]);
	});

	it("takes a dialog as open only once it is rendered, whatever its trigger says", async () => {
		const fake = dialogFake({
			onClick: (page) => {
				page.active = "true";
			},
		});
		const result = await exploreDialog(fake);

		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(fake.keys).toEqual([]);
	});

	it("reports every dialog check when verifying throws", async () => {
		const fake = dialogFake({ verifyThrows: true });
		const result = await exploreDialog(fake);

		expect(result.restoration).toEqual({ restored: false, mismatches: DIALOG_CHECKS });
	});

	it("explores an opener as a dialog when asked, and detects it from exploreControl only", async () => {
		const asked = dialogFake();
		const result = await explore(asked, { selector: DIALOG_SELECTOR, kind: "dialog" });

		expect(asked.kinds).toEqual(["dialog"]);
		expect(result.trigger?.kind).toBe("dialog");
		expect(result.restoration.restored).toBe(true);

		const asDisclosure = dialogFake();
		const disclosure = await explore(asDisclosure, { selector: DIALOG_SELECTOR });

		expect(asDisclosure.kinds).toEqual(["disclosure"]);
		expect(disclosure.stopped).toEqual({ reason: "not-eligible", detail: "not-collapsed" });
		expect(asDisclosure.targets).toEqual([]);

		const detected = dialogFake();
		const dialog = await exploreDialog(detected);

		expect(detected.kinds).toEqual([null]);
		expect(dialog.trigger?.kind).toBe("dialog");
	});
});

describe("DEFAULT_DISMISS_NAME_PATTERN", () => {
	const dismissName = new RegExp(DEFAULT_DISMISS_NAME_PATTERN, "i");

	it.each([
		"Close",
		"close",
		"Dismiss",
		"Cancel",
		"Close dialog",
		"Close this modal",
		"Dismiss this popup",
		"Cancel window",
		"×",
		"✕",
		"✖",
	])("takes %j", (name) => {
		expect(dismissName.test(name)).toBe(true);
	});

	it.each([
		"Close account",
		"Closed",
		"Cancel subscription",
		"Cancel order",
		"Delete",
		"Close and delete",
		"x",
		"",
	])("leaves %j", (name) => {
		expect(dismissName.test(name)).toBe(false);
	});
});

/** How long the page takes to lift what it changed around a control once that is closed. */
const LATE_PUT_BACK_MS = 250;

/** Mark the page not put back, and put it back `LATE_PUT_BACK_MS` later. */
function putBackLate(page: FakePage): void {
	page.locked = true;
	setTimeout(() => {
		page.locked = false;
	}, LATE_PUT_BACK_MS);
}

describe("putting the page back after a control closes", () => {
	it("waits until the page behind a dialog is unlocked before putting focus back", async () => {
		let lockedAtRestore: boolean | undefined;
		const fake = dialogFake({
			onKey: (page) => {
				hideDialog(page);
				putBackLate(page);
			},
			onRestore: (page) => {
				lockedAtRestore = page.locked;
			},
		});
		const result = await exploreDialog(fake);
		const restoredAt = fake.calls.indexOf("restoreFocusAndScrollScript");

		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(lockedAtRestore).toBe(false);
		expect(fake.calls.lastIndexOf("putBackScript")).toBeLessThan(restoredAt);
		expect(count(fake.calls, "putBackScript")).toBeGreaterThan(1);
	});

	it("gives up waiting for a page that never unlocks after the open timeout, and verifies", async () => {
		const fake = dialogFake({
			onKey: (page) => {
				hideDialog(page);
				page.locked = true;
			},
			verify: (page) => (page.locked ? ["background"] : []),
		});
		const result = await exploreDialog(fake);

		expect(result.restoration).toEqual({ restored: false, mismatches: ["background"] });
		expect(count(fake.calls, "putBackScript")).toBeGreaterThanOrEqual(1_000 / POLL_INTERVAL_MS);
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(1);
	});

	it("does not wait for the page behind a dialog that was left open", async () => {
		const fake = dialogFake({ onKey: () => {}, verify: ["dialog"] });
		await exploreDialog(fake);

		expect(count(fake.calls, "putBackScript")).toBe(0);
	});

	it("waits for the first tab's panel to be rendered again before putting focus back", async () => {
		let lockedAtRestore: boolean | undefined;
		const fake = fakeAdaptor({
			located: tabPage,
			onClick: (page, clicks) => {
				toggle(page);

				if (clicks === 2) {
					putBackLate(page);
				}
			},
			onRestore: (page) => {
				lockedAtRestore = page.locked;
			},
		});
		const result = await exploreTab(fake);

		expect(result.restoration.restored).toBe(true);
		expect(lockedAtRestore).toBe(false);
	});

	it("never waits after a disclosure, as before", async () => {
		const fake = fakeAdaptor();
		await explore(fake);

		expect(count(fake.calls, "putBackScript")).toBe(0);
	});
});

describe("a dialog trigger that says it is expanded though no dialog shows", () => {
	it("clicks the trigger again, pressing no key and trying no step that needs a dialog", async () => {
		const fake = dialogFake({
			onClick: (page) => {
				page.active = "true";
			},
			onDismiss: (page, step) => {
				if (step !== "expanded-trigger") {
					return false;
				}

				page.active = "false";

				return true;
			},
		});
		const result = await exploreDialog(fake);

		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(result.restoration.restored).toBe(true);
		expect(fake.keys).toEqual([]);
		expect(fake.dismissed.map(([step]) => step)).toEqual(["native-close", "expanded-trigger"]);
	});
});

describe("a tab's state compared loosely", () => {
	it("takes a tab as put back once its missing aria-selected and panel read false and hidden", async () => {
		const fake = fakeAdaptor({
			located: tabPage,
			onClick: (page, clicks) => {
				page.active = clicks === 1 ? "true" : "false";
				page.surfaceRendered = clicks === 1;
			},
		});
		fake.page.active = null;
		fake.page.surfaceRendered = null;
		const result = await exploreTab(fake);
		const restorerAt = fake.calls.lastIndexOf("activateScript");
		const restoredAt = fake.calls.indexOf("restoreFocusAndScrollScript");

		expect(result.restoration.restored).toBe(true);
		expect(fake.targets).toEqual(["trigger", "restorer"]);
		expect(readsBetween(fake.calls, restorerAt, restoredAt)).toBeLessThan(5);
	});
});

describe("what the scan is told", () => {
	it.each<[string, () => ReturnType<typeof fakeAdaptor>, string, object]>([
		[
			"a disclosure",
			() => fakeAdaptor(),
			SELECTOR,
			{ kind: "disclosure", panelId: "ship", surfaceSelector: "#ship" },
		],
		[
			"a tab",
			() => fakeAdaptor({ located: tabPage }),
			TAB_SELECTOR,
			{ kind: "tab", panelId: "ship", surfaceSelector: "#ship" },
		],
		[
			"a dialog",
			() => dialogFake(),
			DIALOG_SELECTOR,
			{ kind: "dialog", panelId: "help-dialog", surfaceSelector: "#help-dialog" },
		],
	])("tells the scan of %s what is open", async (_name, make, selector, open) => {
		const fake = make();
		const scan = vi.fn(async () => SCAN_RESULT);
		const pending = exploreControl(fake.adaptor, { selector, scan });
		await vi.runAllTimersAsync();
		await pending;

		expect(scan).toHaveBeenCalledExactlyOnceWith({ selector, ...open });
	});

	it("gives a null surface selector when there is no surface, or reading one throws", async () => {
		const scan = vi.fn(async (_open: OpenControl) => SCAN_RESULT);
		const none = fakeAdaptor();
		none.page.surfaceId = null;
		await explore(none, { scan });
		await explore(fakeAdaptor({ surfaceSelectorThrows: true }), { scan });

		expect(scan.mock.calls.map(([open]) => open)).toEqual([
			{ kind: "disclosure", selector: SELECTOR, panelId: null, surfaceSelector: null },
			{ kind: "disclosure", selector: SELECTOR, panelId: "ship", surfaceSelector: null },
		]);
	});
});

/** The calls from the first time focus is put back to the check, in order. */
function callsFromRestore(calls: readonly string[]): string[] {
	return calls.slice(
		calls.indexOf("restoreFocusAndScrollScript"),
		calls.indexOf("verifyScript") + 1,
	);
}

describe("focus a page moves after it was put back", () => {
	/** Focus has moved once since it was put back, and stays put the second time. */
	function movedOnce(): (page: FakePage) => boolean {
		let checks = 0;

		return () => {
			checks += 1;

			return checks === 1;
		};
	}

	it.each<[string, () => ReturnType<typeof fakeAdaptor>, typeof exploreDialog]>([
		["a dialog", () => dialogFake({ focusMoved: movedOnce() }), exploreDialog],
		["a tab", () => fakeAdaptor({ located: tabPage, focusMoved: movedOnce() }), exploreTab],
	])(
		"is put back once more after %s, and given the quiet period again",
		async (_name, make, run) => {
			const fake = make();
			const result = await run(fake);

			expect(result.restoration).toEqual({ restored: true, mismatches: [] });
			expect(callsFromRestore(fake.calls)).toEqual([
				"restoreFocusAndScrollScript",
				"nextPaintScript",
				"focusMovedScript",
				"restoreFocusAndScrollScript",
				"nextPaintScript",
				"restoreUrlScript",
				"verifyScript",
			]);
		},
	);

	it("is put back only once more for a page that keeps moving it, which is reported", async () => {
		const fake = dialogFake({ focusMoved: () => true, verify: ["focus"] });
		const result = await exploreDialog(fake);

		expect(result.restoration).toEqual({ restored: false, mismatches: ["focus"] });
		expect(count(fake.calls, "focusMovedScript")).toBe(1);
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(2);
	});

	it("is not put back again where it has not moved", async () => {
		const fake = dialogFake();
		await exploreDialog(fake);

		expect(count(fake.calls, "focusMovedScript")).toBe(1);
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(1);
	});

	it("is never looked at again after a disclosure, as before", async () => {
		const fake = fakeAdaptor({ focusMoved: () => true });
		await explore(fake);

		expect(count(fake.calls, "focusMovedScript")).toBe(0);
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(1);
	});
});

describe("Escape while a modal dialog was shown before the click", () => {
	it("is not pressed when it would go to that modal dialog, and the other steps are tried", async () => {
		const fake = dialogFake({
			escapeSafe: false,
			onDismiss: (page, step) => {
				if (step === "dismiss-control") {
					hideDialog(page);

					return true;
				}

				return false;
			},
		});
		const result = await exploreDialog(fake);

		expect(result.restoration.restored).toBe(true);
		expect(fake.keys).toEqual([]);
		expect(fake.dismissed.map(([step]) => step)).toEqual([
			"native-close",
			"expanded-trigger",
			"dismiss-control",
		]);
	});

	it("is pressed when it goes to the dialog", async () => {
		const fake = dialogFake({ escapeSafe: true });
		await exploreDialog(fake);

		expect(fake.keys).toEqual(["Escape"]);
		expect(fake.calls.indexOf("escapeSafeScript")).toBeLessThan(fake.calls.indexOf("pressKey"));
	});
});

describe("waiting for what moves", () => {
	it.each<[string, () => ReturnType<typeof fakeAdaptor>, typeof exploreDialog]>([
		["a disclosure", () => fakeAdaptor(), explore],
		["a tab", () => fakeAdaptor({ located: tabPage }), exploreTab],
		["a dialog", () => dialogFake(), exploreDialog],
	])("waits for %s to stop moving before its first close step", async (_name, make, run) => {
		const fake = make();
		await run(fake);
		const prepared = fake.calls.indexOf("prepareCloseScript");
		const firstStep = Math.min(
			...["activateScript", "pressKey", "dismissScript"].map((call) => {
				const at = fake.calls.indexOf(call, prepared);

				return at === -1 ? Number.POSITIVE_INFINITY : at;
			}),
		);

		expect(count(fake.calls, "prepareCloseScript")).toBe(1);
		expect(prepared).toBeGreaterThan(fake.calls.indexOf("activateScript"));
		expect(prepared).toBeLessThan(firstStep);
	});

	it("settles the first tab's panel once the tab is put back, before focus is put back", async () => {
		const fake = fakeAdaptor({ located: tabPage });
		await exploreTab(fake);

		expect(fake.settled).toEqual(["trigger", "restorer"]);
		expect(fake.calls.lastIndexOf("settleSurfaceScript")).toBeLessThan(
			fake.calls.indexOf("restoreFocusAndScrollScript"),
		);
		expect(fake.calls.lastIndexOf("settleSurfaceScript")).toBeGreaterThan(
			fake.calls.lastIndexOf("activateScript"),
		);
	});

	it.each<[string, () => ReturnType<typeof fakeAdaptor>, typeof exploreDialog]>([
		["a disclosure", () => fakeAdaptor(), explore],
		["a dialog", () => dialogFake(), exploreDialog],
	])("settles nothing more once %s is put back", async (_name, make, run) => {
		const fake = make();
		await run(fake);

		expect(fake.settled).toEqual(["trigger"]);
	});

	it("does not settle a tab's restorer when the tab could not be put back", async () => {
		const fake = fakeAdaptor({
			located: tabPage,
			// The tab stays selected whatever is clicked.
			onClick: (page) => {
				page.active = "true";
				page.surfaceRendered = true;
			},
		});
		await exploreTab(fake);

		expect(fake.targets).toEqual(["trigger", "restorer"]);
		expect(fake.settled).toEqual(["trigger"]);
	});
});

describe("a dialog explored that opens a popover", () => {
	it("tries close() and hidePopover() though no dialog shows, pressing no key, and stops did-not-open", async () => {
		const fake = dialogFake({
			onClick: (page) => {
				page.popover = true;
			},
			onDismiss: (page, step) => {
				if (step !== "native-close") {
					return false;
				}

				page.popover = false;

				return true;
			},
		});
		const result = await exploreDialog(fake);

		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(result.restoration.restored).toBe(true);
		expect(fake.keys).toEqual([]);
		expect(fake.dismissed.map(([step]) => step)).toEqual(["native-close"]);
	});

	it("tries no step when no popover opened and no dialog showed", async () => {
		const fake = dialogFake({ onClick: () => {} });
		const result = await exploreDialog(fake);

		expect(result.stopped).toEqual({ reason: "did-not-open" });
		expect(fake.dismissed).toEqual([]);
	});
});

describe("other controls the exploration collapsed", () => {
	/** How long the page takes to expand one again once it is clicked. */
	const LATE_REOPEN_MS = 300;

	/** Toggle the control with `open`, and with `collapses` collapse another on the first click. */
	function collapsingOther(open: (page: FakePage) => void, collapses = true) {
		return (page: FakePage, clicks: number) => {
			open(page);

			if (collapses && clicks === 1) {
				page.othersCollapsed = true;
			}
		};
	}

	const KINDS: [string, (collapses?: boolean) => ReturnType<typeof fakeAdaptor>, typeof explore][] =
		[
			[
				"a disclosure",
				(collapses) => fakeAdaptor({ onClick: collapsingOther(toggle, collapses) }),
				explore,
			],
			[
				"a tab",
				(collapses) =>
					fakeAdaptor({ located: tabPage, onClick: collapsingOther(toggle, collapses) }),
				exploreTab,
			],
			[
				"a dialog",
				(collapses) => dialogFake({ onClick: collapsingOther(showDialog, collapses) }),
				exploreDialog,
			],
		];

	/** Where the last of a kind's own close steps and waits is in `calls`. */
	function lastOwnStep(calls: readonly string[]): number {
		return Math.max(
			...[
				"activateScript",
				"pressKey",
				"dismissScript",
				"putBackScript",
				"settleSurfaceScript",
			].map((name) => calls.lastIndexOf(name)),
		);
	}

	it.each(KINDS)(
		"expands them again once %s is put back, after its own steps and before focus",
		async (_name, make, run) => {
			const fake = make();
			const result = await run(fake);
			const reopenedAt = fake.calls.indexOf("reopenOthersScript");

			expect(result.restoration).toEqual({ restored: true, mismatches: [] });
			expect(fake.reopens).toEqual([[SETTLE_SURFACE_MS, DEFAULT_RISKY_NAME_PATTERN]]);
			expect(reopenedAt).toBeGreaterThan(lastOwnStep(fake.calls));
			expect(
				fake.calls.slice(reopenedAt, fake.calls.indexOf("restoreFocusAndScrollScript")),
			).toEqual(["reopenOthersScript", "reopenedScript", "settleReopenedScript"]);
		},
	);

	it.each(KINDS)(
		"costs one page call and no wait after %s when none was collapsed",
		async (_name, make, run) => {
			const fake = make(false);
			const result = await run(fake);
			const reopenedAt = fake.calls.indexOf("reopenOthersScript");

			expect(result.restoration).toEqual({ restored: true, mismatches: [] });
			expect(count(fake.calls, "reopenOthersScript")).toBe(1);
			expect(fake.calls[reopenedAt + 1]).toBe("restoreFocusAndScrollScript");
			expect(count(fake.calls, "reopenedScript")).toBe(0);
			expect(count(fake.calls, "settleReopenedScript")).toBe(0);
		},
	);

	it("polls after a click until each one clicked is expanded, as a page can expand one late", async () => {
		const fake = fakeAdaptor({
			onClick: collapsingOther(toggle),
			onReopen: (page) => {
				setTimeout(() => {
					page.othersCollapsed = false;
				}, LATE_REOPEN_MS);

				return 1;
			},
		});
		const result = await explore(fake);

		expect(result.restoration).toEqual({ restored: true, mismatches: [] });
		expect(count(fake.calls, "reopenedScript")).toBeGreaterThanOrEqual(
			LATE_REOPEN_MS / POLL_INTERVAL_MS,
		);
		expect(count(fake.calls, "reopenedScript")).toBeLessThan(1_000 / POLL_INTERVAL_MS);
		expect(fake.calls.lastIndexOf("reopenedScript")).toBeLessThan(
			fake.calls.indexOf("settleReopenedScript"),
		);
	});

	it("polls for one second at most, then reports others", async () => {
		const fake = fakeAdaptor({ onClick: collapsingOther(toggle), onReopen: () => 1 });
		const result = await explore(fake);

		expect(result.restoration).toEqual({ restored: false, mismatches: ["others"] });
		expect(count(fake.calls, "reopenedScript")).toBeGreaterThanOrEqual(1_000 / POLL_INTERVAL_MS);
		expect(count(fake.calls, "restoreFocusAndScrollScript")).toBe(1);
	});

	it("reports others when none could be clicked, and stops the loop", async () => {
		const fake = fakeAdaptor({ onClick: collapsingOther(toggle), onReopen: () => 0 });
		const { controls } = await exploreMany(fake);

		expect(controls[0]?.result.restoration).toEqual({ restored: false, mismatches: ["others"] });
		expect(controls[0]?.coverage.outcome).toBe("not-restored");
		expect(controls[1]?.result.stopped).toEqual({ reason: "page-left-changed", by: FIRST });
		expect(count(fake.calls, "reopenedScript")).toBe(0);
	});

	it.each<[string, () => ReturnType<typeof fakeAdaptor>, typeof explore]>([
		[
			"a disclosure",
			() =>
				fakeAdaptor({
					onClick: collapsingOther((page) => {
						page.active = "true";
						page.surfaceRendered = true;
					}),
				}),
			explore,
		],
		[
			"a dialog",
			() => dialogFake({ onClick: collapsingOther(showDialog), onKey: () => {} }),
			exploreDialog,
		],
	])("expands none again while %s is left open", async (_name, make, run) => {
		const fake = make();
		const result = await run(fake);

		expect(result.restoration.restored).toBe(false);
		expect(count(fake.calls, "reopenOthersScript")).toBe(0);
	});

	it("counts a request a click that expands one again sends in the window of the control that collapsed it", async () => {
		const fake = fakeAdaptor({
			onClick: collapsingOther(toggle),
			onReopen: (page) => {
				if (!page.othersCollapsed) {
					return 0;
				}

				page.block(POST);
				page.othersCollapsed = false;

				return 1;
			},
		});
		const { controls, blocked } = await exploreMany(fake);

		expect(controls.map(({ coverage }) => coverage.outcome)).toEqual([
			"explored",
			"explored",
			"explored",
		]);
		expect(controls[0]?.result.blocked).toEqual({ requests: [POST], requestCount: 1, popups: 0 });
		expect(controls[0]?.result.step?.requestsBlocked).toEqual({
			count: 1,
			first: { method: POST.method, url: POST.url, navigation: false },
		});
		expect(controls[1]?.result.blocked).toEqual(NOTHING_BLOCKED);
		expect(blocked).toEqual(NOTHING_BLOCKED);
	});
});
