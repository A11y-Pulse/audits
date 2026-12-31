import {
	answerAfter,
	CLEAN_UP_MS,
	expectCallTimeout,
	expectEvaluationTimeout,
	expectSettlementAt,
	LATE_CALL_MS,
	unanswered,
	unresponsivePage,
	useCallTimers,
} from "@a11y-pulse/integration-harness/call-timeout";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAxeCore } from "./axe-core.js";
import { playwrightAdaptors, puppeteerAdaptors, responseProblem } from "./browsers.js";

const URL = "https://shop.test/orders";
const EXPECTED_CALL_TIMEOUT_MS = 60_000;

for (const adaptors of [puppeteerAdaptors, playwrightAdaptors]) {
	describe(adaptors.name, () => {
		beforeEach(useCallTimers);

		it("limits a stalled inspection and shares the clean-up time with other audits", async () => {
			const { unreachableControls, reflow, textSpacing } = adaptors(unresponsivePage());

			await expectCallTimeout(
				unreachableControls!.inspectElements!("controls", 1, []),
				EXPECTED_CALL_TIMEOUT_MS,
			);
			await expectEvaluationTimeout(reflow, CLEAN_UP_MS);
			await expectEvaluationTimeout(textSpacing, LATE_CALL_MS);
		});

		it("does not count an unavailable inspection as a response from the page", async () => {
			const page = unresponsivePage(async () => {
				throw new Error("DevTools unavailable");
			});
			const { browser, unreachableControls } = adaptors(page);

			await expectEvaluationTimeout(browser, EXPECTED_CALL_TIMEOUT_MS);
			await expect(unreachableControls!.inspectElements!("controls", 1, [])).resolves.toBeNull();
			await expectEvaluationTimeout(browser, CLEAN_UP_MS);
		});
	});
}

for (const adaptors of [puppeteerAdaptors, playwrightAdaptors]) {
	describe(`runAxeCore with ${adaptors.name}`, () => {
		beforeEach(useCallTimers);

		function axePage(scan: () => Promise<unknown>) {
			const evaluate = vi.fn(scan).mockResolvedValueOnce(undefined);

			return Object.assign(unresponsivePage(), { evaluate });
		}

		it("waits for a scan that keeps a large page busy for two minutes", async () => {
			const SCAN_MS = 120_000;
			const results = { violations: [] };
			const scan = runAxeCore(adaptors(axePage(answerAfter(SCAN_MS, results))).browser);

			await expectSettlementAt(scan, SCAN_MS);
			await expect(scan).resolves.toEqual(results);
		});

		it("gives up on a scan that has not ended after three minutes", async () => {
			await expectCallTimeout(runAxeCore(adaptors(axePage(unanswered)).browser), 180_000);
		});
	});
}

describe("responseProblem", () => {
	it("accepts a successful HTML or XHTML response, whatever its charset", () => {
		expect(responseProblem(URL, { status: 200, contentType: "text/html" })).toBeUndefined();
		expect(
			responseProblem(URL, { status: 200, contentType: "Text/HTML; charset=utf-8" }),
		).toBeUndefined();
		expect(
			responseProblem(URL, { status: 203, contentType: "application/xhtml+xml" }),
		).toBeUndefined();
	});

	it("accepts a response with no content type, which the browser sniffs", () => {
		expect(responseProblem(URL, { status: 200, contentType: undefined })).toBeUndefined();
	});

	it("names the status of a client or server error, even one served as HTML", () => {
		expect(responseProblem(URL, { status: 404, contentType: "text/html" })).toBe(
			"https://shop.test/orders responded with HTTP 404",
		);
		expect(responseProblem(URL, { status: 503, contentType: undefined })).toBe(
			"https://shop.test/orders responded with HTTP 503",
		);
	});

	it("names the content type of a response the browser would show in its own viewer", () => {
		expect(responseProblem(URL, { status: 200, contentType: "application/json" })).toBe(
			"https://shop.test/orders is application/json, not an HTML page",
		);
		expect(responseProblem(URL, { status: 200, contentType: "text/plain; charset=utf-8" })).toBe(
			"https://shop.test/orders is text/plain, not an HTML page",
		);
	});
});
