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
	type Discovery,
	discoverControls,
	discoverDisclosures,
	exploreControls,
	selectControls,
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

function byName(discovery: Discovery, name: string) {
	return discovery.candidates.find((candidate) => candidate.name === name);
}

/** The ids of the dialogs open, and each trigger's aria-expanded. */
function pageState(): { open: string[]; expanded: (string | null)[] } {
	return {
		open: Array.from(document.querySelectorAll("dialog[open]"), (dialog) => dialog.id),
		expanded: Array.from(document.querySelectorAll("[aria-expanded]"), (element) =>
			element.getAttribute("aria-expanded"),
		),
	};
}

describeEachEngine<BrowserAdaptor>(
	"discoverControls on dialogs against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("puts every opener of one dialog in one group with a dialog signature, touching nothing", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const before = await page.adaptor.evaluate(pageState);
				const discovery = await discoverControls(page.adaptor);
				const newsletter = discovery.candidates.filter(
					({ groupKey }) => groupKey === "@dialog|#newsletter",
				);

				expect(newsletter).toEqual([
					expect.objectContaining({
						kind: "dialog",
						groupSize: 6,
						groupSignature: expect.stringMatching(/^dlg1-[0-9a-f]{14}$/),
					}),
				]);
				expect(byName(discovery, "Shipping")?.kind).toBe("disclosure");
				expect(await page.adaptor.evaluate(pageState)).toEqual(before);
				expect(
					await page.adaptor.evaluate(() => (window as unknown as { clicked: string[] }).clicked),
				).toEqual([]);
				expect(server.requests.filter(({ path }) => path !== "/favicon.ico")).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("leaves an opener with a risky name alone", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const discovery = await discoverControls(page.adaptor);

				expect(byName(discovery, "Delete account")).toBeUndefined();
				expect(discovery.skippedCounts).toEqual({ "risky-name": 1 });
				expect(discovery.skipped).toEqual([
					{
						kind: "dialog",
						selector: "#account-delete",
						html: expect.stringContaining('id="account-delete"'),
						reason: "risky-name",
					},
				]);
			} finally {
				await page.close();
			}
		});

		it("claims an opener with aria-expanded once, as a dialog", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const discovery = await discoverControls(page.adaptor);

				expect(byName(discovery, "Help")).toMatchObject({ kind: "dialog", groupSize: 1 });
				expect(discovery.skippedCounts["opens-dialog"]).toBeUndefined();
				expect(discovery.found).toBe(6 + 1 + 1 + 1);
				expect(discovery.eligible).toBe(6 + 1 + 1);
			} finally {
				await page.close();
			}
		});

		it("leaves a dialog opener with aria-expanded to the disclosure checks, as before, without dialog", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const withoutDialogs = await discoverControls(page.adaptor, {
					kinds: ["disclosure", "tab"],
				});

				expect(withoutDialogs.candidates.map(({ kind, name }) => [kind, name])).toEqual([
					["disclosure", "Shipping"],
				]);
				expect(withoutDialogs.skipped).toEqual([
					{
						kind: "disclosure",
						selector: "#help-toggle",
						html: expect.stringContaining('id="help-toggle"'),
						reason: "opens-dialog",
					},
				]);
				expect(withoutDialogs.found).toBe(2);
				expect(await discoverDisclosures(page.adaptor)).toEqual(withoutDialogs);
			} finally {
				await page.close();
			}
		});

		it("discovers, selects and explores dialogs end to end", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const before = await page.adaptor.evaluate(pageState);
				const discovery = await discoverControls(page.adaptor, { kinds: ["dialog"] });
				const selected = selectControls(discovery.candidates, { max: 5 });
				const { controls } = await exploreControls(page.adaptor, {
					controls: selected.map(controlFromCandidate),
					scan: () =>
						page.adaptor.evaluate(() =>
							Array.from(
								document.querySelectorAll("dialog[open] input"),
								(input) => (input as HTMLInputElement).name,
							),
						),
				});

				expect(selected.map(({ kind }) => kind)).toEqual(["dialog", "dialog"]);
				expect(
					controls.map(({ coverage }) => [
						coverage.groupSignature,
						coverage.kind,
						coverage.outcome,
					]),
				).toEqual(selected.map(({ groupSignature }) => [groupSignature, "dialog", "explored"]));
				expect(controls.map(({ result }) => result.scan).sort()).toEqual([["email"], ["question"]]);
				expect(page.keyPresses).toEqual(["Escape", "Escape"]);
				expect(await page.adaptor.evaluate(pageState)).toEqual(before);
			} finally {
				await page.close();
			}
		});
	},
);
