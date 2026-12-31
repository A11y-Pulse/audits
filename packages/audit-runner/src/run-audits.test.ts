import { type BrowserAdaptor, PageUnresponsiveError } from "@a11y-pulse/browser-adaptor";
import type { DisclosureOperabilityResult } from "@a11y-pulse/disclosure-operability-audit";
import type { FilenameAltTextResult } from "@a11y-pulse/filename-alt-text-audit";
import type { OrphanedTabRolesResult } from "@a11y-pulse/orphaned-tab-roles-audit";
import {
	type ControlCandidate,
	type ControlKind,
	controlFromCandidate,
	type Discovery,
	type ExplorationResult,
	type OpenControl,
	selectControls,
} from "@a11y-pulse/state-explorer";
import type { SuspiciousNameResult } from "@a11y-pulse/suspicious-accessible-name-audit";
import type { AxeResults, NodeResult, Result } from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXPLORER_AND_DIALOG_FOCUS, EXPLORER_ONLY } from "../tests/helpers/skip.js";
import { AUDIT_FAILED_TAG, AXE_CORE_AUDIT_ID, BrowserClosedError } from "./audit-failure.js";
import {
	AUDIT_IDS,
	type AuditAdaptors,
	type AuditRunnerResult,
	runAllAudits,
} from "./run-audits.js";
import { AUDIT_INCONCLUSIVE_TAG } from "./to-axe/audit-output.js";
import { DIALOG_FOCUS_MANAGEMENT_AUDIT_ID } from "./to-axe/dialog-focus-management.js";
import { DISCLOSURE_OPERABILITY_AUDIT_ID } from "./to-axe/disclosure-operability.js";
import { FILENAME_ALT_TEXT_AUDIT_ID } from "./to-axe/filename-alt-text.js";
import { ORPHANED_TAB_ROLES_AUDIT_ID } from "./to-axe/orphaned-tab-roles.js";
import { STATE_EXPLORER_AUDIT_ID } from "./to-axe/state-explorer.js";
import { SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID } from "./to-axe/suspicious-accessible-name.js";
import { TEXT_SPACING_AUDIT_ID } from "./to-axe/text-spacing.js";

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

/** What the explorer tells `scan` is open while it explores `EXPLORATION`'s control. */
const OPEN: OpenControl = {
	kind: "disclosure",
	selector: SELECTOR,
	panelId: "ship",
	surfaceSelector: "#ship",
};

/**
 * A page that answers the runner's own scripts at once, with axe-core finding what `axeRuns` says
 * in turn, and nothing by default. `scripts` answers the scripts it names instead.
 */
