import {
	answerAfter,
	CLEAN_UP_MS,
	expectCallTimeout,
	expectEvaluationTimeout,
	expectSettlementAt,
	SHORT_TIMEOUT_MS,
	TIMEOUT_MS,
	unanswered,
	unresponsivePage,
	useCallTimers,
} from "@a11y-pulse/integration-harness/call-timeout";
import type { Page as PlaywrightPage } from "playwright-core";
import type { Page as PuppeteerPage } from "puppeteer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaywrightAdaptor } from "./playwright.js";
import { PuppeteerAdaptor } from "./puppeteer.js";

beforeEach(useCallTimers);

afterEach(() => {
	vi.restoreAllMocks();
});

async function expectFocusTimeout(adaptor: PuppeteerAdaptor | PlaywrightAdaptor, afterMs: number) {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const ready = adaptor.ensureFocusReporting();

	await expectSettlementAt(ready, afterMs);
	await expect(ready).resolves.toBeUndefined();
}

for (const Adaptor of [PuppeteerAdaptor, PlaywrightAdaptor]) {
	describe(Adaptor.name, () => {
		it("continues without focus emulation when the DevTools session never opens", async () => {
			const adaptor = new Adaptor(unresponsivePage(unanswered), { callTimeout: SHORT_TIMEOUT_MS });

			await expectFocusTimeout(adaptor, SHORT_TIMEOUT_MS);
		});

		it("keeps the clean-up limit when DevTools opens without the page responding", async () => {
			const adaptor = new Adaptor(unresponsivePage(), { callTimeout: TIMEOUT_MS });

			await expectEvaluationTimeout(adaptor, TIMEOUT_MS);
			await expectFocusTimeout(adaptor, CLEAN_UP_MS);
		});

		it("keeps the clean-up limit after releasing a local handle", async () => {
			const adaptor = new Adaptor(unresponsivePage(), { callTimeout: TIMEOUT_MS });

			await expectEvaluationTimeout(adaptor, TIMEOUT_MS);
			await adaptor.disposeRef({ dispose: async () => {} });
			await expectEvaluationTimeout(adaptor, CLEAN_UP_MS);
		});

		it("releases a handle that arrives after the caller timed out", async () => {
			const handle = { dispose: vi.fn(async () => {}) };
			const page = {
				evaluateHandle: answerAfter(SHORT_TIMEOUT_MS + 1, handle),
			} as unknown as PuppeteerPage & PlaywrightPage;
			const adaptor = new Adaptor(page, { callTimeout: SHORT_TIMEOUT_MS });

			await expectCallTimeout(
				adaptor.evaluateHandle(() => document.body),
				SHORT_TIMEOUT_MS,
			);
			await vi.advanceTimersByTimeAsync(1);

			expect(handle.dispose).toHaveBeenCalledOnce();
		});
	});
}
