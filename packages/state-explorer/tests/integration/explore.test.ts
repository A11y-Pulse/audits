import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { nextPaintScript } from "@a11y-pulse/browser-adaptor/dom";
import { PlaywrightAdaptor } from "@a11y-pulse/browser-adaptor/playwright";
import { PuppeteerAdaptor, RequestInterception } from "@a11y-pulse/browser-adaptor/puppeteer";
import {
	describeEachEngine,
	type EnginePage,
	type FixtureServer,
	startFixtureServer,
} from "@a11y-pulse/integration-harness";
import type { Page as PlaywrightPage, Route } from "playwright-core";
import type { HTTPRequest, Page as PuppeteerPage } from "puppeteer";
import { afterAll, beforeAll, expect, it } from "vitest";
import { exploreDisclosure } from "../../src/index";
import type { ExploreDisclosureOptions } from "../../src/types";

const SETTLE_MS = 200;
const SCROLLED_TO_PX = 400;
const SLOW_SCAN_MS = 1_000;
const SHORT_LIMIT_MS = 200;
const SELECTOR = "#ship-toggle";

let server: FixtureServer;

beforeAll(async () => {
	server = await startFixtureServer(new URL("fixtures", import.meta.url));
});

afterAll(async () => {
	await server.close();
});

const puppeteerPages = new WeakMap<BrowserAdaptor, PuppeteerPage>();

