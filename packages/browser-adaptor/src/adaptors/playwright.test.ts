import {
	CLEAN_UP_MS,
	expectCallTimeout,
	expectEvaluationTimeout,
	SHORT_TIMEOUT_MS,
	TIMEOUT_MS,
	unanswered,
	useCallTimers,
} from "@a11y-pulse/integration-harness/call-timeout";
import type { Page } from "playwright-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageUnresponsiveError } from "../call-limit.js";
import { PlaywrightAdaptor, POPUP_GRACE_MS } from "./playwright.js";

type EvaluateMock = ReturnType<typeof vi.fn>;

function evaluatingPage(): { page: Page; evaluate: EvaluateMock } {
	const evaluate = vi.fn(async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg));

	return { page: { evaluate } as unknown as Page, evaluate };
}

function cdpPage(send: EvaluateMock): { page: Page; newCDPSession: EvaluateMock } {
	const newCDPSession = vi.fn(async () => ({ send }));

	return {
		page: { context: () => ({ newCDPSession }), evaluate: async () => {} } as unknown as Page,
		newCDPSession,
	};
}

// What the adaptor does to a real page (key presses, clipped captures, focus emulation, evaluating
// with handles, dismissing dialogs) is covered against real browsers by
// tab-orchestrator/tests/integration/browser-adaptor.test.ts. The tests here cover what a browser
// run cannot show: which protocol calls are made when, and the paths taken when something is
// unavailable or refused.

const EVAL_REFUSED =
	"EvalError: Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive";

