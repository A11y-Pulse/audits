import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import type { DisclosureOperabilityResult } from "@a11y-pulse/disclosure-operability-audit";
import type { FilenameAltTextResult } from "@a11y-pulse/filename-alt-text-audit";
import type { OrphanedTabRolesResult } from "@a11y-pulse/orphaned-tab-roles-audit";
import {
	type ControlCandidate,
	type ControlKind,
	controlFromCandidate,
	type Discovery,
	type ExplorationResult,
	selectControls,
} from "@a11y-pulse/state-explorer";
import type { SuspiciousNameResult } from "@a11y-pulse/suspicious-accessible-name-audit";
import type { AxeResults, NodeResult, Result } from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIT_FAILED_TAG, AXE_CORE_AUDIT_ID } from "./audit-failure.js";
import {
	AUDIT_IDS,
	type AuditAdaptors,
	type AuditRunnerResult,
	runAllAudits,
} from "./run-audits.js";
import { DISCLOSURE_OPERABILITY_AUDIT_ID } from "./to-axe/disclosure-operability.js";
import { FILENAME_ALT_TEXT_AUDIT_ID } from "./to-axe/filename-alt-text.js";
import { ORPHANED_TAB_ROLES_AUDIT_ID } from "./to-axe/orphaned-tab-roles.js";
import { STATE_EXPLORER_AUDIT_ID } from "./to-axe/state-explorer.js";
import { SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID } from "./to-axe/suspicious-accessible-name.js";

const explore = vi.hoisted(() => vi.fn());
const discover = vi.hoisted(() => vi.fn());
const disclosureOperability = vi.hoisted(() => vi.fn());
const filenameAltText = vi.hoisted(() => vi.fn());
const orphanedTabRoles = vi.hoisted(() => vi.fn());
const suspiciousName = vi.hoisted(() => vi.fn());

// `explore` stands in for one control's exploration; the loop around it hands back one entry.
vi.mock("@a11y-pulse/state-explorer", async (original) => ({
	...(await original<typeof import("@a11y-pulse/state-explorer")>()),
	discoverControls: discover,
	exploreControls: async (
		browser: unknown,
		options: { controls: { selector: string }[] } & Record<string, unknown>,
	) => {
		const [control] = options.controls;
		const result = await explore(browser, options);

		return {
			controls: [
				{
					control,
					result,
					coverage: {
						selector: control!.selector,
						groupSignature: null,
						name: null,
						kind: result.trigger?.kind ?? null,
						outcome: result.scan ? "explored" : "not-opened",
						stopped: result.stopped,
					},
				},
			],
			blocked: { requests: [], requestCount: 0, popups: 0 },
		};
	},
}));

vi.mock("@a11y-pulse/disclosure-operability-audit", async (original) => ({
	...(await original<typeof import("@a11y-pulse/disclosure-operability-audit")>()),
	runDisclosureOperabilityAudit: disclosureOperability,
}));

vi.mock("@a11y-pulse/filename-alt-text-audit", async (original) => ({
	...(await original<typeof import("@a11y-pulse/filename-alt-text-audit")>()),
	runFilenameAltTextAudit: filenameAltText,
}));

vi.mock("@a11y-pulse/orphaned-tab-roles-audit", async (original) => ({
	...(await original<typeof import("@a11y-pulse/orphaned-tab-roles-audit")>()),
	runOrphanedTabRolesAudit: orphanedTabRoles,
}));

vi.mock("@a11y-pulse/suspicious-accessible-name-audit", async (original) => ({
	...(await original<typeof import("@a11y-pulse/suspicious-accessible-name-audit")>()),
	runSuspiciousNameAudit: suspiciousName,
}));

const URL = "https://shop.example/checkout";
const SELECTOR = "#ship-toggle";
const RUN_BUDGET_MS = 1_000;
const PAST_THE_BUDGET_MS = 5_000;
const LONGER_THAN_ANY_GRACE_MS = 600_000;
const EXPLORER_ONLY = AUDIT_IDS.filter(
	(id) => id !== AXE_CORE_AUDIT_ID && id !== STATE_EXPLORER_AUDIT_ID,
);
const READING_AUDIT_IDS = [
	FILENAME_ALT_TEXT_AUDIT_ID,
	ORPHANED_TAB_ROLES_AUDIT_ID,
	SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID,
];
const EXPLORER_AND_READING = EXPLORER_ONLY.filter((id) => !READING_AUDIT_IDS.includes(id));