function settle(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function received(method: string, path: string): number {
	return server.requests.filter((request) => request.method === method && request.path === path)
		.length;
}

function countUnlabelled(): number {
	return document.querySelectorAll("#ship input:not([aria-label])").length;
}

function countUnlabelledAnywhere(): number {
	return Array.from(document.querySelectorAll("input:not([aria-label])")).filter(
		(input) => !input.closest("[hidden]"),
	).length;
}

function clickTwice(id: string): void {
	const trigger = document.getElementById(id)!;
	trigger.click();
	trigger.click();
}

function focusSearch(): void {
	document.getElementById("search")!.focus();
}

function clickTrigger(): void {
	document.getElementById("ship-toggle")!.click();
}

function disclosureState(): { expanded: string | null; hidden: boolean } {
	return {
		expanded: document.getElementById("ship-toggle")!.getAttribute("aria-expanded"),
		hidden: document.getElementById("ship")!.hasAttribute("hidden"),
	};
}

const COLLAPSED = { expanded: "false", hidden: true };
const RESTORED = { restored: true, mismatches: [] };

/** Load `fixture` with no requests recorded yet. */
async function load(page: EnginePage<BrowserAdaptor>, fixture: string): Promise<void> {
	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
}

function explore(
	page: EnginePage<BrowserAdaptor>,
	options: Partial<ExploreDisclosureOptions<number>> = {},
) {
	return exploreDisclosure(page.adaptor, {
		selector: SELECTOR,
		scan: () => page.adaptor.evaluate(countUnlabelled),
		...options,
	});
}

describeEachEngine<BrowserAdaptor>(
	"exploreDisclosure against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => {
				const adaptor = new PuppeteerAdaptor(page);
				puppeteerPages.set(adaptor, page);

				return adaptor;
			},
			playwright: (page) => new PlaywrightAdaptor(page),
		},
	},
	(engine) => {
		it("scans the open panel and closes it again", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "shipping.html");
				const result = await explore(page);

				expect(result.scan).toBe(1);
				expect(result.stopped).toBeNull();
				expect(result.step?.text).toBe("Open Shipping.");
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("blocks a POST the trigger sends when opened, and still scans the panel", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "posts-on-open.html");
				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(received("POST", "/track")).toBe(1);

				await load(page, "posts-on-open.html");
				const result = await explore(page);
				await settle();

				expect(received("POST", "/track")).toBe(0);
				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.blocked.requests[0]).toEqual({
					method: "POST",
					url: expect.stringMatching(/\/track$/),
					navigation: false,
				});
				expect(result.blocked.requestCount).toBeGreaterThanOrEqual(1);
				expect(result.step?.requestsBlocked).toEqual({
					count: result.blocked.requestCount,
					first: { method: "POST", url: expect.stringMatching(/\/track$/), navigation: false },
				});
				expect(result.step).toMatchObject({ role: "button", panelId: "ship" });
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("blocks a POST the page sends after the control has closed", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "post-after-close.html");
				await page.adaptor.evaluate(clickTwice, "one");
				await settle();

				expect(received("POST", "/closed")).toBe(1);

				await load(page, "post-after-close.html");
				const result = await explore(page, {
					selector: "#one",
					scan: () => page.adaptor.evaluate(countUnlabelledAnywhere),
				});
				await settle();

				expect(received("POST", "/closed")).toBe(0);
				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.step?.requestsBlocked.count).toBe(1);
				expect(result.step?.requestsBlocked.first?.url).toMatch(/\/closed$/);
			} finally {
				await page.close();
			}
		});

		it("blocks a popup the trigger opens, and still scans the panel", async () => {
			const page = await engine.newPage();
			let popups = 0;

			try {
				await load(page, "popup-on-open.html");
				page.onPopup(() => {
					popups++;
				});
				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(received("GET", "/promo.html")).toBe(1);
				expect(popups).toBe(1);

				await load(page, "popup-on-open.html");
				popups = 0;
				page.onPopup(() => {
					popups++;
				});
				const result = await explore(page);
				await settle();

				expect(received("GET", "/promo.html")).toBe(0);
				expect(popups).toBe(0);
				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.blocked.popups).toBeGreaterThanOrEqual(1);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
				expect(
					await page.adaptor.evaluate(() =>
						/\[native code\]/.test(Function.prototype.toString.call(window.open)),
					),
				).toBe(true);
			} finally {
				await page.close();
			}
		});

		it.each([
			{ subject: "submits a form to a new window", fixture: "blank-form", method: "POST" },
			{ subject: "follows a link to a new window", fixture: "blank-link", method: "GET" },
			{
				subject: "calls submit() on a form that targets a new window",
				fixture: "blank-form-submit",
				method: "POST",
			},
			{
				subject: "clicks a button whose formtarget is a new window",
				fixture: "blank-formtarget",
				method: "POST",
			},
		])("blocks a trigger that $subject, and still scans the panel", async ({ fixture, method }) => {
			const page = await engine.newPage();
			let popups = 0;

			try {
				await load(page, `${fixture}-on-open.html`);
				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(received(method, "/track")).toBe(1);

				await load(page, `${fixture}-on-open.html`);
				page.onPopup(() => {
					popups++;
				});
				const result = await explore(page);
				await settle();

				expect(received(method, "/track")).toBe(0);
				expect(received("POST", "/track")).toBe(0);
				expect(popups).toBe(0);
				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.blocked.popups).toBeGreaterThanOrEqual(1);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("stops at a window opened by a submit() saved at load, unless the adaptor stopped its POST", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "captured-submit-on-open.html");
				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(received("POST", "/track")).toBe(1);

				await load(page, "captured-submit-on-open.html");
				const result = await explore(page);
				await settle();

				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);

				if (engine.driver === "puppeteer") {
					expect(result.stopped).toEqual({ reason: "popup-escaped" });
					expect(result.scan).toBeNull();
					expect(result.blocked.requests).toContainEqual(
						expect.objectContaining({ popup: true, prevented: false }),
					);
				} else {
					expect(received("POST", "/track")).toBe(0);
					expect(result.stopped).toBeNull();
					expect(result.scan).toBe(1);
					expect(result.blocked.requests).toContainEqual(
						expect.objectContaining({ popup: true, prevented: true }),
					);
				}
			} finally {
				await page.close();
			}
		});

		it("reports a panel that waits for a blocked request as not opening, naming the request", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "opens-after-post.html");
				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(received("POST", "/track")).toBe(1);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual({
					expanded: "true",
					hidden: false,
				});

				await load(page, "opens-after-post.html");
				const result = await explore(page);
				await settle();

				expect(received("POST", "/track")).toBe(0);
				expect(result.stopped).toEqual({ reason: "did-not-open" });
				expect(result.scan).toBeNull();
				expect(result.blocked.requests).toEqual([
					{ method: "POST", url: expect.stringMatching(/\/track$/), navigation: false },
				]);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("does not scan a panel that closes again while waiting for a paint", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "closes-on-paint.html");
				const result = await explore(page);

				expect(result.stopped).toEqual({ reason: "did-not-open" });
				expect(result.scan).toBeNull();
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("still scans once a popup is blocked while waiting for a paint", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "popup-on-paint.html");
				await page.adaptor.evaluate(clickTrigger);
				await page.adaptor.evaluate(nextPaintScript);
				await settle();

				expect(received("GET", "/promo.html")).toBe(1);

				await load(page, "popup-on-paint.html");
				const result = await explore(page);
				await settle();

				expect(received("GET", "/promo.html")).toBe(0);
				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.blocked.popups).toBe(1);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it.each([
			["", "focus-and-scroll.html"],
			[" on a page that scrolls smoothly", "smooth-scroll.html"],
		])("puts focus and scrolling back%s", async (_name, fixture) => {
			const page = await engine.newPage();

			try {
				await load(page, fixture);
				await page.adaptor.evaluate((scrollY: number) => {
					document.getElementById("search")!.focus({ preventScroll: true });
					window.scrollTo({ top: scrollY, behavior: "instant" });
				}, SCROLLED_TO_PX);
				const result = await explore(page);

				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(
					await page.adaptor.evaluate(() => ({
						focused: document.activeElement?.id,
						scrollY: window.scrollY,
					})),
				).toEqual({ focused: "search", scrollY: SCROLLED_TO_PX });
			} finally {
				await page.close();
			}
		});

		it("reports a panel that will not close as a partial run", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "sticky.html");
				const result = await explore(page);

				expect(result.scan).toBe(1);
				expect(result.restoration.restored).toBe(false);
				expect(result.restoration.mismatches).toEqual(
					expect.arrayContaining(["expanded", "panel"]),
				);
			} finally {
				await page.close();
			}
		});

		it("reports focus that closing the panel moves before the page is handed back", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "focus-moves-after-close.html");
				await page.adaptor.evaluate(focusSearch);
				const result = await explore(page);

				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual({ restored: false, mismatches: ["focus"] });
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
				expect(await page.adaptor.evaluate(() => document.activeElement?.id)).toBe("ship-toggle");
			} finally {
				await page.close();
			}
		});

		it("reports a panel left showing after aria-expanded resets", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "stale-panel.html");
				const result = await explore(page);

				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual({ restored: false, mismatches: ["panel"] });
			} finally {
				await page.close();
			}
		});

		it("keeps a scan that runs past the time limit, then closes the panel", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "slow-scan.html");
				const result = await explore(page, {
					timeLimit: SHORT_LIMIT_MS,
					scan: async () => {
						await page.adaptor.evaluate(
							(delay: number) => new Promise((resolve) => setTimeout(resolve, delay)),
							SLOW_SCAN_MS,
						);

						return page.adaptor.evaluate(countUnlabelled);
					},
				});

				expect(result.stopped).toEqual({ reason: "time-limit" });
				expect(result.scan).toBe(1);
				expect(result.restoration.restored).toBe(true);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("scans a panel the click replaces with a new element of the same id", async () => {
			const page = await engine.newPage();

			try {
				await load(page, "replaced-panel.html");
				const result = await explore(page);

				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);
			} finally {
				await page.close();
			}
		});

		it("records a popup raised when focus is put back", async () => {
			const page = await engine.newPage();
			let popups = 0;

			try {
				await load(page, "popup-on-refocus.html");
				page.onPopup(() => {
					popups++;
				});
				await page.adaptor.evaluate(clickTrigger);
				await page.adaptor.evaluate(focusSearch);
				await settle();

				expect(received("GET", "/promo.html")).toBe(1);
				expect(popups).toBe(1);

				await load(page, "popup-on-refocus.html");
				popups = 0;
				page.onPopup(() => {
					popups++;
				});
				await page.adaptor.evaluate(focusSearch);
				const result = await explore(page);
				await settle();

				expect(received("GET", "/promo.html")).toBe(0);
				expect(popups).toBe(0);
				expect(result.scan).toBe(1);
				expect(result.restoration).toEqual(RESTORED);
				expect(result.stopped).toBeNull();
				expect(result.blocked.popups).toBe(1);
			} finally {
				await page.close();
			}
		});

		it.skipIf(engine.driver !== "puppeteer")(
			"declines, touching nothing, when the caller's request handler could let a POST through",
			async () => {
				const page = await engine.newPage();
				let calls = 0;

				try {
					const raw = puppeteerPages.get(page.adaptor)!;
					await raw.setRequestInterception(true);
					raw.on("request", (request: HTTPRequest) => {
						if (request.url().endsWith("/track")) {
							calls++;
						}

						request.continue();
					});
					await load(page, "posts-on-open.html");
					await page.adaptor.evaluate(clickTrigger);
					await settle();

					expect(received("POST", "/track")).toBe(1);
					expect(calls).toBe(1);

					await load(page, "posts-on-open.html");
					const result = await explore(page);
					await settle();

					expect(received("POST", "/track")).toBe(0);
					expect(result.stopped).toEqual({ reason: "requests-unblockable" });
					expect(result.trigger).toBeNull();
					expect(result.scan).toBeNull();
					expect(await page.adaptor.evaluate(disclosureState)).toEqual(COLLAPSED);

					await page.adaptor.evaluate(clickTrigger);
					await settle();

					expect(received("POST", "/track")).toBe(1);
					expect(calls).toBe(2);
				} finally {
					await page.close();
				}
			},
		);
	},
);