function fakeAdaptors(
	axeRuns: readonly AxeResults[] = [AXE_RESULTS],
	scripts: Record<string, (...args: never[]) => unknown> = {},
): AuditAdaptors {
	let axeRun = 0;
	const evaluate = async (script: { name: string }, ...args: never[]) => {
		const answer = scripts[script.name];

		if (answer) {
			return answer(...args);
		}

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

describe("runAllAudits on a page that stops responding", () => {
	const frozen = async () => {
		throw new PageUnresponsiveError(60_000);
	};

	function notCompleted(result: AuditRunnerResult) {
		return result.incomplete.filter(({ tags }) => tags.includes(AUDIT_FAILED_TAG));
	}

	it("still reports every audit when the page freezes before the first one", async () => {
		const ONLY_WHEN_EXPLORING = [STATE_EXPLORER_AUDIT_ID, DIALOG_FOCUS_MANAGEMENT_AUDIT_ID];
		// The runner reads the page's address with an unnamed script.
		const result = await runAllAudits(fakeAdaptors([AXE_RESULTS], { "": frozen }), { url: URL });
		const reported = notCompleted(result);

		expect(result.url).toBe(URL);
		expect(reported.map(({ id }) => id).sort()).toEqual(
			AUDIT_IDS.filter((id) => !ONLY_WHEN_EXPLORING.includes(id)).sort(),
		);

		for (const { description } of reported) {
			expect(description).toContain("skipped because the page stopped responding");
		}
	});

	it("does not mistake a page that froze mid-run for one that navigated", async () => {
		const navigate = vi.fn(async () => {});
		const adaptors = { ...fakeAdaptors([AXE_RESULTS], { pageStateScript: frozen }), navigate };
		const result = await runAllAudits(adaptors, {
			skip: AUDIT_IDS.filter((id) => id !== TEXT_SPACING_AUDIT_ID),
		});

		expect(notCompleted(result)).toEqual([
			expect.objectContaining({
				id: TEXT_SPACING_AUDIT_ID,
				description: expect.stringContaining("skipped because the page stopped responding"),
			}),
		]);
		expect(navigate).not.toHaveBeenCalled();
	});
});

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
		explore.mockImplementation(
			async (_browser, options: { scan: (open: OpenControl) => Promise<unknown> }) => ({
				...EXPLORATION,
				stopped: null,
				scan: await options.scan(OPEN),
			}),
		);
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

	it("keeps the disclosure audit off every dialog opener when it finds dialogs, after the named control", async () => {
		const adaptors = fakeAdaptors(undefined, {
			dialogOpenersScript: () => ["#help-opener", "#billing", SELECTOR, "#terms-opener"],
		});
		const withDisclosures = EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID);

		await runAllAudits(adaptors, {
			skip: withDisclosures,
			disclosureOperability: { exclude: "#billing", triggerLimit: 3 },
			stateExplorer: { allow: SELECTOR, discover: { kinds: ["disclosure", "dialog"] } },
		});
		await runAllAudits(adaptors, {
			skip: withDisclosures,
			stateExplorer: { discover: { kinds: ["dialog"] } },
		});

		expect(disclosureOperability.mock.calls.map(([, options]) => options)).toStrictEqual([
			{ exclude: ["#billing", SELECTOR, "#help-opener", "#terms-opener"], triggerLimit: 3 },
			{ exclude: ["#help-opener", "#billing", SELECTOR, "#terms-opener"] },
		]);
		// Discovery still finds them, for the explorer to open.
		expect(discover.mock.calls[0]?.[1]).toMatchObject({ exclude: ["#billing", SELECTOR] });
	});

	it.each([
		["finds no dialogs", { discover: { kinds: ["disclosure", "tab"] } }, [], false],
		["is skipped", { discover: { kinds: ["dialog"] } }, [STATE_EXPLORER_AUDIT_ID], false],
		["is not asked for", undefined, [], false],
		[
			"finds dialogs on a page with no dialog openers",
			{ discover: { kinds: ["dialog"] } },
			[],
			true,
		],
	] as const)(
		"gives the disclosure audit its own options when the explorer %s",
		async (_when, stateExplorer, skip, asked) => {
			const own = { exclude: ["#billing"], triggerLimit: 3 };
			const adaptors = spied(undefined, {
				dialogOpenersScript: () => (asked ? [] : ["#help-opener"]),
			});

			await runAllAudits(adaptors, {
				skip: [...EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID), ...skip],
				disclosureOperability: own,
				stateExplorer,
			});

			expect(disclosureOperability.mock.calls[0]?.[1]).toBe(own);
			expect(own).toStrictEqual({ exclude: ["#billing"], triggerLimit: 3 });
			expect(scriptsRun(adaptors).includes("dialogOpenersScript")).toBe(asked);
		},
	);

	it("warns when the dialog openers cannot be listed, and still operates and explores", async () => {
		const onWarning = vi.fn();
		const own = { triggerLimit: 3 };

		await runAllAudits(
			fakeAdaptors(undefined, {
				dialogOpenersScript: () => {
					throw new Error("Something on the page threw.");
				},
			}),
			{
				skip: EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
				disclosureOperability: own,
				stateExplorer: { allow: SELECTOR, discover: { kinds: ["dialog"] } },
				onWarning,
			},
		);

		expect(onWarning.mock.calls.flat()).toEqual([
			"The page's dialog openers could not be listed (Something on the page threw.), so disclosure-operability was not kept off them: it operates any that has aria-expanded.",
		]);
		expect(disclosureOperability.mock.calls[0]?.[1]).toStrictEqual({ ...own, exclude: [SELECTOR] });
		expect(explore).toHaveBeenCalledOnce();
	});

	it("stops the run when the browser goes while the dialog openers are listed", async () => {
		const onWarning = vi.fn();
		const running = runAllAudits(
			fakeAdaptors(undefined, {
				dialogOpenersScript: () => {
					throw new Error("Target closed.");
				},
			}),
			{
				skip: EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
				stateExplorer: { allow: SELECTOR, discover: { kinds: ["dialog"] } },
				onWarning,
			},
		);

		await expect(running).rejects.toBeInstanceOf(BrowserClosedError);
		expect(disclosureOperability).not.toHaveBeenCalled();
		expect(onWarning).not.toHaveBeenCalled();
	});

	it("puts the controls discovery left behind a modal dialog in the evidence, as for any other reason", async () => {
		const skipped = [
			{
				kind: "disclosure",
				selector: "#faq-q",
				html: '<button id="faq-q">',
				reason: "behind-modal",
			},
			{ kind: "dialog", selector: "#help", html: '<button id="help">', reason: "behind-modal" },
			{
				kind: "disclosure",
				selector: "#delete",
				html: '<button id="delete">',
				reason: "risky-name",
			},
		] as const;
		discover.mockResolvedValue({
			...discovery(),
			found: 3,
			skippedCounts: { "behind-modal": 2, "risky-name": 1 },
			skipped,
		});

		const result = await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			stateExplorer: { allow: SELECTOR, discover: { kinds: ["disclosure", "dialog"] } },
		});

		expect(explorerEntry(result)?.nodes[0]?.any[0]?.data.discovery).toEqual({
			found: 3,
			eligible: 0,
			candidates: 0,
			selected: 0,
			skipped: { "behind-modal": 2, "risky-name": 1 },
			skippedList: skipped,
		});
	});

	it.each([
		[{ allow: SELECTOR }, "Opening the control to explore"],
		[{ allow: { selector: SELECTOR, kind: "disclosure" } }, "Opening the disclosure to explore"],
		[{ allow: { selector: SELECTOR, kind: "tab" } }, "Opening the control to explore"],
		[{ discover: {} }, "Opening disclosures to explore"],
		[{ allow: SELECTOR, discover: { kinds: ["disclosure"] } }, "Opening controls to explore"],
		[
			{ allow: { selector: SELECTOR, kind: "disclosure" }, discover: { kinds: ["disclosure"] } },
			"Opening disclosures to explore",
		],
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

function axeFinding(...targets: NodeResult["target"][]): AxeResults {
	return {
		...AXE_RESULTS,
		violations: [
			{
				id: "label",
				help: "label",
				description: "label",
				helpUrl: "",
				impact: "critical",
				tags: [],
				nodes: targets.map((target) => ({ target, html: "<input>", any: [], all: [], none: [] })),
			},
		],
	} as unknown as AxeResults;
}

/** A page as `fakeAdaptors` makes it, with every script it is asked to run recorded. */
function spied(...args: Parameters<typeof fakeAdaptors>): AuditAdaptors {
	const adaptors = fakeAdaptors(...args);
	vi.spyOn(adaptors.browser, "evaluate");

	return adaptors;
}

/** The names of the scripts the runner ran in the page, in order. */
function scriptsRun(adaptors: AuditAdaptors): string[] {
	return vi.mocked(adaptors.browser.evaluate).mock.calls.map(([script]) => script.name);
}

/** A key for one run's load state, as `loadStateKey` makes them. */
const STATE_KEY = expect.stringMatching(/^__a11yPulseRunnerLoadState:[0-9a-f-]{36}$/);

/** The key each of the runner's load-state scripts was given, in the order they ran. */
function stateKeys(adaptors: AuditAdaptors): { script: string; key: unknown }[] {
	return vi
		.mocked(adaptors.browser.evaluate)
		.mock.calls.filter(([script]) => /(LoadState|OpenState|SinceLoad)Script$/.test(script.name))
		.map(([script, key]) => ({ script: script.name, key }));
}

/** Explore as each test does by default, telling `scan` that `open` is what is open. */
function scanning(open: OpenControl): void {
	explore.mockImplementation(
		async (_browser, options: { scan: (open: OpenControl) => Promise<unknown> }) => ({
			...EXPLORATION,
			stopped: null,
			scan: await options.scan(open),
		}),
	);
}

describe("runAllAudits telling what a control revealed from what was there at load", () => {
	let open = false;

	beforeEach(() => {
		explore.mockImplementation(
			async (_browser, options: { scan: (open: OpenControl) => Promise<unknown> }) => {
				open = true;
				const scan = await options.scan(OPEN);
				open = false;

				return { ...EXPLORATION, stopped: null, scan };
			},
		);
		discover.mockResolvedValue(discovery());
		disclosureOperability.mockResolvedValue(NOTHING_OPERATED);
	});

	afterEach(() => {
		for (const mock of [explore, discover, disclosureOperability]) {
			mock.mockReset();
		}
	});

	it("holds what axe-core found at load, and asks about each node while the control is open", async () => {
		const asked: unknown[] = [];
		const adaptors = spied([axeFinding(["input"]), axeFinding(["input"], ["main > input"])], {
			matchOpenStateScript: (key: string, nodes: unknown[]) => {
				asked.push({ open, key, nodes });

				return ["new", "seen"];
			},
		});

		const result = await runAllAudits(adaptors, {
			skip: EXPLORER_ONLY,
			stateExplorer: { allow: SELECTOR },
		});

		expect(adaptors.browser.evaluate).toHaveBeenCalledWith(
			expect.objectContaining({ name: "holdLoadStateScript" }),
			STATE_KEY,
			[{ rule: "axe-core\nlabel", selector: "input" }],
		);
		expect(asked).toEqual([
			{
				open: true,
				key: stateKeys(adaptors)[0]?.key,
				nodes: [
					{ rule: "axe-core\nlabel", selector: "input" },
					{ rule: "axe-core\nlabel", selector: "main > input" },
				],
			},
		]);
		expect(reproduced(nodesOf(result.violations, "label"))).toEqual([undefined, "input"]);
	});

	it("holds and asks about a reading audit's findings under its own id", async () => {
		filenameAltText
			.mockResolvedValueOnce(sorted([image("#hero")]) as FilenameAltTextResult)
			.mockResolvedValueOnce(sorted([image("#hero"), image("#parcel")]) as FilenameAltTextResult);
		const asked: { selector: string }[] = [];
		const adaptors = spied(undefined, {
			matchOpenStateScript: (_key: string, nodes: { selector: string }[]) => {
				asked.push(...nodes);

				return nodes.map(({ selector }) => (selector === "#hero" ? "new" : "seen"));
			},
		});

		try {
			const result = await runAllAudits(adaptors, {
				skip: [
					...EXPLORER_AND_READING,
					ORPHANED_TAB_ROLES_AUDIT_ID,
					SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID,
				],
				stateExplorer: { allow: SELECTOR },
			});
			const rule = `${FILENAME_ALT_TEXT_AUDIT_ID}\n${FILENAME_ALT_TEXT_AUDIT_ID}`;

			expect(adaptors.browser.evaluate).toHaveBeenCalledWith(
				expect.objectContaining({ name: "holdLoadStateScript" }),
				STATE_KEY,
				[{ rule, selector: "#hero" }],
			);
			expect(asked).toEqual([
				expect.objectContaining({ rule, selector: "#hero" }),
				expect.objectContaining({ rule, selector: "#parcel" }),
			]);
			expect(reproduced(nodesOf(result.violations, FILENAME_ALT_TEXT_AUDIT_ID))).toEqual([
				undefined,
				"#hero",
			]);
		} finally {
			filenameAltText.mockReset();
		}
	});

	it("asks nothing about a target in a frame or a shadow root, and compares it by selector", async () => {
		const asked: unknown[] = [];
		const result = await runAllAudits(
			spied([axeFinding(), axeFinding(["iframe", "#a"], [["my-form", "#b"]])], {
				matchOpenStateScript: (_key: string, nodes: unknown[]) => {
					asked.push(...nodes);

					return nodes.map(() => "unknown");
				},
			}),
			{ skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } },
		);

		expect(asked).toEqual([
			{ rule: "axe-core\nlabel", selector: null },
			{ rule: "axe-core\nlabel", selector: null },
		]);
		expect(reproduced(nodesOf(result.violations, "label"))).toEqual(["iframe,#a", "my-form,#b"]);
	});

	it("compares every node by selector when the page could not hold the load state", async () => {
		const adaptors = spied([axeFinding(["input"]), axeFinding(["input"], ["main > input"])], {
			holdLoadStateScript: () => {
				throw new Error("Something on the page threw.");
			},
		});

		const result = await runAllAudits(adaptors, {
			skip: EXPLORER_ONLY,
			stateExplorer: { allow: SELECTOR },
		});

		expect(scriptsRun(adaptors)).not.toContain("matchOpenStateScript");
		expect(scriptsRun(adaptors)).not.toContain("releaseLoadStateScript");
		expect(reproduced(nodesOf(result.violations, "label"))).toEqual([undefined, "main > input"]);
	});

	it("compares every node by selector when the page cannot say what it is", async () => {
		const result = await runAllAudits(
			spied([axeFinding(["input"]), axeFinding(["input"], ["main > input"])], {
				matchOpenStateScript: () => {
					throw new Error("Something on the page threw.");
				},
			}),
			{ skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } },
		);

		expect(reproduced(nodesOf(result.violations, "label"))).toEqual([undefined, "main > input"]);
		expect(explorerEntry(result)?.nodes[0]?.failureSummary).toBeUndefined();
	});

	it.each([
		["dialog", true],
		["tab", false],
		["disclosure", false],
	] as const)(
		"tells the page what a %s opened, and to narrow to it only for a dialog",
		async (kind, narrow) => {
			scanning({ ...OPEN, kind, surfaceSelector: "#help" });
			const asked: unknown[][] = [];

			await runAllAudits(
				spied([axeFinding(), axeFinding(["#question"])], {
					matchOpenStateScript: (...args: unknown[]) => {
						asked.push(args);

						return ["new"];
					},
				}),
				{ skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } },
			);

			expect(asked).toEqual([
				[STATE_KEY, [{ rule: "axe-core\nlabel", selector: "#question" }], "#help", narrow],
			]);
		},
	);

	it("leaves out a node the page says is outside the dialog, though nothing reported it at load", async () => {
		scanning({ ...OPEN, kind: "dialog", surfaceSelector: "#help" });

		const result = await runAllAudits(
			spied([axeFinding(), axeFinding(["#question"], ["main"])], {
				matchOpenStateScript: () => ["new", "outside"],
			}),
			{ skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } },
		);

		expect(reproduced(nodesOf(result.violations, "label"))).toEqual(["#question"]);
	});

	it("asks which nodes are outside a dialog though the page could not hold the load state", async () => {
		scanning({ ...OPEN, kind: "dialog", surfaceSelector: "#help" });
		const asked: unknown[] = [];

		const result = await runAllAudits(
			spied([axeFinding(["input"]), axeFinding(["input"], ["main > input"], ["main"])], {
				holdLoadStateScript: () => {
					throw new Error("Something on the page threw.");
				},
				matchOpenStateScript: (key: string | null, _nodes: unknown, surface: string | null) => {
					asked.push({ key, surface });

					return ["unknown", "unknown", "outside"];
				},
			}),
			{ skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } },
		);

		expect(asked).toEqual([{ key: null, surface: "#help" }]);
		expect(reproduced(nodesOf(result.violations, "label"))).toEqual([undefined, "main > input"]);
	});

	it.each([
		["ends", () => {}],
		["throws", () => explore.mockRejectedValue(new Error("The explorer broke."))],
	])("releases the load state once exploring %s", async (_outcome, arrange) => {
		arrange();
		const adaptors = spied();

		await runAllAudits(adaptors, { skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } });

		const run = scriptsRun(adaptors);

		expect(run.filter((name) => name.endsWith("LoadStateScript"))).toEqual([
			"holdLoadStateScript",
			"releaseLoadStateScript",
		]);
		expect(run.lastIndexOf("runAxeScript")).toBeLessThan(run.indexOf("releaseLoadStateScript"));
	});

	it("releases the load state when the disclosure audit leaves the page unfit to explore", async () => {
		disclosureOperability.mockResolvedValue({
			...NOTHING_OPERATED,
			passed: [{ selector: "#gift-toggle", restored: false }],
		});
		const adaptors = spied();

		await runAllAudits(adaptors, {
			skip: EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
			stateExplorer: { allow: SELECTOR },
		});

		expect(explore).not.toHaveBeenCalled();
		expect(scriptsRun(adaptors)).toContain("releaseLoadStateScript");
	});

	it.each([
		["axe-core did not complete", [...EXPLORER_AND_DIALOG_FOCUS, AXE_CORE_AUDIT_ID]],
		[
			"the page was left changed",
			EXPLORER_AND_DIALOG_FOCUS.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
		],
	] as const)(
		"marks both exploration and modal focus inconclusive when %s",
		async (reason, skip) => {
			disclosureOperability.mockResolvedValue({
				...NOTHING_OPERATED,
				passed: [{ selector: "#gift-toggle", restored: false }],
			});
			const result = await runAllAudits(fakeAdaptors(), {
				skip,
				stateExplorer: { allow: { selector: SELECTOR, kind: "dialog" }, dialogFocus: true },
			});

			expect(explore).not.toHaveBeenCalled();

			for (const id of [STATE_EXPLORER_AUDIT_ID, DIALOG_FOCUS_MANAGEMENT_AUDIT_ID]) {
				expect(result.incomplete.find((entry) => entry.id === id)).toMatchObject({
					tags: expect.arrayContaining([AUDIT_INCONCLUSIVE_TAG]),
					description: expect.stringContaining(reason),
					nodes: [],
				});
			}
		},
	);

	it("names the control left collapsed when the disclosure audit put back the one it operated", async () => {
		disclosureOperability.mockResolvedValue({
			...NOTHING_OPERATED,
			passed: [
				{ selector: "#delivery-toggle", restored: false, leftCollapsed: ["#basket-toggle"] },
				{ selector: "#gift-toggle", restored: false },
			],
		});

		const result = await runAllAudits(spied(), {
			skip: EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
			stateExplorer: { allow: SELECTOR },
		});
		const entry = explorerEntry(result);

		expect(explore).not.toHaveBeenCalled();
		expect(entry?.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
		expect(entry?.description).toContain(
			"disclosure-operability could not put back #basket-toggle (collapsed by #delivery-toggle), #gift-toggle, so the page was left changed",
		);
	});

	it("releases the load state once an exploration the runner stopped waiting for ends", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });

		try {
			let finish: (value: unknown) => void = () => {};
			explore.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
			const adaptors = spied();
			const running = runAllAudits(adaptors, {
				skip: EXPLORER_ONLY,
				maxDuration: RUN_BUDGET_MS,
				stateExplorer: { allow: SELECTOR },
			});

			await vi.advanceTimersByTimeAsync(LONGER_THAN_ANY_GRACE_MS);
			await running;

			expect(scriptsRun(adaptors)).not.toContain("releaseLoadStateScript");

			finish({ ...EXPLORATION, stopped: null });
			await vi.advanceTimersByTimeAsync(0);

			expect(scriptsRun(adaptors)).toContain("releaseLoadStateScript");
		} finally {
			vi.useRealTimers();
		}
	});

	it("holds nothing in the page unless it explores", async () => {
		const adaptors = spied();

		await runAllAudits(adaptors, { skip: EXPLORER_ONLY });
		await runAllAudits(adaptors, {
			skip: [...EXPLORER_ONLY, STATE_EXPLORER_AUDIT_ID],
			stateExplorer: { allow: SELECTOR },
		});

		expect(scriptsRun(adaptors).filter((name) => name.endsWith("LoadStateScript"))).toEqual([]);
	});

	it.each([
		["finds tabs", { allow: SELECTOR, discover: { kinds: ["disclosure", "tab"] } }],
		["finds no tabs", { allow: SELECTOR, discover: { kinds: ["disclosure", "dialog"] } }],
		["only opens a named control", { allow: "#tab-reviews" }],
	] as const)(
		"warns about a tab selected since load when it %s, naming it",
		async (_when, stateExplorer) => {
			const onWarning = vi.fn();
			const adaptors = spied(undefined, { selectedSinceLoadScript: () => ["#tab-reviews"] });

			await runAllAudits(adaptors, { skip: EXPLORER_ONLY, stateExplorer, onWarning });

			expect(onWarning.mock.calls.flat()).toEqual([
				"The selected tab changed after the page was scanned at load, by another audit or by the page itself: #tab-reviews is selected now, so its panel was not checked at load, and it will not be opened. Where another audit changed it, running with the other audits skipped lets the explorer check that panel.",
			]);
		},
	);

	it("holds each run's load state under a key of its own, and uses it for every script", async () => {
		const adaptors = spied([axeFinding(["input"])]);

		await runAllAudits(adaptors, { skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } });
		await runAllAudits(adaptors, { skip: EXPLORER_ONLY, stateExplorer: { allow: SELECTOR } });

		const used = stateKeys(adaptors);
		const [first, second] = [used[0]?.key, used.at(-1)?.key];

		expect(first).toEqual(STATE_KEY);
		expect(second).toEqual(STATE_KEY);
		expect(second).not.toBe(first);
		expect(used).toEqual(
			[first, second].flatMap((key) =>
				[
					"holdLoadStateScript",
					"selectedSinceLoadScript",
					"matchOpenStateScript",
					"releaseLoadStateScript",
				].map((script) => ({ script, key })),
			),
		);
	});

	it.each([
		["tab", "After putting back #ship-toggle"],
		["dialog", "After putting back #ship-toggle"],
		["disclosure", "After closing #ship-toggle"],
	] as const)("words the warning for a %s that was not put back", async (kind, opening) => {
		explore.mockResolvedValue({
			...EXPLORATION,
			trigger: { ...EXPLORATION.trigger!, kind },
			stopped: null,
			restoration: { restored: false, mismatches: ["focus"] },
		});
		const onWarning = vi.fn();

		await runAllAudits(fakeAdaptors(), {
			skip: EXPLORER_ONLY,
			stateExplorer: { allow: SELECTOR },
			onWarning,
		});

		expect(onWarning).toHaveBeenCalledWith(
			`${opening}, these values still differed: focus. The report includes findings from a partial run.`,
		);
	});
});
