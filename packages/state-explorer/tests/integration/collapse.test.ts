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
import { exploreDisclosures } from "../../src/index";

const RESTORED = { restored: true, mismatches: [] };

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

/** The panel's height as a share of its content's, in whole percent, and its classes. */
function panelShown(id: string | null): string {
	const panel = document.getElementById(id ?? "")!;
	const share = Math.round((100 * panel.getBoundingClientRect().height) / panel.scrollHeight);

	return `${share}% ${panel.className}`;
}

/** Each panel's classes and its toggle's aria-expanded. */
function collapseState(): string[][] {
	return Array.from(document.querySelectorAll("[data-bs-toggle=collapse]"), (toggle) => [
		toggle.getAttribute("aria-expanded") ?? "",
		document.getElementById(toggle.getAttribute("aria-controls")!)!.className,
	]);
}

const COLLAPSED = [
	["false", "collapse"],
	["false", "collapse"],
];

describeEachEngine<BrowserAdaptor>(
	"exploreDisclosures on panels that grow open (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("scans a panel that grows open as Bootstrap's collapse does at its full height, then closes it and goes on", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "collapse.html");
				const { controls } = await exploreDisclosures(page.adaptor, {
					controls: [{ selector: "#details-toggle" }, { selector: "#faq-toggle" }],
					scan: (open) => page.adaptor.evaluate(panelShown, open.panelId),
				});

				expect(controls.map(({ result }) => result.scan)).toEqual([
					"100% collapse show",
					"100% collapse show",
				]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect(await page.adaptor.evaluate(collapseState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("waits for a panel still growing past the settle limit to finish before closing it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "collapse.html?slow");
				const { controls } = await exploreDisclosures(page.adaptor, {
					controls: [{ selector: "#details-toggle" }, { selector: "#faq-toggle" }],
					scan: async () => "scanned",
				});

				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect(await page.adaptor.evaluate(collapseState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});
	},
);
