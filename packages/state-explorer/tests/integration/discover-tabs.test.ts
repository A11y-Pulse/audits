import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { PlaywrightAdaptor } from "@a11y-pulse/browser-adaptor/playwright";
import { PuppeteerAdaptor } from "@a11y-pulse/browser-adaptor/puppeteer";
import {
	describeEachEngine,
	type EnginePage,
	type FixtureServer,
	startFixtureServer,
} from "@a11y-pulse/integration-harness";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
	controlFromCandidate,
	DEFAULT_MAX_TABS_PER_TABLIST,
	type Discovery,
	discoverControls,
	discoverDisclosures,
	exploreControls,
	selectControls,
} from "../../src/index";

const STEPS = 12;

let server: FixtureServer;

beforeAll(async () => {
	server = await startFixtureServer(new URL("fixtures", import.meta.url));
});

afterAll(async () => {
	await server.close();
});

async function load(page: EnginePage<BrowserAdaptor>, fixture: string): Promise<void> {
	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
}

function byName(discovery: Discovery, name: string) {
	return discovery.candidates.find((candidate) => candidate.name === name);
}

function stepNames(discovery: Discovery): string[] {
	return discovery.candidates
		.filter(({ name }) => name.startsWith("Step "))
		.map(({ name }) => name);
}

function tabState(): (string | null)[] {
	return Array.from(document.querySelectorAll("[role=tab]"), (tab) =>
		tab.getAttribute("aria-selected"),
	);
}

describeEachEngine<BrowserAdaptor>(
	"discoverControls on tabs against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("finds each unselected tab as its own group, with a tab signature", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-discovery.html");
				const before = await page.adaptor.evaluate(tabState);
				const discovery = await discoverControls(page.adaptor);
				const specs = byName(discovery, "Specs");
				const reviews = byName(discovery, "Reviews");

				expect(specs).toMatchObject({
					kind: "tab",
					groupSize: 1,
					groupSignature: expect.stringMatching(/^tg1-[0-9a-f]{14}$/),
					place: { landmark: "main", heading: "Product" },
				});
				expect(reviews).toMatchObject({ kind: "tab", groupSize: 1 });
				expect(reviews?.groupSignature).toMatch(/^tg1-/);
				expect(reviews?.groupSignature).not.toBe(specs?.groupSignature);
				expect(byName(discovery, "Shipping")).toMatchObject({
					kind: "disclosure",
					groupSignature: expect.stringMatching(/^dg1-[0-9a-f]{14}$/),
				});
				expect(await page.adaptor.evaluate(tabState)).toEqual(before);
				expect(server.requests.filter(({ path }) => path !== "/favicon.ico")).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("groups the same tab of a strip repeated on three cards", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-discovery.html");
				const discovery = await discoverControls(page.adaptor);

				expect(discovery.candidates.filter(({ name }) => name === "Price")).toEqual([
					expect.objectContaining({ kind: "tab", groupSize: 3 }),
				]);
				expect(discovery.candidates.some(({ name }) => name === "Details")).toBe(false);
			} finally {
				await page.close();
			}
		});

		it("takes the first tabs of a long tablist up to the cap, and counts the rest", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-discovery.html");
				const discovery = await discoverControls(page.adaptor);
				const steps = Array.from({ length: STEPS }, (_, i) => `Step ${i + 1}`);

				expect(stepNames(discovery)).toEqual(steps.slice(0, DEFAULT_MAX_TABS_PER_TABLIST));
				expect(discovery.skippedCounts).toEqual({ "already-selected": 5, "tablist-cap": 4 });
				expect(
					discovery.skipped
						.filter(({ reason }) => reason === "tablist-cap")
						.map(({ kind, html }) => [kind, html.match(/aria-controls="(step-\d+)"/)?.[1]]),
				).toEqual(
					Array.from({ length: STEPS - DEFAULT_MAX_TABS_PER_TABLIST }, (_, i) => [
						"tab",
						`step-${DEFAULT_MAX_TABS_PER_TABLIST + i + 1}`,
					]),
				);

				const capped = await discoverControls(page.adaptor, { maxTabsPerTablist: 2 });

				expect(stepNames(capped)).toEqual(steps.slice(0, 2));
				expect(capped.skippedCounts["tablist-cap"]).toBe(STEPS - 2);
			} finally {
				await page.close();
			}
		});

		it("claims a tab with aria-expanded once, as a tab", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-discovery.html");
				const discovery = await discoverControls(page.adaptor);
				const tabs = 3 + 3 * 2 + (STEPS + 1);

				expect(byName(discovery, "Specs")?.kind).toBe("tab");
				expect(discovery.skippedCounts["composite-item"]).toBeUndefined();
				expect(discovery.found).toBe(tabs + 1);
				expect(discovery.eligible).toBe(2 + 3 + DEFAULT_MAX_TABS_PER_TABLIST + 1);
			} finally {
				await page.close();
			}
		});

		it("finds disclosures only, as before, with only disclosure enabled", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-discovery.html");
				const disclosures = await discoverControls(page.adaptor, { kinds: ["disclosure"] });

				expect(disclosures.candidates.map(({ kind, name }) => [kind, name])).toEqual([
					["disclosure", "Shipping"],
				]);
				expect(disclosures.skipped).toEqual([
					{
						kind: "disclosure",
						selector: "#specs",
						html: expect.stringContaining('id="specs"'),
						reason: "composite-item",
					},
				]);
				expect(disclosures.found).toBe(2);
				expect(disclosures.eligible).toBe(1);
				expect(await discoverDisclosures(page.adaptor, { kinds: ["tab"] })).toEqual(disclosures);
			} finally {
				await page.close();
			}
		});

		it("discovers, selects and explores tabs end to end", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-discovery.html");
				const before = await page.adaptor.evaluate(tabState);
				const discovery = await discoverControls(page.adaptor, { kinds: ["tab"] });
				const selected = selectControls(discovery.candidates, { max: 3 });
				const { controls } = await exploreControls(page.adaptor, {
					controls: selected.map(controlFromCandidate),
					scan: async () => true,
				});

				expect(selected.map(({ kind }) => kind)).toEqual(["tab", "tab", "tab"]);
				expect(
					controls.map(({ coverage }) => [
						coverage.groupSignature,
						coverage.kind,
						coverage.outcome,
					]),
				).toEqual(selected.map(({ groupSignature }) => [groupSignature, "tab", "explored"]));
				expect(await page.adaptor.evaluate(tabState)).toEqual(before);
			} finally {
				await page.close();
			}
		});
	},
);
