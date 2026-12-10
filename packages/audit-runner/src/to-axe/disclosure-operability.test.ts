import type {
	DisclosureOperabilityResult,
	DisclosureTrigger,
} from "@a11y-pulse/disclosure-operability-audit";
import { describe, expect, it } from "vitest";
import {
	DISCLOSURE_OPERABILITY_AUDIT_ID,
	DISCLOSURE_OPERABILITY_EVIDENCE_CHECK_ID,
	disclosureOperabilityToAxe,
} from "./disclosure-operability.js";

function trigger(overrides: Partial<DisclosureTrigger> = {}): DisclosureTrigger {
	return {
		selector: "#toggle",
		html: '<button id="toggle" aria-expanded="false">',
		role: null,
		expanded: "false",
		controls: "#panel",
		signals: [],
		keysTried: ["Enter", "Space"],
		attempts: [
			{
				key: "Enter",
				expandedBefore: "false",
				expandedAfter: "true",
				contentChanged: true,
				restoredBy: "Enter",
				requestBlocked: false,
			},
		],
		pointer: { click: null, hover: null },
		openedOnFocus: false,
		restored: true,
		blockedRequest: null,
		...overrides,
	};
}

function result(parts: Partial<DisclosureOperabilityResult> = {}): DisclosureOperabilityResult {
	const failed = parts.failed ?? [];
	const needsReview = parts.needsReview ?? [];
	const passed = parts.passed ?? [];

	return {
		failed,
		needsReview,
		passed,
		skipped: [],
		stopped: null,
		requestBlocking: "held",
		summary: {
			checked: failed.length + needsReview.length + passed.length,
			failed: failed.length,
			needsReview: needsReview.length,
			passed: passed.length,
			skipped: 0,
			unchecked: 0,
		},
		...parts,
	};
}

