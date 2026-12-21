import type {
	BlockedSideEffects,
	ControlOutcome,
	DisclosureCandidate,
	ExplorationResult,
	ExploredControl,
	ReproductionStep,
} from "@a11y-pulse/state-explorer";
import type { AxeResults, NodeResult, Result } from "axe-core";
import { describe, expect, it } from "vitest";
import { AUDIT_INCONCLUSIVE_TAG, type AuditOutput, emptyOutput } from "./audit-output.js";
import {
	type DiscoveryEvidence,
	type FailedOpenStateAudit,
	type ReproducibleNode,
	STATE_EXPLORER_AUDIT_ID,
	STATE_EXPLORER_EVIDENCE_CHECK_ID,
	stateExplorerToAxe,
	withStateFindings,
} from "./state-explorer.js";

const STEP: ReproductionStep = {
	action: "open",
	kind: "disclosure",
	selector: "#ship-toggle",
	name: "Shipping",
	text: "Open Shipping.",
	groupSignature: "dg1-0",
	role: "button",
	panelId: "ship",
	requestsBlocked: { count: 0, first: null },
};

const FILENAME = "filename-alt-text";

const SUSPICIOUS = "suspicious-accessible-name";

const POST = { method: "POST", url: "https://a.test/track", navigation: false };

const NOTHING_BLOCKED = { requests: [], requestCount: 0, popups: 0 };

const TRIGGER = {
	selector: "#ship-toggle",
	html: '<button id="ship-toggle" aria-expanded="false">',
	name: "Shipping",
	groupSignature: "dg1-0",
	kind: "disclosure" as const,
};

function node(...target: NodeResult["target"]): NodeResult {
	return { target, html: "<input>", any: [], all: [], none: [] };
}

function rule(id: string, nodes: NodeResult[]): Result {
	return { id, help: id, description: id, helpUrl: "", impact: "critical", tags: [], nodes };
}

function output(buckets: Partial<AuditOutput>): AuditOutput {
	return { ...emptyOutput(), ...buckets };
}

function state(buckets: Partial<AuditOutput>): AxeResults {
	return { ...output(buckets), url: "https://a.test/" } as unknown as AxeResults;
}

function exploration(
	overrides: Partial<ExplorationResult<AxeResults>> = {},
): ExplorationResult<AxeResults> {
	return {
		trigger: TRIGGER,
		step: STEP,
		scan: state({}),
		stopped: null,
		restoration: { restored: true, mismatches: [] },
		blocked: NOTHING_BLOCKED,
		...overrides,
	};
}

function summaries(result: AuditOutput["incomplete"]): (string | undefined)[] {
	return result.flatMap((entry) => entry.nodes.map((each) => each.failureSummary));
}

