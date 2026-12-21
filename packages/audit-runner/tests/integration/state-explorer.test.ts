import {
	describeEachEngine,
	type EnginePage,
	type FixtureServer,
	startFixtureServer,
} from "@a11y-pulse/integration-harness";
import {
	type Discovery,
	discoverControls,
	discoverDisclosures,
	selectControls,
	selectDisclosures,
	stableHash,
} from "@a11y-pulse/state-explorer";
import type { NodeResult, Result } from "axe-core";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AUDIT_FAILED_TAG } from "../../src/audit-failure";
import { runAxeCore } from "../../src/axe-core";
import {
	type AuditAdaptors,
	type AuditRunnerOptions,
	type AuditRunnerResult,
	runAllAudits,
	type StateExplorerDiscoverOptions,
} from "../../src/run-audits";
import { AUDIT_INCONCLUSIVE_TAG } from "../../src/to-axe/audit-output";
import { DIALOG_FOCUS_MANAGEMENT_AUDIT_ID } from "../../src/to-axe/dialog-focus-management";
import { DISCLOSURE_OPERABILITY_AUDIT_ID } from "../../src/to-axe/disclosure-operability";
import { FILENAME_ALT_TEXT_AUDIT_ID } from "../../src/to-axe/filename-alt-text";
import { FOCUS_ORDER_AUDIT_ID } from "../../src/to-axe/focus-order";
import { MOVING_CONTENT_AUDIT_ID } from "../../src/to-axe/moving-content";
import { ORPHANED_TAB_ROLES_AUDIT_ID } from "../../src/to-axe/orphaned-tab-roles";
import { REFLOW_AUDIT_ID } from "../../src/to-axe/reflow";
import { STATE_EXPLORER_AUDIT_ID } from "../../src/to-axe/state-explorer";
import { SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID } from "../../src/to-axe/suspicious-accessible-name";
import { AXE_ONLY, EXPLORER_AND_DIALOG_FOCUS, EXPLORER_ONLY } from "../helpers/skip";
import { adaptors } from "./helpers/adaptors";

const SETTLE_MS = 200;
const SELECTOR = "#ship-toggle";
const STEP = expect.objectContaining({
	action: "open",
	selector: SELECTOR,
	name: "Shipping",
	text: "Open Shipping.",
	groupSignature: expect.stringMatching(/^dg1-[0-9a-f]{14}$/),
	role: "button",
	panelId: "ship",
	requestsBlocked: expect.objectContaining({ count: expect.any(Number) }),
});

const RUN_BUDGET_MS = 800;

let server: FixtureServer;

beforeAll(async () => {
	server = await startFixtureServer(new URL("fixtures", import.meta.url));
});

afterAll(async () => {
	await server.close();
});