const AXE_RESULTS = {
	violations: [],
	incomplete: [],
	passes: [],
	inapplicable: [],
	url: URL,
	timestamp: "2026-12-03T00:00:00.000Z",
	toolOptions: {},
	testEngine: { name: "axe-core", version: "4.14.1" },
	testRunner: { name: "axe" },
	testEnvironment: { userAgent: "", windowWidth: 1280, windowHeight: 800 },
} as unknown as AxeResults;

const EXPLORATION: ExplorationResult<AxeResults> = {
	trigger: {
		selector: SELECTOR,
		html: "<button>",
		name: "Shipping",
		groupSignature: "dg1-0",
		kind: "disclosure",
	},
	step: {
		action: "open",
		kind: "disclosure",
		selector: SELECTOR,
		name: "Shipping",
		text: "Open Shipping.",
		groupSignature: "dg1-0",
		role: "button",
		panelId: "ship",
		requestsBlocked: { count: 0, first: null },
	},
	scan: AXE_RESULTS,
	stopped: { reason: "time-limit" },
	restoration: { restored: true, mismatches: [] },
	blocked: { requests: [], requestCount: 0, popups: 0 },
};

/**
 * A page that answers the runner's own scripts at once, with axe-core finding what `axeRuns` says
 * in turn, and nothing by default.
 */
function fakeAdaptors(axeRuns: readonly AxeResults[] = [AXE_RESULTS]): AuditAdaptors {
	let axeRun = 0;
	const evaluate = async (script: { name: string }) => {
		if (script.name === "pageStateScript") {
			return { href: URL, marked: true, loaded: true };
		}

		if (script.name === "runAxeScript") {
			return axeRuns[Math.min(axeRun++, axeRuns.length - 1)];
		}

		return script.name === "" ? URL : undefined;
	};

	return {
		browser: { evaluate } as unknown as BrowserAdaptor,
		reflow: {} as AuditAdaptors["reflow"],
		textSpacing: {} as AuditAdaptors["textSpacing"],
	};
}

function explorerEntry(result: AuditRunnerResult) {
	return [...result.passes, ...result.incomplete].find(({ id }) => id === STATE_EXPLORER_AUDIT_ID);
}

describe("runAllAudits with a time limit and the state explorer", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
	});

	afterEach(() => {
		vi.useRealTimers();
		explore.mockReset();
	});

	it("waits for an exploration that runs past the run's time limit to finish", async () => {
		explore.mockImplementation(
			() => new Promise((resolve) => setTimeout(() => resolve(EXPLORATION), PAST_THE_BUDGET_MS)),
		);
		let returned = false;
		const running = runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			maxDuration: RUN_BUDGET_MS,
			stateExplorer: { allow: SELECTOR },
		}).finally(() => {
			returned = true;
		});

		await vi.advanceTimersByTimeAsync(PAST_THE_BUDGET_MS - 1);

		expect(returned).toBe(false);

		await vi.advanceTimersByTimeAsync(1);
		const result = await running;

		expect(explore).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ timeLimit: RUN_BUDGET_MS }),
		);
		expect(explorerEntry(result)?.tags).not.toContain(AUDIT_FAILED_TAG);
	});

	it("stops waiting for an exploration that never settles, and warns that the page may be changed", async () => {
		explore.mockImplementation(() => new Promise(() => {}));
		const onWarning = vi.fn();
		const running = runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			maxDuration: RUN_BUDGET_MS,
			stateExplorer: { allow: SELECTOR },
			onWarning,
		});

		await vi.advanceTimersByTimeAsync(LONGER_THAN_ANY_GRACE_MS);
		const result = await running;
		const entry = explorerEntry(result);

		expect(result.incomplete).toContain(entry);
		expect(entry?.tags).toContain(AUDIT_FAILED_TAG);
		expect(entry?.description).toContain("still running");
		expect(onWarning).toHaveBeenCalledWith(expect.stringContaining("may have been left"));
	});
});

function element(selector: string) {
	return { selector, html: `<b id="${selector.slice(1)}">` };
}

function image(selector: string) {
	return {
		...element(selector),
		altText: "IMG_2041.jpg",
		altTextSource: "alt",
		signal: "camera-name",
		matchedSource: null,
	};
}

function named(selector: string) {
	return {
		...element(selector),
		name: "btn_submit",
		nameSource: "aria-label",
		role: "button",
		signal: "attribute-match",
		evidence: "id",
		labelSelector: null,
		criterion: "2.4.6",
	};
}

