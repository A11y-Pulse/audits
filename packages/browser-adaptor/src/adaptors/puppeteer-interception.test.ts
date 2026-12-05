import { DEFAULT_INTERCEPT_RESOLUTION_PRIORITY, type HTTPRequest, type Page } from "puppeteer";
import { describe, expect, it, vi } from "vitest";
import { RequestBlockingUnavailableError } from "../adaptor.js";
import { RequestInterception } from "./puppeteer-interception.js";

type RequestListener = (request: unknown) => Promise<void> | void;

const OVERRIDES = { headers: { "x-caller": "kept" } };

function fakePage() {
	const mainFrame = {};
	const listeners: RequestListener[] = [];
	const setRequestInterception = vi.fn(async (_enabled: boolean) => {});
	const page = {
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

	const send = async (
		method: string,
		url: string,
		{ navigation = false, handled = false } = {},
	) => {
		const request = {
			method: () => method,
			url: () => url,
			isNavigationRequest: () => navigation,
			frame: () => mainFrame,
			isInterceptResolutionHandled: () => handled,
			interceptResolutionState: () => ({ action: "none" }),
			continueRequestOverrides: () => OVERRIDES,
			abort: vi.fn(async () => {}),
			continue: vi.fn(async () => {}),
		};

		for (const listener of [...listeners]) {
			await listener(request);
		}

		return request;
	};

	return { page, listeners, setRequestInterception, send };
}

const blockPosts = (request: { method: string }): boolean => request.method === "POST";

describe("RequestInterception", () => {
	it("returns one coordinator per page", () => {
		const { page } = fakePage();
		const { page: other } = fakePage();

		expect(RequestInterception.for(page)).toBe(RequestInterception.for(page));
		expect(RequestInterception.for(page)).not.toBe(RequestInterception.for(other));
		expect(RequestInterception.for(page).page).toBe(page);
	});

	it("turns interception on once for a handler and a block, and off when both are released", async () => {
		const { page, listeners, setRequestInterception } = fakePage();
		const interception = RequestInterception.for(page);

		const unuse = await interception.use(() => {});
		const unblock = await interception.holdBlock(blockPosts, () => {});

		expect(listeners).toHaveLength(1);
		expect(setRequestInterception.mock.calls).toEqual([[true]]);

		await unblock();

		expect(listeners).toHaveLength(1);
		expect(setRequestInterception.mock.calls).toEqual([[true]]);

		await Promise.all([unuse(), unuse()]);

		expect(listeners).toHaveLength(0);
		expect(setRequestInterception.mock.calls).toEqual([[true], [false]]);
	});

	it("takes one handler at a time, and another after release", async () => {
		const { page } = fakePage();
		const interception = RequestInterception.for(page);
		const release = await interception.use(function addHeaders() {});

		await expect(interception.use(() => {})).rejects.toThrow(/addHeaders/);
		await expect(interception.use(() => {})).rejects.toBeInstanceOf(TypeError);

		await release();

		await expect(interception.use(() => {})).resolves.toBeTypeOf("function");
	});

	it("refuses a second block", async () => {
		const { page } = fakePage();
		const interception = RequestInterception.for(page);
		await interception.holdBlock(blockPosts, () => {});

		await expect(interception.holdBlock(blockPosts, () => {})).rejects.toBeInstanceOf(
			RequestBlockingUnavailableError,
		);
	});

	it("passes requests to the handler", async () => {
		const { page, send } = fakePage();
		const handler = vi.fn();
		await RequestInterception.for(page).use(handler);

		const get = await send("GET", "https://example.test/data");
		const post = await send("POST", "https://example.test/save");

		expect(handler.mock.calls).toEqual([[get], [post]]);
		expect(get.continue).not.toHaveBeenCalled();
		expect(post.abort).not.toHaveBeenCalled();
	});

	it("aborts a blocked request before the handler sees it", async () => {
		const { page, send } = fakePage();
		const handler = vi.fn();
		const onBlocked = vi.fn();
		const interception = RequestInterception.for(page);
		await interception.use(handler);
		await interception.holdBlock(blockPosts, onBlocked);

		const post = await send("POST", "https://example.test/save");
		const navigation = await send("POST", "https://example.test/order", { navigation: true });
		const get = await send("GET", "https://example.test/data");

		expect(post.abort).toHaveBeenCalledExactlyOnceWith(
			"blockedbyclient",
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
		expect(navigation.abort).toHaveBeenCalledExactlyOnceWith(
			"aborted",
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
		expect(onBlocked.mock.calls).toEqual([
			[{ method: "POST", url: "https://example.test/save", navigation: false }],
			[{ method: "POST", url: "https://example.test/order", navigation: true }],
		]);
		expect(handler.mock.calls).toEqual([[get]]);
	});

	it("continues a request the handler threw on", async () => {
		const { page, send } = fakePage();
		await RequestInterception.for(page).use(() => {
			throw new Error("handler failed");
		});

		const get = await send("GET", "https://example.test/data");

		expect(get.continue).toHaveBeenCalledExactlyOnceWith({}, DEFAULT_INTERCEPT_RESOLUTION_PRIORITY);
	});

	it("never hands a blocked request to a handler that throws", async () => {
		const { page, send } = fakePage();
		const handler = vi.fn((_request: HTTPRequest) => {
			throw new Error("handler failed");
		});
		const interception = RequestInterception.for(page);
		await interception.use(handler);
		await interception.holdBlock(blockPosts, () => {});

		const post = await send("POST", "https://example.test/save");
		const get = await send("GET", "https://example.test/data");

		expect(post.abort).toHaveBeenCalledTimes(1);
		expect(post.continue).not.toHaveBeenCalled();
		expect(handler.mock.calls).toEqual([[get]]);
		expect(get.continue).toHaveBeenCalledExactlyOnceWith({}, DEFAULT_INTERCEPT_RESOLUTION_PRIORITY);
	});

	it("continues every request when there is no handler", async () => {
		const { page, send } = fakePage();
		await RequestInterception.for(page).holdBlock(blockPosts, () => {});

		const get = await send("GET", "https://example.test/data");

		expect(get.continue).toHaveBeenCalledExactlyOnceWith(
			OVERRIDES,
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
	});

	it("skips a request that is already handled", async () => {
		const { page, send } = fakePage();
		const handler = vi.fn();
		const onBlocked = vi.fn();
		const interception = RequestInterception.for(page);
		await interception.use(handler);
		await interception.holdBlock(blockPosts, onBlocked);

		const post = await send("POST", "https://example.test/save", { handled: true });

		expect(handler).not.toHaveBeenCalled();
		expect(onBlocked).not.toHaveBeenCalled();
		expect(post.abort).not.toHaveBeenCalled();
		expect(post.continue).not.toHaveBeenCalled();
	});

	it("takes its listener back off when interception cannot be turned on", async () => {
		const { page, listeners, setRequestInterception } = fakePage();
		setRequestInterception.mockImplementation(async (enabled: boolean) => {
			if (enabled) {
				throw new Error("target closed");
			}
		});
		const interception = RequestInterception.for(page);

		await expect(interception.use(() => {})).rejects.toThrow("target closed");
		expect(listeners).toHaveLength(0);
		await expect(interception.use(() => {})).rejects.toThrow("target closed");
	});
});