function settle(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function allPosts(): number {
	return server.requests.filter((request) => request.method === "POST").length;
}

function posts(path: string): number {
	return server.requests.filter((request) => request.method === "POST" && request.path === path)
		.length;
}

async function load(page: EnginePage<AuditAdaptors>, fixture: string): Promise<void> {
	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
}

function explore(
	page: EnginePage<AuditAdaptors>,
	options: AuditRunnerOptions = {},
): Promise<AuditRunnerResult> {
	return runAllAudits(page.adaptor, {
		skip: [MOVING_CONTENT_AUDIT_ID],
		stateExplorer: { allow: SELECTOR },
		...options,
	});
}

function entries(result: AuditRunnerResult, id: string): Result[] {
	return [result.violations, result.incomplete, result.passes, result.inapplicable]
		.flat()
		.filter((entry) => entry.id === id);
}

function nodesWithReproduce(result: AuditRunnerResult): NodeResult[] {
	return [result.violations, result.incomplete, result.passes, result.inapplicable]
		.flat()
		.flatMap((entry) => entry.nodes)
		.filter((node) => "reproduce" in node);
}

function labelNodes(result: AuditRunnerResult, target: string): NodeResult[] {
	return result.violations
		.filter((entry) => entry.id === "label")
		.flatMap((entry) => entry.nodes)
		.filter((node) => node.target.join() === target);
}

/** Each audit's defect shown at load, and its twin the Shipping panel mounts when opened. */
const READING_DEFECTS = [
	{ audit: FILENAME_ALT_TEXT_AUDIT_ID, outside: "#basket-photo", inside: "#parcel-photo" },
	{
		audit: SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID,
		outside: "#apply_coupon_btn",
		inside: "#calc_shipping_btn",
	},
	{ audit: ORPHANED_TAB_ROLES_AUDIT_ID, outside: "#offers", inside: "#rates" },
];

function findingNodes(result: AuditRunnerResult, id: string, target: string): NodeResult[] {
	return [result.violations, result.incomplete]
		.flat()
		.filter((entry) => entry.id === id)
		.flatMap((entry) => entry.nodes)
		.filter((node) => node.target.join() === target);
}

/** Whether the explorer installed its popup guard, the first thing it does in the page. */
function explorerGuarded(calls: readonly unknown[][]): boolean {
	return calls.some(([fn]) => typeof fn === "function" && fn.name === "guardPopupsScript");
}

function triggerExpanded(): string | null {
	return document.getElementById("ship-toggle")!.getAttribute("aria-expanded");
}

function slowScans(): number {
	return (window as unknown as { __slowScans?: number }).__slowScans ?? 0;
}

function interactions(): Record<string, string[]> {
	return (window as unknown as { __interactions: Record<string, string[]> }).__interactions;
}

function clickTrigger(): void {
	document.getElementById("ship-toggle")!.click();
}

describeEachEngine<AuditAdaptors>(
	"runAllAudits with the state explorer (integration)",
	{ adaptor: adaptors, viewport: { width: 1280, height: 800 } },
	(engine) => {
		it("finds the hidden defect", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/shipping.html");
				const result = await explore(page);

				expect(result.violations.filter((entry) => entry.id === "label")).toHaveLength(1);
				expect(labelNodes(result, "#postcode")).toEqual([
					expect.objectContaining({ reproduce: [STEP] }),
				]);

				const outside = labelNodes(result, "#coupon");

				expect(outside).toHaveLength(1);
				expect(outside[0]).not.toHaveProperty("reproduce");
				expect(nodesWithReproduce(result)).toHaveLength(1);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");
			} finally {
				await page.close();
			}
		});

		it("finds what the reading audits flag only once the panel is open", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/shipping-details.html");
				const result = await explore(page);

				for (const { audit, outside, inside } of READING_DEFECTS) {
					const atLoad = findingNodes(result, audit, outside);

					expect(atLoad, audit).toHaveLength(1);
					expect(atLoad[0], audit).not.toHaveProperty("reproduce");
					expect(findingNodes(result, audit, inside), audit).toEqual([
						expect.objectContaining({ reproduce: [STEP] }),
					]);
				}

				expect(entries(result, STATE_EXPLORER_AUDIT_ID)[0]?.nodes[0]?.any[0]?.data).toMatchObject({
					stopped: null,
					restoration: { restored: true },
				});
			} finally {
				await page.close();
			}
		});

		it("reports nothing new when the panel is clean", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/shipping-fixed.html");
				const result = await explore(page);

				expect(labelNodes(result, "#coupon")).toHaveLength(1);
				expect(nodesWithReproduce(result)).toEqual([]);

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.passes).toContain(entry);
				expect(entry?.nodes.map((node) => node.target)).toEqual([[SELECTOR]]);
			} finally {
				await page.close();
			}
		});

		it("blocks side effects before they happen, and still reports what the panel hides", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/posts-on-open.html");
				await page.adaptor.browser.evaluate(clickTrigger);
				await settle();

				expect(posts("/track")).toBe(1);

				await load(page, "state-explorer/posts-on-open.html");
				const result = await explore(page);
				await settle();

				expect(allPosts()).toBe(0);

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);
				const data = entry?.nodes[0]?.any[0]?.data;

				expect(result.passes).toContain(entry);
				expect(data.stopped).toBeNull();
				expect(data.restoration).toEqual({ restored: true, mismatches: [] });
				expect(data.blocked.requests[0]).toEqual({
					method: "POST",
					url: expect.stringMatching(/\/track$/),
					navigation: false,
				});
				expect(labelNodes(result, "#postcode")).toEqual([
					expect.objectContaining({ reproduce: [STEP] }),
				]);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");
				expect(
					entries(result, DISCLOSURE_OPERABILITY_AUDIT_ID)
						.flatMap((audit) => audit.nodes)
						.map((node) => node.target),
				).not.toContainEqual([SELECTOR]);
			} finally {
				await page.close();
			}
		});

		it("says a blocked request may be why a control did not open", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/opens-after-post.html");
				await page.adaptor.browser.evaluate(clickTrigger);
				await settle();

				expect(posts("/track")).toBe(1);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("true");

				await load(page, "state-explorer/opens-after-post.html");
				const result = await explore(page);
				await settle();

				expect(allPosts()).toBe(0);

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.nodes[0]?.any[0]?.data.stopped).toEqual({ reason: "did-not-open" });
				expect(entry?.nodes[0]?.failureSummary).toMatch(
					/1 request it sent was blocked \(it tried to send a POST request to \S+\/track\), which may be why\./,
				);
				expect(nodesWithReproduce(result)).toEqual([]);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");
			} finally {
				await page.close();
			}
		});

		it("reports a partial run", async () => {
			const page = await engine.newPage();
			const onWarning = vi.fn();

			try {
				await load(page, "state-explorer/sticky.html");
				const result = await explore(page, { onWarning });

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.nodes[0]?.any[0]?.data.restoration.restored).toBe(false);
				expect(labelNodes(result, "#postcode")).toEqual([
					expect.objectContaining({ reproduce: [STEP] }),
				]);
				expect(onWarning).toHaveBeenCalledWith(expect.stringContaining("partial run"));
			} finally {
				await page.close();
			}
		});

		it("reports no match as inconclusive", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/shipping.html");
				const result = await explore(page, { stateExplorer: { allow: "#missing" } });

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
				expect(nodesWithReproduce(result)).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("reports a selector the page cannot parse as an audit that could not run", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/posts-on-open.html");
				const result = await explore(page, { stateExplorer: { allow: "#ship-toggle[" } });

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.tags).toContain(AUDIT_FAILED_TAG);

				server.requests.length = 0;
				await page.adaptor.browser.evaluate(clickTrigger);
				await settle();

				expect(posts("/track")).toBe(1);
			} finally {
				await page.close();
			}
		});

		it("does not explore once the disclosure audit has left another disclosure open", async () => {
			const page = await engine.newPage();
			const evaluate = vi.spyOn(page.adaptor.browser, "evaluate");

			try {
				await load(page, "state-explorer/other-left-open.html");
				const result = await explore(page);

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
				expect(entry?.description).toContain("#gift-toggle");
				expect(explorerGuarded(evaluate.mock.calls)).toBe(false);
				expect(nodesWithReproduce(result)).toEqual([]);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");
			} finally {
				await page.close();
			}
		});

		it("does not explore when the page-load axe scan fails", async () => {
			const page = await engine.newPage();
			const evaluate = vi.spyOn(page.adaptor.browser, "evaluate");

			try {
				await load(page, "state-explorer/shipping.html");
				const result = await explore(page, {
					axe: { runOnly: { type: "rule", values: ["unknown-test-rule"] } },
				});

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
				expect(entry?.description).toContain("axe-core did not complete at page load");
				expect(explorerGuarded(evaluate.mock.calls)).toBe(false);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");
			} finally {
				await page.close();
			}
		});

		it("keeps the disclosure audit off the control when the page-load axe scan fails", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/posts-on-open.html");
				await page.adaptor.browser.evaluate(clickTrigger);
				await settle();

				expect(posts("/track")).toBe(1);

				await load(page, "state-explorer/posts-on-open.html");
				const result = await explore(page, {
					axe: { runOnly: { type: "rule", values: ["unknown-test-rule"] } },
				});
				await settle();

				expect(allPosts()).toBe(0);
				expect(
					entries(result, DISCLOSURE_OPERABILITY_AUDIT_ID)
						.flatMap((audit) => audit.nodes)
						.map((node) => node.target),
				).not.toContainEqual([SELECTOR]);

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(result.incomplete).toContain(entry);
				expect(entry?.tags).toContain(AUDIT_INCONCLUSIVE_TAG);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");
			} finally {
				await page.close();
			}
		});

		it("keeps the disclosure audit off a control the caller excluded as well as the explored one", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/billing-and-shipping.html");
				const result = await explore(page, {
					skip: EXPLORER_ONLY.filter((id) => id !== DISCLOSURE_OPERABILITY_AUDIT_ID),
					disclosureOperability: { exclude: "#billing-toggle" },
				});

				expect(await page.adaptor.browser.evaluate(interactions)).toEqual({
					"billing-toggle": [],
					"ship-toggle": ["click", "click"],
				});
				expect(entries(result, DISCLOSURE_OPERABILITY_AUDIT_ID)).not.toEqual([]);

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(entry?.nodes[0]?.any[0]?.data).toMatchObject({
					stopped: null,
					restoration: { restored: true },
				});
			} finally {
				await page.close();
			}
		});

		it("still checks keyboard operation when state exploration is skipped", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/shipping.html");
				const result = await explore(page, {
					skip: [MOVING_CONTENT_AUDIT_ID, STATE_EXPLORER_AUDIT_ID],
				});

				expect(
					entries(result, DISCLOSURE_OPERABILITY_AUDIT_ID)
						.flatMap((audit) => audit.nodes)
						.map((node) => node.target),
				).toContainEqual([SELECTOR]);
				expect(entries(result, STATE_EXPLORER_AUDIT_ID)).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("lets a scan that outlives the run's budget finish, and the disclosure close, before returning", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/slow-open-scan.html");
				const result = await explore(page, { skip: EXPLORER_ONLY, maxDuration: RUN_BUDGET_MS });

				expect(await page.adaptor.browser.evaluate(slowScans)).toBe(1);
				expect(await page.adaptor.browser.evaluate(triggerExpanded)).toBe("false");

				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(entry?.nodes[0]?.any[0]?.data).toMatchObject({
					stopped: { reason: "time-limit" },
					restoration: { restored: true },
				});
				expect(labelNodes(result, "#postcode")).toEqual([
					expect.objectContaining({ reproduce: [STEP] }),
				]);
			} finally {
				await page.close();
			}
		});

		it("does nothing unless asked", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "kitchen-sink.html");
				const baseline = await runAllAudits(page.adaptor, { skip: EXPLORER_ONLY });

				await load(page, "state-explorer/shipping.html");
				const evaluate = vi.spyOn(page.adaptor.browser, "evaluate");
				const result = await runAllAudits(page.adaptor, { skip: EXPLORER_ONLY });

				expect(entries(result, STATE_EXPLORER_AUDIT_ID)).toEqual([]);
				expect(nodesWithReproduce(result)).toEqual([]);
				expect(explorerGuarded(evaluate.mock.calls)).toBe(false);
				expect(Object.keys(result).sort()).toEqual(Object.keys(baseline).sort());
			} finally {
				await page.close();
			}
		});
	},
);

