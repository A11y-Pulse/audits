import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { PlaywrightAdaptor } from "@a11y-pulse/browser-adaptor/playwright";
import { PuppeteerAdaptor } from "@a11y-pulse/browser-adaptor/puppeteer";
import {
	describeEachEngine,
	type EnginePage,
	type FixtureServer,
	startFixtureServer,
} from "@a11y-pulse/integration-harness";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { exploreControl, exploreControls } from "../../src/index";

let server: FixtureServer;

beforeAll(async () => {
	server = await startFixtureServer(new URL("fixtures", import.meta.url));
});

afterAll(async () => {
	await server.close();
});

type Page = EnginePage<BrowserAdaptor>;

const RESTORED = { restored: true, mismatches: [] };
const TRIGGER = { kind: "trigger", selector: "#opener" };
const FIRST = { kind: "inside", selector: "#first" };
const SUCCESS = {
	modality: "aria",
	initial: FIRST,
	afterTab: null,
	entry: "immediate",
	forward: "cycle",
	backward: "cycle",
	dismissedBy: "escape",
	returnedTo: TRIGGER,
	triggerPresent: true,
	interrupted: null,
};

async function inspect(page: Page, mode: string) {
	await page.goto(`${server.url}/dialog-focus.html?case=${mode}`);
	await page.adaptor.evaluate(() => document.getElementById("before")!.focus());
	const scan = vi.fn(async () =>
		page.adaptor.evaluate(() => !document.getElementById("modal")!.hidden),
	);
	const result = await exploreControl(page.adaptor, {
		selector: "#opener",
		dialogFocus: true,
		scan,
	});
	const observed = await page.adaptor.evaluate(() => ({
		clicks: (window as unknown as { clicked: string[] }).clicked,
		active: document.activeElement?.id,
	}));

	return { result, scan, ...observed };
}

