import type { CDPSession, Dialog, JSHandle, Page, Request, Route } from "playwright-core";
import {
	abortErrorFor,
	type BrowserAdaptor,
	type ElementRef,
	type EvaluateArgs,
	FROM_POPUP,
	type InterceptedRequest,
	type KeyName,
	type PageFunction,
	type Rect,
	type RequestFilter,
} from "../adaptor.js";
import {
	atLeast,
	type CallLimitOptions,
	DEFAULT_CALL_TIMEOUT_MS,
	limitCall,
} from "../call-limit.js";
import { nextPaintScript } from "../paint.js";
import { ensureFocusReporting, evaluateHandle } from "./page-calls.js";

// The CDP session for each page, shared by focus emulation and clipped screenshots. A fresh adaptor
// is created per audit run, but a page often outlives one run, so without this each run would open
// another session that is never detached. The session is kept attached for the page's lifetime:
// Chrome clears focus emulation when the CDP client disconnects. Resolves to null on Firefox and
// WebKit, where Playwright offers no CDP.
const cdpSessions = new WeakMap<Page, Promise<CDPSession | null>>();

// Dialog dismissal per page, shared by every adaptor wrapping that page: how many dialogs were
// dismissed and not yet reported, how many callers currently want dialogs dismissed, and the
// listener doing it while any does.
type DialogState = {
	count: number;
	holds: number;
	listener: ((dialog: Dialog) => void) | null;
};

const dialogStates = new WeakMap<Page, DialogState>();

const DEFAULT_SCREENSHOT_CLIP_SCALE = 2;

const EVAL_BLOCKED = /EvalError|unsafe-eval|Content Security Policy|Trusted ?Type|TrustedScript/i;

function cdpSession(page: Page): Promise<CDPSession | null> {
	const existing = cdpSessions.get(page);

	if (existing) {
		return existing;
	}

	const session = page
		.context()
		.newCDPSession(page)
		.catch(() => null);
	cdpSessions.set(page, session);

	return session;
}

const EVERY_URL = "**/*";

/**
 * How long after a request block is released a window the page opens is still stopped. A window
 * the page was already opening cannot be told from one it opens just after, and Playwright only
 * reports a window once it is ready, which can be after the release.
 */
export const POPUP_GRACE_MS = 2_000;

/**
 * Whether `request` navigates `page`'s main frame. A service worker's requests have no frame.
 */
function navigatesMainFrame(page: Page, request: Request): boolean {
	try {
		return request.isNavigationRequest() && request.frame() === page.mainFrame();
	} catch {
		return false;
	}
}

/** The page `request` was made for, or null when Playwright has none for it. */
function pageOf(request: Request): Page | null {
	try {
		return request.frame().page();
	} catch {
		return null;
	}
}

function isChromium(page: Page): boolean {
	try {
		return page.context().browser()?.browserType().name() === "chromium";
	} catch {
		return false;
	}
}

export type PlaywrightAdaptorOptions = {
	/**
	 * Device scale factor for evidence screenshots. Defaults to 2. On Chromium any value is honoured
	 * per capture. Elsewhere this must match the `deviceScaleFactor` the browser context was created
	 * with, because Playwright's public screenshot API cannot rescale a single capture.
	 */
	screenshotClipScale?: number;

	/**
	 * Let a Chromium clip capture content outside the current viewport. Defaults to false: to honour
	 * it Chromium shrinks the emulated viewport to 1x1 and then resizes it for the clip before
	 * restoring it, and the page observes each of those as a real resize (`resize` fires, media
	 * queries flip to their narrowest breakpoint), which can collapse a responsive layout and blur
	 * the focused element mid-capture. Only enable it for evidence of regions the caller cannot
	 * scroll into view, where the page's state does not matter. Firefox and WebKit capture the full
	 * page without resizing the viewport, so they ignore this.
	 */
	captureBeyondViewport?: boolean;

	/**
	 * Whether to dismiss native dialogs (`alert`, `confirm`, `prompt`, `beforeunload`), and count
	 * them. Playwright dismisses dialogs by itself only while nothing listens for them, and then
	 * nothing records that one appeared.
	 *
	 * - `true`, the default: only while something has asked for it through `startDismissingDialogs`,
	 *   which a tab session does for as long as it runs. Outside that the page's dialogs are the
	 *   caller's to handle, and inside it a `dialog` listener of the caller's that answers a dialog
	 *   as it is raised still gets to.
	 * - `"always"`: from construction, for the page's lifetime. For a caller that hands the whole
	 *   page over, such as the audit runner.
	 * - `false`: never. The caller handles `dialog` events itself.
	 */
	dismissDialogs?: boolean | "always";

	/**
	 * How long (ms) the page may take to answer one call before it is rejected with a
	 * `PageUnresponsiveError`. Set to `0` for no limit.
	 */
	callTimeout?: number;
};