describe("withStateFindings", () => {
	it("adds a node new in the open state to the existing rule entry", () => {
		const load = output({ violations: [rule("label", [node("#a")])] });
		const merged = withStateFindings(
			load,
			state({ violations: [rule("label", [node("#a"), node("#b")])] }),
			STEP,
		);

		expect(merged.violations).toHaveLength(1);
		expect(merged.violations[0]!.nodes.map((each) => each.target)).toEqual([["#a"], ["#b"]]);
		expect(merged.violations[0]!.nodes[0]).not.toHaveProperty("reproduce");
		expect(merged.violations[0]!.nodes[1]).toMatchObject({ reproduce: [STEP] });
	});

	it("keeps the count of a rule that lists fewer nodes than it counted", () => {
		const load = output({ violations: [{ ...rule("label", [node("#a")]), nodeCount: 5 }] });
		const merged = withStateFindings(
			load,
			state({ violations: [rule("label", [node("#b"), node("#c")])] }),
			STEP,
		);

		expect(merged.violations[0]!.nodeCount).toBe(7);
	});

	it("appends an entry when the rule had none in that bucket", () => {
		const load = output({
			violations: [rule("image-alt", [node("img")])],
			incomplete: [rule("label", [node("#a")])],
		});
		const merged = withStateFindings(
			load,
			state({ violations: [rule("label", [node("#b")])] }),
			STEP,
		);

		expect(merged.violations.map((entry) => entry.id)).toEqual(["image-alt", "label"]);
		expect(merged.violations[1]!.nodes).toEqual([{ ...node("#b"), reproduce: [STEP] }]);
		expect(merged.incomplete).toEqual(load.incomplete);
	});

	it("drops a node already reported at load in another bucket", () => {
		const load = output({ incomplete: [rule("color-contrast", [node("#a")])] });
		const merged = withStateFindings(
			load,
			state({ violations: [rule("color-contrast", [node("#a")])] }),
			STEP,
		);

		expect(merged.violations).toEqual([]);
		expect(merged.incomplete).toEqual(load.incomplete);
	});

	it("keys on the whole frame and shadow path", () => {
		const load = output({ violations: [rule("label", [node(["iframe", "#a"])])] });
		const merged = withStateFindings(
			load,
			state({ violations: [rule("label", [node("#a")])] }),
			STEP,
		);

		expect(merged.violations[0]!.nodes.map((each) => each.target)).toEqual([
			[["iframe", "#a"]],
			["#a"],
		]);
	});

	it("ignores the open state's passes and inapplicable", () => {
		const load = output({ passes: [rule("label", [node("#a")])] });
		const merged = withStateFindings(
			load,
			state({
				passes: [rule("label", [node("#a"), node("#b")])],
				inapplicable: [rule("image-alt", [])],
			}),
			STEP,
		);

		expect(merged).toEqual(load);
	});

	it("merges an audit's open-state nodes into its own entry, and counts only those found", () => {
		const load = output({
			violations: [rule(FILENAME, [node("#a")])],
			incomplete: [{ ...rule(SUSPICIOUS, [node("#c")]), nodeCount: 12 }],
		});
		const merged = withStateFindings(
			load,
			{
				violations: [rule(FILENAME, [node("#a"), node("#b")])],
				incomplete: [{ ...rule(SUSPICIOUS, [node("#c"), node("#d")]), nodeCount: 20 }],
			},
			STEP,
		);

		expect(merged.violations[0]!.nodes).toEqual([node("#a"), { ...node("#b"), reproduce: [STEP] }]);
		expect(merged.incomplete[0]!.nodes).toEqual([node("#c"), { ...node("#d"), reproduce: [STEP] }]);
		expect(merged.incomplete[0]!.nodeCount).toBe(13);
	});

	it("dedups against the same audit only", () => {
		const load = output({ violations: [rule(SUSPICIOUS, [node("#a")])] });
		const merged = withStateFindings(
			load,
			{ violations: [rule(FILENAME, [node("#a")])], incomplete: [] },
			STEP,
		);

		expect(merged.violations.map((entry) => entry.id)).toEqual([SUSPICIOUS, FILENAME]);
		expect(merged.violations[1]!.nodes).toEqual([{ ...node("#a"), reproduce: [STEP] }]);
	});

	it("reports a node that passed or was inapplicable at load and fails once opened", () => {
		const load = output({
			passes: [rule(FILENAME, [node("#a")])],
			inapplicable: [rule(SUSPICIOUS, [])],
		});
		const merged = withStateFindings(
			load,
			{ violations: [rule(FILENAME, [node("#a")])], incomplete: [rule(SUSPICIOUS, [node("#b")])] },
			STEP,
		);

		expect(merged.violations.map((entry) => entry.id)).toEqual([FILENAME]);
		expect(merged.violations[0]!.nodes).toEqual([{ ...node("#a"), reproduce: [STEP] }]);
		expect(merged.incomplete.map((entry) => entry.id)).toEqual([SUSPICIOUS]);
		expect(merged.incomplete[0]!.nodes).toEqual([{ ...node("#b"), reproduce: [STEP] }]);
		expect(merged.passes).toEqual(load.passes);
	});

	it("leaves out the open state's count from an entry it appends", () => {
		const merged = withStateFindings(
			output({ incomplete: [rule(SUSPICIOUS, [node("#a")])] }),
			{
				violations: [{ ...rule(SUSPICIOUS, [node("#a"), node("#b")]), nodeCount: 15 }],
				incomplete: [],
			},
			STEP,
		);

		expect(merged.violations[0]!.nodes).toEqual([{ ...node("#b"), reproduce: [STEP] }]);
		expect(merged.violations[0]).not.toHaveProperty("nodeCount");
	});

	it("gives a merged entry the tags and severer impact of what the open state found", () => {
		const load = output({
			violations: [{ ...rule(SUSPICIOUS, [node("#a")]), impact: "minor", tags: ["best-practice"] }],
		});
		const merged = withStateFindings(
			load,
			{
				violations: [
					{ ...rule(SUSPICIOUS, [node("#b")]), impact: "serious", tags: ["wcag2a", "wcag111"] },
				],
				incomplete: [],
			},
			STEP,
		);

		expect(merged.violations[0]).toMatchObject({
			impact: "serious",
			tags: ["best-practice", "wcag2a", "wcag111"],
		});
	});

	it("does not mutate its inputs", () => {
		const load = output({ violations: [rule("label", [node("#a")])] });
		const open = state({ violations: [rule("label", [node("#a"), node("#b")])] });
		const loadCopy = structuredClone(load);
		const openCopy = structuredClone(open);

		withStateFindings(load, open, STEP);

		expect(load).toEqual(loadCopy);
		expect(open).toEqual(openCopy);
	});
});

