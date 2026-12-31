import type { EvaluateArgs, PageFunction } from "@a11y-pulse/browser-adaptor";
import {
	PuppeteerAdaptor as BrowserPuppeteerAdaptor,
	type PuppeteerAdaptorOptions,
} from "@a11y-pulse/browser-adaptor/puppeteer";
import type { Page } from "puppeteer";
import type { Rect, TextSpacingAuditAdaptor } from "../adaptor.js";

export type { PuppeteerAdaptorOptions } from "@a11y-pulse/browser-adaptor/puppeteer";

/** A TextSpacingAuditAdaptor backed by a Puppeteer Page. */
export class PuppeteerAdaptor implements TextSpacingAuditAdaptor {
	readonly screenshotClipScale: number;

	private readonly browser: BrowserPuppeteerAdaptor;

	constructor(page: Page, options: PuppeteerAdaptorOptions = {}) {
		// Evidence is a region of the page that need not be in view. The viewport resize this causes
		// can re-render a page that reacts to it, but every measurement is taken before the evidence
		// is captured, so at worst the evidence differs from what was measured.
		this.browser = new BrowserPuppeteerAdaptor(page, {
			screenshotClipScale: options.screenshotClipScale ?? 1,
			optimizeForSpeed: options.optimizeForSpeed ?? false,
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