/**
 * Dismiss the dialogs `page` raises, counting them, until the returned function is called. The
 * listener is on the page only while at least one caller holds it, so a caller's own `dialog`
 * handler has the page to itself the rest of the time.
 */
function dismissDialogsOn(page: Page): () => void {
	if (typeof page.on !== "function") {
		return () => {};
	}

	let state = dialogStates.get(page);

	if (state === undefined) {
		state = { count: 0, holds: 0, listener: null };
		dialogStates.set(page, state);
	}

	const held = state;

	if (held.holds++ === 0) {
		const listener = (dialog: Dialog): void => {
			held.count++;

			// Not answered until every other listener has had the dialog: one of the caller's own that
			// answers it as it is raised then gets to, instead of finding it already handled. The
			// dismissal rejects when that happened, which is as good as dismissed.
			setTimeout(() => {
				dialog.dismiss().catch(() => {});
			}, 0);
		};

		held.listener = listener;
		page.on("dialog", listener);
	}

	let released = false;

	return () => {
		if (released) {
			return;
		}

		released = true;

		if (--held.holds === 0 && held.listener !== null) {
			page.off("dialog", held.listener);
			held.listener = null;
		}
	};
}

/** A BrowserAdaptor backed by a Playwright Page. */
export class PlaywrightAdaptor implements BrowserAdaptor {
	readonly screenshotClipScale: number;

	private readonly captureBeyondViewport: boolean;

	private readonly dismissDialogs: boolean | "always";

	private readonly callTimeout: number;

	constructor(
		private readonly page: Page,
		options: PlaywrightAdaptorOptions = {},
	) {
		this.screenshotClipScale = options.screenshotClipScale ?? DEFAULT_SCREENSHOT_CLIP_SCALE;
		this.captureBeyondViewport = options.captureBeyondViewport ?? false;
		this.dismissDialogs = options.dismissDialogs ?? true;
		this.callTimeout = options.callTimeout ?? DEFAULT_CALL_TIMEOUT_MS;

		if (this.dismissDialogs === "always") {
			dismissDialogsOn(page);
		}
	}

	startDismissingDialogs(): () => void {
		return this.dismissDialogs === false ? () => {} : dismissDialogsOn(this.page);
	}

	takeDismissedDialogs(): number {
		const state = dialogStates.get(this.page);
		const count = state?.count ?? 0;

		if (state) {
			state.count = 0;
		}

		return count;
	}