describe("withStateFindings with what the page said of each node", () => {
	it("keeps a node whose element is new, though the rule reported its selector at load", () => {
		// A tab that keeps only its active panel: each panel's input is the only `input` in turn.
		const revealed = node("input");
		const merged = withStateFindings(
			output({ violations: [rule("label", [node("input")])] }),
			state({ violations: [rule("label", [revealed])] }),
			STEP,
			new Map([[revealed, "new"]]),
		);

		expect(merged.violations[0]!.nodes).toEqual([
			node("input"),
			{ ...revealed, reproduce: [STEP] },
		]);
	});

	it("drops a node whose element was seen, though its selector is new", () => {
		// A dialog added to the page made axe-core pick a longer selector for what was there.
		const moved = node("main > input");
		const load = output({ violations: [rule("label", [node("input")])] });
		const merged = withStateFindings(
			load,
			state({ violations: [rule("label", [moved])] }),
			STEP,
			new Map([[moved, "seen"]]),
		);

		expect(merged).toEqual(load);
	});

	it("drops a node outside the dialog, though neither its element nor its selector was reported", () => {
		// What a modal hid behind it with aria-hidden, though it holds a link.
		const behind = node("main");
		const inside = node("#help > input");
		const kept: ReproducibleNode = { ...inside, reproduce: [STEP] };
		const merged = withStateFindings(
			output({}),
			state({ violations: [rule("aria-hidden-focus", [behind]), rule("label", [inside])] }),
			STEP,
			new Map([
				[behind, "outside"],
				[inside, "new"],
			]),
		);

		expect(merged.violations).toEqual([rule("label", [kept])]);
	});

	it("compares an unknown node, or one the page was not asked about, by selector", () => {
		const nodes = [node("#a"), node("#b"), node("#a"), node("#c")];
		const merged = withStateFindings(
			output({ violations: [rule("label", [node("#a")])] }),
			state({ violations: [rule("label", nodes)] }),
			STEP,
			new Map([
				[nodes[0]!, "unknown"],
				[nodes[1]!, "unknown"],
			]),
		);

		expect(merged.violations[0]!.nodes.map((each) => each.target)).toEqual([
			["#a"],
			["#b"],
			["#c"],
		]);
	});

	it("goes by the page in each bucket, and for an audit's nodes as for axe-core's", () => {
		const seen = node("#hero");
		const fresh = node("#hero");
		const merged = withStateFindings(
			output({ incomplete: [rule(FILENAME, [node("#hero")])] }),
			{ violations: [rule(FILENAME, [seen])], incomplete: [rule(FILENAME, [fresh])] },
			STEP,
			new Map([
				[seen, "seen"],
				[fresh, "new"],
			]),
		);

		expect(merged.violations).toEqual([]);
		expect(merged.incomplete[0]!.nodes).toEqual([node("#hero"), { ...fresh, reproduce: [STEP] }]);
	});
});

/** One named control's result, as the runner hands it over. */
function explored(
	result: ExplorationResult<unknown>,
	failed: FailedOpenStateAudit[] = [],
	outcome: ControlOutcome = "explored",
): ExploredControl<{ failed: FailedOpenStateAudit[] }> {
	return {
		control: { selector: result.trigger?.selector ?? "#ship-toggle" },
		result: { ...result, scan: result.scan === null ? null : { failed } },
		coverage: {
			selector: result.trigger?.selector ?? "#ship-toggle",
			groupSignature: result.trigger?.groupSignature ?? null,
			name: result.trigger?.name ?? null,
			kind: result.trigger?.kind ?? null,
			outcome,
			stopped: result.stopped,
		},
	};
}

