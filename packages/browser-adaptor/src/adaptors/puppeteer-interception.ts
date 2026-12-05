import {
	DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
	type HTTPRequest,
	InterceptResolutionAction,
	type Page,
} from "puppeteer";
import {
	abortErrorFor,
	type InterceptedRequest,
	RequestBlockingUnavailableError,
	type RequestFilter,
} from "../adaptor.js";

/**
 * A caller's own request handler. It must continue, respond to or abort each request it gets, as
 * any Puppeteer request handler must. Legacy calls with no priority are fine: nothing else
 * resolves the request.
 */
export type RequestHandler = (request: HTTPRequest) => void | Promise<void>;

type Block = {
	shouldBlock: RequestFilter;
	onBlocked: (request: InterceptedRequest) => void;
};

const coordinators = new WeakMap<Page, RequestInterception>();

/** What a blocking filter sees of a request. */
export function interceptedOf(request: HTTPRequest, page: Page): InterceptedRequest {
	return {
		method: request.method(),
		url: request.url(),
		navigation: request.isNavigationRequest() && request.frame() === page.mainFrame(),
	};
}

/**
 * Report a blocked request, then abort it. A navigation is aborted as `aborted` so the page keeps
 * its document.
 */
export async function abortBlocked(
	request: HTTPRequest,
	intercepted: InterceptedRequest,
	onBlocked: (request: InterceptedRequest) => void,
): Promise<void> {
	try {
		onBlocked(intercepted);
	} finally {
		await request.abort(
			abortErrorFor(request.isNavigationRequest()),
			DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
		);
	}
}

/** Whether something else has already resolved the request, or interception is off. */
export function alreadyHandled(request: HTTPRequest): boolean {
	return (
		request.isInterceptResolutionHandled() ||
		request.interceptResolutionState().action === InterceptResolutionAction.Disabled
	);
}

/**
 * The page's one `request` listener, shared by the caller's interception handler and
 * `blockRequests`. While a block is held, a request it selects is aborted before the handler sees
 * it; every other request goes to the handler, or is continued when there is none.
 */
export class RequestInterception {
	/** The coordinator for `page`, created on first use. */
	static for(page: Page): RequestInterception {
		let coordinator = coordinators.get(page);

		if (coordinator === undefined) {
			coordinator = new RequestInterception(page);
			coordinators.set(page, coordinator);
		}

		return coordinator;
	}

	private handler: RequestHandler | null = null;

	private block: Block | null = null;

	private listening = false;

	private constructor(readonly page: Page) {}

	/** Whether this coordinator's listener is on the page. */
	get hasListener(): boolean {
		return this.listening;
	}

	/** Send every request that is not being blocked to `handler`. Turns interception on. */
	async use(handler: RequestHandler): Promise<() => Promise<void>> {
		if (this.handler !== null) {
			throw new TypeError(
				`This page already has a request handler (${this.handler.name || "anonymous"}). Release it before installing another.`,
			);
		}

		this.handler = handler;

		return this.engage(() => {
			if (this.handler === handler) {
				this.handler = null;
			}
		});
	}

	/**
	 * Abort, and report to `onBlocked`, every request `shouldBlock` selects until the returned
	 * function is called. Used by `PuppeteerAdaptor.blockRequests`; rejects with
	 * `RequestBlockingUnavailableError` while another block is held.
	 */
	async holdBlock(
		shouldBlock: RequestFilter,
		onBlocked: (request: InterceptedRequest) => void,
	): Promise<() => Promise<void>> {
		if (this.block !== null) {
			throw new RequestBlockingUnavailableError();
		}

		const block = { shouldBlock, onBlocked };
		this.block = block;

		return this.engage(() => {
			if (this.block === block) {
				this.block = null;
			}
		});
	}

	/** Turn interception on if it is off, and return a release that calls `forget` and settles. */
	private async engage(forget: () => void): Promise<() => Promise<void>> {
		let released: Promise<void> | null = null;

		const release = (): Promise<void> => {
			released ??= (async () => {
				forget();
				await this.settle();
			})();

			return released;
		};

		if (!this.listening) {
			this.listening = true;
			this.page.on("request", this.onRequest);

			try {
				await this.page.setRequestInterception(true);
			} catch (error) {
				await release().catch(() => {});
				throw error;
			}
		}

		return release;
	}

	/** Turn interception off and remove the listener once nothing needs them. */
	private async settle(): Promise<void> {
		if (this.handler !== null || this.block !== null || !this.listening) {
			return;
		}

		this.listening = false;

		try {
			await this.page.setRequestInterception(false);
		} finally {
			this.page.off("request", this.onRequest);
		}
	}

	private readonly onRequest = async (request: HTTPRequest): Promise<void> => {
		try {
			if (alreadyHandled(request)) {
				return;
			}

			const block = this.block;

			if (block !== null) {
				const intercepted = interceptedOf(request, this.page);

				if (block.shouldBlock(intercepted)) {
					await abortBlocked(request, intercepted, block.onBlocked);

					return;
				}
			}

			const handler = this.handler;

			if (handler !== null) {
				try {
					await handler(request);

					return;
				} catch {
					// Continued unchanged below, since Puppeteer would otherwise hang it. A request the
					// block selects never gets here.
					if (request.isInterceptResolutionHandled()) {
						return;
					}

					await request.continue({}, DEFAULT_INTERCEPT_RESOLUTION_PRIORITY);

					return;
				}
			}

			await request.continue(
				request.continueRequestOverrides(),
				DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
			);
		} catch {}
	};
}
