import {
	answerAfter,
	CLEAN_UP_MS,
	expectCallTimeout,
	expectEvaluationTimeout,
	SHORT_TIMEOUT_MS,
	TIMEOUT_MS,
	unanswered,
	useCallTimers,
} from "@a11y-pulse/integration-harness/call-timeout";
import { DEFAULT_INTERCEPT_RESOLUTION_PRIORITY, type Page } from "puppeteer";
import { describe, expect, it, vi } from "vitest";
import { RequestBlockingUnavailableError } from "../adaptor.js";
import { PageUnresponsiveError } from "../call-limit.js";
import { PuppeteerAdaptor, RequestInterception } from "./puppeteer.js";

// What the adaptor does to a real page (key presses, clipped captures, focus emulation, evaluating
// with handles, dismissing dialogs) is covered against real browsers by
// tab-orchestrator/tests/integration/browser-adaptor.test.ts. The tests here cover what a browser
// run cannot show: which protocol calls are made when, and the paths taken when something is
// unavailable.

describe("PuppeteerAdaptor.ensureFocusReporting", () => {
	it("re-asserts focus emulation when called again for the same page", async () => {
		const send = vi.fn(async () => {});
		const page = {
			createCDPSession: async () => ({ send }),
		} as unknown as Page;
		const adaptor = new PuppeteerAdaptor(page);

		await adaptor.ensureFocusReporting();
		await adaptor.ensureFocusReporting();

		// Chromium ignores a redundant enable, so the second call has to switch it off first.
		expect(send.mock.calls).toEqual([
			["Emulation.setFocusEmulationEnabled", { enabled: true }],
			["Emulation.setFocusEmulationEnabled", { enabled: false }],
			["Emulation.setFocusEmulationEnabled", { enabled: true }],
		]);
	});

	it("reuses one CDP session per page across re-assertions", async () => {
		const send = vi.fn(async () => {});
		const createCDPSession = vi.fn(async () => ({ send }));
		const page = { createCDPSession } as unknown as Page;

		await new PuppeteerAdaptor(page).ensureFocusReporting();
		await new PuppeteerAdaptor(page).ensureFocusReporting();

		expect(createCDPSession).toHaveBeenCalledTimes(1);
	});

	it("does not throw when focus emulation cannot be enabled", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const page = {
			createCDPSession: async () => {
				throw new Error("no CDP");
			},
		} as unknown as Page;

		await expect(new PuppeteerAdaptor(page).ensureFocusReporting()).resolves.toBeUndefined();

		warn.mockRestore();
	});
});

describe("PuppeteerAdaptor.pressKey", () => {
	it("releases Shift when the page stops responding on keydown", async () => {
		useCallTimers();

		const held = new Set<string>();
		const keyboard = {
			down: (key: string) => {
				held.add(key);

				return unanswered();
			},
			up: async (key: string) => held.delete(key),
		};
		const page = { keyboard } as unknown as Page;
		const adaptor = new PuppeteerAdaptor(page, { callTimeout: SHORT_TIMEOUT_MS });

		await expectCallTimeout(adaptor.pressKey("Shift+Tab"), SHORT_TIMEOUT_MS);
		expect(held.has("Shift")).toBe(false);
	});

	it("releases a held modifier even when the key press fails", async () => {
		const calls: string[] = [];
		const keyboard = {
			down: async (key: string) => calls.push(`down ${key}`),
			press: async () => {
				throw new Error("page closed");
			},
			up: async (key: string) => calls.push(`up ${key}`),
		};
		const page = { keyboard } as unknown as Page;

		await expect(new PuppeteerAdaptor(page).pressKey("Shift+Tab")).rejects.toThrow("page closed");

		expect(calls).toEqual(["down Shift", "up Shift"]);
	});
});

describe("PuppeteerAdaptor.screenshotClip", () => {
	const clip = { x: 10, y: 20, width: 30, height: 40 };

	it("falls back to page.screenshot when no CDP session can be opened", async () => {
		const screenshot = vi.fn(async () => new Uint8Array([1]));
		const page = {
			createCDPSession: async () => {
				throw new Error("no CDP");
			},
			evaluate: async () => {},
			screenshot,
		} as unknown as Page;

		const bytes = await new PuppeteerAdaptor(page).screenshotClip(clip, 2);

		expect(screenshot).toHaveBeenCalledWith({
			type: "png",
			optimizeForSpeed: true,
			captureBeyondViewport: false,
			clip: { ...clip, scale: 2 },
		});
		expect(bytes).toEqual(new Uint8Array([1]));
	});

	it("shares the page's CDP session with focus emulation", async () => {
		const send = vi.fn(async (method: string) =>
			method === "Page.captureScreenshot"
				? { data: Buffer.from("png").toString("base64") }
				: undefined,
		);
		const createCDPSession = vi.fn(async () => ({ send }));
		const page = { createCDPSession, evaluate: async () => {} } as unknown as Page;
		const adaptor = new PuppeteerAdaptor(page);

		await adaptor.ensureFocusReporting();
		await adaptor.screenshotClip(clip);

		expect(createCDPSession).toHaveBeenCalledTimes(1);
	});
});

