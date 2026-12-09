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
	type ControlKind,
	controlFromCandidate,
	discoverControls,
	type ExploreControl,
	exploreControl,
	exploreControls,
	exploreDisclosures,
} from "../../src/index";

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

/** The names of the inputs inside a rendered dialog other than the chat widget. */
function dialogInputs(): string[] {
	return Array.from(document.querySelectorAll("dialog, [role=dialog]"))
		.filter((dialog) => dialog.id !== "chat" && dialog.getBoundingClientRect().height > 0)
		.flatMap((dialog) =>
			Array.from(
				dialog.querySelectorAll("input[name]"),
				(input) => (input as HTMLInputElement).name,
			),
		);
}

/** The ids of the dialog elements on show. */
function shownDialogs(): string[] {
	return Array.from(document.querySelectorAll("dialog, [role=dialog]"))
		.filter((dialog) => dialog.getBoundingClientRect().height > 0)
		.map((dialog) => dialog.id);
}

function focusedId(): string {
	return document.activeElement?.id || document.activeElement?.localName || "";
}

function focusSearch(): void {
	document.getElementById("search")!.focus();
}

function pageGlobal(name: string): unknown {
	return (window as unknown as Record<string, unknown>)[name];
}

function scanDialogs(page: EnginePage<BrowserAdaptor>) {
	return () => page.adaptor.evaluate(dialogInputs);
}

function exploreOne(page: EnginePage<BrowserAdaptor>, selector: string, kind?: ControlKind) {
	return exploreControl(page.adaptor, { selector, kind, scan: scanDialogs(page) });
}

function exploreList(page: EnginePage<BrowserAdaptor>, controls: readonly ExploreControl[]) {
	return exploreControls(page.adaptor, { controls, scan: scanDialogs(page) });
}