function tabpanel(selector: string) {
	return { ...element(selector), role: "tabpanel", finding: "tabpanel-without-tab" };
}

/** An audit result sorted the way the reading audits sort theirs, counting what it lists. */
function sorted<T>(
	failed: T[],
	needsReview: T[] = [],
	passed: T[] = [],
): {
	failed: T[];
	needsReview: T[];
	passed: T[];
	summary: {
		checked: number;
		failed: number;
		needsReview: number;
		passed: number;
		unchecked: number;
	};
} {
	return {
		failed,
		needsReview,
		passed,
		summary: {
			checked: failed.length + needsReview.length + passed.length,
			failed: failed.length,
			needsReview: needsReview.length,
			passed: passed.length,
			unchecked: 0,
		},
	};
}

function nodesOf(entries: Result[], id: string): NodeResult[] {
	return entries.filter((entry) => entry.id === id).flatMap((entry) => entry.nodes);
}

function reproduced(nodes: NodeResult[]): (string | undefined)[] {
	return nodes.map((node) => ("reproduce" in node ? node.target.join() : undefined));
}

describe("runAllAudits with the reading audits in the explored state", () => {
	beforeEach(() => {
		explore.mockImplementation(async (_browser, options: { scan: () => Promise<unknown> }) => ({
			...EXPLORATION,
			stopped: null,
			scan: await options.scan(),
		}));
	});

	afterEach(() => {
		for (const mock of [explore, filenameAltText, orphanedTabRoles, suspiciousName]) {
			mock.mockReset();
		}
	});

	it("runs again only the reading audits that completed at load, without screenshots", async () => {
		filenameAltText.mockResolvedValue(sorted([], [image("#hero")]) as FilenameAltTextResult);
		orphanedTabRoles.mockRejectedValue(new Error("The page went away."));

		const result = await runAllAudits(fakeAdaptors(), {
			skip: [...EXPLORER_AND_READING, SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID],
			filenameAltText: { reportLimit: 3 },
			stateExplorer: { allow: SELECTOR },
		});

		expect(filenameAltText.mock.calls.map(([, options]) => options)).toEqual([
			{ reportLimit: 3 },
			{ reportLimit: 3, screenshotLimit: 0 },
		]);
		expect(orphanedTabRoles).toHaveBeenCalledOnce();
		expect(suspiciousName).not.toHaveBeenCalled();
		expect(reproduced(nodesOf(result.incomplete, FILENAME_ALT_TEXT_AUDIT_ID))).toEqual([undefined]);
		expect(nodesOf(result.incomplete, ORPHANED_TAB_ROLES_AUDIT_ID)).toEqual([]);
	});

	it("leaves out a reading audit that fails in the open state, and still merges the rest", async () => {
		const onWarning = vi.fn();
		const opened = {
			...AXE_RESULTS,
			violations: [
				{
					id: "label",
					help: "label",
					description: "label",
					helpUrl: "",
					impact: "critical",
					tags: [],
					nodes: [{ target: ["#postcode"], html: "<input>", any: [], all: [], none: [] }],
				},
			],
		} as unknown as AxeResults;
		filenameAltText
			.mockResolvedValueOnce(sorted([], [], [image("#hero")]) as FilenameAltTextResult)
			.mockRejectedValueOnce(new Error("Execution context was destroyed."));
		suspiciousName
			.mockResolvedValueOnce(sorted([named("#a")]) as SuspiciousNameResult)
			.mockResolvedValueOnce(sorted([named("#a"), named("#b")]) as SuspiciousNameResult);
		orphanedTabRoles
			.mockResolvedValueOnce(sorted([]) as OrphanedTabRolesResult)
			.mockResolvedValueOnce(sorted([tabpanel("#rates")]) as OrphanedTabRolesResult);

		const result = await runAllAudits(fakeAdaptors([AXE_RESULTS, opened]), {
			skip: EXPLORER_AND_READING,
			stateExplorer: { allow: SELECTOR },
			onWarning,
		});

		expect(onWarning).toHaveBeenCalledWith(
			expect.stringContaining(`${FILENAME_ALT_TEXT_AUDIT_ID} failed while ${SELECTOR} was open`),
		);
		expect(reproduced(nodesOf(result.passes, FILENAME_ALT_TEXT_AUDIT_ID))).toEqual([undefined]);
		expect(nodesOf(result.violations, FILENAME_ALT_TEXT_AUDIT_ID)).toEqual([]);
		expect(reproduced(nodesOf(result.violations, SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID))).toEqual([
			undefined,
			"#b",
		]);
		expect(
			result.violations.filter((entry) => entry.id === SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID),
		).toHaveLength(1);
		expect(reproduced(nodesOf(result.violations, ORPHANED_TAB_ROLES_AUDIT_ID))).toEqual(["#rates"]);
		expect(nodesOf(result.inapplicable, ORPHANED_TAB_ROLES_AUDIT_ID)).toEqual([]);
		expect(result.inapplicable.map((entry) => entry.id)).toContain(ORPHANED_TAB_ROLES_AUDIT_ID);
		expect(reproduced(nodesOf(result.violations, "label"))).toEqual(["#postcode"]);

		const entry = explorerEntry(result);

		expect(result.passes.map(({ id }) => id)).not.toContain(STATE_EXPLORER_AUDIT_ID);
		expect(result.incomplete).toContain(entry);
		expect(entry?.nodes[0]?.failureSummary).toContain(
			`${FILENAME_ALT_TEXT_AUDIT_ID} failed while the control was open: Execution context was destroyed.`,
		);
		expect(entry?.nodes[0]?.any[0]?.data.failedAudits).toEqual([FILENAME_ALT_TEXT_AUDIT_ID]);
	});

	it("passes the explorer when every reading audit completes in the open state", async () => {
		for (const mock of [filenameAltText, suspiciousName, orphanedTabRoles]) {
			mock.mockResolvedValue(sorted([]));
		}

		const result = await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_AND_READING,
			stateExplorer: { allow: SELECTOR },
		});
		const entry = explorerEntry(result);

		expect(result.passes).toContain(entry);
		expect(entry?.nodes[0]?.any[0]?.data).not.toHaveProperty("failedAudits");
	});
});