const FAQ_NAMES = ["Question 1", "Question 2", "Question 3", "Question 4", "Question 5"];

function lowestHash(names: readonly string[]): string {
	return names.reduce((best, name) => (stableHash(name) < stableHash(best) ? name : best));
}

function autoExplore(
	page: EnginePage<AuditAdaptors>,
	discover: StateExplorerDiscoverOptions,
	options: AuditRunnerOptions = {},
): Promise<AuditRunnerResult> {
	return runAllAudits(page.adaptor, {
		skip: [MOVING_CONTENT_AUDIT_ID],
		stateExplorer: { discover },
		...options,
	});
}

/** Every `state-explorer` node with its evidence, passed or not. */
function explorerNodes(result: AuditRunnerResult) {
	return entries(result, STATE_EXPLORER_AUDIT_ID)
		.flatMap((entry) => entry.nodes)
		.map((node) => ({ node, data: node.any[0]?.data }));
}

function nodesOf(result: AuditRunnerResult, id: string): NodeResult[] {
	return [result.violations, result.incomplete]
		.flat()
		.filter((entry) => entry.id === id)
		.flatMap((entry) => entry.nodes);
}

function reproduceOf(node: NodeResult | undefined) {
	return (node as (NodeResult & { reproduce?: Record<string, unknown>[] }) | undefined)
		?.reproduce?.[0];
}

function allCollapsed(): boolean {
	return Array.from(document.querySelectorAll("[aria-expanded]")).every(
		(trigger) => trigger.getAttribute("aria-expanded") === "false",
	);
}

function clickById(id: string): void {
	document.getElementById(id)!.click();
}

async function discoverOn(page: EnginePage<AuditAdaptors>, fixture: string): Promise<Discovery> {
	await load(page, fixture);

	return discoverDisclosures(page.adaptor.browser);
}

function signatureOf(discovery: Discovery, html: string): string {
	return discovery.candidates.find((candidate) => candidate.html.includes(html))!.groupSignature;
}

