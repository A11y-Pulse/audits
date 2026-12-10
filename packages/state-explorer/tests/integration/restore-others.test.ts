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
import { type ExploreControl, exploreControls } from "../../src/index";

const RESTORED = { restored: true, mismatches: [] };
const SLOW_SCAN_MS = 600;
const SETTLE_MS = 200;
// Longer than a panel takes to collapse.
const COLLAPSE_MS = 400;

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

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function byIds(...ids: string[]): ExploreControl[] {
	return ids.map((id) => ({ selector: `#${id}` }));
}

/** The panel's height as a share of its content's, in whole percent, and its classes. */
function panelShown(id: string | null): string {
	const panel = document.getElementById(id ?? "")!;
	const share = Math.round((100 * panel.getBoundingClientRect().height) / panel.scrollHeight);

	return `${share}% ${panel.className}`;
}

/** Each toggle's id, its aria-expanded and its panel's classes. */
function toggles(): string[][] {
	return Array.from(document.querySelectorAll("[data-toggle=collapse]"), (toggle) => [
		toggle.id,
		toggle.getAttribute("aria-expanded") ?? "",
		document.getElementById(toggle.getAttribute("aria-controls")!)!.className,
	]);
}

function clicks(): Record<string, number> {
	return (window as unknown as { clicks: Record<string, number> }).clicks;
}

/** The accordion with Item 1 open, Notes open and Other closed, as at load. */
const AS_LOADED = [
	["b1", "true", "collapse show"],
	["b2", "false", "collapse"],
	["b3", "false", "collapse"],
	["notes-toggle", "true", "collapse show"],
	["other", "false", "collapse"],
];

describeEachEngine<BrowserAdaptor>(
	"exploreControls on controls that collapse another (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it.each([
			["a fast scan", 0],
			["a scan that takes 600ms", SLOW_SCAN_MS],
		])(
			"opens the item an accordion closed again after each of two items, with %s, and goes on",
			async (_name, scanMs) => {
				const page = await engine.newPage();

				try {
					await load(page, "accordion.html");
					const { controls } = await exploreControls(page.adaptor, {
						controls: byIds("b2", "b3", "other"),
						scan: async (open) => {
							await sleep(scanMs);

							return page.adaptor.evaluate(panelShown, open.panelId);
						},
					});

					expect(
						controls.map(({ result, coverage }) => [
							coverage.outcome,
							result.stopped,
							result.restoration,
							result.scan,
						]),
					).toEqual([
						["explored", null, RESTORED, "100% collapse show"],
						["explored", null, RESTORED, "100% collapse show"],
						["explored", null, RESTORED, "100% collapse show"],
					]);
					expect(await page.adaptor.evaluate(toggles)).toEqual(AS_LOADED);
					expect(await page.adaptor.evaluate(clicks)).toEqual({ b1: 2, b2: 2, b3: 2, other: 2 });
				} finally {
					await page.close();
				}
			},
		);

		it("waits for the panel it closed to stop moving before opening the item again, though that panel was hidden at once", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "accordion.html?vanish");
				const { controls } = await exploreControls(page.adaptor, {
					controls: byIds("b2", "other"),
					scan: (open) => page.adaptor.evaluate(panelShown, open.panelId),
				});

				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect((await page.adaptor.evaluate(clicks)).b1).toBe(1);

				// Other's panel is hidden at once too, and still collapses.
				await sleep(COLLAPSE_MS);

				expect(await page.adaptor.evaluate(toggles)).toEqual(AS_LOADED);
			} finally {
				await page.close();
			}
		});

		it("blocks what opening the item again sends, in the window of the control that closed it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "accordion.html?track");
				const { controls, blocked } = await exploreControls(page.adaptor, {
					controls: byIds("b2", "other"),
					scan: async () => "scanned",
				});
				await sleep(SETTLE_MS);

				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect(
					controls[0]?.result.blocked.requests.map(({ method, url }) => [method, url]),
				).toEqual([
					["POST", `${server.url}/opened?two`],
					["POST", `${server.url}/opened?one`],
				]);
				expect(controls[0]?.result.step?.requestsBlocked.count).toBe(2);
				expect(controls[1]?.result.blocked.requests.map(({ url }) => url)).toEqual([
					`${server.url}/opened?other-panel`,
				]);
				expect(blocked.requestCount).toBe(0);
				expect(server.requests.filter(({ method }) => method === "POST")).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it.each([
			["a link to another page", "link"],
			["a submit button", "submit"],
			['named "Delete account"', "risky"],
			["disabled once it has collapsed", "disabled"],
		])(
			"leaves the item it closed alone when its toggle is %s, and reports it",
			async (_name, first) => {
				const page = await engine.newPage();

				try {
					await load(page, `accordion.html?first=${first}`);
					const { controls } = await exploreControls(page.adaptor, {
						controls: byIds("b2", "other"),
						scan: async () => "scanned",
					});

					expect(controls[0]?.result.scan).toBe("scanned");
					expect(controls[0]?.result.restoration).toEqual({
						restored: false,
						mismatches: ["others"],
					});
					expect(controls[0]?.coverage.outcome).toBe("not-restored");
					expect(controls[1]?.result.stopped).toEqual({ reason: "page-left-changed", by: "#b2" });
					expect((await page.adaptor.evaluate(toggles))[0]).toEqual(["b1", "false", "collapse"]);
					expect(await page.adaptor.evaluate(clicks)).toEqual({ b2: 2 });
				} finally {
					await page.close();
				}
			},
		);

		it("never clicks an expanded control that the exploration left alone", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "accordion.html");
				const { controls } = await exploreControls(page.adaptor, {
					controls: byIds("other"),
					scan: async () => "scanned",
				});

				expect(controls[0]?.result.restoration).toEqual(RESTORED);
				expect(controls[0]?.coverage.outcome).toBe("explored");
				expect(await page.adaptor.evaluate(toggles)).toEqual(AS_LOADED);
				expect(await page.adaptor.evaluate(clicks)).toEqual({ other: 2 });
			} finally {
				await page.close();
			}
		});

		it.each([
			["a tab whose selection", "tab-2"],
			["a dialog whose opening", "help-opener"],
		])("opens again a menu that %s collapsed", async (_name, id) => {
			const page = await engine.newPage();

			try {
				await load(page, "menu-closes.html");
				const { controls } = await exploreControls(page.adaptor, {
					controls: byIds(id),
					scan: async () => "scanned",
				});

				expect(controls[0]?.result.scan).toBe("scanned");
				expect(controls[0]?.result.restoration).toEqual(RESTORED);
				expect(controls[0]?.coverage.outcome).toBe("explored");
				expect(await page.adaptor.evaluate(toggles)).toEqual([
					["menu-toggle", "true", "collapse show"],
				]);
				expect(await page.adaptor.evaluate(clicks)).toEqual({ "menu-toggle": 1 });
			} finally {
				await page.close();
			}
		});
	},
);
