import type { DialogFocusResult, ExplorationResult } from "@a11y-pulse/state-explorer";
import { describe, expect, it } from "vitest";
import { dialogFocusManagementToAxe } from "./dialog-focus-management.js";

const OPENER = { kind: "trigger", selector: "#open" } as const;
const INSIDE = { kind: "inside", selector: "#name" } as const;
const BACKGROUND = { kind: "background", selector: "#next" } as const;
const DOCUMENT = { kind: "document", selector: "body" } as const;

function observed(
	changes: Partial<DialogFocusResult> = {},
	selector: string = OPENER.selector,
): ExplorationResult<unknown> {
	const trigger = {
		selector,
		html: `<button id="${selector.slice(1)}">`,
		name: "Preferences",
		groupSignature: "dlg1-1",
		kind: "dialog" as const,
	};

	return {
		trigger,
		step: {
			...trigger,
			action: "open",
			key: "Enter",
			role: "button",
			panelId: "preferences",
			text: "Focus Preferences and press Enter.",
			requestsBlocked: { count: 0, first: null },
		},
		scan: { private: "static-scan" },
		blocked: { requestCount: 0, requests: [], popups: 0 },
		stopped: null,
		restoration: { restored: true, mismatches: [] },
		dialogFocus: {
			modality: "aria",
			initial: INSIDE,
			afterTab: null,
			entry: "immediate",
			forward: "cycle",
			backward: "cycle",
			dismissedBy: "escape",
			returnedTo: OPENER,
			triggerPresent: true,
			keys: [
				{ key: "Enter", target: OPENER },
				{ key: "Tab", target: INSIDE },
				{ key: "Shift+Tab", target: INSIDE },
				{ key: "Escape", target: INSIDE },
			],
			interrupted: null,
			...changes,
		},
	};
}

describe("dialogFocusManagementToAxe", () => {
	it("groups confirmed focus order failures by opener and keeps the site's return before cleanup", () => {
		const missed = observed({ initial: OPENER, afterTab: BACKGROUND, entry: "missed" });
		const lost = observed({ returnedTo: DOCUMENT }, "#second");
		const output = dialogFocusManagementToAxe([missed, lost]);

		expect(output.violations).toMatchObject([
			{
				id: "dialog-focus-management",
				tags: expect.arrayContaining(["wcag2a", "wcag243"]),
				nodes: [
					{
						target: ["#open"],
						html: '<button id="open">',
						reproduce: [missed.step],
						failureSummary: expect.stringContaining("Tab"),
					},
					{
						target: ["#second"],
						failureSummary: expect.stringContaining("document"),
						any: [{ id: "dialog-focus-management-evidence", data: { returnedTo: DOCUMENT } }],
					},
				],
			},
		]);
		expect(output.violations[0]?.tags).not.toContain("wcag212");
		expect(output.incomplete).toEqual([]);
		expect(output.passes).toEqual([]);
	});

	it("keeps confirmed failures when the remaining checks run out of steps or time", () => {
		const output = dialogFocusManagementToAxe([
			observed({ interrupted: "step-limit", backward: "incomplete", returnedTo: DOCUMENT }),
			observed(
				{ entry: "missed", interrupted: "time-limit", dismissedBy: null, returnedTo: null },
				"#second",
			),
		]);

		expect(output.violations[0]?.nodes.map((node) => node.target)).toEqual([
			["#open"],
			["#second"],
		]);
		expect(output.incomplete).toEqual([]);
	});

	it("accepts immediate and next-Tab entry with a verified exit in the same run as a finding", () => {
		const output = dialogFocusManagementToAxe([
			observed({ modality: "native" }),
			observed({ initial: OPENER, afterTab: INSIDE, entry: "next-tab" }, "#second"),
			observed({ forward: "outside" }, "#third"),
		]);

		expect(output.passes[0]?.nodes.map((node) => node.target)).toEqual([["#open"], ["#second"]]);
		expect(output.passes[0]?.nodes[0]).not.toHaveProperty("failureSummary");
		expect(output.incomplete[0]?.nodes.map((node) => node.target)).toEqual([["#third"]]);
	});

	it.each([
		["modality is ambiguous", { modality: "ambiguous", entry: "missed" }],
		["a cycle is interrupted", { interrupted: "step-limit", backward: "incomplete" }],
		["a dialog is replaced", { interrupted: "dialog-changed", returnedTo: DOCUMENT }],
		["a Tab leaves the dialog", { forward: "outside", backward: "incomplete" }],
		["Shift+Tab leaves the dialog", { backward: "outside" }],
		["the opener disappears", { triggerPresent: false, returnedTo: DOCUMENT }],
		["focus moves to a possible successor", { returnedTo: BACKGROUND }],
		["a return is unobserved", { returnedTo: null }],
		["a close button provides the exit", { dismissedBy: "control" }],
		["no keyboard exit was established", { dismissedBy: null, returnedTo: null }],
	] as const)("asks for review when %s", (_scenario, changes) => {
		const output = dialogFocusManagementToAxe([observed(changes)]);

		expect(output.violations).toEqual([]);
		expect(output.passes).toEqual([]);
		expect(output.incomplete[0]?.nodes).toMatchObject([
			{ target: ["#open"], failureSummary: expect.any(String), any: [{ data: changes }] },
		]);
	});

	it("keeps the first blocked URL on the reproduction step and only counts in the focus evidence", () => {
		const result = observed({ dismissedBy: "control" });
		const first = { method: "POST", url: "https://example.test/first", navigation: false };
		result.step!.requestsBlocked = { count: 2, first };
		result.blocked = {
			requestCount: 2,
			popups: 1,
			requests: [first, { method: "POST", url: "https://example.test/second", navigation: false }],
		};
		const output = dialogFocusManagementToAxe([result]);
		const node = output.incomplete[0]?.nodes[0];

		expect(node?.failureSummary).toContain("Escape");
		expect(node).toMatchObject({ reproduce: [{ requestsBlocked: { count: 2, first } }] });
		expect(node?.any[0]?.data).toMatchObject({
			keys: result.dialogFocus?.keys,
			dismissedBy: "control",
			blocked: { requestCount: 2, popups: 1 },
		});
		expect(JSON.stringify(node?.any)).not.toContain(first.url);
		expect(JSON.stringify(output)).not.toMatch(/static-scan|example.test\/second/);
	});

	it("assigns no behavioural verdict to an unopened control or a non-modal dialog", () => {
		const output = dialogFocusManagementToAxe([
			{ ...observed(), dialogFocus: undefined, scan: null, stopped: { reason: "did-not-open" } },
			observed({ modality: "non-modal", forward: "outside" }),
		]);

		expect(output.passes).toEqual([]);
		expect(output.incomplete).toEqual([]);
		expect(output.violations).toEqual([]);
	});
});