describeEachEngine<BrowserAdaptor>(
	"exploreControls on dialogs against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("opens a modal dialog, scans inside it and closes it with Escape, putting focus back where it was", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-modal.html");
				const result = await exploreOne(page, "#help-opener");

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["question"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.trigger?.kind).toBe("dialog");
				expect(result.step).toMatchObject({
					action: "open",
					kind: "dialog",
					text: "Open Help.",
					role: "button",
					panelId: "help",
					groupSignature: expect.stringMatching(/^dlg1-[0-9a-f]{14}$/),
				});
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual([]);
				expect(await page.adaptor.evaluate(focusedId)).toBe("body");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["help-opener"]);
			} finally {
				await page.close();
			}
		});

		it("takes the dialog an opener names over a shown element it names first", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-modal.html");
				const result = await exploreOne(page, "#tools-opener");

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["question"]);
				expect(result.step?.panelId).toBe("help");
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it("discovers a command button's dialog that Escape cannot close, and closes it with close()", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-command.html");
				const discovery = await discoverControls(page.adaptor);

				expect(discovery.candidates).toEqual([
					expect.objectContaining({
						kind: "dialog",
						selector: "#newsletter-opener",
						name: "Newsletter",
						groupSignature: expect.stringMatching(/^dlg1-/),
						place: { landmark: "main", heading: null },
					}),
				]);

				const { controls } = await exploreList(
					page,
					discovery.candidates.map(controlFromCandidate),
				);
				const [{ result, coverage }] = controls as [(typeof controls)[number]];

				expect(result.scan).toEqual(["email"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(coverage).toMatchObject({ kind: "dialog", outcome: "explored" });
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(pageGlobal, "escapes")).toBe(1);
				expect(await page.adaptor.evaluate(pageGlobal, "closeCalls")).toBe(1);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("puts the page back when Escape removes a dialog and lifts every lock it put behind it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-background.html");
				await page.adaptor.evaluate(focusSearch);
				const result = await exploreOne(page, "#locks");

				expect(result.scan).toEqual(["name"]);
				expect(result.step?.panelId).toBe("locks-dialog");
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(focusedId)).toBe("search");
			} finally {
				await page.close();
			}
		});

		it("does not count the aria-hidden a modal puts on itself as it closes as a lock", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-background.html");
				const result = await exploreOne(page, "#own");

				expect(result.scan).toEqual(["name"]);
				expect(result.step?.panelId).toBe("own-modal");
				expect(result.restoration).toEqual(RESTORED);
				expect(
					await page.adaptor.evaluate(() =>
						document.getElementById("own-modal")!.getAttribute("aria-hidden"),
					),
				).toBe("true");
			} finally {
				await page.close();
			}
		});

		it("reports the locks a dialog leaves behind once hidden, and touches nothing after", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-background.html");
				const { controls } = await exploreList(page, [
					{ selector: "#leaves" },
					{ selector: "#locks" },
				]);

				expect(controls[0]?.result.scan).toEqual(["name"]);
				expect(controls[0]?.result.restoration).toEqual({
					restored: false,
					mismatches: ["background"],
				});
				expect(controls[0]?.coverage.outcome).toBe("not-restored");
				expect(controls[1]?.result.stopped).toEqual({ reason: "page-left-changed", by: "#leaves" });
				expect(controls[1]?.coverage.outcome).toBe("not-reached");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["leaves"]);
			} finally {
				await page.close();
			}
		});

		it("does not count the empty portal root a dialog leaves in body as a lock", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-background.html");
				const result = await exploreOne(page, "#portal");

				expect(result.scan).toEqual(["name"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(
					await page.adaptor.evaluate(() =>
						Array.from(document.querySelectorAll("body > .portal-root"), (root) => root.innerHTML),
					),
				).toEqual([""]);
			} finally {
				await page.close();
			}
		});

		it("closes a non-modal dialog that ignores Escape with its expanded trigger", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-toggle.html");
				const result = await exploreOne(page, "#filters-toggle");

				expect(result.trigger?.kind).toBe("dialog");
				expect(result.scan).toEqual(["colour"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([
					"filters-toggle",
					"filters-toggle",
				]);
			} finally {
				await page.close();
			}
		});

		it.each([
			["a Close button", "#close-opener", "close-button"],
			["only a data-bs-dismiss icon button", "#icon-opener", "icon-button"],
			["the Cancel hook after a Delete hook", "#confirm-opener", "confirm-cancel"],
		])("closes a dialog that ignores Escape with %s", async (_name, selector, dismiss) => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-dismiss.html");
				const result = await exploreOne(page, selector);

				expect(result.scan).toHaveLength(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([
					selector.slice(1),
					dismiss,
				]);
			} finally {
				await page.close();
			}
		});

		it("clicks nothing in a dialog whose only buttons are Delete account, a submit button and a link away", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-dismiss.html");
				const result = await exploreOne(page, "#danger-opener");

				expect(result.scan).toEqual(["account"]);
				expect(result.restoration.restored).toBe(false);
				expect(result.restoration.mismatches).toContain("dialog");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["danger-opener"]);
				expect(server.requests.filter(({ path }) => path !== "/favicon.ico")).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("never clicks a dismiss hook named for anything but dismissing, such as OK", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-dismiss.html");
				const { controls } = await exploreList(page, [{ selector: "#ok-opener" }]);
				const [{ result, coverage }] = controls as [(typeof controls)[number]];

				expect(result.scan).toEqual(["saved"]);
				expect(result.restoration.mismatches).toContain("dialog");
				expect(coverage.outcome).toBe("not-restored");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["ok-opener"]);
			} finally {
				await page.close();
			}
		});

		it("keeps the scan of a dialog it cannot close, and touches nothing after", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-dismiss.html");
				const { controls } = await exploreList(page, [
					{ selector: "#stuck-opener" },
					{ selector: "#close-opener" },
				]);
				const [stuck, next] = controls;

				expect(stuck?.result.scan).toEqual(["notice"]);
				expect(stuck?.result.restoration.mismatches).toContain("dialog");
				expect(stuck?.coverage.outcome).toBe("not-restored");
				expect(next?.result.stopped).toEqual({ reason: "page-left-changed", by: "#stuck-opener" });
				expect(next?.coverage.outcome).toBe("not-reached");
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual(["stuck-dialog"]);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["stuck-opener"]);
			} finally {
				await page.close();
			}
		});

		it("explores an opener with no hint as a dialog when asked, and leaves it alone otherwise", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-plain.html");
				const unhinted = await exploreOne(page, "#plain");

				expect(unhinted.stopped).toEqual({ reason: "not-eligible", detail: "not-collapsed" });
				expect(unhinted.trigger?.kind).toBe("disclosure");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([]);

				const asked = await exploreOne(page, "#plain", "dialog");

				expect(asked.stopped).toBeNull();
				expect(asked.trigger?.kind).toBe("dialog");
				expect(asked.scan).toEqual(["name"]);
				expect(asked.step?.panelId).toBe("settings");
				expect(asked.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("never takes a dialog shown at load, such as a chat widget, for the one a control opens", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-chat.html");
				const help = await exploreOne(page, "#help-opener");

				expect(help.scan).toEqual(["question"]);
				expect(help.step?.panelId).toBe("help");
				expect(help.restoration).toEqual(RESTORED);

				const nothing = await exploreOne(page, "#nothing");

				expect(nothing.stopped).toEqual({ reason: "did-not-open" });
				expect(nothing.scan).toBeNull();
				expect(nothing.restoration).toEqual(RESTORED);
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual(["chat"]);
			} finally {
				await page.close();
			}
		});

		it("scans a dialog that fades in once it has finished fading", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-fade.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#fade-opener",
					scan: () =>
						page.adaptor.evaluate(() => getComputedStyle(document.getElementById("fade")!).opacity),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toBe("1");
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it.each([["#expanded"], ["#shown"]])("leaves %s alone as already-open", async (selector) => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-open.html");
				const result = await exploreOne(page, selector);

				expect(result.stopped).toEqual({ reason: "not-eligible", detail: "already-open" });
				expect(result.trigger?.kind).toBe("dialog");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([]);
				expect(page.keyPresses).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("never presses a key for a disclosure", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-toggle.html");
				const result = await exploreDisclosures(page.adaptor, {
					controls: [{ selector: "#filters-toggle" }],
					scan: scanDialogs(page),
				});

				expect(result.controls[0]?.result.scan).toEqual(["colour"]);
				expect(result.controls[0]?.result.restoration).toEqual(RESTORED);
				expect(page.keyPresses).toEqual([]);
			} finally {
				await page.close();
			}
		});
	},
);