describe("PlaywrightAdaptor.evaluate", () => {
	it("rebuilds the packed function in the page and applies its args", async () => {
		const { page } = evaluatingPage();

		const sum = await new PlaywrightAdaptor(page).evaluate(
			function add(a: number, b: number) {
				return a + b;
			},
			2,
			3,
		);

		expect(sum).toBe(5);
	});

	it("calls the function by handle when the page refuses to build it from a string", async () => {
		const dispose = vi.fn(async () => {});
		const evaluateHandle = vi.fn(async (expression: string) => ({
			// Stands in for Playwright evaluating the expression itself, outside page script.
			evaluate: async (caller: (fn: unknown, packed: unknown) => unknown, packed: unknown) =>
				caller(new Function(`return ${expression}`)(), packed),
			dispose,
		}));
		const page = {
			evaluate: async () => {
				throw new Error(EVAL_REFUSED);
			},
			evaluateHandle,
		} as unknown as Page;

		const sum = await new PlaywrightAdaptor(page).evaluate(
			function add(a: number, b: number) {
				return a + b;
			},
			2,
			3,
		);

		expect(sum).toBe(5);
		expect(evaluateHandle).toHaveBeenCalledTimes(1);
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it("releases the function handle when the call through it throws", async () => {
		const dispose = vi.fn(async () => {});
		const page = {
			evaluate: async () => {
				throw new Error(EVAL_REFUSED);
			},
			evaluateHandle: async () => ({
				evaluate: async () => {
					throw new Error("page function threw");
				},
				dispose,
			}),
		} as unknown as Page;

		await expect(new PlaywrightAdaptor(page).evaluate(() => 1)).rejects.toThrow(
			"page function threw",
		);
		expect(dispose).toHaveBeenCalledTimes(1);
	});

	it("reports a CSP problem when the page refuses both routes", async () => {
		const page = {
			evaluate: async () => {
				throw new Error(EVAL_REFUSED);
			},
			evaluateHandle: async () => {
				throw new Error(EVAL_REFUSED);
			},
		} as unknown as Page;

		await expect(new PlaywrightAdaptor(page).evaluate(() => 1)).rejects.toThrow(
			/Content-Security-Policy blocks/,
		);
	});

	it("rethrows unrelated failures unchanged, without trying the other route", async () => {
		const evaluateHandle = vi.fn();
		const page = {
			evaluate: async () => {
				throw new Error("boom");
			},
			evaluateHandle,
		} as unknown as Page;

		await expect(new PlaywrightAdaptor(page).evaluate(() => 1)).rejects.toThrow("boom");
		expect(evaluateHandle).not.toHaveBeenCalled();
	});
});

describe("PlaywrightAdaptor.screenshotClip", () => {
	const clip = { x: 10, y: 3000, width: 100, height: 50 };

	it("falls back to a full-page public capture when there is no CDP", async () => {
		const screenshot = vi.fn(async () => Buffer.from("png"));
		const page = {
			context: () => ({
				newCDPSession: async () => {
					throw new Error("CDP is only available in Chromium");
				},
			}),
			evaluate: async () => {},
			screenshot,
		} as unknown as Page;

		await new PlaywrightAdaptor(page).screenshotClip(clip, 2);

		// Firefox and WebKit render anything outside the viewport blank unless the capture is
		// full-page, and can only capture at the context's own device scale.
		expect(screenshot).toHaveBeenCalledWith({
			type: "png",
			fullPage: true,
			clip,
			scale: "device",
		});
	});
});

describe("PlaywrightAdaptor dialogs", () => {
	type DialogListener = (dialog: { dismiss: () => Promise<void> }) => void;

	function dialogPage(): {
		page: Page;
		raise: (dismiss?: () => Promise<void>) => void;
		on: unknown;
		listeners: DialogListener[];
	} {
		const listeners: DialogListener[] = [];
		const on = vi.fn((event: string, listener: DialogListener) => {
			if (event === "dialog") {
				listeners.push(listener);
			}
		});
		const off = vi.fn((event: string, listener: DialogListener) => {
			const at = listeners.indexOf(listener);

			if (event === "dialog" && at !== -1) {
				listeners.splice(at, 1);
			}
		});

		return {
			page: { on, off } as unknown as Page,
			on,
			listeners,
			raise: (dismiss = async () => {}) => {
				for (const listener of [...listeners]) {
					listener({ dismiss });
				}
			},
		};
	}

	// The dismissal is put off until every other listener has had the dialog.
	const afterListeners = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

	it("listens for dialogs only while something has asked it to", async () => {
		const { page, raise, listeners } = dialogPage();
		const adaptor = new PlaywrightAdaptor(page);
		const dismiss = vi.fn(async () => {});

		expect(listeners).toHaveLength(0);

		const stop = adaptor.startDismissingDialogs();
		raise(dismiss);
		await afterListeners();

		expect(dismiss).toHaveBeenCalledTimes(1);

		stop();
		stop();
		raise(dismiss);
		await afterListeners();

		expect(listeners).toHaveLength(0);
		expect(dismiss).toHaveBeenCalledTimes(1);
		expect(adaptor.takeDismissedDialogs()).toBe(1);
	});

	it("dismisses each dialog once however many adaptors and callers hold the page", async () => {
		const { page, raise, listeners } = dialogPage();
		const first = new PlaywrightAdaptor(page);
		const second = new PlaywrightAdaptor(page);
		const dismiss = vi.fn(async () => {});
		const stopFirst = first.startDismissingDialogs();
		const stopSecond = second.startDismissingDialogs();

		raise(dismiss);
		await afterListeners();

		expect(dismiss).toHaveBeenCalledTimes(1);
		expect(second.takeDismissedDialogs()).toBe(1);
		expect(first.takeDismissedDialogs()).toBe(0);

		stopFirst();
		expect(listeners).toHaveLength(1);
		stopSecond();
		expect(listeners).toHaveLength(0);
	});

	it("dismisses for the page's lifetime when dismissDialogs is always", async () => {
		const { page, raise, listeners } = dialogPage();
		const adaptor = new PlaywrightAdaptor(page, { dismissDialogs: "always" });
		const dismiss = vi.fn(async () => {});

		adaptor.startDismissingDialogs()();
		raise(dismiss);
		await afterListeners();

		expect(listeners).toHaveLength(1);
		expect(dismiss).toHaveBeenCalledTimes(1);
	});

	it("leaves dialogs to the caller when dismissDialogs is off", () => {
		const { page, on } = dialogPage();
		const adaptor = new PlaywrightAdaptor(page, { dismissDialogs: false });

		adaptor.startDismissingDialogs();

		expect(on).not.toHaveBeenCalled();
		expect(adaptor.takeDismissedDialogs()).toBe(0);
	});
});

describe("PlaywrightAdaptor.ensureFocusReporting", () => {
	it("re-asserts focus emulation when called again for the same page", async () => {
		const send = vi.fn(async () => {});
		const { page } = cdpPage(send);
		const adaptor = new PlaywrightAdaptor(page);

		await adaptor.ensureFocusReporting();
		await adaptor.ensureFocusReporting();

		expect(send.mock.calls).toEqual([
			["Emulation.setFocusEmulationEnabled", { enabled: true }],
			["Emulation.setFocusEmulationEnabled", { enabled: false }],
			["Emulation.setFocusEmulationEnabled", { enabled: true }],
		]);
	});

	it("reuses one CDP session per page across re-assertions", async () => {
		const { page, newCDPSession } = cdpPage(vi.fn(async () => {}));

		await new PlaywrightAdaptor(page).ensureFocusReporting();
		await new PlaywrightAdaptor(page).ensureFocusReporting();

		expect(newCDPSession).toHaveBeenCalledTimes(1);
	});

	it("does not throw when focus emulation cannot be enabled", async () => {
		const { page } = cdpPage(
			vi.fn(async () => {
				throw new Error("no focus emulation");
			}),
		);

		await expect(new PlaywrightAdaptor(page).ensureFocusReporting()).resolves.toBeUndefined();
	});

	it("stays quiet on engines with no CDP", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const page = {
			context: () => ({
				browser: () => ({ browserType: () => ({ name: () => "firefox" }) }),
				newCDPSession: async () => {
					throw new Error("CDP is only available in Chromium");
				},
			}),
		} as unknown as Page;

		await expect(new PlaywrightAdaptor(page).ensureFocusReporting()).resolves.toBeUndefined();
		expect(warn).not.toHaveBeenCalled();

		warn.mockRestore();
	});
});

describe("PlaywrightAdaptor.blockRequests", () => {
	type RouteHandler = (route: unknown) => Promise<void>;

	type SendOptions = {
		fails?: Error;
		navigation?: boolean;
		/**
		 * Whose request it is: the wrapped page's, a window it opened, a tab that was open before
		 * blocking began, or one Playwright has no page for.
		 */
		owner?: "wrapped" | "popup" | "sibling" | "none";
		worker?: boolean;
		/** Which routes it meets: the page's, or the context's once the page's fell back. */
		via?: "page" | "context";
	};

	function routingPage(): {
		page: Page;
		handlers: RouteHandler[];
		contextHandlers: RouteHandler[];
		pageListeners: ((opened: unknown) => void)[];
		unroute: ReturnType<typeof vi.fn>;
		contextUnroute: ReturnType<typeof vi.fn>;
		send: (
			method: string,
			url: string,
			options?: SendOptions,
		) => Promise<{ abort: ReturnType<typeof vi.fn>; fallback: ReturnType<typeof vi.fn> }>;
	} {
		const handlers: RouteHandler[] = [];
		const contextHandlers: RouteHandler[] = [];
		const pageListeners: ((opened: unknown) => void)[] = [];
		const remover = (list: unknown[]) =>
			vi.fn(async (_url: string, handler: unknown) => {
				const at = list.indexOf(handler);

				if (at !== -1) {
					list.splice(at, 1);
				}
			});
		const unroute = remover(handlers);
		const contextUnroute = remover(contextHandlers);
		const context = {
			route: async (_url: string, handler: RouteHandler) => {
				contextHandlers.push(handler);
			},
			unroute: contextUnroute,
			on: (_event: string, listener: (opened: unknown) => void) => {
				pageListeners.push(listener);
			},
			off: (_event: string, listener: (opened: unknown) => void) => {
				pageListeners.splice(pageListeners.indexOf(listener), 1);
			},
		};
		const page = {
			route: async (_url: string, handler: RouteHandler) => {
				handlers.push(handler);
			},
			unroute,
			context: () => context,
		} as unknown as Page;
		const sibling = {};
		const mainFrame = { page: () => page };
		const popupFrame = { page: () => ({}) };
		const siblingFrame = { page: () => sibling };
		(context as unknown as { pages: () => unknown[] }).pages = () => [sibling, page];
		(page as unknown as { mainFrame: () => unknown }).mainFrame = () => mainFrame;

		return {
			page,
			handlers,
			contextHandlers,
			pageListeners,
			unroute,
			contextUnroute,
			send: async (method, url, options = {}) => {
				const { fails, navigation = false, owner = "wrapped", worker = false } = options;
				const via = options.via ?? (owner === "wrapped" && !worker ? "page" : "context");
				const settle = async (): Promise<void> => {
					if (fails) {
						throw fails;
					}
				};
				const route = {
					request: () => ({
						method: () => method,
						url: () => url,
						isNavigationRequest: () => navigation,
						serviceWorker: () => (worker ? {} : null),
						frame: () => {
							if (owner === "none" || worker) {
								throw new Error("Service Worker requests do not have an associated frame.");
							}

							return owner === "wrapped"
								? mainFrame
								: owner === "sibling"
									? siblingFrame
									: popupFrame;
						},
					}),
					abort: vi.fn(settle),
					fallback: vi.fn(settle),
				};

				for (const handler of [...(via === "page" ? handlers : contextHandlers)]) {
					await handler(route);
				}

				return route;
			},
		};
	}

	const blockPosts = (request: { method: string }): boolean => request.method === "POST";

	afterEach(() => {
		vi.useRealTimers();
	});

	it("aborts a request the filter blocks and reports it", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const route = await send("POST", "https://example.test/cart");

		expect(route.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
		expect(route.fallback).not.toHaveBeenCalled();
		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "POST",
			url: "https://example.test/cart",
			navigation: false,
		});
	});

	it("aborts a blocked navigation so the page keeps its document", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const route = await send("POST", "https://example.test/order", { navigation: true });

		expect(route.abort).toHaveBeenCalledExactlyOnceWith("aborted");
		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "POST",
			url: "https://example.test/order",
			navigation: true,
		});
	});

	it("continues one it does not", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const route = await send("GET", "https://example.test/pixel.svg");

		expect(route.fallback).toHaveBeenCalledExactlyOnceWith();
		expect(route.abort).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("release is idempotent", async () => {
		const { page, handlers, unroute } = routingPage();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, () => {});

		await Promise.all([release(), release()]);
		await release();

		expect(handlers).toHaveLength(0);
		expect(unroute).toHaveBeenCalledTimes(1);
	});

	it("reports a blocked request before aborting it, even when reporting throws", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn(() => {
			throw new Error("report failed");
		});
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const route = await send("POST", "https://example.test/order");

		expect(route.abort).toHaveBeenCalledTimes(1);
		expect(onBlocked.mock.invocationCallOrder[0]).toBeLessThan(
			route.abort.mock.invocationCallOrder[0]!,
		);
	});

	it.each([
		["abort", "POST"],
		["fallback", "GET"],
	])("swallows a failed %s", async (_name, method) => {
		const { page, send } = routingPage();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, () => {});

		await expect(
			send(method, "https://example.test/order", {
				fails: new Error("Route is already handled"),
			}),
		).resolves.toBeDefined();
	});

	it.each([
		["a window the page opened", "popup"],
		["a window Playwright has no page for yet", "none"],
	] as const)("aborts every request of %s, whatever the filter says", async (_name, owner) => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const route = await send("GET", "https://example.test/offers", { owner, navigation: true });

		expect(route.abort).toHaveBeenCalledExactlyOnceWith("aborted");
		expect(route.fallback).not.toHaveBeenCalled();
		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "GET",
			url: "https://example.test/offers",
			navigation: false,
			popup: true,
			prevented: true,
		});
	});

	it("lets every request of a tab that was open before blocking began through, unreported", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const get = await send("GET", "https://example.test/pixel.svg", { owner: "sibling" });
		const post = await send("POST", "https://example.test/cart", { owner: "sibling" });

		expect(get.fallback).toHaveBeenCalledTimes(1);
		expect(post.fallback).toHaveBeenCalledTimes(1);
		expect(post.abort).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("filters a service worker's requests as the page's", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const get = await send("GET", "https://example.test/pixel.svg", { worker: true });
		const post = await send("POST", "https://example.test/cart", { worker: true });

		expect(get.fallback).toHaveBeenCalledTimes(1);
		expect(post.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "POST",
			url: "https://example.test/cart",
			navigation: false,
		});
	});

	it("lets the page's own request that reaches the context route through", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		const route = await send("GET", "https://example.test/pixel.svg", { via: "context" });

		expect(route.fallback).toHaveBeenCalledTimes(1);
		expect(route.abort).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("reports a window opened while blocking is held", async () => {
		const { page, pageListeners } = routingPage();
		const onBlocked = vi.fn();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);

		for (const listener of [...pageListeners]) {
			listener(page);
			listener({ url: () => "about:blank" });
		}

		await release();

		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "GET",
			url: "about:blank",
			navigation: false,
			popup: true,
			prevented: true,
		});
	});

	it("takes its page route off on release, and its context route and listener once the time after is up", async () => {
		vi.useFakeTimers();
		const { page, handlers, contextHandlers, contextUnroute, pageListeners } = routingPage();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, () => {});

		expect(contextHandlers).toHaveLength(1);

		await Promise.all([release(), release()]);

		expect(handlers).toHaveLength(0);
		expect(contextHandlers).toHaveLength(1);
		expect(pageListeners).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(POPUP_GRACE_MS - 1);

		expect(contextHandlers).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(1);

		expect(contextHandlers).toHaveLength(0);
		expect(contextUnroute).toHaveBeenCalledTimes(1);
		expect(pageListeners).toHaveLength(0);
	});

	it("still aborts a request from a window with no page once released, and reports nothing", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);
		await release();

		const route = await send("POST", "https://example.test/order", { owner: "none" });

		expect(route.abort).toHaveBeenCalledExactlyOnceWith("blockedbyclient");
		expect(route.fallback).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("still aborts a request from a window whose opener cannot be read once released", async () => {
		const { page, send } = routingPage();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, () => {});
		await release();

		const route = await send("GET", "https://example.test/promo.html", {
			owner: "popup",
			navigation: true,
		});

		expect(route.abort).toHaveBeenCalledExactlyOnceWith("aborted");
		expect(route.fallback).not.toHaveBeenCalled();
	});

	it("lets the page's own blocked kind of request through once released", async () => {
		const { page, send } = routingPage();
		const onBlocked = vi.fn();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);
		await release();

		const route = await send("POST", "https://example.test/cart", { via: "context" });

		expect(route.fallback).toHaveBeenCalledTimes(1);
		expect(route.abort).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("closes a window reported after the release without reporting it", async () => {
		const { page, pageListeners } = routingPage();
		const onBlocked = vi.fn();
		const release = await new PlaywrightAdaptor(page).blockRequests(blockPosts, onBlocked);
		await release();
		const close = vi.fn(async () => {});
		const stranger = vi.fn(async () => {});

		for (const listener of [...pageListeners]) {
			listener({ url: () => "about:blank", opener: async () => page, close });
			listener({ url: () => "about:blank", opener: async () => null, close: stranger });
		}

		await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
		expect(stranger).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	// WebKit turns interception on and off in the page's own process, which a frozen page holds up.
	describe("on a page that stops responding", () => {
		it("gives up on releasing the block at the call timeout, and still stops watching", async () => {
			useCallTimers();

			const { page, unroute, contextHandlers, pageListeners } = routingPage();
			const adaptor = new PlaywrightAdaptor(page, { callTimeout: SHORT_TIMEOUT_MS });
			const release = await adaptor.blockRequests(blockPosts, () => {});

			unroute.mockImplementation(unanswered);

			await expectCallTimeout(release(), SHORT_TIMEOUT_MS);
			await vi.advanceTimersByTimeAsync(POPUP_GRACE_MS);

			expect(contextHandlers).toHaveLength(0);
			expect(pageListeners).toHaveLength(0);
		});

		it("gives up on blocking at the call timeout, and takes its routes back off", async () => {
			useCallTimers();

			const { page, unroute, contextUnroute, pageListeners } = routingPage();

			page.route = vi.fn(unanswered);
			unroute.mockImplementation(unanswered);
			contextUnroute.mockImplementation(unanswered);

			const blocking = new PlaywrightAdaptor(page, {
				callTimeout: SHORT_TIMEOUT_MS,
			}).blockRequests(blockPosts, () => {});
			const settled = vi.fn();

			void blocking.catch(settled);
			// The route, then taking each of the two back off.
			await vi.advanceTimersByTimeAsync(3 * SHORT_TIMEOUT_MS);

			expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(PageUnresponsiveError));
			expect(unroute).toHaveBeenCalledTimes(1);
			expect(contextUnroute).toHaveBeenCalledTimes(1);
			expect(pageListeners).toHaveLength(0);
		});

		it("does not take a block being granted as an answer from the page", async () => {
			useCallTimers();

			const page = Object.assign(routingPage().page, { evaluate: unanswered });
			const adaptor = new PlaywrightAdaptor(page, { callTimeout: TIMEOUT_MS });

			await expectEvaluationTimeout(adaptor, TIMEOUT_MS);
			await adaptor.blockRequests(blockPosts, () => {});
			await expectEvaluationTimeout(adaptor, CLEAN_UP_MS);
		});
	});

	it("takes its routes back off when routing fails", async () => {
		const { page, unroute, contextUnroute, pageListeners } = routingPage();
		page.route = vi.fn(async () => {
			throw new Error("target closed");
		});

		await expect(new PlaywrightAdaptor(page).blockRequests(blockPosts, () => {})).rejects.toThrow(
			"target closed",
		);
		expect(unroute).toHaveBeenCalledTimes(1);
		expect(contextUnroute).toHaveBeenCalledTimes(1);
		expect(pageListeners).toHaveLength(0);
	});
});