describe("disclosureOperabilityToAxe", () => {
	it("is inapplicable when no trigger was operated, even if some were skipped", () => {
		const output = disclosureOperabilityToAxe(
			result({
				skipped: [{ selector: "#shop", html: "<a>", reason: "navigating-link" }],
			}),
		);

		expect(output.inapplicable.map(({ id }) => id)).toEqual([DISCLOSURE_OPERABILITY_AUDIT_ID]);
		expect(output.violations).toEqual([]);
		expect(output.incomplete).toEqual([]);
		expect(output.passes).toEqual([]);
	});

	it("sorts failed, review and passed triggers into violations, incomplete and passes", () => {
		const output = disclosureOperabilityToAxe(
			result({
				failed: [trigger({ selector: "#a", signals: ["keyboard-inoperable"] })],
				needsReview: [trigger({ selector: "#b", signals: ["unresponsive"] })],
				passed: [trigger({ selector: "#c" })],
			}),
		);

		expect(output.violations[0]?.nodes.map(({ target }) => target)).toEqual([["#a"]]);
		expect(output.incomplete[0]?.nodes.map(({ target }) => target)).toEqual([["#b"]]);
		expect(output.passes[0]?.nodes.map(({ target }) => target)).toEqual([["#c"]]);
		expect(output.passes[0]?.nodes[0]).not.toHaveProperty("failureSummary");
		expect(output.violations[0]).toMatchObject({
			id: DISCLOSURE_OPERABILITY_AUDIT_ID,
			impact: "serious",
			tags: expect.arrayContaining(["wcag211", "wcag412"]),
		});
	});

	it("names the keys pressed and the pointer action that did work", () => {
		const output = disclosureOperabilityToAxe(
			result({
				failed: [
					trigger({ signals: ["keyboard-inoperable"], pointer: { click: true, hover: null } }),
					trigger({
						signals: ["keyboard-inoperable"],
						keysTried: ["Enter"],
						pointer: { click: false, hover: true },
					}),
					trigger({
						signals: ["not-focusable"],
						keysTried: [],
						pointer: { click: true, hover: null },
					}),
				],
			}),
		);
		const summaries = output.violations[0]?.nodes.map(({ failureSummary }) => failureSummary);

		expect(summaries?.[0]).toContain(
			"opens with a click but pressing Enter and Space does nothing",
		);
		expect(summaries?.[1]).toContain("opens with hovering but pressing Enter does nothing");
		expect(summaries?.[2]).toContain("opens with a click but cannot receive keyboard focus");
	});

	it("tells a stale aria-expanded from a missing one", () => {
		const output = disclosureOperabilityToAxe(
			result({
				failed: [
					trigger({ signals: ["state-not-exposed"] }),
					trigger({ signals: ["state-not-exposed"], expanded: null }),
				],
			}),
		);

		expect(output.violations[0]?.nodes[0]?.failureSummary).toContain('aria-expanded stays "false"');
		expect(output.violations[0]?.nodes[1]?.failureSummary).toContain("has no aria-expanded");
	});

	it("joins the message for every signal on a trigger", () => {
		const output = disclosureOperabilityToAxe(
			result({
				needsReview: [trigger({ signals: ["space-inoperable", "pointer-only-close"] })],
			}),
		);
		const summary = output.incomplete[0]?.nodes[0]?.failureSummary;

		expect(summary).toContain("not with Space");
		expect(summary).toContain("only a click closed");
	});

	it("reports a navigation as incomplete, saying later controls were not checked", () => {
		const output = disclosureOperabilityToAxe(
			result({
				stopped: "navigated",
				needsReview: [trigger({ signals: ["navigated"], restored: false })],
			}),
		);

		expect(output.incomplete[0]?.nodes[0]?.failureSummary).toContain(
			"the controls after it were not checked",
		);
	});

	it("says when a form submission or a navigation was stopped", () => {
		const output = disclosureOperabilityToAxe(
			result({
				needsReview: [
					trigger({ selector: "#apply", signals: ["submit-blocked"] }),
					trigger({ selector: "#go", signals: ["navigation-blocked"] }),
				],
			}),
		);
		const [submit, navigation] = output.incomplete[0]?.nodes ?? [];

		expect(submit?.failureSummary).toContain("tried to submit a form, which was stopped");
		expect(navigation?.failureSummary).toContain("tried to load another page, which was stopped");
		expect(output.violations).toEqual([]);
	});

	it("says a control left open may have taken focus", () => {
		const output = disclosureOperabilityToAxe(
			result({ needsReview: [trigger({ signals: ["not-restored"], restored: false })] }),
		);

		expect(output.incomplete[0]?.nodes[0]?.failureSummary).toContain("was left open");
	});

	it("names the other control it collapsed and left collapsed, without saying it was left open", () => {
		const output = disclosureOperabilityToAxe(
			result({
				needsReview: [
					trigger({
						signals: ["pointer-only-close"],
						restored: false,
						leftCollapsed: ["#basket-toggle"],
					}),
				],
			}),
		);
		const summary = output.incomplete[0]?.nodes[0]?.failureSummary;

		expect(summary).toBe(
			"Once opened with the keyboard, only a click closed this control again. Check that the same key or Escape closes it. Operating this control collapsed another, #basket-toggle, which could not be expanded again and was left collapsed.",
		);
		expect(summary).not.toContain("left open");
	});

	it("names every other control it left collapsed", () => {
		const output = disclosureOperabilityToAxe(
			result({
				failed: [
					trigger({
						signals: ["state-not-exposed"],
						restored: false,
						leftCollapsed: ["#a", "#b", "#c"],
					}),
				],
			}),
		);

		expect(output.violations[0]?.nodes[0]?.failureSummary).toContain(
			"Operating this control collapsed others, #a, #b and #c, which could not be expanded again and were left collapsed.",
		);
	});

	it("keeps a control that works as a pass when only another it collapsed was left changed", () => {
		const output = disclosureOperabilityToAxe(
			result({ passed: [trigger({ restored: false, leftCollapsed: ["#basket-toggle"] })] }),
		);
		const node = output.passes[0]?.nodes[0];

		expect(node).not.toHaveProperty("failureSummary");
		expect(node?.any[0]?.data).toMatchObject({
			restored: false,
			leftCollapsed: ["#basket-toggle"],
		});
	});

	it("attaches what each key press changed as evidence", () => {
		const item = trigger({ signals: ["state-not-exposed"] });
		const output = disclosureOperabilityToAxe(result({ failed: [item] }));

		expect(output.violations[0]?.nodes[0]?.any).toEqual([
			{
				id: DISCLOSURE_OPERABILITY_EVIDENCE_CHECK_ID,
				impact: "serious",
				message: "What each key press changed",
				data: {
					signals: ["state-not-exposed"],
					expanded: "false",
					controls: "#panel",
					keysTried: ["Enter", "Space"],
					attempts: item.attempts,
					pointer: { click: null, hover: null },
					openedOnFocus: false,
					restored: true,
					blockedRequest: null,
				},
			},
		]);
	});

	it("says when a request was stopped and nothing else changed, and keeps the request as evidence", () => {
		const blockedRequest = { method: "POST", url: "https://shop.test/track", navigation: false };
		const output = disclosureOperabilityToAxe(
			result({ needsReview: [trigger({ signals: ["request-blocked"], blockedRequest })] }),
		);
		const node = output.incomplete[0]?.nodes[0];

		expect(node?.failureSummary).toBe(
			"Activating this control tried to send a request, which was stopped, and nothing else changed. Check whether it opens once that request completes.",
		);
		expect(node?.any[0]?.data).toMatchObject({ blockedRequest });
	});

	it("is inconclusive when it was required to block requests and could not", () => {
		const output = disclosureOperabilityToAxe(
			result({
				stopped: "requests-unblockable",
				requestBlocking: "unavailable",
				summary: { checked: 0, failed: 0, needsReview: 0, passed: 0, skipped: 0, unchecked: 3 },
			}),
		);

		expect(output.inapplicable).toEqual([]);
		expect(output.incomplete).toHaveLength(1);
		expect(output.incomplete[0]?.description).toContain(
			"requests could not be blocked on this page and requireRequestBlocking was set, so the 3 disclosure triggers found were not operated",
		);
	});

	it("says a window the adaptor could not stop may have sent a request", () => {
		const output = disclosureOperabilityToAxe(
			result({ needsReview: [trigger({ signals: ["popup-escaped"] })] }),
		);

		expect(output.incomplete[0]?.nodes[0]?.failureSummary).toMatch(
			/opened a window .* could not stop, so a request .* may have been sent/,
		);
	});

	it("is inconclusive when a window escaped while it was required to block requests", () => {
		const output = disclosureOperabilityToAxe(
			result({
				needsReview: [trigger({ signals: ["popup-escaped"] })],
				stopped: "popup-escaped",
				summary: { checked: 1, failed: 0, needsReview: 1, passed: 0, skipped: 0, unchecked: 2 },
			}),
		);

		expect(output.incomplete).toHaveLength(1);
		expect(output.incomplete[0]?.nodes).toEqual([]);
		expect(output.incomplete[0]?.description).toContain(
			"a disclosure opened a window the browser adaptor could see but not stop, so a request may have been sent, and requireRequestBlocking was set, so the audit stopped there and the other 2 disclosure triggers found were not operated",
		);
	});

	it("is still inapplicable when it was required to block requests on a page with no triggers", () => {
		const output = disclosureOperabilityToAxe(
			result({ stopped: "requests-unblockable", requestBlocking: "unavailable" }),
		);

		expect(output.inapplicable.map(({ id }) => id)).toEqual([DISCLOSURE_OPERABILITY_AUDIT_ID]);
	});
});