describeEachEngine<AuditAdaptors>(
	"runAllAudits exploring the page's own disclosures (integration)",
	{ adaptor: adaptors, viewport: { width: 1280, height: 800 } },
	(engine) => {
		it("explores one control per group and attributes each finding", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/faq.html");
				const result = await autoExplore(page, {}, { skip: EXPLORER_ONLY });
				const faq = nodesOf(result, "label");
				const shipping = nodesOf(result, "image-alt");
				const explored = explorerNodes(result);
				const representative = lowestHash(FAQ_NAMES);

				expect(faq).toHaveLength(1);
				expect(reproduceOf(faq[0])).toMatchObject({
					name: representative,
					groupSignature: expect.stringMatching(/^dg1-/),
					role: "button",
					panelId: `faq-${representative.slice(-1)}`,
				});
				expect(shipping).toHaveLength(1);
				expect(reproduceOf(shipping[0])).toMatchObject({ name: "Shipping", panelId: "ship" });
				expect(entries(result, STATE_EXPLORER_AUDIT_ID).map((entry) => entry.nodes.length)).toEqual(
					[2],
				);
				expect(result.passes).toContain(entries(result, STATE_EXPLORER_AUDIT_ID)[0]);
				expect(explored.map(({ data }) => data.coverage.outcome)).toEqual(["explored", "explored"]);
				expect(
					explored.find(({ data }) => data.coverage.name === representative)?.data.group.size,
				).toBe(5);
				expect(await page.adaptor.browser.evaluate(allCollapsed)).toBe(true);
			} finally {
				await page.close();
			}
		});

		it("selects the same groups on every run", async () => {
			const page = await engine.newPage();

			try {
				const discovery = await discoverOn(page, "state-explorer/faq.html");
				const [expected] = selectDisclosures(discovery.candidates, { max: 1 });

				for (let run = 0; run < 3; run++) {
					await load(page, "state-explorer/faq.html");
					const explored = explorerNodes(
						await autoExplore(page, { max: 1 }, { skip: EXPLORER_ONLY }),
					);

					expect(explored.map(({ data }) => data.coverage.groupSignature)).toEqual([
						expected!.groupSignature,
					]);
					expect(explored[0]?.data.discovery).toMatchObject({ candidates: 2, selected: 1 });
				}
			} finally {
				await page.close();
			}
		});

		it("uses the caller's skip and keep", async () => {
			const page = await engine.newPage();

			try {
				const discovery = await discoverOn(page, "state-explorer/faq.html");
				const shipping = signatureOf(discovery, "ship-toggle");
				const faq = signatureOf(discovery, "faq-q");
				const unknown = "dg1-00000000000000";
				const exploredGroups = async (discover: StateExplorerDiscoverOptions) => {
					await load(page, "state-explorer/faq.html");

					return explorerNodes(await autoExplore(page, discover, { skip: EXPLORER_ONLY })).map(
						({ data }) => data.coverage.groupSignature,
					);
				};

				expect(await exploredGroups({ max: 1, keep: [shipping] })).toEqual([shipping]);
				expect(await exploredGroups({ max: 2, skip: [faq, unknown] })).toEqual([shipping]);
				expect((await exploredGroups({ max: 2, keep: [unknown] })).sort()).toEqual(
					[faq, shipping].sort(),
				);
				await expect(autoExplore(page, { max: 1, keep: [faq, shipping] })).rejects.toThrow(
					RangeError,
				);
			} finally {
				await page.close();
			}
		});

		it("keeps the caller's representatives", async () => {
			const page = await engine.newPage();

			try {
				const discovery = await discoverOn(page, "state-explorer/faq.html");
				const faq = signatureOf(discovery, "faq-q");
				const kept = FAQ_NAMES.find((name) => name !== lowestHash(FAQ_NAMES))!;
				const representative = async (name: string) => {
					await load(page, "state-explorer/faq.html");
					const result = await autoExplore(
						page,
						{ max: 2, previousRepresentatives: { [faq]: name } },
						{ skip: EXPLORER_ONLY },
					);

					return reproduceOf(nodesOf(result, "label")[0])?.name;
				};

				expect(await representative(kept)).toBe(kept);
				expect(await representative("Nobody")).toBe(lowestHash(FAQ_NAMES));
			} finally {
				await page.close();
			}
		});

		it("never clicks a risky-named control", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/risky.html");
				await page.adaptor.browser.evaluate(clickById, "delete");
				await settle();

				expect(posts("/delete")).toBe(1);

				await load(page, "state-explorer/risky.html");
				const result = await autoExplore(
					page,
					{},
					{
						skip: [MOVING_CONTENT_AUDIT_ID, DISCLOSURE_OPERABILITY_AUDIT_ID],
					},
				);
				await settle();

				expect(posts("/delete")).toBe(0);
				expect(explorerNodes(result)).toEqual([]);
				expect(entries(result, STATE_EXPLORER_AUDIT_ID)[0]?.id).toBe(STATE_EXPLORER_AUDIT_ID);
				expect(result.inapplicable.map((entry) => entry.id)).toContain(STATE_EXPLORER_AUDIT_ID);
			} finally {
				await page.close();
			}
		});

		it("attributes a shared finding to the first control", async () => {
			const page = await engine.newPage();

			try {
				const discovery = await discoverOn(page, "state-explorer/shared-notice.html");
				const [first] = selectDisclosures(discovery.candidates, { max: 2 });
				await load(page, "state-explorer/shared-notice.html");
				const result = await autoExplore(page, {});
				const notice = nodesOf(result, "label");

				expect(notice).toHaveLength(1);
				expect(reproduceOf(notice[0])?.name).toBe(first!.name);
				expect(explorerNodes(result)).toHaveLength(2);
			} finally {
				await page.close();
			}
		});

		it("explores a control whose request was blocked and carries on", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/posts-then-clean.html");
				await page.adaptor.browser.evaluate(clickTrigger);
				await settle();

				expect(posts("/track")).toBe(1);

				await load(page, "state-explorer/posts-then-clean.html");
				const result = await autoExplore(page, {});
				await settle();

				expect(allPosts()).toBe(0);

				const explored = explorerNodes(result);
				const shipping = explored.find(({ node }) => node.target.join() === SELECTOR);

				expect(explored.map(({ data }) => data.coverage.outcome)).toEqual(["explored", "explored"]);
				expect(result.passes).toContain(entries(result, STATE_EXPLORER_AUDIT_ID)[0]);
				expect(shipping?.data.blocked.requests[0]?.url).toMatch(/\/track$/);
				expect(reproduceOf(labelNodes(result, "#postcode")[0])?.requestsBlocked).toMatchObject({
					count: 1,
				});
				expect(labelNodes(result, "#card-name")).toHaveLength(1);
			} finally {
				await page.close();
			}
		});

		it("stops after a control it cannot put back", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/sticky-then-more.html");
				const onWarning = vi.fn();
				const result = await runAllAudits(page.adaptor, {
					skip: [MOVING_CONTENT_AUDIT_ID],
					stateExplorer: { allow: SELECTOR, discover: {} },
					onWarning,
				});
				const explored = explorerNodes(result);

				expect(explored.map(({ data }) => data.coverage.outcome)).toEqual([
					"not-restored",
					"not-reached",
				]);
				expect(explored[1]?.data.stopped).toEqual({ reason: "page-left-changed", by: SELECTOR });
				expect(result.incomplete).toContain(entries(result, STATE_EXPLORER_AUDIT_ID)[0]);
				expect(onWarning).toHaveBeenCalledTimes(1);
			} finally {
				await page.close();
			}
		});

		it("explores the named control first and does not count it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/faq.html");
				const result = await autoExplore(
					page,
					{ max: 1 },
					{
						skip: EXPLORER_ONLY,
						stateExplorer: { allow: SELECTOR, discover: { max: 1 } },
					},
				);
				const explored = explorerNodes(result);

				expect(explored.map(({ node }) => node.target.join())).toEqual([
					SELECTOR,
					expect.stringContaining("faq"),
				]);
				expect(explored[0]?.data.group).toBeNull();
				expect(explored[1]?.data.group.size).toBe(5);
			} finally {
				await page.close();
			}
		});

		it("never runs discovery unless asked", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/faq.html");
				const evaluate = vi.spyOn(page.adaptor.browser, "evaluate");
				await runAllAudits(page.adaptor, {
					skip: EXPLORER_ONLY,
					stateExplorer: { allow: SELECTOR },
				});
				await runAllAudits(page.adaptor, { skip: EXPLORER_ONLY });

				expect(evaluate.mock.calls.some(([fn]) => fn.name === "discoverScript")).toBe(false);
			} finally {
				await page.close();
			}
		});
	},
);