	async blockRequests(
		shouldBlock: RequestFilter,
		onBlocked: (request: InterceptedRequest) => void,
	): Promise<() => Promise<void>> {
		const page = this.page;
		const context = page.context();

		const block = async (route: Route, intercepted: InterceptedRequest): Promise<void> => {
			try {
				onBlocked(intercepted);
			} finally {
				await route.abort(abortErrorFor(route.request().isNavigationRequest()));
			}
		};

		const handler = async (route: Route): Promise<void> => {
			try {
				const request = route.request();
				const intercepted = {
					method: request.method(),
					url: request.url(),
					navigation: navigatesMainFrame(page, request),
				};

				if (shouldBlock(intercepted)) {
					await block(route, intercepted);

					return;
				}

				await route.fallback();
			} catch {}
		};

		// Only context routes see a popup's first request. Playwright may not have a page for it
		// yet. Exclude service workers and tabs that were already open.
		const siblings = new Set(context.pages().filter((open) => open !== page));

		// Tabs that appeared while the block is held. Those the page opened are closed on release:
		// one that has not made its first request yet would send it once the routes are gone.
		const appeared = new Set<Page>();
		let lifted = false;

		/** Whether the page opened `tab`, itself or through a window it opened. */
		const openedByPage = async (tab: Page): Promise<boolean> => {
			for (let opener = await tab.opener(); opener !== null; opener = await opener.opener()) {
				if (opener === page) {
					return true;
				}
			}

			return false;
		};

		const contextHandler = async (route: Route): Promise<void> => {
			try {
				const request = route.request();
				const owner = pageOf(request);

				if (owner !== null && siblings.has(owner)) {
					await route.fallback();

					return;
				}

				if (owner === page || request.serviceWorker() !== null) {
					await (lifted ? route.fallback() : handler(route));

					return;
				}

				if (!lifted) {
					await block(route, { method: request.method(), url: request.url(), ...FROM_POPUP });

					return;
				}

				// Once lifted, only a window the page opens is still stopped, and nothing is reported.
				// A window with no page yet is one: a tab the caller opens has its page from the start.
				// So is one whose opener cannot be read.
				let fromPage = true;

				if (owner !== null) {
					try {
						fromPage = await openedByPage(owner);
					} catch {}
				}

				if (!fromPage) {
					await route.fallback();

					return;
				}

				await route.abort(abortErrorFor(request.isNavigationRequest()));
			} catch {}
		};

		const closeIfOpenedByPage = async (tab: Page): Promise<void> => {
			try {
				if (await openedByPage(tab)) {
					await tab.close();
				}
			} catch {}
		};

		const onPage = (opened: Page): void => {
			if (opened === page) {
				return;
			}

			if (lifted) {
				void closeIfOpenedByPage(opened);

				return;
			}

			appeared.add(opened);

			try {
				onBlocked({ method: "GET", url: opened.url(), ...FROM_POPUP });
			} catch {}
		};

		/** Remove what was left watching for a window the page was opening at the release. */
		const stopWatching = async (): Promise<void> => {
			context.off("page", onPage);

			try {
				await this.limitRouting(() => context.unroute(EVERY_URL, contextHandler));
			} catch {}
		};

		let released: Promise<void> | null = null;

		const release = (): Promise<void> => {
			released ??= (async () => {
				lifted = true;
				await Promise.all(Array.from(appeared, closeIfOpenedByPage));

				try {
					await this.limitRouting(() => page.unroute(EVERY_URL, handler));
				} finally {
					// Playwright reports a window only once it is ready. One the page was opening is
					// reported after this, so its requests are still aborted and it is closed for a while.
					const timer = setTimeout(() => void stopWatching(), POPUP_GRACE_MS);
					timer.unref?.();
				}
			})();

			return released;
		};

		context.on("page", onPage);

		try {
			await this.limitRouting(() => context.route(EVERY_URL, contextHandler));
			await this.limitRouting(() => page.route(EVERY_URL, handler));
		} catch (error) {
			await this.limitRouting(() => page.unroute(EVERY_URL, handler)).catch(() => {});
			await stopWatching();
			throw error;
		}

		return release;
	}

	private limitRouting<T>(call: () => Promise<T>): Promise<T> {
		// Some engines change their routes without asking the page.
		return this.limitCall(call, { provesResponsive: false });
	}

	/**
	 * Run a call of your own to this adaptor's page under its `callTimeout`.
	 */
	limitCall<T>(call: () => Promise<T>, options?: CallLimitOptions): Promise<T> {
		return limitCall(this.page, this.callTimeout, call, options);
	}

	evaluate<F extends PageFunction>(
		fn: F,
		...args: EvaluateArgs<Parameters<F>>
	): Promise<Awaited<ReturnType<F>>> {
		return this.evaluateWithin(this.callTimeout, fn, ...args);
	}

	evaluateWithin<F extends PageFunction>(
		timeoutMs: number,
		fn: F,
		...args: EvaluateArgs<Parameters<F>>
	): Promise<Awaited<ReturnType<F>>> {
		return limitCall(this.page, atLeast(this.callTimeout, timeoutMs), () =>
			this.evaluatePacked(fn, args),
		);
	}

