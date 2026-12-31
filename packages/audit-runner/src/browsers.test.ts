import {
	CLEAN_UP_MS,
	expectCallTimeout,
	expectEvaluationTimeout,
	LATE_CALL_MS,
	unresponsivePage,
	useCallTimers,
} from "@a11y-pulse/integration-harness/call-timeout";
import { beforeEach, describe, expect, it } from "vitest";
import { playwrightAdaptors, puppeteerAdaptors, responseProblem } from "./browsers.js";

const URL = "https://shop.test/orders";
const EXPECTED_CALL_TIMEOUT_MS = 50_000;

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