const TAB_STEP = expect.objectContaining({
	action: "select",
	kind: "tab",
	selector: "#tab-specs",
	name: "Specs",
	text: "Select the Specs tab.",
	groupSignature: expect.stringMatching(/^tg1-[0-9a-f]{14}$/),
	role: "tab",
	panelId: "panel-specs",
});

const DIALOG_STEP = expect.objectContaining({
	action: "open",
	kind: "dialog",
	selector: "#help-opener",
	name: "Help",
	text: "Open Help.",
	groupSignature: expect.stringMatching(/^dlg1-[0-9a-f]{14}$/),
	role: "button",
	panelId: "help",
});

function tabSelections(): number {
	return (window as unknown as { __tabSelections: number }).__tabSelections;
}

function helpOpened(): number {
	return (window as unknown as { __helpOpened: number }).__helpOpened;
}

function selectedTab(): string | undefined {
	return document.querySelector("[role=tab][aria-selected=true]")?.id;
}

/** The warning that the keyboard audits left the Reviews tab selected. */
const TAB_MOVED =
	"The selected tab changed after the page was scanned at load, by another audit or by the page itself: #tab-reviews is selected now, so its panel was not checked at load, and it will not be opened. Where another audit changed it, running with the other audits skipped lets the explorer check that panel.";

function tablistMounts(): number {
	return (window as unknown as { __tablistMounts: number }).__tablistMounts;
}

function headerMounts(): number {
	return (window as unknown as { __headerMounts: number }).__headerMounts;
}

/** Enter or Space pressed while the Radix fixture's trigger had focus. */
function helpKeys(): number {
	return (window as unknown as { __helpKeys: number }).__helpKeys;
}

function closeHelp(): void {
	document.querySelector<HTMLElement>("[data-dialog-close]")!.click();
}

/** Whether each target matches an element inside a dialog that is shown now. */
function insideDialog(targets: string[]): boolean[] {
	return targets.map((target) => document.querySelector(target)?.closest("[role=dialog]") != null);
}

/** The target of each node a rule reported, in either bucket. */
function targetsOf(results: { violations: Result[]; incomplete: Result[] }, id: string): string[] {
	return [results.violations, results.incomplete]
		.flat()
		.filter((entry) => entry.id === id)
		.flatMap((entry) => entry.nodes.map((node) => node.target.join()));
}

function helpShown(): boolean {
	return (document.getElementById("help") as HTMLDialogElement).open;
}

