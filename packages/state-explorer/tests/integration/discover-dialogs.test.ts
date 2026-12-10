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
	dialogOpeners,
	dialogsLast,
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

/** The input names inside the shown role="dialog" elements. */
function radixInputs(): string[] {
	return Array.from(
		document.querySelectorAll("[role=dialog] input, #ship:not([hidden]) input"),
		(input) => (input as HTMLInputElement).name,
	);
}

/** Each opener's aria-expanded and data-state, the dialogs in the page, and the locks on body. */
function radixState() {
	return {
		triggers: Array.from(document.querySelectorAll("[data-dialog], #ship-toggle"), (trigger) => [
			trigger.getAttribute("aria-expanded"),
			trigger.getAttribute("data-state"),
			trigger.getAttribute("aria-controls"),
		]),
		dialogs: document.querySelectorAll("[role=dialog]").length,
		locked: Array.from(document.body.children).filter((child) => child.hasAttribute("aria-hidden"))
			.length,
		pointerEvents: document.body.style.pointerEvents,
	};
}

/** The text of the element each selector matches alone, or null. */
function textAt(selectors: string[]): (string | null)[] {
	return selectors.map((selector) => {
		const matches = document.querySelectorAll(selector);

		return matches.length === 1 ? (matches[0]!.textContent ?? "").trim() : null;
	});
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
		it("puts openers of one dialog built differently in groups of their own, with dialog signatures, touching nothing", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const before = await page.adaptor.evaluate(pageState);
				const discovery = await discoverControls(page.adaptor);
				const newsletter = discovery.candidates.filter(({ name }) =>
					["Subscribe", "Get updates", "Sign up", "Join", "Join us", "Newsletter"].includes(name),
				);

				expect(newsletter).toHaveLength(6);
				expect(new Set(newsletter.map(({ groupSignature }) => groupSignature)).size).toBe(6);

				for (const candidate of newsletter) {
					expect(candidate).toMatchObject({
						kind: "dialog",
						groupSize: 1,
						groupSignature: expect.stringMatching(/^dlg1-[0-9a-f]{14}$/),
					});
				}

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

				expect(selected.map(({ kind }) => kind)).toEqual(Array(5).fill("dialog"));
				expect(
					controls.map(({ coverage }) => [
						coverage.groupSignature,
						coverage.kind,
						coverage.outcome,
					]),
				).toEqual(selected.map(({ groupSignature }) => [groupSignature, "dialog", "explored"]));
				expect(controls.map(({ result }) => result.scan)).toEqual(
					selected.map(({ name }) => (name === "Help" ? ["question"] : ["email"])),
				);
				expect(page.keyPresses).toEqual(Array(5).fill("Escape"));
				expect(await page.adaptor.evaluate(pageState)).toEqual(before);
			} finally {
				await page.close();
			}
		});

		it("groups Radix openers by structure and position: look-alikes in one toolbar apart, a repeated card's together", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-radix.html");
				const before = await page.adaptor.evaluate(radixState);
				const discovery = await discoverControls(page.adaptor);

				expect(
					discovery.candidates.map(({ kind, name, groupSize }) => [kind, name, groupSize]),
				).toEqual([
					["dialog", "Sign in", 1],
					["dialog", "Share", 1],
					["dialog", "Settings", 1],
					["dialog", "Details", 3],
					["disclosure", "Shipping", 1],
					["dialog", "Sign in", 1],
				]);
				expect(new Set(discovery.candidates.map(({ groupSignature }) => groupSignature)).size).toBe(
					6,
				);
				expect(discovery.skippedCounts).toEqual({ "risky-name": 3 });
				expect(discovery.skipped.map(({ kind, reason }) => [kind, reason])).toEqual(
					Array(3).fill(["dialog", "risky-name"]),
				);
				expect(await page.adaptor.evaluate(radixState)).toEqual(before);
				expect(
					await page.adaptor.evaluate(() => (window as unknown as { clicked: string[] }).clicked),
				).toEqual([]);
				expect(server.requests.filter(({ path }) => path !== "/favicon.ico")).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("explores every Radix group, the disclosure first, opening the dialog of two different openers twice", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-radix.html");
				const before = await page.adaptor.evaluate(radixState);
				const discovery = await discoverControls(page.adaptor);
				const selected = selectControls(discovery.candidates, { max: 10 });
				const { controls } = await exploreControls(page.adaptor, {
					controls: dialogsLast(selected).map(controlFromCandidate),
					scan: () => page.adaptor.evaluate(radixInputs),
				});

				expect(controls.map(({ coverage }) => [coverage.kind, coverage.outcome])).toEqual([
					["disclosure", "explored"],
					...Array(5).fill(["dialog", "explored"]),
				]);
				expect(controls.map(({ coverage, result }) => [coverage.name, result.scan]).sort()).toEqual(
					[
						["Details", [expect.stringMatching(/^details-[123]$/)]],
						["Settings", ["theme"]],
						["Share", ["share-email"]],
						["Shipping", ["postcode"]],
						["Sign in", ["email"]],
						["Sign in", ["email"]],
					].sort(),
				);
				expect(page.keyPresses).toEqual(Array(5).fill("Escape"));
				expect(await page.adaptor.evaluate(radixState)).toEqual(before);
			} finally {
				await page.close();
			}
		});

		it("skips every kind of control behind a modal dialog shown at load, touching nothing, and finds one inside it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "behind-modal.html");
				const discovery = await discoverControls(page.adaptor);

				expect(discovery.candidates.map(({ kind, selector }) => [kind, selector])).toEqual([
					["disclosure", "#consent-more"],
				]);
				expect(
					discovery.skipped.map(({ kind, selector, reason }) => [kind, selector, reason]),
				).toEqual([
					["disclosure", "#details", "behind-modal"],
					["tab", "#tab-1", "already-selected"],
					["tab", "#tab-2", "behind-modal"],
					["dialog", "#help-opener", "behind-modal"],
				]);
				expect(
					await page.adaptor.evaluate(() => (window as unknown as { clicked: string[] }).clicked),
				).toEqual([]);
				expect(
					await page.adaptor.evaluate(() => (window as unknown as { escapes: number }).escapes),
				).toBe(0);
				expect(
					await page.adaptor.evaluate(
						() => (document.getElementById("consent") as HTMLDialogElement).open,
					),
				).toBe(true);
			} finally {
				await page.close();
			}
		});

		it.each([
			["a <dialog> shown modally", ""],
			["an aria-modal dialog that hides the page", "?aria"],
		])(
			"skips every control behind %s in a shadow root, and finds one slotted into it",
			async (_name, query) => {
				const page = await engine.newPage();

				try {
					await load(page, `shadow-modal.html${query}`);
					const discovery = await discoverControls(page.adaptor);

					expect(discovery.candidates.map(({ kind, selector }) => [kind, selector])).toEqual([
						["disclosure", "#consent-more"],
					]);
					expect(
						discovery.skipped.map(({ kind, selector, reason }) => [kind, selector, reason]),
					).toEqual([
						["disclosure", "#details", "behind-modal"],
						["dialog", "#help-opener", "behind-modal"],
					]);
					expect(
						await page.adaptor.evaluate(() => (window as unknown as { clicked: string[] }).clicked),
					).toEqual([]);
				} finally {
					await page.close();
				}
			},
		);

		it.each<[string, string, string[][], string[][]]>([
			[
				"a chat box in a corner, which blocks nothing",
				"corner",
				[
					["disclosure", "#faq-toggle"],
					["dialog", "#help-opener"],
				],
				[],
			],
			[
				"a centred one with a full-screen backdrop",
				"centred",
				[],
				[
					["disclosure", "#faq-toggle", "behind-modal"],
					["dialog", "#help-opener", "behind-modal"],
				],
			],
			[
				"a small one off the centre whose library hides the rest of the page",
				"hidden",
				[],
				[
					["disclosure", "#faq-toggle", "behind-modal"],
					["dialog", "#help-opener", "behind-modal"],
				],
			],
		])(
			"takes an aria-modal dialog as modal only where it blocks the page: %s",
			async (_name, dialog, candidates, skipped) => {
				const page = await engine.newPage();

				try {
					await load(page, `aria-modal.html?dialog=${dialog}`);
					const discovery = await discoverControls(page.adaptor);

					expect(discovery.candidates.map(({ kind, selector }) => [kind, selector])).toEqual(
						candidates,
					);
					expect(
						discovery.skipped.map(({ kind, selector, reason }) => [kind, selector, reason]),
					).toEqual(skipped);
				} finally {
					await page.close();
				}
			},
		);

		it("takes only the first three of a strip of look-alike openers, leaving the toolbar's pair and the rest of the page", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "thumbnails.html");
				const discovery = await discoverControls(page.adaptor);
				const all = await discoverControls(page.adaptor, { maxOpenersPerContainer: 10 });

				expect(discovery.candidates.map(({ kind, name }) => [kind, name])).toEqual([
					["dialog", "Photo 1"],
					["dialog", "Photo 2"],
					["dialog", "Photo 3"],
					["dialog", "Share"],
					["dialog", "Settings"],
					["disclosure", "Shipping"],
				]);
				expect(discovery.skippedCounts).toEqual({ "opener-cap": 7 });
				expect(discovery.skipped.map(({ reason }) => reason)).toEqual(Array(7).fill("opener-cap"));
				expect(all.candidates).toHaveLength(13);
				expect(all.candidates.slice(0, 3)).toEqual(discovery.candidates.slice(0, 3));
				expect(
					(await discoverControls(page.adaptor, { maxOpenersPerContainer: 5 })).skippedCounts,
				).toEqual({ "opener-cap": 5 });
			} finally {
				await page.close();
			}
		});

		it("gives a unique selector for every element the explorer takes for a dialog opener, safe or not", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialogs-discovery.html");
				const selectors = await dialogOpeners(page.adaptor);

				expect(await page.adaptor.evaluate(textAt, selectors)).toEqual([
					"Subscribe",
					"Delete account",
					"Get updates",
					"Sign up",
					"Join",
					"Join us",
					"Help",
					"Newsletter",
				]);

				await load(page, "dialogs-radix.html");

				expect(await page.adaptor.evaluate(textAt, await dialogOpeners(page.adaptor))).toEqual([
					"Sign in",
					"Share",
					"Settings",
					"Details",
					"Add to cart",
					"Details",
					"Add to cart",
					"Details",
					"Add to cart",
					"Sign in",
				]);
			} finally {
				await page.close();
			}
		});
	},
);
