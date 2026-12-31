import {
	answerAfter,
	CLEAN_UP_MS,
	expectCallTimeout,
	expectSettlementAt,
	LATE_CALL_MS,
	SHORT_TIMEOUT_MS,
	TIMEOUT_MS,
	unanswered,
	useCallTimers,
} from "@a11y-pulse/integration-harness/call-timeout";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { limitCall } from "./call-limit.js";

function expectUnanswered(page: object, afterMs = TIMEOUT_MS) {
	return expectCallTimeout(limitCall(page, TIMEOUT_MS, unanswered), afterMs);
}

beforeEach(useCallTimers);

describe("limitCall", () => {
	it("passes on an answer or error without shortening the next call", async () => {
		const page = {};

		await expect(limitCall(page, TIMEOUT_MS, async () => "answer")).resolves.toBe("answer");
		await expect(
			limitCall(page, TIMEOUT_MS, async () => {
				throw new Error("context destroyed");
			}),
		).rejects.toThrow("context destroyed");

		await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
		await expectUnanswered(page);
	});

	it("shares five seconds after the first timeout, then allows half a second per call", async () => {
		const page = {};

		await expectUnanswered(page);
		await vi.advanceTimersByTimeAsync(2_000);
		await expectUnanswered(page, 3_000);

		const late = limitCall(page, TIMEOUT_MS, unanswered);

		await expectCallTimeout(late, LATE_CALL_MS);
		await expect(late).rejects.toThrow("for 15500ms");
	});

	it("caps the clean-up allowance at a shorter call timeout", async () => {
		const page = {};

		await expectCallTimeout(limitCall(page, SHORT_TIMEOUT_MS, unanswered), SHORT_TIMEOUT_MS);
		await expectCallTimeout(limitCall(page, SHORT_TIMEOUT_MS, unanswered), SHORT_TIMEOUT_MS);
	});

	it("gives calls their full time again once the overdue one is answered", async () => {
		const page = {};
		const late = limitCall(page, TIMEOUT_MS, answerAfter(TIMEOUT_MS + 1, "answer"));

		await expectCallTimeout(late, TIMEOUT_MS);
		await vi.advanceTimersByTimeAsync(1);

		await expectUnanswered(page);
	});

	it("forgets an overdue call when the page answers a later one", async () => {
		const page = {};

		await expectUnanswered(page);
		await limitCall(page, TIMEOUT_MS, async () => "answer");

		await expectUnanswered(page);
	});

	it("keeps counting an overdue call when one from before it is answered late", async () => {
		const page = {};
		const earlier = limitCall(page, TIMEOUT_MS, answerAfter(1, "earlier"));

		await limitCall(page, TIMEOUT_MS, async () => "answer");
		await expectUnanswered(page);
		await earlier;

		await expectUnanswered(page, CLEAN_UP_MS);
	});

	it("does not take a call that needs nothing from the page as an answer", async () => {
		const page = {};

		await expectUnanswered(page);
		await limitCall(page, TIMEOUT_MS, async () => {}, { provesResponsive: false });

		await expectUnanswered(page, CLEAN_UP_MS);
	});

	it.each([
		{
			library: "Puppeteer",
			error: new Error(
				"Runtime.callFunctionOn timed out. Increase the 'protocolTimeout' setting in launch/connect calls for a higher timeout if needed.",
			),
		},
		{
			library: "Playwright",
			error: Object.assign(new Error("Timeout 4000ms exceeded."), { name: "TimeoutError" }),
		},
	])("does not take a call $library gave up on as an answer", async ({ error }) => {
		const LIBRARY_TIMEOUT_MS = 4_000;
		const page = {};
		const givenUp = limitCall(page, TIMEOUT_MS, async () => {
			await answerAfter(LIBRARY_TIMEOUT_MS, null)();
			throw error;
		});

		await expectSettlementAt(givenUp, LIBRARY_TIMEOUT_MS);
		await expect(givenUp).rejects.toBe(error);

		// What is left of the first call's own time and the clean-up time after it, 11 seconds, is more
		// than any one call is given.
		await expectUnanswered(page, TIMEOUT_MS);
		await expectUnanswered(page, 1_000);
		await expectUnanswered(page, LATE_CALL_MS);
	});

	it("keeps the clean-up limit when the library gives up on a call already overdue", async () => {
		const page = {};
		const overdue = limitCall(page, TIMEOUT_MS, async () => {
			await answerAfter(TIMEOUT_MS + 1, null)();
			throw new Error("Runtime.evaluate timed out. Increase the 'protocolTimeout' setting");
		});

		await expectCallTimeout(overdue, TIMEOUT_MS);
		await vi.advanceTimersByTimeAsync(1);

		await expectUnanswered(page, CLEAN_UP_MS - 1);
	});

	it("does not hold one page's overdue call against another", async () => {
		const firstPage = {};
		const secondPage = {};

		await expectUnanswered(firstPage);
		await expectUnanswered(secondPage);
	});

	it("waits for the page's answer without a deadline when the limit is 0", async () => {
		const DELAY_MS = 600_000;
		const call = limitCall({}, 0, answerAfter(DELAY_MS, "answer"));

		await expectSettlementAt(call, DELAY_MS);
		await expect(call).resolves.toBe("answer");
	});
});
