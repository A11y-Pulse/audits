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
	discoverDisclosures,
	type ExploreControl,
	exploreDisclosures,
	selectDisclosures,
} from "../../src/index";

const SETTLE_MS = 200;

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

async function load(page: EnginePage<BrowserAdaptor>, fixture: string): Promise<void> {
	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
}

function countUnlabelled(): number {
	return Array.from(document.querySelectorAll("input:not([aria-label])")).filter(
		(input) => !input.closest("[hidden]"),
	).length;
}

function allCollapsed(): boolean {
	return Array.from(document.querySelectorAll("[aria-controls]")).every(
		(trigger) =>
			trigger.getAttribute("aria-expanded") === "false" &&
			(document.getElementById(trigger.getAttribute("aria-controls") ?? "")?.hidden ?? true),
	);
}

function clicks(): Record<string, number> {
	return (window as unknown as { clicks: Record<string, number> }).clicks;
}

function expanded(id: string): string | null {
	return document.getElementById(id)!.getAttribute("aria-expanded");
}

function clickTwice(id: string): void {
	const trigger = document.getElementById(id)!;
	trigger.click();
	trigger.click();
}

function clickOnce(id: string): void {
	document.getElementById(id)!.click();
}

function byIds(...ids: string[]): ExploreControl[] {
	return ids.map((id) => ({ selector: `#${id}` }));
}

function explore(page: EnginePage<BrowserAdaptor>, controls: readonly ExploreControl[]) {
	return exploreDisclosures(page.adaptor, {
		controls,
		scan: () => page.adaptor.evaluate(countUnlabelled),
	});
}

describeEachEngine<BrowserAdaptor>(
	"exploreDisclosures against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("explores three panels, one after another, and closes each", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "three-panels.html");
				const { controls, blocked } = await explore(page, byIds("one", "two", "three"));

				expect(controls.map(({ result, coverage }) => [result.scan, coverage.outcome])).toEqual([
					[1, "explored"],
					[1, "explored"],
					[1, "explored"],
				]);
				expect(blocked.requestCount).toBe(0);
				expect(await page.adaptor.evaluate(allCollapsed)).toBe(true);
			} finally {
				await page.close();
			}
		});

		it("blocks a POST each control sends after closing", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "post-after-close.html");
				await page.adaptor.evaluate(clickTwice, "one");
				await settle();

				expect(received("POST", "/closed")).toBe(1);

				await load(page, "post-after-close.html");
				const { controls } = await explore(page, byIds("one", "two"));
				await settle();

				expect(received("POST", "/closed")).toBe(0);

				for (const { result } of controls) {
					expect(result.stopped).toBeNull();
					expect(result.scan).toBe(1);
					expect(result.step?.requestsBlocked.count).toBe(1);
					expect(result.step?.requestsBlocked.first?.url).toMatch(/\/closed$/);
				}
			} finally {
				await page.close();
			}
		});

		it("stops after a control it cannot put back, never touching the next", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "sticky-then-clean.html");
				const { controls } = await explore(page, byIds("sticky", "clean"));

				expect(controls[0]?.coverage.outcome).toBe("not-restored");
				expect(controls[1]?.result.stopped).toEqual({
					reason: "page-left-changed",
					by: "#sticky",
				});
				expect(controls[1]?.coverage.outcome).toBe("not-reached");
				expect(await page.adaptor.evaluate(expanded, "clean")).toBe("false");
				expect((await page.adaptor.evaluate(clicks)).clean).toBeUndefined();
			} finally {
				await page.close();
			}
		});

		it("never clicks a control whose selector now finds another element", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "shifted.html");
				const discovery = await discoverDisclosures(page.adaptor);
				const kindB = discovery.candidates.find(({ html }) => html.includes("kind-b"))!;
				const { controls } = await explore(page, [
					{ selector: "#first" },
					{
						selector: "button:nth-of-type(2)",
						expect: { groupSignature: kindB.groupSignature, name: "Second" },
					},
					{
						selector: "button:nth-of-type(3)",
						expect: { groupSignature: kindB.groupSignature, name: "Third" },
					},
				]);
				const counted = await page.adaptor.evaluate(clicks);

				expect(controls[0]?.coverage.outcome).toBe("explored");
				expect(controls[1]?.result.trigger?.name).toBe("Inserted");
				expect(controls[2]?.result.trigger?.name).toBe("Second");

				for (const entry of controls.slice(1)) {
					expect(entry.result.stopped).toEqual({ reason: "target-changed" });
					expect(entry.coverage.outcome).toBe("target-changed");
				}

				expect(counted.inserted).toBeUndefined();
				expect(counted.second).toBeUndefined();
				expect(counted.third).toBeUndefined();
			} finally {
				await page.close();
			}
		});

		it("blocks the POST a middle control sends and carries on", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "posts-on-second.html");
				await page.adaptor.evaluate(clickOnce, "two");
				await settle();

				expect(received("POST", "/track")).toBe(1);

				await load(page, "posts-on-second.html");
				const { controls } = await explore(page, byIds("one", "two", "three"));
				await settle();

				expect(received("POST", "/track")).toBe(0);
				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual([
					"explored",
					"explored",
					"explored",
				]);
				expect(controls[1]?.result.blocked.requests[0]?.url).toMatch(/\/track$/);
				expect(controls[1]?.result.step?.requestsBlocked.count).toBeGreaterThanOrEqual(1);
				expect(controls[0]?.result.blocked.requestCount).toBe(0);
				expect(controls[2]?.result.blocked.requestCount).toBe(0);
			} finally {
				await page.close();
			}
		});

		it("discovers, selects and explores end to end", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "discovery.html");
				const discovery = await discoverDisclosures(page.adaptor);
				const selected = selectDisclosures(discovery.candidates, { max: 2 });
				const { controls } = await explore(page, selected.map(controlFromCandidate));

				expect(controls.map(({ coverage }) => [coverage.groupSignature, coverage.outcome])).toEqual(
					selected.map(({ groupSignature }) => [groupSignature, "explored"]),
				);
			} finally {
				await page.close();
			}
		});
	},
);
