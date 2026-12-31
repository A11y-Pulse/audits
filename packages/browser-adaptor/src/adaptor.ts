/** A screenshot clip region in CSS pixels. */
export type Rect = { x: number; y: number; width: number; height: number };

/** A key, or a modifier and a key joined by `+`, as the adaptor's `pressKey` accepts it. */
export type KeyName =
	| "Tab"
	| "Shift+Tab"
	| "Enter"
	| "Space"
	| "Escape"
	| "ArrowUp"
	| "ArrowDown"
	| "ArrowLeft"
	| "ArrowRight";

/**
 * An element handle in the page. This type is adaptor-specific and is opaque to the audit.
 */
export type ElementRef = unknown;

const NAVIGATION_ABORT_ERROR = "aborted";
const REQUEST_ABORT_ERROR = "blockedbyclient";

/**
 * The error a blocked request is aborted with. A navigation needs `aborted`, as any other code makes
 * Chromium replace the document with its own error page.
 */
export function abortErrorFor(
	isNavigation: boolean,
): typeof NAVIGATION_ABORT_ERROR | typeof REQUEST_ABORT_ERROR {
	return isNavigation ? NAVIGATION_ABORT_ERROR : REQUEST_ABORT_ERROR;
}

export type InterceptedRequest = {
	method: string;
	url: string;
	navigation: boolean;
	/** Set when the request belongs to a window the page opened, or reports that one was opened. */
	popup?: true;
	/**
	 * Set on every window's report: true when the adaptor stopped the window's requests, false when
	 * it only saw the window open, so a request the window made may have been sent.
	 */
	prevented?: boolean;
};

/** What every report of a window the page opened carries when the adaptor stopped its requests. */
export const FROM_POPUP = { navigation: false, popup: true, prevented: true } as const;

/** What a report of a window carries when the adaptor only saw it open, too late to stop its first request. */
export const FROM_DETECTED_POPUP = { ...FROM_POPUP, prevented: false } as const;

/** Whether `request` reports a window whose requests the adaptor could not stop. */
export function popupEscaped(request: InterceptedRequest): boolean {
	return request.popup === true && request.prevented === false;
}

export type RequestFilter = (request: InterceptedRequest) => boolean;

/** Raised by `blockRequests` when the adaptor cannot guarantee that blocked requests are stopped. */
export class RequestBlockingUnavailableError extends Error {
	constructor(
		message = "The page already has request handling that could let a blocked request through",
	) {
		super(message);
		this.name = "RequestBlockingUnavailableError";
	}
}

export type PageFunction = (...args: never[]) => unknown;

/** What the host passes for a page function's parameters: an `ElementRef` wherever it takes a node. */
export type EvaluateArgs<A extends unknown[]> = {
	[K in keyof A]: A[K] extends Node | null | undefined ? ElementRef : A[K];
};

/**
 * A framework-specific adaptor that provides the primitives needed by tab-loop audits. An adaptor
 * wraps a single page in a web browser.
 */
export interface BrowserAdaptor {
	/**
	 * Run `fn` in the page context, passing in any serialisable `args`
	 */
	evaluate<F extends PageFunction>(
		fn: F,
		...args: EvaluateArgs<Parameters<F>>
	): Promise<Awaited<ReturnType<F>>>;

	/**
	 * Run `fn` as `evaluate` does, giving the page at least `timeoutMs` to answer. For a script that
	 * can keep a large page busy for longer than a call is usually allowed. Optional: an adaptor
	 * without it is taken not to limit its calls.
	 */
	evaluateWithin?<F extends PageFunction>(
		timeoutMs: number,
		fn: F,
		...args: EvaluateArgs<Parameters<F>>
	): Promise<Awaited<ReturnType<F>>>;

	/**
	 * Return an opaque handle to an element in the page
	 */
	evaluateHandle(fn: () => Element | null): Promise<ElementRef>;