describe("PuppeteerAdaptor dialogs", () => {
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
		const adaptor = new PuppeteerAdaptor(page);
		const dismiss = vi.fn(async () => {});

		// Only the watcher that remembers the last dialog, which answers nothing.
		expect(listeners).toHaveLength(1);

		const stop = adaptor.startDismissingDialogs();
		raise(dismiss);
		await afterListeners();

		expect(dismiss).toHaveBeenCalledTimes(1);

		stop();
		stop();
		raise(dismiss);
		await afterListeners();

		expect(listeners).toHaveLength(1);
		expect(dismiss).toHaveBeenCalledTimes(1);
		expect(adaptor.takeDismissedDialogs()).toBe(1);
	});

	it("closes a dialog raised before it was asked to dismiss them, without counting it", async () => {
		const { page, raise } = dialogPage();
		const adaptor = new PuppeteerAdaptor(page);
		const dismiss = vi.fn(async () => {});

		raise(dismiss);
		await afterListeners();

		// Nobody asked yet: the dialog is the caller's to answer.
		expect(dismiss).not.toHaveBeenCalled();

		const stop = adaptor.startDismissingDialogs();
		await afterListeners();
		stop();

		expect(dismiss).toHaveBeenCalledTimes(1);
		expect(adaptor.takeDismissedDialogs()).toBe(0);
	});

	it("does not watch the page's dialogs when told never to dismiss them", () => {
		const { page, listeners } = dialogPage();
		const adaptor = new PuppeteerAdaptor(page, { dismissDialogs: false });

		adaptor.startDismissingDialogs()();

		expect(listeners).toHaveLength(0);
	});

	it("dismisses each dialog once however many adaptors and callers hold the page", async () => {
		const { page, raise, listeners } = dialogPage();
		const first = new PuppeteerAdaptor(page);
		const second = new PuppeteerAdaptor(page);
		const dismiss = vi.fn(async () => {});
		const stopFirst = first.startDismissingDialogs();
		const stopSecond = second.startDismissingDialogs();

		raise(dismiss);
		raise(dismiss);
		await afterListeners();

		expect(dismiss).toHaveBeenCalledTimes(2);
		// The count belongs to the page: whichever adaptor asks first takes it.
		expect(second.takeDismissedDialogs()).toBe(2);
		expect(first.takeDismissedDialogs()).toBe(0);

		// One watcher for the page, and the dismissing listener while either caller holds it.
		stopFirst();
		expect(listeners).toHaveLength(2);
		stopSecond();
		expect(listeners).toHaveLength(1);
	});

	it("lets a listener of the caller's answer the dialog first", async () => {
		const { page, raise, listeners } = dialogPage();
		const adaptor = new PuppeteerAdaptor(page);
		let handled = false;
		const stop = adaptor.startDismissingDialogs();

		// The caller's listener, registered after the adaptor's and so called after it.
		listeners.push(() => {
			handled = true;
		});

		raise(async () => {
			// The adaptor's dismissal only arrives once the caller's listener has run, and then
			// rejects the way the driver's does. That must not surface as an unhandled rejection.
			expect(handled).toBe(true);

			throw new Error("Cannot dismiss dialog which is already handled!");
		});
		await afterListeners();
		stop();

		expect(adaptor.takeDismissedDialogs()).toBe(1);
	});

	it("dismisses for the page's lifetime when dismissDialogs is always", async () => {
		const { page, raise, listeners } = dialogPage();
		const adaptor = new PuppeteerAdaptor(page, { dismissDialogs: "always" });
		const dismiss = vi.fn(async () => {});

		adaptor.startDismissingDialogs()();
		raise(dismiss);
		await afterListeners();

		expect(listeners).toHaveLength(1);
		expect(dismiss).toHaveBeenCalledTimes(1);
	});

	it("leaves dialogs to the caller when dismissDialogs is off", () => {
		const { page, on } = dialogPage();
		const adaptor = new PuppeteerAdaptor(page, { dismissDialogs: false });

		adaptor.startDismissingDialogs();

		expect(on).not.toHaveBeenCalled();
		expect(adaptor.takeDismissedDialogs()).toBe(0);
	});
});

