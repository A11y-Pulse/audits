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
	dialogsLast,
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

/** The names of the inputs inside the element `selector` matches, or none without a selector. */
function inputsIn(selector: string | null): string[] {
	const root = selector ? document.querySelector(selector) : null;

	return Array.from(
		root?.querySelectorAll("input[name]") ?? [],
		(input) => (input as HTMLInputElement).name,
	);
}

/** Resolve, at most a second later, once the element with `id` is hidden. */
function whenHidden(id: string): Promise<boolean> {
	const until = performance.now() + 1_000;

	return new Promise((resolve) => {
		const check = () => {
			const hidden = document.getElementById(id)!.hidden === true;

			if (hidden || performance.now() > until) {
				resolve(hidden);
			} else {
				setTimeout(check, 10);
			}
		};
		check();
	});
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

		it("puts focus back only once a modal closed in Bootstrap's order has unlocked the page, and carries on", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-bootstrap.html");
				await page.adaptor.evaluate(focusSearch);
				const { controls } = await exploreControls(page.adaptor, {
					controls: [
						{ selector: "#help-opener", kind: "dialog" },
						{ selector: "#terms-opener", kind: "dialog" },
						{ selector: "#more" },
					],
					scan: scanDialogs(page),
				});

				expect(controls.map(({ result }) => result.scan)).toEqual([["question"], ["terms"], []]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([
					RESTORED,
					RESTORED,
					RESTORED,
				]);
				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual([
					"explored",
					"explored",
					"explored",
				]);
				expect(page.keyPresses).toEqual(["Escape", "Escape"]);
				expect(await page.adaptor.evaluate(focusedId)).toBe("search");
				expect(
					await page.adaptor.evaluate(() => [
						document.body.className,
						document.querySelectorAll(".modal-backdrop").length,
					]),
				).toEqual(["", 0]);
			} finally {
				await page.close();
			}
		});

		it.each([
			["a drawer parked past the right edge, its opener naming nothing", "#cart-opener", "cart"],
			["a sheet parked below the bottom edge, its opener naming it", "#filters-opener", "filters"],
			["a dialog at opacity 0, its opener naming nothing", "#notice-opener", "notice"],
			["a dialog at opacity 0, its opener naming it", "#promo-opener", "promo"],
		])("opens, scans and closes %s", async (_name, selector, id) => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-parked.html");
				const result = await exploreControl(page.adaptor, {
					selector,
					scan: (open) => page.adaptor.evaluate(inputsIn, open.surfaceSelector),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual([id]);
				expect(result.step?.panelId).toBe(id);
				expect(result.restoration).toEqual(RESTORED);
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(() => document.querySelectorAll(".open").length)).toBe(
					0,
				);
			} finally {
				await page.close();
			}
		});

		it("scans a dialog faded in by script once its opacity has held at 1", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-script-fade.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#fade-opener",
					scan: () =>
						page.adaptor.evaluate(
							() => getComputedStyle(document.getElementById("promo")!).opacity,
						),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toBe("1");
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it("clicks an opener again that says it is expanded though no dialog appeared, pressing no key", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-never.html");
				const result = await exploreOne(page, "#broken");

				expect(result.stopped).toEqual({ reason: "did-not-open" });
				expect(result.scan).toBeNull();
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["broken", "broken"]);
				expect(page.keyPresses).toEqual([]);
				expect(
					await page.adaptor.evaluate(() =>
						document.getElementById("broken")!.getAttribute("aria-expanded"),
					),
				).toBe("false");
			} finally {
				await page.close();
			}
		});

		it("leaves an opener expanded rather than click it again once Escape has closed its dialog", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-stale-expanded.html");
				const result = await exploreOne(page, "#opener");

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["question"]);
				expect(result.restoration).toEqual({ restored: false, mismatches: ["expanded"] });
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["opener"]);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual([]);
			} finally {
				await page.close();
			}
		});

		it("touches nothing behind a modal dialog shown at load, and explores a control inside it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "behind-modal.html");
				const { controls } = await exploreControls(page.adaptor, {
					controls: [
						{ selector: "#details" },
						{ selector: "#tab-2" },
						{ selector: "#help-opener" },
						{ selector: "#consent-more" },
					],
					scan: () =>
						page.adaptor.evaluate(() => !document.getElementById("consent-panel")!.hidden),
				});
				const behind = { reason: "not-eligible", detail: "behind-modal" };

				expect(controls.map(({ result }) => result.stopped)).toEqual([
					behind,
					behind,
					behind,
					null,
				]);
				expect(controls.map(({ coverage }) => [coverage.kind, coverage.outcome])).toEqual([
					["disclosure", "not-opened"],
					["tab", "not-opened"],
					["dialog", "not-opened"],
					["disclosure", "explored"],
				]);
				expect(controls[3]?.result.scan).toBe(true);
				expect(controls[3]?.result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([
					"consent-more",
					"consent-more",
				]);
				expect(await page.adaptor.evaluate(pageGlobal, "presses")).toBe(0);
				expect(page.keyPresses).toEqual([]);
				expect(
					await page.adaptor.evaluate(
						() => (document.getElementById("consent") as HTMLDialogElement).open,
					),
				).toBe(true);
			} finally {
				await page.close();
			}
		});

		it("reports a chat widget on show at load that the Escape closing a dialog closed too", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-chat-escape.html");
				const result = await exploreOne(page, "#help-opener");

				expect(result.scan).toEqual(["question"]);
				expect(result.restoration).toEqual({ restored: false, mismatches: ["dialog"] });
				expect(page.keyPresses).toEqual(["Escape"]);
			} finally {
				await page.close();
			}
		});

		it.each([
			["two icon-only dismiss hooks, the confirm one first", "#pair-opener", "pair"],
			["the one icon-only dismiss hook of an alertdialog", "#alert-opener", "alert"],
		])("clicks neither of %s", async (_name, selector, input) => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-unnamed-hooks.html");
				const result = await exploreControl(page.adaptor, {
					selector,
					scan: () => page.adaptor.evaluate(inputsIn, `#${input}-dialog`),
				});

				expect(result.scan).toEqual([input]);
				expect(result.restoration.restored).toBe(false);
				expect(result.restoration.mismatches).toContain("dialog");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([selector.slice(1)]);
			} finally {
				await page.close();
			}
		});

		it.each([
			["from a setTimeout(0), as Radix does", ""],
			["on the next animation frame", "?focus=frame"],
			["30ms after it closes", "?focus=30"],
			["from a setTimeout(0), scrolling a tall page down to it", "?tall"],
			["60ms after it closes, scrolling a tall page down to it", "?tall&focus=60"],
		])(
			"puts focus back again once a Radix dialog has focused its trigger %s",
			async (_name, query) => {
				const page = await engine.newPage();

				try {
					await load(page, `dialogs-radix.html${query}`);
					const selectors = [
						".site-header [data-dialog]",
						"[data-dialog=share]",
						"[data-dialog=settings]",
						".site-footer [data-dialog]",
					];
					const { controls } = await exploreList(
						page,
						selectors.map((selector) => ({ selector })),
					);

					expect(controls.map(({ result }) => result.scan)).toEqual([
						["email"],
						["share-email"],
						["theme"],
						["email"],
					]);
					expect(controls.map(({ result }) => result.restoration)).toEqual(Array(4).fill(RESTORED));
					expect(page.keyPresses).toEqual(Array(4).fill("Escape"));
					expect(
						await page.adaptor.evaluate(() => [document.activeElement?.localName, window.scrollY]),
					).toEqual(["body", 0]);

					if (query.includes("tall")) {
						expect(
							await page.adaptor.evaluate(
								() =>
									document.querySelector(".site-footer")!.getBoundingClientRect().top > innerHeight,
							),
						).toBe(true);
					}
				} finally {
					await page.close();
				}
			},
		);

		it("puts focus back again once the page has moved it to the opener a moment after the dialog closed", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-late-focus.html");
				await page.adaptor.evaluate(focusSearch);
				const result = await exploreOne(page, "#once-opener");

				expect(result.scan).toEqual(["once-opener"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(focusedId)).toBe("search");
			} finally {
				await page.close();
			}
		});

		it("reports focus that the page keeps moving after it is put back, putting it back only twice", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-late-focus.html");
				await page.adaptor.evaluate(focusSearch);
				const result = await exploreOne(page, "#keeps-opener");

				expect(result.scan).toEqual(["keeps-opener"]);
				expect(result.restoration).toEqual({ restored: false, mismatches: ["focus"] });
				// Once by the test, then once by each of the explorer's two tries.
				expect(await page.adaptor.evaluate(pageGlobal, "searchFocuses")).toBe(3);
			} finally {
				await page.close();
			}
		});

		it("does not take a drawer parked under the scrollbar's place for one on show", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-scrollbar.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#cart-opener",
					scan: (open) => page.adaptor.evaluate(inputsIn, open.surfaceSelector),
				});

				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["cart"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(() => document.querySelectorAll(".open").length)).toBe(
					0,
				);
			} finally {
				await page.close();
			}
		});

		it("finds and explores every control beside an aria-modal drawer parked under the scrollbar's place", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-scrollbar.html?modal");
				const discovery = await discoverControls(page.adaptor);

				expect(discovery.candidates.map(({ kind, selector }) => [kind, selector])).toEqual([
					["dialog", "#cart-opener"],
					["disclosure", "#ship-toggle"],
				]);
				expect(discovery.skipped).toEqual([]);

				const { controls } = await exploreList(
					page,
					dialogsLast(discovery.candidates).map(controlFromCandidate),
				);

				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect(await page.adaptor.evaluate(() => document.querySelectorAll(".open").length)).toBe(
					0,
				);
			} finally {
				await page.close();
			}
		});

		it("measures the viewport of a page in quirks mode on body", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-quirks.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#filters-opener",
					scan: (open) => page.adaptor.evaluate(inputsIn, open.surfaceSelector),
				});

				expect(await page.adaptor.evaluate(() => document.compatMode)).toBe("BackCompat");
				expect(result.stopped).toBeNull();
				expect(result.scan).toEqual(["filters"]);
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it.each([
			["a <dialog> shown modally", ""],
			["an aria-modal dialog that hides the page", "?aria"],
		])(
			"touches nothing behind %s in a shadow root, and explores a control slotted into it",
			async (_name, query) => {
				const page = await engine.newPage();

				try {
					await load(page, `shadow-modal.html${query}`);
					const { controls } = await exploreControls(page.adaptor, {
						controls: [
							{ selector: "#details" },
							{ selector: "#help-opener" },
							{ selector: "#consent-more" },
						],
						scan: () =>
							page.adaptor.evaluate(() => !document.getElementById("consent-panel")!.hidden),
					});
					const behind = { reason: "not-eligible", detail: "behind-modal" };

					expect(controls.map(({ result }) => result.stopped)).toEqual([behind, behind, null]);
					expect(controls[2]?.result.scan).toBe(true);
					expect(controls[2]?.result.restoration).toEqual(RESTORED);
					expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([
						"consent-more",
						"consent-more",
					]);
					expect(page.keyPresses).toEqual([]);
					expect(await page.adaptor.evaluate(pageGlobal, "escapes")).toBe(0);
					expect(await page.adaptor.evaluate(pageGlobal, "consentClosed")).toBe(false);
				} finally {
					await page.close();
				}
			},
		);

		it("closes a dialog opened inside a consent dialog without Escape, and a <dialog> shown modally above it with Escape", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-in-modal.html");
				const { controls } = await exploreControls(page.adaptor, {
					controls: [{ selector: "#prefs-opener" }, { selector: "#nested-opener" }],
					scan: (open) => page.adaptor.evaluate(inputsIn, open.surfaceSelector),
				});

				expect(controls.map(({ result }) => result.scan)).toEqual([["prefs"], ["nested"]]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(page.keyPresses).toEqual(["Escape"]);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([
					"prefs-opener",
					"prefs-close",
					"nested-opener",
				]);
				expect(await page.adaptor.evaluate(pageGlobal, "consentClosed")).toBe(0);
				expect(
					await page.adaptor.evaluate(
						() => (document.getElementById("consent") as HTMLDialogElement).open,
					),
				).toBe(true);
			} finally {
				await page.close();
			}
		});

		it("leaves open a dialog inside a consent dialog that only Escape would close, rather than close the consent dialog", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-in-modal.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#stuck-opener",
					scan: (open) => page.adaptor.evaluate(inputsIn, open.surfaceSelector),
				});

				expect(result.scan).toEqual(["stuck"]);
				expect(result.restoration).toEqual({ restored: false, mismatches: ["dialog"] });
				expect(page.keyPresses).toEqual([]);
				expect(await page.adaptor.evaluate(pageGlobal, "consentClosed")).toBe(0);
			} finally {
				await page.close();
			}
		});

		it("clicks a hook named Cancel over an icon-only one before it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-unnamed-hooks.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#cancel-opener",
					scan: () => page.adaptor.evaluate(inputsIn, "#cancel-dialog"),
				});

				expect(result.scan).toEqual(["cancel"]);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([
					"cancel-opener",
					"cancel-cancel",
				]);
			} finally {
				await page.close();
			}
		});

		it("clicks neither an icon-only hook nor one named Save beside it", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-unnamed-hooks.html");
				const result = await exploreControl(page.adaptor, {
					selector: "#save-opener",
					scan: () => page.adaptor.evaluate(inputsIn, "#save-dialog"),
				});

				expect(result.scan).toEqual(["save"]);
				expect(result.restoration.mismatches).toContain("dialog");
				expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual(["save-opener"]);
			} finally {
				await page.close();
			}
		});

		it("puts focus back after an offcanvas that locks nothing focuses its opener once it has slid out", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "offcanvas.html");
				await page.adaptor.evaluate(focusSearch);
				const { controls } = await exploreList(page, [
					{ selector: "#menu-opener", kind: "dialog" },
					{ selector: "#more" },
				]);

				expect(controls.map(({ result }) => result.scan)).toEqual([["menu"], []]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(await page.adaptor.evaluate(focusedId)).toBe("search");
				expect(await page.adaptor.evaluate(() => document.getElementById("menu")!.className)).toBe(
					"offcanvas",
				);
			} finally {
				await page.close();
			}
		});

		it.each([["auto"], ["manual"]])(
			"closes a %s popover a control asked to be explored as a dialog opened, still did-not-open",
			async (popover) => {
				const page = await engine.newPage();

				try {
					await load(page, "popover.html");
					const result = await exploreOne(page, `#${popover}-opener`, "dialog");

					expect(result.stopped).toEqual({ reason: "did-not-open" });
					expect(result.restoration).toEqual(RESTORED);
					expect(
						await page.adaptor.evaluate(() => document.querySelectorAll(":popover-open").length),
					).toBe(0);
				} finally {
					await page.close();
				}
			},
		);

		it("reports a popover that opens itself again once closed", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "popover.html");
				const result = await exploreOne(page, "#stubborn-opener", "dialog");

				expect(result.stopped).toEqual({ reason: "did-not-open" });
				expect(result.restoration).toEqual({ restored: false, mismatches: ["dialog"] });
			} finally {
				await page.close();
			}
		});

		it("explores controls beside an aria-modal chat box in a corner, which blocks nothing", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "aria-modal.html?dialog=corner");
				const { controls } = await exploreList(page, [
					{ selector: "#faq-toggle" },
					{ selector: "#help-opener" },
				]);

				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual(["chat"]);
			} finally {
				await page.close();
			}
		});

		it.each([
			["a centred one with a full-screen backdrop", "centred"],
			["a small one off the centre whose library hides the rest of the page", "hidden"],
		])(
			"touches nothing behind an aria-modal dialog that blocks the page: %s",
			async (_name, dialog) => {
				const page = await engine.newPage();

				try {
					await load(page, `aria-modal.html?dialog=${dialog}`);
					const { controls } = await exploreList(page, [
						{ selector: "#faq-toggle" },
						{ selector: "#help-opener" },
					]);
					const behind = { reason: "not-eligible", detail: "behind-modal" };

					expect(controls.map(({ result }) => result.stopped)).toEqual([behind, behind]);
					expect(await page.adaptor.evaluate(pageGlobal, "clicked")).toEqual([]);
					expect(page.keyPresses).toEqual([]);
				} finally {
					await page.close();
				}
			},
		);

		it("does not report a dialog on show at load that hid by itself while another was explored", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "dialog-greeting.html");
				const { controls } = await exploreControls(page.adaptor, {
					controls: [{ selector: "#help-opener" }, { selector: "#more" }],
					// The scan ends once the greeting has hidden, before the dialog is closed.
					scan: () => page.adaptor.evaluate(whenHidden, "greeting"),
				});

				expect(controls[0]?.result.scan).toBe(true);
				expect(controls.map(({ result }) => result.restoration)).toEqual([RESTORED, RESTORED]);
				expect(controls.map(({ coverage }) => coverage.outcome)).toEqual(["explored", "explored"]);
				expect(await page.adaptor.evaluate(shownDialogs)).toEqual([]);
			} finally {
				await page.close();
			}
		});
	},
);
