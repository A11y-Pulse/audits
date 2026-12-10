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
	type ExploreControl,
	exploreControl,
	exploreControls,
	type IneligibleReason,
} from "../../src/index";

const SETTLE_MS = 200;
const RESTORED = { restored: true, mismatches: [] };
const SECURITY_TAB = '[id="radix-:r1:-trigger-security"]';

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

function received(method: string, path: string): number {
	return server.requests.filter((request) => request.method === method && request.path === path)
		.length;
}

/** Load `fixture` with no requests recorded yet. */
async function load(page: EnginePage<BrowserAdaptor>, fixture: string): Promise<void> {
	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
}

/** The names of the inputs on show, which says whose panel is open. */
function shownInputs(): string[] {
	return Array.from(document.querySelectorAll("input[name]"))
		.filter((input) => !input.closest("[hidden]"))
		.map((input) => (input as HTMLInputElement).name);
}

/** Each tab's `aria-selected`, by id, and the ids of the panels on show. */
function tabState(): { selected: Record<string, string | null>; shown: string[] } {
	return {
		selected: Object.fromEntries(
			Array.from(document.querySelectorAll("[role=tab]"), (tab) => [
				tab.id,
				tab.getAttribute("aria-selected"),
			]),
		),
		shown: Array.from(document.querySelectorAll("[role=tabpanel]"))
			.filter((panel) => !(panel as HTMLElement).hidden)
			.map((panel) => panel.id),
	};
}

function focusSearch(): void {
	document.getElementById("search")!.focus();
}

function pageGlobal(name: string): unknown {
	return (window as unknown as Record<string, unknown>)[name];
}

function clickOnce(selector: string): void {
	(document.querySelector(selector) as HTMLElement).click();
}

function byIds(...ids: string[]): ExploreControl[] {
	return ids.map((id) => ({ selector: `#${id}` }));
}

function explore(page: EnginePage<BrowserAdaptor>, controls: readonly ExploreControl[]) {
	return exploreControls(page.adaptor, {
		controls,
		scan: () => page.adaptor.evaluate(shownInputs),
	});
}