const TEST_HEADER = "x-a11y-pulse-test";

/** Raw pages of the suite below, so each test can install the caller's handler on its engine. */
const callerPages = new WeakMap<BrowserAdaptor, PuppeteerPage | PlaywrightPage>();

function withHeader(method: string, path: string): boolean[] {
	return server.requests
		.filter((request) => request.method === method && request.path === path)
		.map((request) => request.headers[TEST_HEADER] === "1");
}

describeEachEngine<BrowserAdaptor>(
	"exploreDisclosure alongside a caller's request handler (integration)",
	{
		adaptor: {
			puppeteer: (page) => {
				const adaptor = new PuppeteerAdaptor(page, {
					interception: RequestInterception.for(page),
				});
				callerPages.set(adaptor, page);

				return adaptor;
			},
			playwright: (page) => {
				const adaptor = new PlaywrightAdaptor(page);
				callerPages.set(adaptor, page);

				return adaptor;
			},
		},
	},
	(engine) => {
		it("blocks the POST ahead of the caller's handler, which keeps adding its header", async () => {
			const page = await engine.newPage();
			const raw = callerPages.get(page.adaptor)!;

			try {
				if (engine.driver === "playwright") {
					await (raw as PlaywrightPage).route("**/*", (route: Route) =>
						route.continue({ headers: { ...route.request().headers(), [TEST_HEADER]: "1" } }),
					);
				} else {
					await RequestInterception.for(raw as PuppeteerPage).use((request: HTTPRequest) =>
						request.continue({ headers: { ...request.headers(), [TEST_HEADER]: "1" } }),
					);
				}

				await load(page, "posts-on-open.html");
				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(withHeader("POST", "/track")).toEqual([true]);

				server.requests.length = 0;
				await page.goto(`${server.url}/posts-on-open.html`);

				expect(withHeader("GET", "/posts-on-open.html")).toEqual([true]);
				expect(withHeader("GET", "/toggle.js")).toEqual([true]);

				server.requests.length = 0;
				const result = await explore(page);
				await settle();

				expect(result.stopped).toBeNull();
				expect(result.scan).toBe(1);
				expect(result.blocked.requests[0]).toMatchObject({ method: "POST" });
				expect(received("POST", "/track")).toBe(0);
				expect(
					server.requests.every(
						(request) => request.method !== "GET" || request.headers[TEST_HEADER] === "1",
					),
				).toBe(true);

				await page.adaptor.evaluate(clickTrigger);
				await settle();

				expect(withHeader("POST", "/track")).toEqual([true]);
			} finally {
				await page.close();
			}
		});
	},
);
