import {
	type BrowserAdaptor,
	FROM_POPUP,
	type InterceptedRequest,
	RequestBlockingUnavailableError,
} from "@a11y-pulse/browser-adaptor";
import { PlaywrightAdaptor, POPUP_GRACE_MS } from "@a11y-pulse/browser-adaptor/playwright";
import {
	PUPPETEER_OWN_REQUEST_LISTENERS,
	PuppeteerAdaptor,
	RequestInterception,
} from "@a11y-pulse/browser-adaptor/puppeteer";
import {
	describeEachEngine,
	type EnginePage,
	type FixtureServer,
	startFixtureServer,
} from "@a11y-pulse/integration-harness";
import type { Page as PlaywrightPage, Route } from "playwright-core";
import type { HTTPRequest, Page as PuppeteerPage } from "puppeteer";
import { afterAll, beforeAll, expect, it, type Mock, vi } from "vitest";

const SETTLE_MS = 200;

let server: FixtureServer;

beforeAll(async () => {
	server = await startFixtureServer(new URL("fixtures", import.meta.url));
});

afterAll(async () => {
	await server.close();
});

const rawPages = new WeakMap<BrowserAdaptor, PuppeteerPage | PlaywrightPage>();

function remember(adaptor: BrowserAdaptor, page: PuppeteerPage | PlaywrightPage): BrowserAdaptor {
	rawPages.set(adaptor, page);

	return adaptor;
}

function clickGo(): void {
	document.getElementById("go")!.click();
}

function blockUnsafe(request: InterceptedRequest): boolean {
	return request.method !== "GET" || request.navigation;
}