describeEachEngine<BrowserAdaptor>(
	"modal keyboard observations",
	{
		adaptor: {
			puppeteer: (page) => new PuppeteerAdaptor(page),
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("observes a native modal through browser chrome and reads the return before restoration", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/dialog-modal.html`);
				const result = await exploreControl(page.adaptor, {
					selector: "#help-opener",
					dialogFocus: true,
					scan: async () => true,
				});

				expect(result.dialogFocus).toMatchObject({
					modality: "native",
					entry: "immediate",
					forward: "cycle",
					backward: "cycle",
					dismissedBy: "escape",
					returnedTo: { kind: "trigger", selector: "#help-opener" },
					interrupted: null,
				});
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(() => document.activeElement?.localName)).toBe("body");
			} finally {
				await page.close();
			}
		});

		it.each([
			"normal",
			"late",
			"late-return",
			"blocked",
			"history",
			"fragment",
			"tooltip",
			"delegated-click",
			"popover",
			"focus-class",
			"closing",
			"delayed-wrap",
		])("checks a modal once (%s)", async (mode) => {
			const page = await engine.newPage();

			try {
				const { result, clicks, scan, active } = await inspect(page, mode);

				expect(result.dialogFocus).toMatchObject(SUCCESS);
				expect(result.dialogFocus?.keys.map(({ key }) => key)).toEqual(page.keyPresses);
				expect(page.keyPresses).toContain("Shift+Tab");
				expect(clicks).toEqual(["opener"]);
				expect(scan).toHaveBeenCalledTimes(1);
				expect(result.scan).toBe(true);
				expect(result.step).toMatchObject({
					key: "Enter",
					text: "Focus Preferences and press Enter.",
				});
				expect(JSON.stringify(result.dialogFocus)).not.toContain("Private value");
				expect(active).toBe("before");
				expect(result.restoration).toEqual(RESTORED);

				if (mode === "blocked") {
					expect(result.blocked).toMatchObject({ requestCount: 1, popups: 1 });
					expect(result.step?.requestsBlocked.count).toBe(1);
					expect(server.requests.some(({ path }) => path.includes("/never-"))).toBe(false);
				}
			} finally {
				await page.close();
			}
		});

		it.each([
			["next", { entry: "next-tab", initial: TRIGGER, afterTab: FIRST }],
			["delayed-entry", { entry: "next-tab", initial: TRIGGER, afterTab: FIRST }],
			["container", { entry: "immediate", initial: { kind: "inside", selector: "#modal" } }],
			["scoped-escape", { forward: "outside" }],
			[
				"missed",
				{ entry: "missed", initial: TRIGGER, afterTab: { kind: "background", selector: "#after" } },
			],
			["forward", { forward: "outside", backward: "incomplete" }],
			["backward", { forward: "cycle", backward: "outside" }],
			["lost", { returnedTo: { kind: "document", selector: "body" }, triggerPresent: true }],
			[
				"removed",
				{ returnedTo: { kind: "background", selector: "#after" }, triggerPresent: false },
			],
		] as const)("records the site's focus destinations (%s)", async (mode, expected) => {
			const page = await engine.newPage();

			try {
				const { result, active } = await inspect(page, mode);

				expect(result.dialogFocus).toMatchObject({
					...expected,
					dismissedBy: "escape",
					interrupted: null,
				});
				expect(result.restoration).toEqual(RESTORED);
				expect(active).toBe("before");
			} finally {
				await page.close();
			}
		});

		it("checks Escape after leaving a portal at the end of the page", async () => {
			const page = await engine.newPage();

			try {
				const { result } = await inspect(page, "portal");

				expect(result.dialogFocus).toMatchObject({
					forward: "outside",
					dismissedBy: "escape",
					returnedTo: TRIGGER,
				});
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it.each(["non-modal", "ambiguous"] as const)("does not traverse a %s surface", async (mode) => {
			const page = await engine.newPage();

			try {
				const { result } = await inspect(page, mode);

				expect(result.dialogFocus).toMatchObject({
					modality: mode,
					entry: "incomplete",
					dismissedBy: null,
				});
				expect(page.keyPresses).toEqual(["Enter", "Escape"]);
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it.each([
			["cancel", "Tab"],
			["close-icon", "Tab"],
			["history-cancel", "Tab"],
			["reverse-cancel", "Shift+Tab"],
		])(
			"reaches Cancel after Escape fails, skipping Save and a submit button named Close (%s)",
			async (mode, direction) => {
				const page = await engine.newPage();

				try {
					const { result, clicks } = await inspect(page, mode);

					expect(result.dialogFocus).toMatchObject({ ...SUCCESS, dismissedBy: "control" });
					expect(result.dialogFocus?.keys.at(-2)?.key).toBe(direction);
					expect(result.dialogFocus?.keys.at(-1)).toEqual({
						key: "Enter",
						target: { kind: "inside", selector: "#cancel" },
					});
					expect(clicks).toEqual(["opener", "cancel"]);
					expect(result.restoration).toEqual(RESTORED);
				} finally {
					await page.close();
				}
			},
		);

		it.each(["no-exit", "masked-dismissal"])(
			"stops later controls after failed restoration (%s)",
			async (mode) => {
				const page = await engine.newPage();

				try {
					await page.goto(`${server.url}/dialog-focus.html?case=${mode}`);
					const { controls } = await exploreControls(page.adaptor, {
						controls: [{ selector: "#opener" }, { selector: "#after" }],
						dialogFocus: true,
						scan: async () => true,
					});

					expect(controls[0]!.result.dialogFocus).toMatchObject({
						dismissedBy: null,
						returnedTo: null,
					});
					expect(controls[0]!.coverage.outcome).toBe("not-restored");
					expect(controls[1]!.result.stopped?.reason).toBe("page-left-changed");
					expect(page.keyPresses.filter((key) => key === "Enter")).toHaveLength(1);
					expect(page.keyPresses.filter((key) => key === "Escape")).toHaveLength(1);
					expect(
						await page.adaptor.evaluate(() => (window as unknown as { clicked: string[] }).clicked),
					).toEqual(["opener"]);
				} finally {
					await page.close();
				}
			},
		);

		it("does not activate the new focus target when Enter opens a dialog on keydown", async () => {
			const page = await engine.newPage();

			try {
				const { result, clicks, scan } = await inspect(page, "custom-opener");

				expect(clicks).toEqual([]);
				expect(scan).toHaveBeenCalledTimes(1);
				expect(result.dialogFocus?.initial.selector).toBe("#save");
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it.each(["frame", "shadow"])(
			"closes the pinned native modal after focus moves into a %s",
			async (mode) => {
				const page = await engine.newPage();

				try {
					await page.goto(`${server.url}/dialog-modal.html`);
					const result = await exploreControl(page.adaptor, {
						selector: "#help-opener",
						dialogFocus: true,
						scan: async () =>
							page.adaptor.evaluate((kind) => {
								const dialog = document.querySelector("dialog")!;

								if (kind === "frame") {
									const frame = document.createElement("iframe");
									dialog.append(frame);
									frame.focus();
								} else {
									const host = document.createElement("div");
									dialog.append(host);
									const button = document.createElement("button");
									host.attachShadow({ mode: "open" }).append(button);
									button.focus();
								}

								return true;
							}, mode),
					});

					expect(result.dialogFocus).toMatchObject({
						interrupted: "focus-changed",
						dismissedBy: null,
					});
					expect(page.keyPresses).toEqual(["Enter"]);
					expect(result.restoration).toEqual(RESTORED);
				} finally {
					await page.close();
				}
			},
		);

		it("cleans up a plain popover without reporting a dialog", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/popover.html`);
				const result = await exploreControl(page.adaptor, {
					selector: "#manual-opener",
					kind: "dialog",
					dialogFocus: true,
					scan: async () => true,
				});

				expect(result.stopped).toEqual({ reason: "did-not-open" });
				expect(result.dialogFocus).toBeUndefined();
				expect(result.restoration).toEqual(RESTORED);
				expect(page.keyPresses).toEqual(["Enter"]);
			} finally {
				await page.close();
			}
		});

		it("recognises a keyboard exit through a dialog-method form", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/dialog-command.html`);
				await page.adaptor.evaluate(() => {
					document.querySelector("dialog")!.innerHTML =
						'<form method="dialog"><button autofocus>Close</button></form>';
				});
				const result = await exploreControl(page.adaptor, {
					selector: "#newsletter-opener",
					dialogFocus: true,
					scan: async () => true,
				});

				expect(result.dialogFocus?.dismissedBy).toBe("control");
				expect(result.restoration).toEqual(RESTORED);
			} finally {
				await page.close();
			}
		});

		it.each(["risky", "masked-action", "redirect", "changed-opener"])(
			"refuses an unsafe opener (%s)",
			async (mode) => {
				const page = await engine.newPage();

				try {
					const { result, clicks, active, scan } = await inspect(page, mode);

					expect(result.dialogFocus).toBeUndefined();
					expect(result.stopped).toEqual({
						reason: "not-eligible",
						detail: "unsafe-keyboard-activation",
					});
					expect(clicks).toEqual([]);
					expect(page.keyPresses).toEqual([]);
					expect(scan).not.toHaveBeenCalled();
					expect(active).toBe("before");

					if (mode === "changed-opener") {
						expect(result.restoration.mismatches).toContain("expanded");
					}
				} finally {
					await page.close();
				}
			},
		);

		it.each(["disabled", "inert", "submit", "in-link"])(
			"excludes an ineligible opener (%s)",
			async (mode) => {
				const page = await engine.newPage();

				try {
					const { result, clicks } = await inspect(page, mode);

					expect(result.stopped?.reason).toBe("not-eligible");
					expect(result.dialogFocus).toBeUndefined();
					expect(clicks).toEqual([]);
					expect(page.keyPresses).toEqual([]);
				} finally {
					await page.close();
				}
			},
		);

		it.each(["nested", "replaced"])(
			"stops without operating an unexpected modal (%s)",
			async (mode) => {
				const page = await engine.newPage();

				try {
					const { result, clicks } = await inspect(page, mode);

					expect(result.dialogFocus).toMatchObject({
						interrupted: "dialog-changed",
						dismissedBy: null,
					});
					expect(result.restoration.mismatches).toContain("dialog");
					expect(clicks).toEqual(["opener"]);
					expect(page.keyPresses).toEqual(["Enter", "Tab"]);
				} finally {
					await page.close();
				}
			},
		);

		it.each(["changed-dismissal", "changed-modality"])(
			"rechecks the focused close control on Enter (%s)",
			async (mode) => {
				const page = await engine.newPage();

				try {
					const { result, clicks } = await inspect(page, mode);

					expect(result.dialogFocus).toMatchObject({
						interrupted: "focus-changed",
						dismissedBy: null,
					});
					expect(result.restoration.mismatches).toContain("dialog");
					expect(clicks).toEqual(["opener"]);
				} finally {
					await page.close();
				}
			},
		);

		it("leaves a consent dialog shown at load untouched", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/dialog-in-modal.html`);
				const result = await exploreControl(page.adaptor, {
					selector: "#nested-opener",
					dialogFocus: true,
					scan: async () => true,
				});

				expect(result.dialogFocus).toBeUndefined();
				expect(result.scan).toBeNull();
				expect(page.keyPresses).toEqual([]);
				expect(await page.adaptor.evaluate(() => document.querySelector(":modal")?.id)).toBe(
					"consent",
				);
			} finally {
				await page.close();
			}
		});

		it("keeps native cleanup separate from an observed keyboard exit", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/dialog-command.html`);
				const result = await exploreControl(page.adaptor, {
					selector: "#newsletter-opener",
					dialogFocus: true,
					scan: async () => true,
				});

				expect(result.dialogFocus).toMatchObject({
					modality: "native",
					dismissedBy: null,
					returnedTo: null,
				});
				expect(result.restoration).toEqual(RESTORED);
				expect(page.keyPresses.filter((key) => key === "Escape")).toHaveLength(1);
			} finally {
				await page.close();
			}
		});
	},
);
