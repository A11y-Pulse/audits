import { describe, expect, it } from "vitest";
import {
	GROUP_SIGNATURE_PREFIX,
	GROUP_SIGNATURE_PREFIXES,
	groupSignature,
	signatureHash,
	stableHash,
} from "./signature.js";
import { CONTROL_KINDS } from "./types.js";

const FAQ_KEY = "button|||faq-q|li|faq-item|faq-#";
const LONG_TEXT_LENGTH = 10_000;

describe("stableHash", () => {
	it.each([
		["", 3338908027751811],
		["a", 7929297801672961],
		["Fråga", 6053084108956115],
	])("hashes %j to its test vector", (text, hash) => {
		expect(stableHash(text)).toBe(hash);
	});

	it("returns a safe integer for a long string", () => {
		expect(Number.isSafeInteger(stableHash("x".repeat(LONG_TEXT_LENGTH)))).toBe(true);
	});
});

describe("groupSignature", () => {
	it("is the prefix and the key's hash as 14 hex digits", () => {
		expect(signatureHash(FAQ_KEY)).toBe("0a3d70b7cc9b52");
		expect(groupSignature(FAQ_KEY)).toBe("dg1-0a3d70b7cc9b52");
	});

	it.each(["", "a", "div|region||panel|main||", FAQ_KEY])(
		"has 14 lower-case hex digits for %j",
		(key) => {
			expect(groupSignature(key)).toMatch(new RegExp(`^${GROUP_SIGNATURE_PREFIX}[0-9a-f]{14}$`));
		},
	);

	it("takes the kind's prefix, a disclosure's by default, over the same hash", () => {
		expect(GROUP_SIGNATURE_PREFIXES.disclosure).toBe(GROUP_SIGNATURE_PREFIX);
		expect(groupSignature(FAQ_KEY, "disclosure")).toBe(groupSignature(FAQ_KEY));
		expect(groupSignature(FAQ_KEY, "tab")).toBe("tg1-0a3d70b7cc9b52");
		expect(groupSignature(FAQ_KEY, "dialog")).toBe("dlg1-0a3d70b7cc9b52");
	});

	it("has a distinct prefix for each kind", () => {
		const prefixes = CONTROL_KINDS.map((kind) => GROUP_SIGNATURE_PREFIXES[kind]);

		expect(new Set(prefixes).size).toBe(CONTROL_KINDS.length);
	});
});