describeEachEngine<AuditAdaptors>(
	"runAllAudits exploring tabs and dialogs (integration)",
	{ adaptor: adaptors, viewport: { width: 1280, height: 800 } },
	(engine) => {
		it("finds what a hidden tab panel holds, with the step that selects its tab", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/tabs.html");
				const result = await autoExplore(page, { kinds: ["disclosure", "tab"] });
				const explored = explorerNodes(result);
				const specs = explored.find(({ node }) => node.target.join() === "#tab-specs");

				expect(labelNodes(result, "#size-question")).toEqual([
					expect.objectContaining({ reproduce: [TAB_STEP] }),
				]);
				expect(nodesWithReproduce(result)).toHaveLength(1);
				expect(explored.map(({ data }) => data.coverage.kind).sort()).toEqual([
					"disclosure",
					"tab",
				]);
				expect(result.passes).toContain(entries(result, STATE_EXPLORER_AUDIT_ID)[0]);
				expect(specs?.data).toMatchObject({
					step: TAB_STEP,
					stopped: null,
					restoration: { restored: true, mismatches: [] },
					coverage: { kind: "tab", outcome: "explored" },
				});
				expect(await page.adaptor.browser.evaluate(selectedTab)).toBe("tab-overview");
				expect(await page.adaptor.browser.evaluate(tabSelections)).toBe(2);
			} finally {
				await page.close();
			}
		});

		it("finds what a dialog holds, with the step that opens it, after the other controls", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/help-dialog.html");
				const kinds = ["disclosure", "dialog"] as const;
				const discovery = await discoverControls(page.adaptor.browser, { kinds });

				// Selection puts the dialog first, so only the runner can have put it last.
				expect(selectControls(discovery.candidates, { max: 5 }).map(({ kind }) => kind)).toEqual([
					"dialog",
					"disclosure",
				]);

				const result = await autoExplore(page, { kinds });
				const explored = explorerNodes(result);

				expect(labelNodes(result, "#question")).toEqual([
					expect.objectContaining({ reproduce: [DIALOG_STEP] }),
				]);
				expect(nodesWithReproduce(result)).toHaveLength(1);
				expect(explored.map(({ node }) => node.target.join())).toEqual([SELECTOR, "#help-opener"]);
				expect(result.passes).toContain(entries(result, STATE_EXPLORER_AUDIT_ID)[0]);
				expect(explored[1]?.data).toMatchObject({
					step: DIALOG_STEP,
					stopped: null,
					restoration: { restored: true, mismatches: [] },
					coverage: { kind: "dialog", outcome: "explored" },
				});
				expect(await page.adaptor.browser.evaluate(helpShown)).toBe(false);
				expect(await page.adaptor.browser.evaluate(helpOpened)).toBe(1);
			} finally {
				await page.close();
			}
		});

		it("checks focus and revealed content in one opening of a discovered dialog", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/help-dialog.html");
				const result = await runAllAudits(page.adaptor, {
					skip: EXPLORER_AND_DIALOG_FOCUS,
					stateExplorer: { discover: { kinds: ["dialog"] }, dialogFocus: true },
				});
				const step = {
					selector: "#help-opener",
					key: "Enter",
					text: "Focus Help and press Enter.",
				};

				expect(
					result.passes.find(({ id }) => id === DIALOG_FOCUS_MANAGEMENT_AUDIT_ID)?.nodes,
				).toMatchObject([
					{
						target: ["#help-opener"],
						reproduce: [step],
						any: [
							{
								data: {
									modality: "native",
									entry: "immediate",
									dismissedBy: "escape",
									returnedTo: { kind: "trigger", selector: "#help-opener" },
								},
							},
						],
					},
				]);
				expect(labelNodes(result, "#question")).toMatchObject([{ reproduce: [step] }]);
				expect(await page.adaptor.browser.evaluate(helpOpened)).toBe(1);
				expect(await page.adaptor.browser.evaluate(helpShown)).toBe(false);
			} finally {
				await page.close();
			}
		});

		it.each([
			["dialog focus", EXPLORER_ONLY, 1],
			["state explorer", AXE_ONLY.filter((id) => id !== DIALOG_FOCUS_MANAGEMENT_AUDIT_ID), 0],
		] as const)(
			"respects skipping %s when the modal check is requested",
			async (_name, skip, openings) => {
				const page = await engine.newPage();

				try {
					await load(page, "state-explorer/help-dialog.html");
					const result = await runAllAudits(page.adaptor, {
						skip,
						stateExplorer: { allow: "#help-opener", dialogFocus: true },
					});

					expect(entries(result, DIALOG_FOCUS_MANAGEMENT_AUDIT_ID)).toEqual([]);
					expect(await page.adaptor.browser.evaluate(helpOpened)).toBe(openings);

					if (openings) {
						expect(labelNodes(result, "#question")).toEqual([
							expect.objectContaining({ reproduce: [DIALOG_STEP] }),
						]);
					}
				} finally {
					await page.close();
				}
			},
		);

		it("opens no tab or dialog unless asked for them", async () => {
			const page = await engine.newPage();

			try {
				for (const [fixture, hidden, opened] of [
					["state-explorer/tabs.html", "#size-question", tabSelections],
					["state-explorer/help-dialog.html", "#question", helpOpened],
				] as const) {
					await load(page, fixture);
					const result = await autoExplore(page, {}, { skip: EXPLORER_ONLY });
					const explored = explorerNodes(result);

					expect(
						explored.map(({ node }) => node.target.join()),
						fixture,
					).toEqual([SELECTOR]);
					expect(explored[0]?.data.coverage.kind, fixture).toBe("disclosure");
					expect(explored[0]?.data.discovery, fixture).toMatchObject({ found: 1, candidates: 1 });
					expect(labelNodes(result, hidden), fixture).toEqual([]);
					expect(nodesWithReproduce(result), fixture).toEqual([]);
					expect(await page.adaptor.browser.evaluate(opened), fixture).toBe(0);
				}
			} finally {
				await page.close();
			}
		});

		it("explores a named tab as its markup says", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/tabs.html");
				const result = await explore(page, { stateExplorer: { allow: "#tab-specs" } });
				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);

				expect(labelNodes(result, "#size-question")).toEqual([
					expect.objectContaining({ reproduce: [TAB_STEP] }),
				]);
				expect(result.passes).toContain(entry);
				expect(entry?.nodes[0]?.any[0]?.data.coverage).toMatchObject({
					kind: "tab",
					outcome: "explored",
				});
				expect(await page.adaptor.browser.evaluate(selectedTab)).toBe("tab-overview");
			} finally {
				await page.close();
			}
		});

		it("keeps the disclosure audit off a dialog opener it will explore, so a dialog that keeps focus is explored", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/radix-keeps-focus.html");
				const result = await autoExplore(page, { kinds: ["dialog"] });
				const [entry] = entries(result, STATE_EXPLORER_AUDIT_ID);
				const explored = explorerNodes(result);

				expect(entry?.tags).not.toContain(AUDIT_INCONCLUSIVE_TAG);
				expect(result.passes).toContain(entry);
				expect(explored.map(({ node }) => node.target.join())).toEqual(["#help-opener"]);
				expect(explored[0]?.data).toMatchObject({
					stopped: null,
					restoration: { restored: true, mismatches: [] },
					coverage: { kind: "dialog", outcome: "explored" },
				});
				// The disclosure audit operated the other disclosure, and never pressed a key on the opener.
				expect(
					entries(result, DISCLOSURE_OPERABILITY_AUDIT_ID)
						.flatMap((audit) => audit.nodes)
						.map((node) => node.target.join()),
				).toEqual(["#ship-toggle"]);
				expect(await page.adaptor.browser.evaluate(helpKeys)).toBe(0);
				expect(await page.adaptor.browser.evaluate(helpOpened)).toBe(1);
			} finally {
				await page.close();
			}
		});
	},
);

