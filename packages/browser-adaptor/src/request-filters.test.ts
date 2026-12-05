import { describe, expect, it } from "vitest";
import { SAFE_METHODS, unsafeRequest } from "./request-filters.js";

function request(method: string, navigation = false) {
	return { method, url: "https://example.com/track", navigation };
}

describe("unsafeRequest", () => {
	it.each(["POST", "PUT", "PATCH", "DELETE"])("blocks %s", (method) => {
		expect(unsafeRequest(request(method))).toBe(true);
	});

	it.each(["GET", "HEAD", "OPTIONS"])("lets %s through", (method) => {
		expect(unsafeRequest(request(method))).toBe(false);
	});

	it("blocks a GET that navigates the main frame", () => {
		expect(unsafeRequest(request("GET", true))).toBe(true);
	});

	it("lists the methods it lets through", () => {
		expect(SAFE_METHODS).toEqual(["GET", "HEAD", "OPTIONS"]);
	});
});
