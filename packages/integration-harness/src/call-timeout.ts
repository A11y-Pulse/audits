import { type BrowserAdaptor, PageUnresponsiveError } from "@a11y-pulse/browser-adaptor";
import type { Page as PlaywrightPage } from "playwright-core";
import type { Page as PuppeteerPage } from "puppeteer";
import { expect, onTestFinished, vi } from "vitest";

export const TIMEOUT_MS = 10_000;
export const SHORT_TIMEOUT_MS = 10;
export const CLEAN_UP_MS = 5_000;
export const LATE_CALL_MS = 500;
export const unanswered = () => new Promise<never>(() => {});

export function answerAfter<T>(ms: number, value: T) {
	return () => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
}

export function unresponsivePage(openSession = async () => ({ send: unanswered })) {
	return {
		on: () => {},
		evaluate: unanswered,
		viewport: () => null,
		setViewport: unanswered,
		setViewportSize: unanswered,
		createCDPSession: openSession,
		context: () => ({ newCDPSession: openSession }),
	} as unknown as PuppeteerPage & PlaywrightPage;
}

export function useCallTimers(): void {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
	onTestFinished(() => {
		vi.useRealTimers();
	});
}

export async function expectSettlementAt(call: Promise<unknown>, afterMs: number): Promise<void> {
	const settled = vi.fn();

	void call.then(settled, settled);

	await vi.advanceTimersByTimeAsync(afterMs - 1);
	expect(settled).not.toHaveBeenCalled();

	await vi.advanceTimersByTimeAsync(1);
	expect(settled).toHaveBeenCalledOnce();
}

export async function expectCallTimeout(call: Promise<unknown>, afterMs: number): Promise<void> {
	await expectSettlementAt(call, afterMs);
	await expect(call).rejects.toBeInstanceOf(PageUnresponsiveError);
}

export function expectEvaluationTimeout(
	adaptor: Pick<BrowserAdaptor, "evaluate">,
	afterMs: number,
): Promise<void> {
	return expectCallTimeout(
		adaptor.evaluate(() => document.title),
		afterMs,
	);
}

type AdaptorConstructor<T> = new (
	page: PuppeteerPage & PlaywrightPage,
	options: { callTimeout: number },
) => T;

type Resizable = {
	setViewport(viewport: { width: number; height: number }): Promise<void>;
};

export async function expectResizeTimeout(Adaptor: AdaptorConstructor<Resizable>): Promise<void> {
	useCallTimers();

	const adaptor = new Adaptor(unresponsivePage(), { callTimeout: SHORT_TIMEOUT_MS });

	await expectCallTimeout(adaptor.setViewport({ width: 320, height: 1024 }), SHORT_TIMEOUT_MS);
}

export async function expectConfiguredScriptTimeout(
	Adaptor: AdaptorConstructor<Pick<BrowserAdaptor, "evaluate">>,
): Promise<void> {
	useCallTimers();

	const adaptor = new Adaptor(unresponsivePage(), { callTimeout: SHORT_TIMEOUT_MS });

	await expectEvaluationTimeout(adaptor, SHORT_TIMEOUT_MS);
}
