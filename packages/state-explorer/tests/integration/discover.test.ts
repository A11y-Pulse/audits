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
	type Discovery,
	discoverDisclosures,
	selectDisclosures,
	stableHash,
} from "../../src/index";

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

function pageState(): { expanded: (string | null)[]; focused: string; scrollY: number } {
	return {
		expanded: Array.from(document.querySelectorAll("[aria-expanded]"), (element) =>
			element.getAttribute("aria-expanded"),
		),
		focused: document.activeElement?.localName ?? "",
		scrollY: window.scrollY,
	};
}

function resolvesTo(selector: string): { count: number; text: string } {
	const matches = document.querySelectorAll(selector);

	return { count: matches.length, text: matches[0]?.textContent ?? "" };
}

function byName(discovery: Discovery, name: string) {
	return discovery.candidates.find((candidate) => candidate.name === name);
}

function faq(discovery: Discovery) {
	return discovery.candidates.find((candidate) => candidate.groupKey.includes("faq-q"));
}

function lowestHash(names: readonly string[]): string {
	return names.reduce((best, name) => (stableHash(name) < stableHash(best) ? name : best));
}

const FIRST_FAQ = [
	"How do I return an item?",
	"When will my order arrive?",
	"Can I change my address?",
	"Do you ship abroad?",
];
const REORDERED_FAQ = [
	"Where are you based?",
	"How do I track my parcel?",
	"Is gift wrapping available?",
	"How do I return an item?",
	"Do you deliver on Sundays?",
	"Can I collect in store?",
];

describeEachEngine<BrowserAdaptor>(
	"discoverDisclosures against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("finds the groups and the reasons for the rest, touching nothing", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "discovery.html");
				const before = await page.adaptor.evaluate(pageState);
				const discovery = await discoverDisclosures(page.adaptor);

				expect(discovery.candidates.map(({ name, groupSize }) => [name, groupSize])).toEqual([
					["Menu", 1],
					[lowestHash(FIRST_FAQ), 4],
					["Shipping", 1],
				]);
				expect(discovery.skipped.map(({ reason }) => reason)).toEqual([
					"risky-name",
					"not-collapsed",
					"submits-form",
					"navigating-link",
					"disabled",
					"opens-dialog",
					"in-shadow-root",
				]);

				for (const candidate of discovery.candidates) {
					expect(await page.adaptor.evaluate(resolvesTo, candidate.selector)).toEqual({
						count: 1,
						text: candidate.name,
					});
				}

				expect(await page.adaptor.evaluate(pageState)).toEqual({
					...before,
					focused: "body",
					scrollY: 0,
				});
				expect(server.requests.filter(({ path }) => path !== "/favicon.ico")).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("gives the same signatures for the same components", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "discovery.html");
				const first = await discoverDisclosures(page.adaptor);
				await load(page, "discovery-reordered.html");
				const reordered = await discoverDisclosures(page.adaptor);
				const signatures = (discovery: Discovery) =>
					discovery.candidates.map(({ groupSignature }) => groupSignature).sort();
				const selected = (discovery: Discovery) =>
					selectDisclosures(discovery.candidates, { max: 2 }).map(
						({ groupSignature }) => groupSignature,
					);

				expect(signatures(reordered)).toEqual(signatures(first));
				expect(selected(reordered)).toEqual(selected(first));

				for (const discovery of [first, reordered]) {
					expect(
						discovery.candidates.find(({ html }) => html.includes("menu-button"))?.place,
					).toEqual({ landmark: "banner", heading: null });
					expect(faq(discovery)?.place).toEqual({ landmark: "main", heading: "FAQ" });
				}
			} finally {
				await page.close();
			}
		});

		it("keeps the representatives it is given", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "discovery.html");
				const first = await discoverDisclosures(page.adaptor);
				const previousRepresentatives = Object.fromEntries(
					first.candidates.map(({ groupSignature, name }) => [groupSignature, name]),
				);
				await load(page, "discovery-reordered.html");
				const fresh = await discoverDisclosures(page.adaptor);
				const kept = await discoverDisclosures(page.adaptor, { previousRepresentatives });

				expect(faq(fresh)?.name).toBe(lowestHash(REORDERED_FAQ));
				expect(faq(fresh)?.name).not.toBe(faq(first)?.name);
				expect(faq(kept)?.name).toBe(faq(first)?.name);
				expect(byName(kept, "Delivery options")?.groupSignature).toBe(
					byName(first, "Shipping")?.groupSignature,
				);
			} finally {
				await page.close();
			}
		});
	},
);