/** A discovered group of one, named and selected by its signature. */
function candidate(kind: ControlKind, groupSignature: string): ControlCandidate {
	return {
		kind,
		selector: `#${groupSignature}`,
		html: `<button id="${groupSignature}">`,
		name: groupSignature,
		groupKey: groupSignature,
		groupSignature,
		groupSize: 1,
		place: { landmark: null, heading: null },
	};
}

function discovery(candidates: ControlCandidate[] = []): Discovery {
	return {
		candidates,
		found: candidates.length,
		eligible: candidates.length,
		skippedCounts: {},
		skipped: [],
	};
}

const NOTHING_OPERATED: DisclosureOperabilityResult = {
	failed: [],
	needsReview: [],
	passed: [],
	skipped: [],
	stopped: null,
	requestBlocking: "held",
	summary: { checked: 0, failed: 0, needsReview: 0, passed: 0, skipped: 0, unchecked: 0 },
};

/** The controls the explorer was handed, in order. */
function controlsExplored(): unknown[] {
	return explore.mock.calls[0]?.[1].controls;
}

describe("runAllAudits choosing what the state explorer opens", () => {
	beforeEach(() => {
		explore.mockResolvedValue({ ...EXPLORATION, stopped: null });
		discover.mockResolvedValue(discovery());
		disclosureOperability.mockResolvedValue(NOTHING_OPERATED);
	});

	afterEach(() => {
		for (const mock of [explore, discover, disclosureOperability]) {
			mock.mockReset();
		}
	});

	it("finds disclosures only unless told which kinds to find", async () => {
		await runAllAudits(fakeAdaptors(), { skip: EXPLORER_ONLY, stateExplorer: { discover: {} } });

		expect(discover).toHaveBeenCalledOnce();
		expect(discover.mock.calls[0]?.[1]).toMatchObject({
			kinds: ["disclosure"],
			maxTabsPerTablist: undefined,
		});
	});

	it("passes the kinds and the tab limit to discovery", async () => {
		await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			stateExplorer: { discover: { kinds: ["tab", "dialog"], maxTabsPerTablist: 3 } },
		});

		expect(discover.mock.calls[0]?.[1]).toMatchObject({
			kinds: ["tab", "dialog"],
			maxTabsPerTablist: 3,
		});
	});

	it("explores the named control, then disclosures and tabs, then dialogs, each in selection order", async () => {
		// In page order, which neither selection nor exploration follows.
		const found = [
			candidate("dialog", "dlg1-help"),
			candidate("disclosure", "dg1-faq"),
			candidate("tab", "tg1-specs"),
			candidate("dialog", "dlg1-terms"),
			candidate("disclosure", "dg1-shipping"),
			candidate("tab", "tg1-reviews"),
		];
		discover.mockResolvedValue(discovery(found));

		// Selection puts a dialog among the rest, so only the runner can have moved it.
		expect(selectControls(found, { max: 6 }).map(({ kind }) => kind)).toEqual([
			"disclosure",
			"tab",
			"dialog",
			"tab",
			"dialog",
			"disclosure",
		]);

		await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			stateExplorer: {
				allow: SELECTOR,
				discover: { kinds: ["disclosure", "tab", "dialog"], max: 6 },
			},
		});

		const bySignature = new Map(found.map((each) => [each.groupSignature, each]));

		expect(controlsExplored()).toEqual([
			{ selector: SELECTOR },
			...["dg1-faq", "tg1-specs", "tg1-reviews", "dg1-shipping", "dlg1-terms", "dlg1-help"].map(
				(signature) => controlFromCandidate(bySignature.get(signature)!),
			),
		]);
	});

	it("passes the kind of a named control given with one, and none for a selector alone", async () => {
		await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			stateExplorer: { allow: { selector: SELECTOR, kind: "dialog" } },
		});
		await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			stateExplorer: { allow: { selector: "#specs" } },
		});
		await runAllAudits(fakeAdaptors(), { skip: EXPLORER_ONLY, stateExplorer: { allow: "#faq" } });

		expect(explore.mock.calls.map(([, options]) => options.controls)).toStrictEqual([
			[{ selector: SELECTOR, kind: "dialog" }],
			[{ selector: "#specs" }],
			[{ selector: "#faq" }],
		]);
	});

	it("reserves a named control given with a kind from the disclosure audit and from discovery", async () => {
		await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
			disclosureOperability: { exclude: "#billing" },
			stateExplorer: { allow: { selector: SELECTOR, kind: "tab" }, discover: { kinds: ["tab"] } },
		});

		expect(disclosureOperability.mock.calls[0]?.[1]).toMatchObject({
			exclude: ["#billing", SELECTOR],
		});
		expect(discover.mock.calls[0]?.[1]).toMatchObject({ exclude: ["#billing", SELECTOR] });
	});

	it.each([
		[{ allow: SELECTOR }, "Opening the disclosure to explore"],
		[{ allow: { selector: SELECTOR, kind: "disclosure" } }, "Opening the disclosure to explore"],
		[{ allow: { selector: SELECTOR, kind: "tab" } }, "Opening the control to explore"],
		[{ discover: {} }, "Opening disclosures to explore"],
		[{ allow: SELECTOR, discover: { kinds: ["disclosure"] } }, "Opening disclosures to explore"],
		[{ discover: { kinds: ["disclosure", "dialog"] } }, "Opening controls to explore"],
		[
			{ allow: { selector: SELECTOR, kind: "dialog" }, discover: {} },
			"Opening controls to explore",
		],
	] as const)("names what it opens in its progress: %j", async (stateExplorer, progress) => {
		const onProgress = vi.fn();

		await runAllAudits(fakeAdaptors(), { skip: EXPLORER_ONLY, stateExplorer, onProgress });

		expect(onProgress).toHaveBeenCalledWith(progress);
	});

	it.each([
		[{ discover: { kinds: [] } }, "kinds must name at least one kind."],
		[{ discover: { kinds: ["tab", "modal"] } }, "kinds must each be one of"],
		[{ discover: { maxTabsPerTablist: 0 } }, "maxTabsPerTablist must be a whole number"],
		[{ discover: { maxTabsPerTablist: 2.5 } }, "maxTabsPerTablist must be a whole number"],
		[{ allow: { selector: SELECTOR, kind: "modal" } }, "kind must be one of"],
	])("refuses %j before the page is touched", async (stateExplorer, message) => {
		const adaptors = fakeAdaptors();
		const evaluate = vi.spyOn(adaptors.browser, "evaluate");

		const running = runAllAudits(adaptors, { stateExplorer: stateExplorer as never });

		await expect(running).rejects.toBeInstanceOf(RangeError);
		await expect(running).rejects.toThrow(message);
		expect(evaluate).not.toHaveBeenCalled();
	});

	it("leaves the kinds unchecked when the explorer is skipped", async () => {
		await expect(
			runAllAudits(fakeAdaptors(), {
				skip: AUDIT_IDS,
				stateExplorer: { discover: { kinds: [] } },
			}),
		).resolves.toBeDefined();
	});
});