	private async evaluatePacked<F extends PageFunction>(
		fn: F,
		args: EvaluateArgs<Parameters<F>>,
	): Promise<Awaited<ReturnType<F>>> {
		try {
			// Playwright takes a single argument, so the function source and its args travel packed
			// into one tuple. Handles nested in that tuple are still resolved to live elements.
			return (await this.page.evaluate(
				([source, packed]) => new Function(`return (${source})`)()(...(packed as unknown[])),
				[fn.toString(), args] as [string, unknown[]],
			)) as Awaited<ReturnType<F>>;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);

			if (!EVAL_BLOCKED.test(message)) {
				throw error;
			}

			try {
				return (await this.evaluateWithoutEval(fn.toString(), args)) as Awaited<ReturnType<F>>;
			} catch (fallbackError) {
				const fallbackMessage =
					fallbackError instanceof Error ? fallbackError.message : String(fallbackError);

				if (!EVAL_BLOCKED.test(fallbackMessage)) {
					throw fallbackError;
				}

				throw new Error(
					"This page's Content-Security-Policy blocks the Playwright adaptor from building page functions. Allow 'unsafe-eval' in script-src, or use the Puppeteer adaptor.",
					{ cause: fallbackError },
				);
			}
		}
	}

	/**
	 * The route for pages whose Content-Security-Policy forbids `new Function()`: Playwright itself
	 * turns the source into a function, through the protocol rather than in page script, and the
	 * function is then called by handle. It costs two more round trips than the packed call, so it
	 * is only taken once that one has been refused.
	 */
	private async evaluateWithoutEval(source: string, args: unknown[]): Promise<unknown> {
		const handle = await this.page.evaluateHandle(`(${source})`);

		try {
			return await handle.evaluate(
				(pageFn, packed) => (pageFn as (...values: unknown[]) => unknown)(...(packed as unknown[])),
				args,
			);
		} finally {
			await handle.dispose().catch(() => {});
		}
	}

	evaluateHandle(fn: () => Element | null): Promise<ElementRef> {
		return evaluateHandle(this.page, this.callTimeout, fn);
	}

	async disposeRef(ref: ElementRef): Promise<void> {
		// Disposing of a handle to a primitive never reaches the page.
		await this.limitCall(() => (ref as JSHandle).dispose(), { provesResponsive: false });
	}

	async pressTab(): Promise<void> {
		await this.limitCall(() => this.page.keyboard.press("Tab"));
	}

	async pressEnter(): Promise<void> {
		await this.limitCall(() => this.page.keyboard.press("Enter"));
	}

	async pressKey(key: KeyName): Promise<void> {
		await this.limitCall(() => this.page.keyboard.press(key));
	}

	screenshotClip(clip: Rect, scale = 1): Promise<Uint8Array> {
		return this.limitCall(() => this.captureClip(clip, scale));
	}

	private async captureClip(clip: Rect, scale: number): Promise<Uint8Array> {
		const session = await cdpSession(this.page);

		if (session) {
			// No wait for a paint first: Chromium renders a frame of the page as it stands for every
			// capture it is asked for through CDP.
			//
			// The public API cannot scale one capture, and its `clip` is only honoured inside the
			// viewport. CDP is what Puppeteer drives too, so evidence images stay pixel-comparable.
			//
			// `captureBeyondViewport: false` ensures that Chromium does not resize the viewport before
			// capturing the screenshot, which can trigger media queries and hide the element we are
			// trying to capture.
			const { data } = await session.send("Page.captureScreenshot", {
				format: "png",
				captureBeyondViewport: this.captureBeyondViewport,
				clip: { ...clip, scale },
			});

			return Buffer.from(data, "base64");
		}

		await this.page.evaluate(nextPaintScript);

		// Clips are document coordinates, and Playwright renders anything outside the viewport blank
		// unless the capture is full-page. Firefox and WebKit capture a full page without resizing
		// the viewport, so the page does not observe this.
		return (await this.page.screenshot({
			type: "png",
			fullPage: true,
			clip,
			scale: "device",
		})) as Uint8Array;
	}

	ensureFocusReporting(): Promise<void> {
		return ensureFocusReporting(this.page, this.callTimeout, cdpSession, isChromium(this.page));
	}
}