describe("PuppeteerAdaptor.blockRequests", () => {
	const OVERRIDES = { headers: { "x-caller": "kept" } };
	type RequestListener = (request: unknown) => Promise<void> | void;

	function interceptingPage(): {
		page: Page;
		setRequestInterception: ReturnType<typeof vi.fn>;
		listeners: RequestListener[];
		targetListeners: ((target: unknown) => void)[];
		send: (
			method: string,
			url: string,
			options?: { fails?: Error; action?: string; navigation?: boolean },
		) => Promise<{ abort: ReturnType<typeof vi.fn>; continue: ReturnType<typeof vi.fn> }>;
	} {
		const mainFrame = {};
		const puppeteerOwn: RequestListener = () => {};
		const listeners: RequestListener[] = [puppeteerOwn];
		const setRequestInterception = vi.fn(async () => {});
		const targetListeners: ((target: unknown) => void)[] = [];
		const context = {
			on: (_event: string, listener: (target: unknown) => void) => {
				targetListeners.push(listener);
			},
			off: (_event: string, listener: (target: unknown) => void) => {
				targetListeners.splice(targetListeners.indexOf(listener), 1);
			},
		};
		const page = {
			browserContext: () => context,
			on: (event: string, listener: RequestListener) => {
				if (event === "request") {
					listeners.push(listener);
				}
			},
			off: (event: string, listener: RequestListener) => {
				const at = listeners.indexOf(listener);

				if (event === "request" && at !== -1) {
					listeners.splice(at, 1);
				}
			},
			listenerCount: () => listeners.length,
			mainFrame: () => mainFrame,
			setRequestInterception,
		} as unknown as Page;

		return {
			page,
			setRequestInterception,
			listeners,
			targetListeners,
			send: async (method, url, { fails, action = "none", navigation = false } = {}) => {
				const settle = async (): Promise<void> => {
					if (fails) {
						throw fails;
					}
				};
				const request = {
					method: () => method,
					url: () => url,
					isNavigationRequest: () => navigation,
					frame: () => mainFrame,
					isInterceptResolutionHandled: () => false,
					interceptResolutionState: () => ({ action }),
					continueRequestOverrides: () => OVERRIDES,
					abort: vi.fn(settle),
					continue: vi.fn(settle),
				};

				for (const listener of [...listeners]) {
					await listener(request);
				}

				return request;
			},
		};
	}

	const blockPosts = (request: { method: string }): boolean => request.method === "POST";

	it("aborts a request the filter blocks and reports it", async () => {
		const { page, send } = interceptingPage();
		const onBlocked = vi.fn();
		await new PuppeteerAdaptor(page).blockRequests(blockPosts, onBlocked);

		const request = await send("POST", "https://example.test/cart");

		expect(request.abort).toHaveBeenCalledExactlyOnceWith(
			"blockedbyclient",
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
		expect(request.continue).not.toHaveBeenCalled();
		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "POST",
			url: "https://example.test/cart",
			navigation: false,
		});
	});

	it("aborts a blocked navigation so the page keeps its document", async () => {
		const { page, send } = interceptingPage();
		const onBlocked = vi.fn();
		await new PuppeteerAdaptor(page).blockRequests(blockPosts, onBlocked);

		const request = await send("POST", "https://example.test/order", { navigation: true });

		expect(request.abort).toHaveBeenCalledExactlyOnceWith(
			"aborted",
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "POST",
			url: "https://example.test/order",
			navigation: true,
		});
	});

	it("continues one it does not", async () => {
		const { page, send } = interceptingPage();
		const onBlocked = vi.fn();
		await new PuppeteerAdaptor(page).blockRequests(blockPosts, onBlocked);

		const request = await send("GET", "https://example.test/pixel.svg");

		expect(request.continue).toHaveBeenCalledExactlyOnceWith(
			OVERRIDES,
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
		expect(request.abort).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("release is idempotent", async () => {
		const { page, setRequestInterception, listeners } = interceptingPage();
		const release = await new PuppeteerAdaptor(page).blockRequests(blockPosts, () => {});

		await Promise.all([release(), release()]);
		await release();

		expect(listeners).toHaveLength(1);
		expect(setRequestInterception.mock.calls).toEqual([[true], [false]]);
	});

	describe("on a page that stops responding", () => {
		it("does not take a block being granted as an answer from the page", async () => {
			useCallTimers();

			const page = Object.assign(interceptingPage().page, { evaluate: unanswered });
			const adaptor = new PuppeteerAdaptor(page, { callTimeout: TIMEOUT_MS });

			await expectEvaluationTimeout(adaptor, TIMEOUT_MS);
			await adaptor.blockRequests(blockPosts, () => {});
			await expectEvaluationTimeout(adaptor, CLEAN_UP_MS);
		});

		const wraps = {
			"without a coordinator": (page: Page) =>
				new PuppeteerAdaptor(page, { callTimeout: SHORT_TIMEOUT_MS }),
			"with a coordinator": (page: Page) =>
				new PuppeteerAdaptor(page, {
					callTimeout: SHORT_TIMEOUT_MS,
					interception: RequestInterception.for(page),
				}),
		};

		for (const [name, wrap] of Object.entries(wraps)) {
			it(`gives up on releasing the block at the call timeout, ${name}`, async () => {
				useCallTimers();

				const { page, setRequestInterception } = interceptingPage();
				const release = await wrap(page).blockRequests(blockPosts, () => {});

				setRequestInterception.mockImplementation(unanswered);

				await expectCallTimeout(release(), SHORT_TIMEOUT_MS);
				expect(setRequestInterception).toHaveBeenLastCalledWith(false);
			});

			it(`lifts a block granted only after the caller gave up, ${name}`, async () => {
				useCallTimers();

				const { page, setRequestInterception, listeners } = interceptingPage();

				setRequestInterception.mockImplementationOnce(answerAfter(3 * SHORT_TIMEOUT_MS, undefined));

				await expect(async () => {
					const blocking = wrap(page).blockRequests(blockPosts, () => {});

					blocking.catch(() => {});
					await vi.advanceTimersByTimeAsync(2 * SHORT_TIMEOUT_MS);
					await blocking;
				}).rejects.toBeInstanceOf(PageUnresponsiveError);
				await vi.advanceTimersByTimeAsync(2 * SHORT_TIMEOUT_MS);

				expect(setRequestInterception).toHaveBeenLastCalledWith(false);
				expect(listeners).toHaveLength(1);
			});
		}
	});

	it("declines without touching interception when the caller listens for requests", async () => {
		const { page, setRequestInterception, listeners } = interceptingPage();
		const adaptor = new PuppeteerAdaptor(page);
		page.on("request", () => {});

		await expect(adaptor.blockRequests(blockPosts, () => {})).rejects.toBeInstanceOf(
			RequestBlockingUnavailableError,
		);
		expect(listeners).toHaveLength(2);
		expect(setRequestInterception).not.toHaveBeenCalled();
	});

	it("declines when the caller listened before the adaptor wrapped the page", async () => {
		const { page, setRequestInterception, listeners } = interceptingPage();
		page.on("request", () => {});

		await expect(
			new PuppeteerAdaptor(page).blockRequests(blockPosts, () => {}),
		).rejects.toBeInstanceOf(RequestBlockingUnavailableError);
		expect(listeners).toHaveLength(2);
		expect(setRequestInterception).not.toHaveBeenCalled();
	});

	it("reports a blocked request before aborting it, even when reporting throws", async () => {
		const { page, send } = interceptingPage();
		const onBlocked = vi.fn(() => {
			throw new Error("report failed");
		});
		await new PuppeteerAdaptor(page).blockRequests(blockPosts, onBlocked);

		const request = await send("POST", "https://example.test/cart");

		expect(request.abort).toHaveBeenCalledTimes(1);
		expect(onBlocked.mock.invocationCallOrder[0]).toBeLessThan(
			request.abort.mock.invocationCallOrder[0]!,
		);
	});

	it.each([
		["abort", "POST"],
		["continue", "GET"],
	])("swallows a failed %s", async (_name, method) => {
		const { page, send } = interceptingPage();
		await new PuppeteerAdaptor(page).blockRequests(blockPosts, () => {});

		await expect(
			send(method, "https://example.test/cart", {
				fails: new Error("Request is already handled"),
			}),
		).resolves.toBeDefined();
	});

	it("leaves a request alone once interception is off", async () => {
		const { page, send } = interceptingPage();
		const onBlocked = vi.fn();
		await new PuppeteerAdaptor(page).blockRequests(blockPosts, onBlocked);

		const request = await send("POST", "https://example.test/cart", { action: "disabled" });

		expect(request.abort).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
	});

	it("reports a window opened in the page's context while blocking is held, as detected and not prevented", async () => {
		const { page, targetListeners } = interceptingPage();
		const onBlocked = vi.fn();
		const release = await new PuppeteerAdaptor(page).blockRequests(blockPosts, onBlocked);

		for (const listener of [...targetListeners]) {
			listener({ type: () => "service_worker", url: () => "https://example.test/sw.js" });
			listener({ type: () => "page", url: () => "about:blank" });
		}

		await Promise.all([release(), release()]);

		expect(onBlocked).toHaveBeenCalledExactlyOnceWith({
			method: "GET",
			url: "about:blank",
			navigation: false,
			popup: true,
			prevented: false,
		});
		expect(targetListeners).toHaveLength(0);
	});

	it("takes its listener back off when interception cannot be turned on", async () => {
		const { page, setRequestInterception, listeners } = interceptingPage();
		setRequestInterception.mockImplementation(async (enabled: boolean) => {
			if (enabled) {
				throw new Error("target closed");
			}
		});

		await expect(new PuppeteerAdaptor(page).blockRequests(blockPosts, () => {})).rejects.toThrow(
			"target closed",
		);
		expect(listeners).toHaveLength(1);
		expect(setRequestInterception.mock.calls).toEqual([[true], [false]]);
	});

	describe("with a RequestInterception", () => {
		it("blocks alongside the coordinator's handler", async () => {
			const { page, listeners, send } = interceptingPage();
			const interception = RequestInterception.for(page);
			const handler = vi.fn();
			await interception.use(handler);
			const onBlocked = vi.fn();

			await new PuppeteerAdaptor(page, { interception }).blockRequests(blockPosts, onBlocked);

			expect(listeners).toHaveLength(2);

			const post = await send("POST", "https://example.test/save");
			const get = await send("GET", "https://example.test/data");

			expect(post.abort).toHaveBeenCalledTimes(1);
			expect(onBlocked).toHaveBeenCalledTimes(1);
			expect(handler.mock.calls).toEqual([[get]]);
		});

		it("refuses when another listener is present", async () => {
			const { page, listeners, setRequestInterception, send } = interceptingPage();
			const interception = RequestInterception.for(page);
			const handler = vi.fn();
			await interception.use(handler);
			const raw = vi.fn();
			page.on("request", raw);

			await expect(
				new PuppeteerAdaptor(page, { interception }).blockRequests(blockPosts, () => {}),
			).rejects.toBeInstanceOf(RequestBlockingUnavailableError);
			expect(listeners).toHaveLength(3);
			expect(setRequestInterception.mock.calls).toEqual([[true]]);

			await send("POST", "https://example.test/save");

			expect(raw).toHaveBeenCalledTimes(1);
			expect(handler).toHaveBeenCalledTimes(1);
		});

		it("refuses a coordinator that was not passed in", async () => {
			const { page } = interceptingPage();
			await RequestInterception.for(page).use(() => {});

			await expect(
				new PuppeteerAdaptor(page).blockRequests(blockPosts, () => {}),
			).rejects.toBeInstanceOf(RequestBlockingUnavailableError);
		});

		it("refuses a second block", async () => {
			const { page } = interceptingPage();
			const interception = RequestInterception.for(page);
			const adaptor = new PuppeteerAdaptor(page, { interception });
			await adaptor.blockRequests(blockPosts, () => {});

			await expect(adaptor.blockRequests(blockPosts, () => {})).rejects.toBeInstanceOf(
				RequestBlockingUnavailableError,
			);
		});

		it("keeps interception on after release while a handler is installed", async () => {
			const { page, listeners, setRequestInterception, targetListeners } = interceptingPage();
			const interception = RequestInterception.for(page);
			await interception.use(() => {});
			const release = await new PuppeteerAdaptor(page, { interception }).blockRequests(
				blockPosts,
				() => {},
			);

			await Promise.all([release(), release()]);

			expect(listeners).toHaveLength(2);
			expect(targetListeners).toHaveLength(0);
			expect(setRequestInterception.mock.calls).toEqual([[true]]);
		});

		it("turns interception off after release when there is no handler", async () => {
			const { page, listeners, setRequestInterception } = interceptingPage();
			const interception = RequestInterception.for(page);
			const release = await new PuppeteerAdaptor(page, { interception }).blockRequests(
				blockPosts,
				() => {},
			);

			await release();

			expect(listeners).toHaveLength(1);
			expect(setRequestInterception.mock.calls).toEqual([[true], [false]]);
		});

		it("throws for a coordinator of another page", () => {
			const { page } = interceptingPage();
			const { page: other } = interceptingPage();

			expect(
				() => new PuppeteerAdaptor(page, { interception: RequestInterception.for(other) }),
			).toThrow(TypeError);
		});
	});
});
