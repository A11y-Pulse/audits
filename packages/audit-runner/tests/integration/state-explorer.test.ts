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
import { AUDIT_FAILED_TAG, AXE_CORE_AUDIT_ID } from "../../src/audit-failure";
import {
	AUDIT_IDS,
	type AuditAdaptors,
	type AuditRunnerOptions,
	type AuditRunnerResult,
	runAllAudits,
	type StateExplorerDiscoverOptions,
} from "../../src/run-audits";
import { AUDIT_INCONCLUSIVE_TAG } from "../../src/to-axe/audit-output";
import { DISCLOSURE_OPERABILITY_AUDIT_ID } from "../../src/to-axe/disclosure-operability";
import { FILENAME_ALT_TEXT_AUDIT_ID } from "../../src/to-axe/filename-alt-text";
import { MOVING_CONTENT_AUDIT_ID } from "../../src/to-axe/moving-content";
import { ORPHANED_TAB_ROLES_AUDIT_ID } from "../../src/to-axe/orphaned-tab-roles";
import { STATE_EXPLORER_AUDIT_ID } from "../../src/to-axe/state-explorer";
import { SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID } from "../../src/to-axe/suspicious-accessible-name";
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
const EXPLORER_ONLY = AUDIT_IDS.filter(
	(id) => id !== AXE_CORE_AUDIT_ID && id !== STATE_EXPLORER_AUDIT_ID,
);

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
				const baseline = await runAllAudits(page.adaptor, { skip: [MOVING_CONTENT_AUDIT_ID] });

				await load(page, "state-explorer/shipping.html");
				const evaluate = vi.spyOn(page.adaptor.browser, "evaluate");
				const result = await runAllAudits(page.adaptor, { skip: [MOVING_CONTENT_AUDIT_ID] });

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
				const result = await autoExplore(page, {});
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
					const explored = explorerNodes(await autoExplore(page, { max: 1 }));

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

					return explorerNodes(await autoExplore(page, discover)).map(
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
					const result = await autoExplore(page, {
						max: 2,
						previousRepresentatives: { [faq]: name },
					});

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
					skip: [MOVING_CONTENT_AUDIT_ID],
					stateExplorer: { allow: SELECTOR },
				});
				await runAllAudits(page.adaptor, { skip: [MOVING_CONTENT_AUDIT_ID] });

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

		it("opens no tab or dialog unless asked for them", async () => {
			const page = await engine.newPage();

			try {
				for (const [fixture, hidden, opened] of [
					["state-explorer/tabs.html", "#size-question", tabSelections],
					["state-explorer/help-dialog.html", "#question", helpOpened],
				] as const) {
					await load(page, fixture);
					const result = await autoExplore(page, {});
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
	},
);