/** What a node's markup says its panel is, from the width each panel gives its input. */
function panelWidth(node: NodeResult): string | undefined {
	return /width: (\d+)em/.exec(node.html)?.[1];
}

describeEachEngine<AuditAdaptors>(
	"runAllAudits telling what a control revealed from what was there at load (integration)",
	{ adaptor: adaptors, viewport: { width: 1280, height: 800 } },
	(engine) => {
		it("reports what each panel holds where only the active panel is kept, at one selector", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/tabs-active-panel.html");
				const result = await autoExplore(page, { kinds: ["tab"] });
				const inputs = nodesOf(result, "label");

				expect(new Set(inputs.map((node) => node.target.join())).size).toBe(1);
				expect(
					Object.fromEntries(
						inputs.map((node) => [panelWidth(node), reproduceOf(node)?.name ?? "load"]),
					),
				).toEqual({ 8: "load", 12: "Specs", 16: "Reviews" });
				expect(inputs).toHaveLength(3);
				expect(reproduceOf(inputs.find((node) => panelWidth(node) === "12"))).toMatchObject({
					action: "select",
					kind: "tab",
					selector: "#tab-specs",
				});
				expect(explorerNodes(result).map(({ data }) => data.coverage.outcome)).toEqual([
					"explored",
					"explored",
				]);
				expect(await page.adaptor.browser.evaluate(selectedTab)).toBe("tab-overview");
			} finally {
				await page.close();
			}
		});

		it("reports what was there at load once, though a portaled dialog changes its selector", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/portal-dialog.html");
				const result = await autoExplore(page, { kinds: ["dialog"] });
				const inputs = nodesOf(result, "label");
				const atLoad = inputs.filter((node) => reproduceOf(node) === undefined);

				expect(atLoad).toHaveLength(1);
				expect(inputs.filter((node) => reproduceOf(node) !== undefined)).toEqual([
					expect.objectContaining({
						reproduce: [
							expect.objectContaining({ kind: "dialog", selector: "#help-opener", name: "Help" }),
						],
					}),
				]);
				expect(explorerNodes(result)[0]?.data).toMatchObject({
					stopped: null,
					restoration: { restored: true },
					coverage: { kind: "dialog", outcome: "explored" },
				});
				expect(await page.adaptor.browser.evaluate(helpOpened)).toBe(1);
			} finally {
				await page.close();
			}
		});

		it("reports nothing new when opening a disclosure renders what was there again", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/rerender.html");
				const result = await explore(page);

				expect(labelNodes(result, "#coupon")).toHaveLength(1);
				expect(nodesWithReproduce(result)).toEqual([]);
				expect(entries(result, STATE_EXPLORER_AUDIT_ID)[0]?.nodes[0]?.any[0]?.data).toMatchObject({
					stopped: null,
					restoration: { restored: true },
				});
			} finally {
				await page.close();
			}
		});

		it.each([
			["countdown.html", "color-contrast", "span"],
			["remounted-header.html", "button-name", ".menu-button"],
			["rerender-state.html", "label", "#coupon"],
		])(
			"reports nothing new on %s, where the page draws again with other markup what was there at load",
			async (fixture, rule, target) => {
				const page = await engine.newPage();

				try {
					await load(page, `state-explorer/${fixture}`);
					const result = await explore(page);

					expect(nodesOf(result, rule).map((node) => node.target.join())).toEqual([target]);
					expect(nodesWithReproduce(result)).toEqual([]);
					expect(entries(result, STATE_EXPLORER_AUDIT_ID)[0]?.nodes[0]?.any[0]?.data).toMatchObject(
						{
							stopped: null,
							restoration: { restored: true },
						},
					);

					if (fixture === "remounted-header.html") {
						expect(await page.adaptor.browser.evaluate(headerMounts)).toBeGreaterThan(1);
					}
				} finally {
					await page.close();
				}
			},
		);

		it("reports what a tablist that renders its tabs afresh reported at load once, with no step", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/tabs-recreated.html");
				const result = await autoExplore(page, { kinds: ["tab"] });

				expect(
					nodesOf(result, "color-contrast")
						.map((node) => node.target.join())
						.sort(),
				).toEqual(["#tab-0", "#tab-1", "#tab-2"]);
				expect(nodesWithReproduce(result)).toEqual([]);
				expect(explorerNodes(result).map(({ data }) => data.coverage.outcome)).toEqual([
					"explored",
					"explored",
				]);
			} finally {
				await page.close();
			}
		});

		it("reports what each panel holds where only the active panel is kept, though every panel's markup is the same", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/tabs-identical-panels.html");
				const result = await autoExplore(page, { kinds: ["tab"] });

				for (const rule of ["label", "color-contrast"]) {
					const nodes = nodesOf(result, rule);

					expect(new Set(nodes.map((node) => node.html)).size, rule).toBe(1);
					expect(nodes.map((node) => reproduceOf(node)?.name ?? "load").sort(), rule).toEqual([
						"Reviews",
						"Specs",
						"load",
					]);
				}

				expect(reproduceOf(nodesOf(result, "label").find(reproduceOf))).toMatchObject({
					action: "select",
					kind: "tab",
				});
				expect(await page.adaptor.browser.evaluate(selectedTab)).toBe("tab-overview");
			} finally {
				await page.close();
			}
		});

		it("credits a dialog only with what is inside it, though it hides focusable content behind it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/radix-hides-page.html");
				await page.adaptor.browser.evaluate(clickById, "help-opener");
				const opened = await runAxeCore(page.adaptor.browser);
				await page.adaptor.browser.evaluate(closeHelp);

				// What the runner has to leave out: axe-core reports the page behind the dialog.
				expect(targetsOf(opened, "aria-hidden-focus")).toContain("main");

				await load(page, "state-explorer/radix-hides-page.html");
				const result = await autoExplore(page, { kinds: ["dialog"] });
				const revealed = nodesWithReproduce(result);

				expect(labelNodes(result, "#question")).toEqual([
					expect.objectContaining({
						reproduce: [
							expect.objectContaining({ kind: "dialog", selector: "#help-opener", name: "Help" }),
						],
					}),
				]);
				expect(nodesOf(result, "aria-hidden-focus")).toEqual([]);
				expect(explorerNodes(result)[0]?.data).toMatchObject({
					stopped: null,
					restoration: { restored: true, mismatches: [] },
					coverage: { kind: "dialog", outcome: "explored" },
				});
				expect(await page.adaptor.browser.evaluate(helpOpened)).toBe(1);

				// Every node credited to the dialog is inside it, as the dialog shows once open again.
				await page.adaptor.browser.evaluate(clickById, "help-opener");

				expect(
					await page.adaptor.browser.evaluate(
						insideDialog,
						revealed.map((node) => node.target.join()),
					),
				).toEqual(revealed.map(() => true));
			} finally {
				await page.close();
			}
		});

		it("warns that a tab the keyboard audits selected was not checked at load", async () => {
			const page = await engine.newPage();
			const warned = async (skip: readonly string[]) => {
				await load(page, "state-explorer/tabs-follow-focus.html");
				const onWarning = vi.fn();
				const result = await autoExplore(page, { kinds: ["tab"] }, { skip, onWarning });

				return {
					warnings: onWarning.mock.calls.flat(),
					skipped: explorerNodes(result)[0]?.data.discovery.skipped,
					selected: await page.adaptor.browser.evaluate(selectedTab),
				};
			};

			try {
				// Without the tab pass nothing moves focus, and the tab selected at load stays selected.
				expect(await warned(EXPLORER_ONLY)).toEqual({
					warnings: [],
					skipped: { "already-selected": 1 },
					selected: "tab-overview",
				});
				expect(await warned(EXPLORER_ONLY.filter((id) => id !== FOCUS_ORDER_AUDIT_ID))).toEqual({
					warnings: [TAB_MOVED],
					skipped: { "already-selected": 1 },
					selected: "tab-reviews",
				});
			} finally {
				await page.close();
			}
		});

		it("warns that a named tab the keyboard audits selected was not checked at load", async () => {
			const page = await engine.newPage();

			try {
				for (const allow of ["#tab-reviews", { selector: "#tab-reviews", kind: "tab" }] as const) {
					await load(page, "state-explorer/tabs-follow-focus.html");
					const onWarning = vi.fn();
					const result = await explore(page, {
						skip: EXPLORER_ONLY.filter((id) => id !== FOCUS_ORDER_AUDIT_ID),
						stateExplorer: { allow },
						onWarning,
					});

					expect(onWarning.mock.calls.flat(), JSON.stringify(allow)).toEqual([TAB_MOVED]);
					expect(explorerNodes(result)[0]?.data.stopped).toEqual({
						reason: "not-eligible",
						detail: "already-selected",
					});
				}
			} finally {
				await page.close();
			}
		});

		it("warns about a tab selected since load in a tablist the page rendered afresh since", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "state-explorer/tabs-follow-focus-remounted.html");
				const onWarning = vi.fn();
				await autoExplore(
					page,
					{ kinds: ["tab"] },
					{
						skip: EXPLORER_ONLY.filter(
							(id) => id !== FOCUS_ORDER_AUDIT_ID && id !== REFLOW_AUDIT_ID,
						),
						onWarning,
					},
				);

				expect(onWarning.mock.calls.flat()).toEqual([TAB_MOVED]);
				expect(await page.adaptor.browser.evaluate(tablistMounts)).toBeGreaterThan(1);
				expect(await page.adaptor.browser.evaluate(selectedTab)).toBe("tab-reviews");
			} finally {
				await page.close();
			}
		});
	},
);