describeEachEngine<BrowserAdaptor>(
	"exploreControls on tabs against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("explores each unselected tab, scanning its own panel, and selects the first again", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs.html");
				await page.adaptor.evaluate(focusSearch);
				const before = await page.adaptor.evaluate(tabState);
				const { controls } = await explore(page, byIds("tab-2", "tab-3"));

				expect(
					controls.map(({ result, coverage }) => [result.scan, coverage.outcome, coverage.kind]),
				).toEqual([
					[["specs"], "explored", "tab"],
					[["reviews"], "explored", "tab"],
				]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(controls[0]?.result.trigger?.kind).toBe("tab");
				expect(controls[0]?.result.step).toMatchObject({
					action: "select",
					kind: "tab",
					text: "Select the Specs tab.",
					role: "tab",
					panelId: "panel-2",
					groupSignature: expect.stringMatching(/^tg1-[0-9a-f]{14}$/),
				});
				expect(await page.adaptor.evaluate(tabState)).toEqual(before);
				expect(before.selected["tab-1"]).toBe("true");
				expect(await page.adaptor.evaluate(() => document.activeElement?.id)).toBe("search");
			} finally {
				await page.close();
			}
		});

		it("selects a tab that answers mousedown only, with colons in its ids, and mounts its content", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "radix-tabs.html");
				await page.adaptor.evaluate(clickOnce, SECURITY_TAB);

				expect(await page.adaptor.evaluate(pageGlobal, "selections")).toBe(0);

				const result = await exploreControl(page.adaptor, {
					selector: SECURITY_TAB,
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["password"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.step?.panelId).toBe("radix-:r1:-content-security");
				expect(await page.adaptor.evaluate(tabState)).toEqual({
					selected: {
						"radix-:r1:-trigger-account": "true",
						"radix-:r1:-trigger-security": "false",
					},
					shown: ["radix-:r1:-content-account"],
				});
				expect(await page.adaptor.evaluate(shownInputs)).toEqual(["name"]);
			} finally {
				await page.close();
			}
		});

		it("explores a tab whose panel is only in the document while it is selected", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "active-panel-only.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["yearly"]);
				expect(result.step?.panelId).toBe("panel-2");
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(tabState)).toEqual({
					selected: { "tab-1": "true", "tab-2": "false" },
					shown: ["panel-1"],
				});
			} finally {
				await page.close();
			}
		});

		it("finds a tab's panel by the panel's aria-labelledby", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "labelled-panels.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["second"]);
				expect(result.step?.panelId).toBe("section-2");
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(tabState)).toEqual({
					selected: { "tab-1": "true", "tab-2": "false" },
					shown: ["section-1"],
				});
			} finally {
				await page.close();
			}
		});

		it("puts back a URL a tab changed with history", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-url.html");
				const url = page.url();
				const { controls } = await exploreControls(page.adaptor, {
					controls: byIds("specs", "reviews"),
					scan: () => page.adaptor.evaluate(() => location.href),
				});

				expect(controls.map(({ result }) => result.scan)).toEqual([
					`${url}#specs`,
					expect.stringMatching(/\?tab=reviews$/),
				]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(await page.adaptor.evaluate(() => location.href)).toBe(url);
			} finally {
				await page.close();
			}
		});

		it("puts back a URL the page writes a moment after the first tab is selected again", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-late-url.html");
				const url = page.url();
				const result = await exploreControl(page.adaptor, {
					selector: "#specs",
					scan: async () => {
						await settle();

						return page.adaptor.evaluate(() => location.href);
					},
				});

				expect(result.scan).toBe(`${url}#specs`);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(() => location.href)).toBe(url);
			} finally {
				await page.close();
			}
		});

		it("blocks a POST a tab sends when selected, and still explores it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-post.html");
				await page.adaptor.evaluate(clickOnce, "#tab-2");
				await settle();

				expect(received("POST", "/track")).toBe(1);

				await load(page, "tabs-post.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: () => page.adaptor.evaluate(shownInputs),
				});
				await settle();

				expect(received("POST", "/track")).toBe(0);
				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["billing"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.blocked.requests[0]).toEqual({
					method: "POST",
					url: expect.stringMatching(/\/track$/),
					navigation: false,
				});
				expect(result.step?.requestsBlocked.count).toBeGreaterThanOrEqual(1);
			} finally {
				await page.close();
			}
		});

		it("stops after a tab that leaves the selected tab disabled, never touching the next", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-disable.html");
				const { controls } = await explore(page, byIds("tab-2", "tab-3"));

				expect(controls[0]?.result.scan).toEqual(["lock"]);
				expect(controls[0]?.result.restoration.restored).toBe(false);
				expect(controls[0]?.result.restoration.mismatches).toContain("selected");
				expect(controls[0]?.coverage.outcome).toBe("not-restored");
				expect(controls[1]?.result.stopped).toEqual({ reason: "page-left-changed", by: "#tab-2" });
				expect(controls[1]?.coverage.outcome).toBe("not-reached");
				expect(await page.adaptor.evaluate(pageGlobal, "selections")).not.toHaveProperty("tab-3");
			} finally {
				await page.close();
			}
		});

		it.each<[string, IneligibleReason]>([
			["selected", "already-selected"],
			["unselected", "no-selected-tab"],
			["loose", "no-selected-tab"],
			["away", "navigating-link"],
		])("leaves #%s alone as %s", async (id, detail) => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-ineligible.html");
				const result = await exploreControl(page.adaptor, {
					selector: `#${id}`,
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.stopped).toEqual({ reason: "not-eligible", detail });
				expect(result.trigger?.kind).toBe("tab");
				expect(result.scan).toBeNull();
				expect(await page.adaptor.evaluate(pageGlobal, "presses")).toBe(0);
			} finally {
				await page.close();
			}
		});

		it("scans a panel that fades in as Bootstrap's do once it is fully shown", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-fade.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#profile-tab",
					scan: () =>
						page.adaptor.evaluate(
							() => getComputedStyle(document.getElementById("profile")!).opacity,
						),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toBe("1");
				expect(result.step?.panelId).toBe("profile");
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it("waits for a panel that arrives after its tab is selected, and for the first tab's panel to come back", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-late-panel.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["reviews"]);
				expect(result.step?.panelId).toBe("panel-2");
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(shownInputs)).toEqual(["summary"]);
			} finally {
				await page.close();
			}
		});

		it("explores tabs that only carry aria-selected once one is selected, and puts each back", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-loose.html");
				await page.adaptor.evaluate(focusSearch);
				const { controls } = await explore(page, byIds("tab-2", "tab-3"));

				expect(controls.map(({ result, coverage }) => [result.scan, coverage.outcome])).toEqual([
					[["specs"], "explored"],
					[["reviews"], "explored"],
				]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
			} finally {
				await page.close();
			}
		});

		it("puts back a tab whose panel was made on its first selection and kept hidden after", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-created-panel.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.scan).toEqual(["yearly"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(tabState)).toEqual({
					selected: { "tab-1": "true", "tab-2": "false" },
					shown: ["panel-1"],
				});
			} finally {
				await page.close();
			}
		});

		it("puts back a tab whose panel held focus and was unmounted, leaving focus on body", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-unmount.html");
				await page.adaptor.evaluate(() =>
					(document.querySelector("#panel-1 input") as HTMLElement).focus(),
				);
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: () => page.adaptor.evaluate(shownInputs),
				});

				expect(result.scan).toEqual(["security"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(() => document.activeElement === document.body)).toBe(
					true,
				);
			} finally {
				await page.close();
			}
		});

		it("explores tabs that are rendered afresh on every selection", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-recreate.html");
				await page.adaptor.evaluate(focusSearch);
				const { controls } = await explore(page, byIds("tab-2", "tab-3"));

				expect(controls.map(({ result, coverage }) => [result.scan, coverage.outcome])).toEqual([
					[["second"], "explored"],
					[["third"], "explored"],
				]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(await page.adaptor.evaluate(tabState)).toEqual({
					selected: { "tab-1": "true", "tab-2": "false", "tab-3": "false" },
					shown: ["panel-1"],
				});
				expect(await page.adaptor.evaluate(() => document.activeElement?.id)).toBe("search");
			} finally {
				await page.close();
			}
		});

		it("tells the scan which tab is open and a selector for its panel", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#tab-2",
					scan: async (open) => open,
				});

				expect(result.scan).toEqual({
					kind: "tab",
					selector: "#tab-2",
					panelId: "panel-2",
					surfaceSelector: "#panel-2",
				});
			} finally {
				await page.close();
			}
		});

		it("puts focus back again once a tab selected again has taken it a moment later", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-late-focus.html");
				await page.adaptor.evaluate(focusSearch);
				const { controls } = await explore(page, byIds("tab-2", "tab-3"));

				expect(controls.map(({ result }) => result.scan)).toEqual([["specs"], ["reviews"]]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(await page.adaptor.evaluate(() => document.activeElement?.id)).toBe("search");
			} finally {
				await page.close();
			}
		});

		it("scans a tab once its buttons have finished changing colour", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-transition.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#profile-tab",
					scan: () =>
						page.adaptor.evaluate(() =>
							["home-tab", "profile-tab"].map((id) => {
								const style = getComputedStyle(document.getElementById(id)!);

								return `${style.color} on ${style.backgroundColor}`;
							}),
						),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual([
					"rgb(13, 110, 253) on rgba(0, 0, 0, 0)",
					"rgb(255, 255, 255) on rgb(13, 110, 253)",
				]);
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it("waits for the first tab's pane to fade back in before the next control is scanned", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "tabs-fade.html");
				const { controls } = await exploreControls(page.adaptor, {
					controls: byIds("profile-tab", "more"),
					scan: () =>
						page.adaptor.evaluate(() => getComputedStyle(document.getElementById("home")!).opacity),
				});

				expect(controls.map(({ result }) => result.scan)).toEqual(["0", "1"]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
			} finally {
				await page.close();
			}
		});
	},
);
