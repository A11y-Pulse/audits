import {
	type BrowserAdaptor,
	type InterceptedRequest,
	type PageFunction,
	RequestBlockingUnavailableError,
} from "@a11y-pulse/browser-adaptor";
import { asEvaluate } from "@a11y-pulse/integration-harness/fake-evaluate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	controlFromCandidate,
	DEFAULT_TIME_LIMIT_MS,
	defaultTimeLimit,
	exploreDisclosure,
	exploreDisclosures,
	MAX_BLOCKED_REQUESTS,
	MAX_DEFAULT_TIME_LIMIT_MS,
	POLL_INTERVAL_MS,
	QUIET_AFTER_CLOSE_MS,
} from "./explore.js";
import { groupSignature } from "./signature.js";
import type {
	ExplorationResult,
	ExploreControl,
	ExploreDisclosureOptions,
	Located,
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
};
const TRIGGER = {
	selector: SELECTOR,
	html: LOCATED.html,
	name: "Shipping",
	groupSignature: groupSignature(GROUP_KEY),
};
const STEP = {
	action: "open",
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
// The read that sees it open, and the one after the paint.
const READS_AFTER_OPENING = 2;

type FakePage = PageState & {
	block: (request: InterceptedRequest) => void;
	/** The selector last located. */
	selector: string;
};

type FakeOptions = {
	/** What locating a selector finds. Defaults to the Shipping trigger at that selector. */
	located?: Located | ((selector: string) => Located);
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
	/** Runs just after the snapshot is taken. */
	onSnapshot?: (page: FakePage) => void;
	/** Runs on each wait for a paint, with how many there have been. */
	onPaint?: (page: FakePage, paints: number) => void;
	verify?: RestoreMismatch[] | ((page: FakePage) => RestoreMismatch[]);
	unblockable?: boolean;
	releaseThrows?: boolean;
	verifyThrows?: boolean;
	/** What `blockRequests` rejects with instead of blocking. */
	declines?: Error;
	locateThrows?: boolean;
	/** Another exploration already holds the page. */
	guardThrows?: boolean;
};

function toggle(page: FakePage): void {
	page.active = page.active === "true" ? "false" : "true";
	page.surfaceRendered = page.active === "true";
}

/** Simulate page scripts by name and record the call order. */
function fakeAdaptor(options: FakeOptions = {}) {
	const calls: string[] = [];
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
		locateScript: (selector) => {
			if (options.locateThrows) {
				throw new Error("not a valid selector");
			}

			page.selector = selector as string;
			options.onLocate?.(page, page.selector);

			if (typeof options.located === "function") {
				return options.located(page.selector);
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
		activateScript: () => {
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
			};
		},
		restoreFocusAndScrollScript: () => options.onRestore?.(page),
		nextPaintScript: () => {
			paints += 1;
			options.onPaint?.(page, paints);
		},
		verifyScript: () => {
			if (options.verifyThrows) {
				throw new Error("page crashed");
			}

			return typeof options.verify === "function" ? options.verify(page) : (options.verify ?? []);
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
		pressKey: vi.fn(async () => undefined),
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
			mismatches: ["expanded", "panel", "focus", "scroll"],
		});
	});

	it("puts window.open back when releasing the block throws", async () => {
		const fake = fakeAdaptor({ releaseThrows: true });

		await expect(explore(fake)).rejects.toThrow("unroute failed");
	});

	it("waits for a paint after opening and after putting focus back", async () => {
		const fake = fakeAdaptor();
		await explore(fake);
		const restoredAt = fake.calls.indexOf("restoreFocusAndScrollScript");

		expect(fake.calls.indexOf("nextPaintScript")).toBeGreaterThan(
			fake.calls.indexOf("activateScript"),
		);
		expect(fake.calls.slice(restoredAt, restoredAt + 3)).toEqual([
			"restoreFocusAndScrollScript",
			"nextPaintScript",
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
			expect: { groupSignature: groupSignature("k"), name: "Question 3" },
		});
	});
});