	/**
	 * Release a handle previously returned by evaluateHandle
	 */
	disposeRef(ref: ElementRef): Promise<void>;

	/**
	 * Press the tab key
	 */
	pressTab(): Promise<void>;

	/**
	 * Press the enter key
	 */
	pressEnter(): Promise<void>;

	/**
	 * Press `key` with any modifier it names held down
	 */
	pressKey(key: KeyName): Promise<void>;

	/**
	 * Screenshot a clipped region of the page defined by `clip`, in document coordinates. `scale` is
	 * the device scale factor (bitmap pixels per CSS pixel), multiplied against whatever
	 * deviceScaleFactor the page itself currently has. The caller is responsible for the page being
	 * at a known deviceScaleFactor before invoking this, and for the clip lying inside the current
	 * viewport: what falls outside it may come back blank. The capture must not change anything the
	 * page can observe, such as its viewport size. This function must return PNG bytes.
	 */
	screenshotClip(clip: Rect, scale?: number): Promise<Uint8Array>;

	/** Device scale factor for evidence screenshots stored on failure. */
	readonly screenshotClipScale?: number;

	/**
	 * Ensure the page reports focus for its lifetime. In particular, `document.hasFocus()` must
	 * function correctly and :focus styles must be applied, even when the page is not the foreground.
	 *
	 * This function must not throw.
	 */
	ensureFocusReporting(): Promise<void>;

	/**
	 * How many native dialogs (`alert`, `confirm`, `prompt`, `beforeunload`) the adaptor has dismissed
	 * since this was last called. A dialog blocks the page's scripts until it is answered, so an
	 * adaptor has to dismiss them itself or a page that raises one hangs the audit. Optional: an
	 * adaptor without it is taken to report none.
	 */
	takeDismissedDialogs?(): number;

	/**
	 * Dismiss native dialogs from now until the returned function is called. A tab session holds this
	 * for as long as it runs, so the adaptor need not interfere with the page's dialogs, or with a
	 * caller's own handling of them, the rest of the time. Optional: an adaptor without it is taken
	 * to deal with dialogs by itself.
	 */
	startDismissingDialogs?(): () => void;

	/**
	 * Report each request matching `shouldBlock` to `onBlocked`, then abort it. Other requests
	 * continue to the caller's handlers. Only main-frame navigations have `navigation: true`.
	 *
	 * Both adaptors report popups regardless of the filter, with `popup: true` and
	 * `navigation: false`. Playwright aborts and reports every popup request, including the first,
	 * with `prevented: true`. Puppeteer detects the window after its first request and reports
	 * `prevented: false`. Use `popupEscaped` to identify these reports. Existing tabs are unaffected.
	 *
	 * Call the returned function to remove the hooks. It resolves once the page's own requests are
	 * let through again and can run twice. Playwright first closes each window the page opened
	 * while the block was held: one that had not made its first request yet would otherwise send
	 * it once the hooks are gone. For `POPUP_GRACE_MS` after that it still aborts the requests of,
	 * and closes, a window the page opens, without reporting it: Playwright reports a window only
	 * once it is ready, so one the page was opening at the release appears later. Tabs the caller
	 * opens are left alone.
	 * The adaptor ignores errors when aborting or forwarding individual requests.
	 *
	 * Puppeteer rejects with `RequestBlockingUnavailableError` before installing hooks if the
	 * caller has a `request` listener that could resolve requests first, or a block is already
	 * held. A caller that intercepts requests itself installs its handler through
	 * `RequestInterception` and passes it as the adaptor's `interception` option: blocked requests
	 * then never reach the handler, and everything else does. On release Puppeteer disables
	 * interception unless that handler still needs it. Callers must not enable interception without
	 * a listener or during blocking. Playwright routes take precedence over previously registered
	 * routes, so register yours before blocking starts and add none while it is held.
	 */
	blockRequests?(
		shouldBlock: RequestFilter,
		onBlocked: (request: InterceptedRequest) => void,
	): Promise<() => Promise<void>>;
}
