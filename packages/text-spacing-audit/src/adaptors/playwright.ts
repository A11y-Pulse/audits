import type { EvaluateArgs, PageFunction } from "@a11y-pulse/browser-adaptor";
import {
	PlaywrightAdaptor as BrowserPlaywrightAdaptor,
	type PlaywrightAdaptorOptions,
} from "@a11y-pulse/browser-adaptor/playwright";
import type { Page } from "playwright-core";
import type { Rect, TextSpacingAuditAdaptor } from "../adaptor.js";

export type { PlaywrightAdaptorOptions } from "@a11y-pulse/browser-adaptor/playwright";

/** A TextSpacingAuditAdaptor backed by a Playwright Page. */
export class PlaywrightAdaptor implements TextSpacingAuditAdaptor {
	readonly screenshotClipScale: number;

	private readonly browser: BrowserPlaywrightAdaptor;

	constructor(page: Page, options: PlaywrightAdaptorOptions = {}) {
		// Evidence is a region of the page that need not be in view. The viewport resize this causes
		// can re-render a page that reacts to it, but every measurement is taken before the evidence
		// is captured, so at worst the evidence differs from what was measured.
		this.browser = new BrowserPlaywrightAdaptor(page, {
			screenshotClipScale: options.screenshotClipScale ?? 1,
			captureBeyondViewport: options.captureBeyondViewport ?? true,
			callTimeout: options.callTimeout,
		});
		this.screenshotClipScale = this.browser.screenshotClipScale;
	}

	evaluate<F extends PageFunction>(
		fn: F,
		...args: EvaluateArgs<Parameters<F>>
	): Promise<Awaited<ReturnType<F>>> {
		return this.browser.evaluate(fn, ...args);
	}

	screenshotClip(clip: Rect, scale = 1): Promise<Uint8Array> {
		return this.browser.screenshotClip(clip, scale);
	}
}