function toAxe(result: ExplorationResult<unknown>, failed: FailedOpenStateAudit[] = []) {
	return stateExplorerToAxe(
		{ controls: [explored(result, failed)], blocked: NOTHING_BLOCKED },
		null,
		new Map(),
	);
}

describe("stateExplorerToAxe", () => {
	it("passes a clean run, with the trigger as its node", () => {
		const result = toAxe(exploration());

		expect(result.violations).toEqual([]);
		expect(result.incomplete).toEqual([]);
		expect(result.passes).toHaveLength(1);

		const [entry] = result.passes;

		expect(entry!.id).toBe(STATE_EXPLORER_AUDIT_ID);
		expect(entry!.nodes).toHaveLength(1);
		expect(entry!.nodes[0]!.target).toEqual(["#ship-toggle"]);
		expect(entry!.nodes[0]!.failureSummary).toBeUndefined();
		expect(entry!.nodes[0]!.any).toEqual([
			{
				id: STATE_EXPLORER_EVIDENCE_CHECK_ID,
				impact: "moderate",
				message: expect.any(String),
				data: {
					step: STEP,
					stopped: null,
					restoration: { restored: true, mismatches: [] },
					blocked: NOTHING_BLOCKED,
					coverage: explored(exploration()).coverage,
					group: null,
					blockedOutsideControls: NOTHING_BLOCKED,
				},
			},
		]);
	});

	it("passes a control that opened and was put back though requests were blocked", () => {
		const blocked = { requests: [POST], requestCount: 1, popups: 1 };
		const result = toAxe(exploration({ blocked }));

		expect(result.incomplete).toEqual([]);
		expect(result.passes.map((entry) => entry.id)).toEqual([STATE_EXPLORER_AUDIT_ID]);
		expect(result.passes[0]!.nodes[0]!.any[0]!.data.blocked).toEqual(blocked);
	});

	it("says a blocked request may be why a control did not open, naming the first and the count", () => {
		const later = { ...POST, url: "https://a.test/later" };
		const result = toAxe(
			exploration({
				scan: null,
				stopped: { reason: "did-not-open" },
				blocked: { requests: [POST, later], requestCount: 2, popups: 0 },
			}),
		);
		const [summary] = summaries(result.incomplete);

		expect(summary).toMatch(/did not open/);
		expect(summary).toContain("2 requests");
		expect(summary).toContain("POST");
		expect(summary).toContain("https://a.test/track");
		expect(summary).not.toContain("https://a.test/later");
		expect(summary).toMatch(/may be why/);
	});

	it("names a blocked page load as one", () => {
		const load = { method: "GET", url: "https://a.test/next", navigation: true };
		const [summary] = summaries(
			toAxe(
				exploration({
					scan: null,
					stopped: { reason: "did-not-open" },
					blocked: { requests: [load], requestCount: 1, popups: 0 },
				}),
			).incomplete,
		);

		expect(summary).toContain("1 request");
		expect(summary).toContain("load https://a.test/next");
	});

	it("does not blame a blocked request when none was blocked", () => {
		const [summary] = summaries(
			toAxe(exploration({ scan: null, stopped: { reason: "did-not-open" } })).incomplete,
		);

		expect(summary).not.toMatch(/may be why/);
	});

	it("says a request may have been sent when a window escaped, and that exploration stopped", () => {
		const result = toAxe(
			exploration({
				scan: null,
				stopped: { reason: "popup-escaped" },
				blocked: {
					requests: [
						{
							method: "GET",
							url: "about:blank",
							navigation: false,
							popup: true,
							prevented: false,
						},
					],
					requestCount: 1,
					popups: 0,
				},
			}),
		);

		expect(result.passes).toEqual([]);

		const [summary] = summaries(result.incomplete);

		expect(summary).toMatch(/first request may have reached the server/);
		expect(summary).toMatch(/stopped/);
		expect(summary).toMatch(/was not checked/);
	});

	it("words a spent time limit its own way", () => {
		const late = summaries(toAxe(exploration({ stopped: { reason: "time-limit" } })).incomplete)[0];

		expect(late).toMatch(/time limit/);
	});

	it("needs review when the page was not restored, naming what differs", () => {
		const result = toAxe(
			exploration({ restoration: { restored: false, mismatches: ["expanded", "panel"] } }),
		);

		expect(result.passes).toEqual([]);

		const [summary] = summaries(result.incomplete);

		expect(summary).toContain("aria-expanded");
		expect(summary).toContain("panel");
	});

	it("needs review when an audit failed in the open state, naming it, and keeps the rest", () => {
		const result = toAxe(exploration(), [{ id: FILENAME, message: "The page went away." }]);

		expect(result.passes).toEqual([]);
		expect(result.incomplete.map((entry) => entry.id)).toEqual([STATE_EXPLORER_AUDIT_ID]);

		const [summary] = summaries(result.incomplete);

		expect(summary).toBe(
			`${FILENAME} failed while the control was open: The page went away. The report includes findings from the partial scan.`,
		);
		expect(result.incomplete[0]!.nodes[0]!.any[0]!.data.failedAudits).toEqual([FILENAME]);
	});

	it("names every audit that failed in the open state alongside any other problem", () => {
		const [summary] = summaries(
			toAxe(exploration({ stopped: { reason: "time-limit" } }), [
				{ id: FILENAME, message: "One." },
				{ id: SUSPICIOUS, message: "Two." },
			]).incomplete,
		);

		expect(summary).toContain("time limit");
		expect(summary).toContain(`${FILENAME} failed while the control was open: One.`);
		expect(summary).toContain(`${SUSPICIOUS} failed while the control was open: Two.`);
	});

	it("is inconclusive when nothing matches the selector", () => {
		const result = toAxe(
			exploration({ trigger: null, step: null, scan: null, stopped: { reason: "not-found" } }),
		);

		expect(result.passes).toEqual([]);
		expect(result.incomplete).toHaveLength(1);
		expect(result.incomplete[0]!.id).toBe(STATE_EXPLORER_AUDIT_ID);
		expect(result.incomplete[0]!.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
		expect(result.incomplete[0]!.nodes).toEqual([]);
		expect(result.incomplete[0]!.description).toMatch(/nothing on the page matches/);
	});

	it("never passes a run that stopped before clicking, though nothing was left changed", () => {
		const result = toAxe(
			exploration({ scan: null, stopped: { reason: "not-eligible", detail: "submits-form" } }),
		);

		expect(result.passes).toEqual([]);
		expect(summaries(result.incomplete)[0]).toMatch(/submit a form/);
	});

	it.each([
		[
			"tab",
			"already-selected",
			"This tab was already selected when the explorer reached it, so it was not selected again.",
		],
		[
			"tab",
			"no-selected-tab",
			'This tab was not selected, because it could not have been put back: that needs a tablist around it with exactly one other tab that has aria-selected="true" and could be selected again. The content it reveals was not checked.',
		],
		[
			"dialog",
			"already-open",
			'This control has aria-expanded="true" or its dialog is already shown, so it was not opened.',
		],
		[
			"dialog",
			"unsafe-keyboard-activation",
			"The explorer could not safely activate this dialog opener with Enter. The content it reveals was not checked.",
		],
		[
			"dialog",
			"behind-modal",
			"A modal dialog is shown and this control is not inside it, so it was not opened. The content it reveals was not checked.",
		],
		[
			"disclosure",
			"not-collapsed",
			'The explorer requires aria-expanded="false" before clicking. If this control opens a dialog without saying so, explore it with --explore-kind dialog, or with kind: "dialog" in stateExplorer.allow. The content it reveals was not checked.',
		],
	] as const)("says why a %s control was %s", (kind, detail, summary) => {
		const result = toAxe(
			exploration({
				trigger: { ...TRIGGER, kind },
				step: null,
				scan: null,
				stopped: { reason: "not-eligible", detail },
			}),
		);

		expect(result.passes).toEqual([]);
		expect(summaries(result.incomplete)).toEqual([summary]);
	});

	it("says a disclosure that was already expanded was checked with the page, and gives no other advice", () => {
		const summary = (html: string) =>
			summaries(
				toAxe(
					exploration({
						trigger: { ...TRIGGER, html },
						step: null,
						scan: null,
						stopped: { reason: "not-eligible", detail: "not-collapsed" },
					}),
				).incomplete,
			);

		expect(summary('<button id="faq-1" aria-controls="faq-1-panel" aria-expanded="true">')).toEqual(
			[
				'This control already has aria-expanded="true", so what it reveals was on show and was checked with the rest of the page. It was not opened.',
			],
		);
		// Without aria-expanded, or with another value, it may open a dialog without saying so.
		for (const html of [
			'<button id="faq-1">',
			'<button id="faq-1" aria-expanded="mixed" data-x="aria-expanded=&quot;true&quot;">',
		]) {
			expect(summary(html)[0], html).toMatch(
				/--explore-kind dialog.*The content it reveals was not checked\.$/,
			);
		}
	});

	it.each([
		[
			"tab",
			"The tab did not become selected, or did not stay selected, after it was clicked. Check aria-selected and the visibility of its tab panel.",
		],
		[
			"dialog",
			"The dialog did not open or stay open. Check that the control shows a <dialog>, or an element whose role is dialog or alertdialog.",
		],
	] as const)("says how a %s did not open, and blames a blocked request", (kind, sentence) => {
		const opened = (blocked: BlockedSideEffects) =>
			summaries(
				toAxe(
					exploration({
						trigger: { ...TRIGGER, kind },
						scan: null,
						stopped: { reason: "did-not-open" },
						blocked,
					}),
				).incomplete,
			)[0];

		expect(opened(NOTHING_BLOCKED)).toBe(`${sentence} The content it reveals was not checked.`);
		expect(opened({ requests: [POST], requestCount: 1, popups: 0 })).toBe(
			`${sentence} 1 request it sent was blocked (it tried to send a POST request to https://a.test/track), which may be why. The content it reveals was not checked.`,
		);
	});

	it("names each check a tab or dialog left differing", () => {
		const [summary] = summaries(
			toAxe(
				exploration({
					restoration: {
						restored: false,
						mismatches: ["expanded", "selected", "dialog", "background", "url"],
					},
				}),
			).incomplete,
		);

		expect(summary).toBe(
			"After restoration, these values still differed: aria-expanded, which tab is selected, whether a dialog is shown, the page behind the dialog (inert, aria-hidden, overflow or pointer-events), the URL. The report includes findings from the partial scan.",
		);
	});

	it("names other controls the control collapsed and left collapsed", () => {
		const [summary] = summaries(
			toAxe(exploration({ restoration: { restored: false, mismatches: ["others", "focus"] } }))
				.incomplete,
		);

		expect(summary).toBe(
			"After restoration, these values still differed: aria-expanded on other controls it collapsed (such as another accordion item), focus. The report includes findings from the partial scan.",
		);
	});
});

const SECOND_STEP: ReproductionStep = {
	...STEP,
	selector: "#faq-q",
	name: "Question 3",
	text: "Open Question 3.",
	groupSignature: "dg1-1",
};

describe("folding several open states", () => {
	const fold = (load: AuditOutput, ...states: [AxeResults, ReproductionStep][]) =>
		states.reduce((merged, [found, step]) => withStateFindings(merged, found, step), load);

	it("attributes a finding to the first control that revealed it", () => {
		const shared = state({ violations: [rule("label", [node("#notice")])] });
		const merged = fold(output({}), [shared, STEP], [shared, SECOND_STEP]);

		expect(merged.violations[0]!.nodes).toEqual([
			expect.objectContaining({ target: ["#notice"], reproduce: [STEP] }),
		]);
	});

	it("keeps each control's own findings", () => {
		const merged = fold(
			output({}),
			[state({ violations: [rule("label", [node("#a")])] }), STEP],
			[state({ violations: [rule("label", [node("#b")])] }), SECOND_STEP],
		);

		expect(merged.violations[0]!.nodes.map((each) => (each as ReproducibleNode).reproduce)).toEqual(
			[[STEP], [SECOND_STEP]],
		);
	});

	it("keeps what two controls reveal at one selector when the page says each is new", () => {
		const first = node("input");
		const second = node("input");
		const merged = withStateFindings(
			withStateFindings(
				output({ violations: [rule("label", [node("input")])] }),
				state({ violations: [rule("label", [first])] }),
				STEP,
				new Map([[first, "new"]]),
			),
			state({ violations: [rule("label", [second])] }),
			SECOND_STEP,
			new Map([[second, "new"]]),
		);

		expect(merged.violations[0]!.nodes.map((each) => (each as ReproducibleNode).reproduce)).toEqual(
			[undefined, [STEP], [SECOND_STEP]],
		);
	});

	it("credits an element the page saw while an earlier control was open to that control", () => {
		const first = node("input");
		const again = node("div > input");
		const merged = withStateFindings(
			withStateFindings(
				output({}),
				state({ violations: [rule("label", [first])] }),
				STEP,
				new Map([[first, "new"]]),
			),
			state({ violations: [rule("label", [again])] }),
			SECOND_STEP,
			new Map([[again, "seen"]]),
		);

		expect(merged.violations[0]!.nodes).toEqual([{ ...first, reproduce: [STEP] }]);
	});

	it("folds an audit's output the same way", () => {
		const shared = output({ incomplete: [rule(FILENAME, [node("#photo")])] });
		const merged = fold(
			output({}),
			[shared as AxeResults, STEP],
			[shared as AxeResults, SECOND_STEP],
		);

		expect(merged.incomplete[0]!.nodes).toEqual([
			expect.objectContaining({ target: ["#photo"], reproduce: [STEP] }),
		]);
	});
});

const FAQ_CANDIDATE: DisclosureCandidate = {
	kind: "disclosure",
	selector: "#faq-q",
	html: `<button id="faq-q" class="faq-q" data-long="${"x".repeat(300)}">`,
	name: "Question 3",
	groupKey: "button|||faq-q|li|faq-item|faq-#",
	groupSignature: "dg1-1",
	groupSize: 5,
	place: { landmark: "main", heading: "FAQ" },
};

const DISCOVERY: DiscoveryEvidence = {
	found: 3,
	eligible: 2,
	candidates: 2,
	selected: 1,
	skipped: { "risky-name": 1 },
	skippedList: [
		{ kind: "disclosure", selector: "#delete", html: '<button id="delete">', reason: "risky-name" },
	],
};

/** The FAQ representative as a discovered control. */
function discovered(
	overrides: Partial<ExplorationResult<unknown>> = {},
	outcome: ControlOutcome = "explored",
	failed: FailedOpenStateAudit[] = [],
): ExploredControl<{ failed: FailedOpenStateAudit[] }> {
	const trigger = {
		selector: "#faq-q",
		html: "<button>",
		name: "Question 3",
		groupSignature: "dg1-1",
		kind: "disclosure" as const,
	};
	const entry = explored(
		{ ...exploration({ trigger, step: SECOND_STEP }), ...overrides },
		failed,
		outcome,
	);

	return {
		...entry,
		control: { selector: "#faq-q", expect: { groupSignature: "dg1-1", name: "Question 3" } },
		coverage: {
			...entry.coverage,
			selector: "#faq-q",
			groupSignature: "dg1-1",
			name: "Question 3",
		},
	};
}

function many(
	controls: ExploredControl<{ failed: FailedOpenStateAudit[] }>[],
	blocked: BlockedSideEffects = NOTHING_BLOCKED,
	discovery: DiscoveryEvidence | null = DISCOVERY,
) {
	return stateExplorerToAxe(
		{ controls, blocked },
		discovery,
		new Map([[FAQ_CANDIDATE.groupSignature, FAQ_CANDIDATE]]),
	);
}

function evidence(result: AuditOutput["passes"][number] | undefined, index = 0) {
	return result!.nodes[index]!.any[0]!.data;
}

describe("stateExplorerToAxe with several controls", () => {
	it("passes two clean controls as one entry with a node each", () => {
		const result = many([explored(exploration()), discovered()]);

		expect(result.incomplete).toEqual([]);
		expect(result.passes).toHaveLength(1);
		expect(result.passes[0]!.nodes.map((each) => each.target)).toEqual([
			["#ship-toggle"],
			["#faq-q"],
		]);
		expect(evidence(result.passes[0], 0).coverage.outcome).toBe("explored");
		expect(evidence(result.passes[0], 1).coverage.outcome).toBe("explored");
		expect(evidence(result.passes[0], 0).group).toBeNull();
		expect(evidence(result.passes[0], 1).group).toEqual({ signature: "dg1-1", size: 5 });
		expect(evidence(result.passes[0], 1).discovery).toEqual(DISCOVERY);
	});

	it("passes a clean control and puts one that did not open, with its blocked request, in review", () => {
		const result = many([
			explored(exploration()),
			discovered(
				{
					scan: null,
					stopped: { reason: "did-not-open" },
					blocked: { requests: [POST], requestCount: 1, popups: 0 },
				},
				"not-opened",
			),
		]);

		expect(result.passes[0]!.nodes).toHaveLength(1);
		expect(summaries(result.incomplete)[0]).toMatch(/may be why/);
	});

	it("passes a control that opened though a request was blocked", () => {
		const blocked = { requests: [POST], requestCount: 1, popups: 0 };
		const result = many([discovered({ blocked })]);

		expect(result.incomplete).toEqual([]);
		expect(evidence(result.passes[0]).blocked).toEqual(blocked);
	});

	it.each([
		[{ reason: "page-left-changed", by: "#sticky" } as const, /#sticky was not put back/],
		[{ reason: "after-popup-escaped", by: "#promo" } as const, /#promo opened a popup/],
	])("names the control that stopped the loop: %j", (stopped, wording) => {
		const result = many([
			discovered({ trigger: null, step: null, scan: null, stopped }, "not-reached"),
		]);
		const [summary] = summaries(result.incomplete);

		expect(summary).toMatch(wording);
		expect(summary).toMatch(/was not opened/);
		expect(evidence(result.incomplete[0]).coverage.outcome).toBe("not-reached");
	});

	it("puts requests blocked outside every window on every node and in no node's own list", () => {
		const outside = { requests: [POST], requestCount: 1, popups: 0 };
		const result = many([explored(exploration()), discovered()], outside);

		for (const index of [0, 1]) {
			expect(evidence(result.passes[0], index).blockedOutsideControls).toEqual(outside);
			expect(evidence(result.passes[0], index).blocked).toEqual(NOTHING_BLOCKED);
		}
	});

	it("names a control the time limit never reached by its selector and truncated candidate html", () => {
		const result = many([
			discovered(
				{ trigger: null, step: null, scan: null, stopped: { reason: "time-limit" } },
				"not-reached",
			),
		]);
		const node = result.incomplete[0]!.nodes[0]!;

		expect(node.target).toEqual(["#faq-q"]);
		expect(node.html.length).toBeLessThan(FAQ_CANDIDATE.html.length);
		expect(node.html).toContain("faq-q");
		expect(node.failureSummary).toMatch(/time limit was reached before this control/);
	});

	it("says a changed target was not clicked", () => {
		const result = many([
			discovered({ scan: null, stopped: { reason: "target-changed" } }, "target-changed"),
		]);

		expect(summaries(result.incomplete)[0]).toMatch(/page changed.*not clicked/);
	});

	it("reports a named control that matched nothing beside discovered ones", () => {
		const missing = explored(
			exploration({ trigger: null, step: null, scan: null, stopped: { reason: "not-found" } }),
			[],
			"not-opened",
		);
		const result = many([{ ...missing, control: { selector: "#gone" } }, discovered()]);
		const node = result.incomplete[0]!.nodes[0]!;

		expect(node.target).toEqual(["#gone"]);
		expect(node.html).toBe("");
		expect(node.failureSummary).toMatch(/nothing on the page matches/i);
		expect(result.passes[0]!.nodes).toHaveLength(1);
	});

	it("is inapplicable with no controls", () => {
		const result = many([]);

		expect(result.inapplicable.map((entry) => entry.id)).toEqual([STATE_EXPLORER_AUDIT_ID]);
		expect(result.passes).toEqual([]);
		expect(result.incomplete).toEqual([]);
	});

	it("is inconclusive when no control could be guarded", () => {
		const refused = {
			trigger: null,
			step: null,
			scan: null,
			stopped: { reason: "requests-unblockable" } as const,
		};
		const result = many([
			explored(exploration(refused), [], "not-opened"),
			discovered(refused, "not-opened"),
		]);

		expect(result.incomplete[0]!.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
		expect(result.incomplete[0]!.description).toMatch(/cannot block requests/);
	});

	it("reviews only the control whose reading audit failed", () => {
		const result = many([
			explored(exploration()),
			discovered({}, "explored", [{ id: FILENAME, message: "Gone." }]),
		]);

		expect(result.passes[0]!.nodes.map((each) => each.target)).toEqual([["#ship-toggle"]]);
		expect(evidence(result.incomplete[0]).failedAudits).toEqual([FILENAME]);
	});
});