function settle(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function sent(method: string, path: string): number {
	return server.requests.filter((request) => request.method === method && request.path === path)
		.length;
}

/**
 * Load `fixture`, click its button with nothing blocking, and check the request it makes really
 * arrives. Leaves the fixture freshly loaded with no requests recorded.
 */
async function provesItSends(
	page: EnginePage<BrowserAdaptor>,
	fixture: string,
	method: string,
	path: string,
): Promise<void> {
	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
	await page.adaptor.evaluate(clickGo);
	await settle();

	expect(sent(method, path)).toBe(1);

	await page.goto(`${server.url}/${fixture}`);
	server.requests.length = 0;
}

/**
 * Click the button while unsafe requests are blocked, then release the block.
 */
async function clickWhileBlocked(page: EnginePage<BrowserAdaptor>): Promise<Mock> {
	const onBlocked = vi.fn();
	const release = await page.adaptor.blockRequests!(blockUnsafe, onBlocked);
	await page.adaptor.evaluate(clickGo);
	await settle();
	await release();

	return onBlocked;
}

describeEachEngine<BrowserAdaptor>(
	"blockRequests against a real page (integration)",
	{
		adaptor: {
			puppeteer: (page) => remember(new PuppeteerAdaptor(page), page),
			playwright: (page) => remember(new PlaywrightAdaptor(page), page),
		},
	},
	(engine) => {
		it.each([
			{
				subject: "a fetch POST",
				fixture: "fetch",
				method: "POST",
				path: "/cart",
				navigation: false,
			},
			{
				subject: "a POST from a fetch captured at load",
				fixture: "captured-fetch",
				method: "POST",
				path: "/cart",
				navigation: false,
			},
			{
				subject: "sendBeacon",
				fixture: "beacon",
				method: "POST",
				path: "/beacon",
				navigation: false,
			},
			{ subject: "an XHR PUT", fixture: "xhr", method: "PUT", path: "/cart", navigation: false },
			{
				subject: "a form POST",
				fixture: "form-post",
				method: "POST",
				path: "/order",
				navigation: true,
			},
			{
				subject: "a main-frame navigation",
				fixture: "navigate",
				method: "GET",
				path: "/elsewhere.html",
				navigation: true,
			},
		])("blocks $subject", async ({ fixture, method, path, navigation }) => {
			const page = await engine.newPage();

			try {
				await provesItSends(page, `${fixture}.html`, method, path);
				const before = page.url();
				const onBlocked = await clickWhileBlocked(page);

				expect(sent(method, path)).toBe(0);
				expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
					method,
					url: server.url + path,
					navigation,
				});
				expect(page.url()).toBe(before);
			} finally {
				await page.close();
			}
		});

		it("reports a window the page opens", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/popup-link.html`);
				const onBlocked = await clickWhileBlocked(page);

				// Puppeteer only sees a window once its first request has left.
				const report = { ...FROM_POPUP, prevented: engine.driver === "playwright" };

				expect(onBlocked).toHaveBeenCalledWith(expect.objectContaining(report));

				for (const [request] of onBlocked.mock.calls) {
					expect(request).toMatchObject(report);
				}
			} finally {
				await page.close();
			}
		});

		it.skipIf(engine.driver !== "playwright").each([
			{ subject: "a form POST", fixture: "popup-form-post", method: "POST", path: "/order" },
			{
				subject: "a form's native submit()",
				fixture: "popup-form-submit",
				method: "POST",
				path: "/order",
			},
			{ subject: "a link", fixture: "popup-link", method: "GET", path: "/elsewhere.html" },
		])("blocks every request of a window $subject opens", async ({ fixture, method, path }) => {
			const page = await engine.newPage();

			try {
				await provesItSends(page, `${fixture}.html`, method, path);
				const onBlocked = await clickWhileBlocked(page);

				expect(sent(method, path)).toBe(0);
				expect(onBlocked).toHaveBeenCalledWith({
					method,
					url: server.url + path,
					...FROM_POPUP,
				});
			} finally {
				await page.close();
			}
		});

		it.skipIf(engine.driver !== "playwright").each([
			{ subject: "a form POST", fixture: "popup-form-post" },
			{ subject: "a form's native submit()", fixture: "popup-form-submit" },
			{ subject: "a link", fixture: "popup-link" },
		])("closes a window $subject opened, once released", async ({ fixture }) => {
			const page = await engine.newPage();
			const context = (rawPages.get(page.adaptor) as PlaywrightPage).context();

			try {
				await page.goto(`${server.url}/${fixture}.html`);
				const tabs = context.pages().length;
				await clickWhileBlocked(page);

				expect(context.pages()).toHaveLength(tabs);
			} finally {
				await page.close();
			}
		});

		it.skipIf(engine.driver !== "playwright")(
			"sends nothing from a window that had not made its request when released",
			async () => {
				const page = await engine.newPage();

				// The window sends its request after longer than one settle, with nothing blocking.
				const afterItsRequest = async (): Promise<void> => {
					await settle();
					await settle();
				};

				try {
					await page.goto(`${server.url}/popup-late-post.html`);
					server.requests.length = 0;
					await page.adaptor.evaluate(clickGo);
					await afterItsRequest();

					expect(sent("POST", "/order")).toBe(1);

					server.requests.length = 0;
					const onBlocked = vi.fn();
					const release = await page.adaptor.blockRequests!(blockUnsafe, onBlocked);
					await page.adaptor.evaluate(clickGo);
					// Released once the adaptor has seen the window, before the window's request.
					await expect.poll(() => onBlocked.mock.calls.length).toBeGreaterThan(0);
					await release();
					await afterItsRequest();

					expect(sent("POST", "/order")).toBe(0);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"leaves open a tab the caller opened while blocking",
			async () => {
				const page = await engine.newPage();
				// Playwright gives each harness page a context of its own, so the two tabs need a new one.
				const context = await (rawPages.get(page.adaptor) as PlaywrightPage)
					.context()
					.browser()!
					.newContext();

				try {
					const main = await context.newPage();
					await main.goto(`${server.url}/popup-link.html`);
					const release = await new PlaywrightAdaptor(main).blockRequests(blockUnsafe, vi.fn());
					const tab = await context.newPage();
					await release();

					expect(tab.isClosed()).toBe(false);
				} finally {
					await context.close();
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright").each([
			{ subject: "a form POST", fixture: "popup-form-post", method: "POST", path: "/order" },
			{
				subject: "a form's native submit()",
				fixture: "popup-form-submit",
				method: "POST",
				path: "/order",
			},
			{ subject: "a link", fixture: "popup-link", method: "GET", path: "/elsewhere.html" },
		])(
			"sends nothing from a window $subject was opening when the block was released",
			async ({ fixture, method, path }) => {
				const page = await engine.newPage();

				try {
					await provesItSends(page, `${fixture}.html`, method, path);
					const release = await page.adaptor.blockRequests!(blockUnsafe, vi.fn());
					// Released at once, before Playwright has reported the window.
					await page.adaptor.evaluate(clickGo);
					await release();
					await settle();
					await settle();

					expect(sent(method, path)).toBe(0);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"closes a window the page was opening when the block was released",
			async () => {
				const page = await engine.newPage();
				const context = (rawPages.get(page.adaptor) as PlaywrightPage).context();

				try {
					await page.goto(`${server.url}/popup-link.html`);
					const tabs = context.pages().length;
					const release = await page.adaptor.blockRequests!(blockUnsafe, vi.fn());
					await page.adaptor.evaluate(clickGo);
					await release();

					await expect.poll(() => context.pages().length).toBe(tabs);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"lets a window the page opens load once the time after the release is up",
			async () => {
				const page = await engine.newPage();

				try {
					await page.goto(`${server.url}/popup-link.html`);
					server.requests.length = 0;
					await clickWhileBlocked(page);
					await new Promise((resolve) => setTimeout(resolve, POPUP_GRACE_MS));
					await settle();
					await page.adaptor.evaluate(clickGo);
					await settle();

					expect(sent("GET", "/elsewhere.html")).toBe(1);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"lets a tab the caller opens just after the release load",
			async () => {
				const page = await engine.newPage();
				// Playwright gives each harness page a context of its own, so the two tabs need a new one.
				const context = await (rawPages.get(page.adaptor) as PlaywrightPage)
					.context()
					.browser()!
					.newContext();

				try {
					const main = await context.newPage();
					await main.goto(`${server.url}/popup-link.html`);
					const release = await new PlaywrightAdaptor(main).blockRequests(blockUnsafe, vi.fn());
					await release();
					server.requests.length = 0;
					const tab = await context.newPage();
					await tab.goto(`${server.url}/elsewhere.html`);

					expect(sent("GET", "/elsewhere.html")).toBe(1);
				} finally {
					await context.close();
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"lets the page's own requests through at once when released",
			async () => {
				const page = await engine.newPage();

				try {
					await page.goto(`${server.url}/fetch.html`);
					server.requests.length = 0;
					const release = await page.adaptor.blockRequests!(blockUnsafe, vi.fn());
					await release();
					await page.adaptor.evaluate(clickGo);
					await settle();

					expect(sent("POST", "/cart")).toBe(1);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "puppeteer")("stops reporting windows once released", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/popup-link.html`);
				const onBlocked = await clickWhileBlocked(page);
				onBlocked.mockClear();
				await page.adaptor.evaluate(clickGo);
				await settle();

				expect(onBlocked).not.toHaveBeenCalled();
			} finally {
				await page.close();
			}
		});

		it("lets GETs through", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/get-image.html`);
				server.requests.length = 0;
				const onBlocked = await clickWhileBlocked(page);

				expect(sent("GET", "/pixel.svg")).toBe(1);
				expect(onBlocked).not.toHaveBeenCalled();
			} finally {
				await page.close();
			}
		});

		it("leaves alone a tab that was already open beside the page", async () => {
			const page = await engine.newPage();
			const raw = rawPages.get(page.adaptor)!;
			// Playwright gives each harness page a context of its own, so the two tabs need a new one.
			const context =
				engine.driver === "playwright"
					? await (raw as PlaywrightPage).context().browser()!.newContext()
					: null;
			const main = context ? await context.newPage() : (raw as PuppeteerPage);
			const sibling = context
				? await context.newPage()
				: await (raw as PuppeteerPage).browserContext().newPage();
			const adaptor = context ? new PlaywrightAdaptor(main as PlaywrightPage) : page.adaptor;
			const clickSibling = async (): Promise<void> => {
				server.requests.length = 0;
				await (sibling as PuppeteerPage).evaluate(clickGo);
				await settle();
			};

			try {
				await main.goto(`${server.url}/fetch.html`);
				await sibling.goto(`${server.url}/get-image.html`);
				await clickSibling();

				expect(sent("GET", "/pixel.svg")).toBe(1);

				const onBlocked = vi.fn();
				const release = await adaptor.blockRequests!(blockUnsafe, onBlocked);
				await clickSibling();

				expect(sent("GET", "/pixel.svg")).toBe(1);
				expect(onBlocked).not.toHaveBeenCalled();

				await adaptor.evaluate(clickGo);
				await settle();

				expect(sent("POST", "/cart")).toBe(0);
				expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
					method: "POST",
					url: `${server.url}/cart`,
					navigation: false,
				});

				await release();
				await clickSibling();

				expect(sent("GET", "/pixel.svg")).toBe(1);
			} finally {
				await sibling.close();
				await context?.close();
				await page.close();
			}
		});

		it("stops blocking once released", async () => {
			const page = await engine.newPage();

			try {
				await page.goto(`${server.url}/fetch.html`);
				server.requests.length = 0;
				await clickWhileBlocked(page);
				await page.adaptor.evaluate(clickGo);
				await settle();

				expect(sent("POST", "/cart")).toBe(1);
			} finally {
				await page.close();
			}
		});

		it.skipIf(engine.driver !== "puppeteer")(
			"counts Puppeteer's own request listeners",
			async () => {
				const page = await engine.newPage();

				try {
					await page.goto(`${server.url}/get-image.html`);
					const raw = rawPages.get(page.adaptor) as PuppeteerPage;

					expect(raw.listenerCount("request")).toBe(PUPPETEER_OWN_REQUEST_LISTENERS);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "puppeteer")(
			"declines and keeps the caller's request handler when it already intercepts",
			async () => {
				const page = await engine.newPage();
				let calls = 0;

				try {
					const raw = rawPages.get(page.adaptor) as PuppeteerPage;
					await raw.setRequestInterception(true);
					raw.on("request", (request: HTTPRequest) => {
						if (request.url().endsWith("/cart")) {
							calls++;
						}

						request.continue();
					});
					await provesItSends(page, "fetch.html", "POST", "/cart");
					const onBlocked = vi.fn();

					await expect(page.adaptor.blockRequests!(blockUnsafe, onBlocked)).rejects.toBeInstanceOf(
						RequestBlockingUnavailableError,
					);

					await page.adaptor.evaluate(clickGo);
					await settle();

					expect(onBlocked).not.toHaveBeenCalled();
					expect(calls).toBe(2);
					expect(sent("POST", "/cart")).toBe(1);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"stops a request that a caller's earlier route continues",
			async () => {
				const page = await engine.newPage();
				let calls = 0;

				try {
					const raw = rawPages.get(page.adaptor) as PlaywrightPage;
					await raw.route("**/cart", (route: Route) => {
						calls++;
						route.continue();
					});
					await provesItSends(page, "fetch.html", "POST", "/cart");
					const onBlocked = await clickWhileBlocked(page);

					expect(sent("POST", "/cart")).toBe(0);
					expect(onBlocked).toHaveBeenCalledTimes(1);
					expect(calls).toBe(1);
				} finally {
					await page.close();
				}
			},
		);

		it.skipIf(engine.driver !== "playwright")(
			"keeps the caller's route once released",
			async () => {
				const page = await engine.newPage();
				let calls = 0;

				try {
					await page.goto(`${server.url}/get-image.html`);
					const raw = rawPages.get(page.adaptor) as PlaywrightPage;
					await raw.route("**/pixel.svg", (route: Route) => {
						calls++;
						route.fallback();
					});
					const release = await page.adaptor.blockRequests!(blockUnsafe, () => {});
					await release();
					server.requests.length = 0;
					await page.adaptor.evaluate(clickGo);
					await settle();

					expect(calls).toBe(1);
					expect(sent("GET", "/pixel.svg")).toBe(1);
				} finally {
					await page.close();
				}
			},
		);
	},
);

const TEST_HEADER = "x-a11y-pulse-test";

/** How a caller that intercepts requests itself is wired up on each engine. */
const callerAdaptors = {
	puppeteer: (page: PuppeteerPage) =>
		remember(new PuppeteerAdaptor(page, { interception: RequestInterception.for(page) }), page),
	playwright: (page: PlaywrightPage) => remember(new PlaywrightAdaptor(page), page),
};

/**
 * Install a caller's handler that adds `TEST_HEADER` to every request, and throws instead for a
 * path ending in `throwsOn`: on Puppeteer through the page's `RequestInterception`, on Playwright
 * as a route registered before any blocking starts.
 */
async function installCallerHandler(
	page: EnginePage<BrowserAdaptor>,
	throwsOn?: string,
): Promise<void> {
	const raw = rawPages.get(page.adaptor)!;

	if ("route" in raw) {
		await (raw as PlaywrightPage).route("**/*", (route: Route) =>
			route.continue({ headers: { ...route.request().headers(), [TEST_HEADER]: "1" } }),
		);

		return;
	}

	await RequestInterception.for(raw as PuppeteerPage).use((request: HTTPRequest) => {
		if (throwsOn !== undefined && request.url().endsWith(throwsOn)) {
			throw new Error("the caller's handler failed");
		}

		return request.continue({ headers: { ...request.headers(), [TEST_HEADER]: "1" } });
	});
}

function arrived(method: string, path: string) {
	return server.requests.filter((request) => request.method === method && request.path === path);
}

function withHeader(method: string, path: string): boolean[] {
	return arrived(method, path).map((request) => request.headers[TEST_HEADER] === "1");
}

async function freshLoad(page: EnginePage<BrowserAdaptor>): Promise<void> {
	await page.goto(`${server.url}/fetch-get-and-post.html`);
	server.requests.length = 0;
}

async function click(page: EnginePage<BrowserAdaptor>): Promise<void> {
	await page.adaptor.evaluate(clickGo);
	await settle();
}

describeEachEngine<BrowserAdaptor>(
	"blockRequests alongside a caller's request handler (integration)",
	{ adaptor: callerAdaptors },
	(engine) => {
		it("lets the POST through with the caller's handler alone, then blocks it ahead of the handler, then lets it through again", async () => {
			const page = await engine.newPage();

			try {
				await installCallerHandler(page);

				// The caller's handler alone lets the POST through.
				await freshLoad(page);
				await click(page);

				expect(withHeader("GET", "/data")).toEqual([true]);
				expect(withHeader("POST", "/save")).toEqual([true]);

				// Blocking takes precedence over the caller's handler.
				await freshLoad(page);
				const onBlocked = vi.fn();
				const release = await page.adaptor.blockRequests!(blockUnsafe, onBlocked);
				await click(page);

				expect(sent("POST", "/save")).toBe(0);
				expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
					method: "POST",
					url: `${server.url}/save`,
					navigation: false,
				});
				expect(withHeader("GET", "/data")).toEqual([true]);

				// The caller's handler keeps working after release.
				await release();
				server.requests.length = 0;
				await click(page);

				expect(withHeader("POST", "/save")).toEqual([true]);
			} finally {
				await page.close();
			}
		});
	},
);

describeEachEngine<BrowserAdaptor>(
	"RequestInterception on Puppeteer (integration)",
	{
		adaptor: callerAdaptors,
		unsupported: {
			"playwright-chromium": "Playwright routes are not handlers the adaptor calls",
			"playwright-firefox": "Playwright routes are not handlers the adaptor calls",
			"playwright-webkit": "Playwright routes are not handlers the adaptor calls",
		},
	},
	(engine) => {
		it("a handler that throws does not stop the page or let a blocked request through", async () => {
			const page = await engine.newPage();

			try {
				await installCallerHandler(page, "/data");
				server.requests.length = 0;
				await page.goto(`${server.url}/fetch-get-and-post.html`);

				expect(withHeader("GET", "/fetch-get-and-post.html")).toEqual([true]);

				server.requests.length = 0;
				const release = await page.adaptor.blockRequests!(blockUnsafe, () => {});
				await click(page);
				await release();

				expect(withHeader("GET", "/data")).toEqual([false]);
				expect(sent("POST", "/save")).toBe(0);
			} finally {
				await page.close();
			}
		});
	},
);

describeEachEngine<BrowserAdaptor>(
	"RequestInterception beside an unknown listener (integration)",
	{
		adaptor: callerAdaptors,
		unsupported: {
			"playwright-chromium":
				"Playwright has no request listener list; routes compose by order, see Task 6's design",
			"playwright-firefox":
				"Playwright has no request listener list; routes compose by order, see Task 6's design",
			"playwright-webkit":
				"Playwright has no request listener list; routes compose by order, see Task 6's design",
		},
	},
	(engine) => {
		it("refuses alongside an unknown listener", async () => {
			const page = await engine.newPage();
			const seen: string[] = [];

			try {
				await installCallerHandler(page);
				const raw = rawPages.get(page.adaptor) as PuppeteerPage;
				raw.on("request", (request: HTTPRequest) => {
					seen.push(request.url());
				});
				await freshLoad(page);

				await expect(page.adaptor.blockRequests!(blockUnsafe, () => {})).rejects.toBeInstanceOf(
					RequestBlockingUnavailableError,
				);

				await click(page);

				expect(withHeader("POST", "/save")).toEqual([true]);
				expect(seen).toContain(`${server.url}/save`);
			} finally {
				await page.close();
			}
		});
	},
);
