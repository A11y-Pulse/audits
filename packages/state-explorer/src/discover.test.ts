import type { BrowserAdaptor, PageFunction } from "@a11y-pulse/browser-adaptor";
import { DEFAULT_RISKY_NAME_PATTERN, truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
import { asEvaluate } from "@a11y-pulse/integration-harness/fake-evaluate";
import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_MAX_OPENERS_PER_CONTAINER,
	DEFAULT_MAX_TABS_PER_TABLIST,
	DEFAULT_RISKY_DIALOG_NAME_PATTERN,
	DISCOVERY_SKIP_LIMIT,
	dialogOpeners,
	dialogsLast,
	discoverControls,
	discoverDisclosures,
	PLACE_HEADING_MAX,
	selectControls,
	selectDisclosures,
} from "./discover.js";
import { dialogOpenersScript, discoverScript, riskyDialogNames } from "./page-scripts.js";
import { groupSignature, signatureHash, stableHash } from "./signature.js";
import type {
	ControlKind,
	DisclosureCandidate,
	DiscoveredPage,
	DiscoverOptions,
	ExploreControl,
} from "./types.js";

const LONG_HTML = `<button data-x="${"a".repeat(400)}">`;
const EXTRA_SKIPS = 5;
const CANDIDATE_COUNT = 10;
const PLACE = { landmark: null, heading: null };

function fakeAdaptor(page: Partial<DiscoveredPage> = {}) {
	const evaluate = vi.fn(async (_fn: PageFunction, ..._args: unknown[]) => ({
		groups: [],
		found: 0,
		eligible: 0,
		skippedCounts: {},
		skipped: [],
		...page,
	}));
	const adaptor = { evaluate: asEvaluate(evaluate) } as unknown as BrowserAdaptor;

	return { adaptor, evaluate };
}

describe("discoverDisclosures", () => {
	it("adds signatures, truncates only the skips' html and passes the options to the page", async () => {
		const skipped = Array.from({ length: DISCOVERY_SKIP_LIMIT }, (_, i) => ({
			kind: "disclosure" as const,
			selector: `#s${i}`,
			html: LONG_HTML,
			reason: "risky-name" as const,
		}));
		const { adaptor, evaluate } = fakeAdaptor({
			groups: [
				{
					kind: "disclosure",
					key: "button||||ul||",
					size: 2,
					selector: "#a",
					html: LONG_HTML,
					name: "A",
					place: PLACE,
				},
			],
			found: DISCOVERY_SKIP_LIMIT + EXTRA_SKIPS + 2,
			eligible: 2,
			skippedCounts: { "risky-name": DISCOVERY_SKIP_LIMIT + EXTRA_SKIPS },
			skipped,
		});
		const discovery = await discoverDisclosures(adaptor, { exclude: "#mine" });

		expect(discovery.candidates).toEqual([
			{
				kind: "disclosure",
				selector: "#a",
				html: LONG_HTML,
				name: "A",
				groupKey: "button||||ul||",
				groupSignature: groupSignature("button||||ul||"),
				groupSize: 2,
				place: PLACE,
			},
		]);
		expect(discovery.skipped).toHaveLength(DISCOVERY_SKIP_LIMIT);
		expect(discovery.skipped[0]?.html).toBe(truncateHtml(LONG_HTML));
		expect(discovery.skippedCounts["risky-name"]).toBe(DISCOVERY_SKIP_LIMIT + EXTRA_SKIPS);
		expect(evaluate.mock.calls[0]?.slice(1)).toEqual([
			DISCOVERY_SKIP_LIMIT,
			DEFAULT_RISKY_NAME_PATTERN,
			"#mine",
			{},
			PLACE_HEADING_MAX,
			["disclosure"],
			DEFAULT_MAX_TABS_PER_TABLIST,
			DEFAULT_MAX_OPENERS_PER_CONTAINER,
		]);
	});

	it.each([[""], [null], ["("]])(
		"refuses the risky-name pattern %j before reading the page",
		async (pattern) => {
			const { adaptor, evaluate } = fakeAdaptor();

			await expect(
				discoverDisclosures(adaptor, { riskyNamePattern: pattern as string }),
			).rejects.toThrow(RangeError);
			expect(evaluate).not.toHaveBeenCalled();
		},
	);

	it("passes previous representatives keyed by hash, dropping other prefixes", async () => {
		const { adaptor, evaluate } = fakeAdaptor();
		await discoverDisclosures(adaptor, {
			previousRepresentatives: {
				[groupSignature("k")]: "Question 3",
				"dg0-00000000000001": "Old",
			},
		});

		expect(evaluate.mock.calls[0]?.[4]).toEqual({ [signatureHash("k")]: "Question 3" });
	});
});

describe("discoverControls", () => {
	const TAB_KEY = "@tab|button||div||div||1";

	it("finds every kind by default, giving each candidate its kind's signature", async () => {
		const { adaptor, evaluate } = fakeAdaptor({
			groups: [
				{
					kind: "tab",
					key: TAB_KEY,
					size: 3,
					selector: "#t",
					html: "<button>",
					name: "T",
					place: PLACE,
				},
			],
			skipped: [{ kind: "tab", selector: "#s", html: "<button>", reason: "tablist-cap" }],
		});
		const discovery = await discoverControls(adaptor);

		expect(discovery.candidates).toEqual([
			{
				kind: "tab",
				selector: "#t",
				html: "<button>",
				name: "T",
				groupKey: TAB_KEY,
				groupSignature: groupSignature(TAB_KEY, "tab"),
				groupSize: 3,
				place: PLACE,
			},
		]);
		expect(discovery.skipped).toEqual([
			{ kind: "tab", selector: "#s", html: "<button>", reason: "tablist-cap" },
		]);
		expect(evaluate.mock.calls[0]?.slice(6)).toEqual([
			["disclosure", "tab", "dialog"],
			DEFAULT_MAX_TABS_PER_TABLIST,
			DEFAULT_MAX_OPENERS_PER_CONTAINER,
		]);
	});

	it("passes the kinds and the cap it is given, once each", async () => {
		const { adaptor, evaluate } = fakeAdaptor();
		await discoverControls(adaptor, { kinds: ["tab", "tab", "dialog"], maxTabsPerTablist: 2 });

		expect(evaluate.mock.calls[0]?.slice(6)).toEqual([
			["tab", "dialog"],
			2,
			DEFAULT_MAX_OPENERS_PER_CONTAINER,
		]);
	});

	it("finds disclosures only from discoverDisclosures, whatever kinds it is given", async () => {
		const { adaptor, evaluate } = fakeAdaptor();
		await discoverDisclosures(adaptor, { kinds: ["tab"] });

		expect(evaluate.mock.calls[0]?.[6]).toEqual(["disclosure"]);
	});

	it.each<[string, unknown]>([
		["no kinds", []],
		["an unknown kind", ["disclosure", "menu"]],
		["kinds that are not a list", "tab"],
	])("refuses %s before reading the page", async (_name, kinds) => {
		const { adaptor, evaluate } = fakeAdaptor();

		await expect(
			discoverControls(adaptor, { kinds: kinds as DiscoverOptions["kinds"] }),
		).rejects.toThrow(RangeError);
		expect(evaluate).not.toHaveBeenCalled();
	});

	it.each([[0], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
		"refuses maxTabsPerTablist %j before reading the page",
		async (maxTabsPerTablist) => {
			const { adaptor, evaluate } = fakeAdaptor();

			await expect(discoverControls(adaptor, { maxTabsPerTablist })).rejects.toThrow(RangeError);
			expect(evaluate).not.toHaveBeenCalled();
		},
	);

	it.each([[0], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY], ["3"]])(
		"refuses maxOpenersPerContainer %j before reading the page",
		async (maxOpenersPerContainer) => {
			const { adaptor, evaluate } = fakeAdaptor();

			await expect(
				discoverControls(adaptor, { maxOpenersPerContainer: maxOpenersPerContainer as number }),
			).rejects.toThrow(RangeError);
			expect(evaluate).not.toHaveBeenCalled();
		},
	);

	it("passes the opener cap it is given, 3 by default", async () => {
		const { adaptor, evaluate } = fakeAdaptor();
		await discoverControls(adaptor, { maxOpenersPerContainer: 1 });
		await discoverControls(adaptor);

		expect(DEFAULT_MAX_OPENERS_PER_CONTAINER).toBe(3);
		expect(evaluate.mock.calls.map((call) => call[8])).toEqual([1, 3]);
	});

	it("passes previous representatives of every kind keyed by hash", async () => {
		const { adaptor, evaluate } = fakeAdaptor();
		await discoverControls(adaptor, {
			previousRepresentatives: {
				[groupSignature("k")]: "Question 3",
				[groupSignature(TAB_KEY, "tab")]: "Specs",
				[groupSignature("d", "dialog")]: "Help",
				"tg0-00000000000001": "Old",
			},
		});

		expect(evaluate.mock.calls[0]?.[4]).toEqual({
			[signatureHash("k")]: "Question 3",
			[signatureHash(TAB_KEY)]: "Specs",
			[signatureHash("d")]: "Help",
		});
	});
});

function candidate(index: number): DisclosureCandidate {
	const groupKey = `key-${index}`;

	return {
		kind: "disclosure",
		selector: `#c${index}`,
		html: "<button>",
		name: `C${index}`,
		groupKey,
		groupSignature: groupSignature(groupKey),
		groupSize: 1,
		place: PLACE,
	};
}

const CANDIDATES = Array.from({ length: CANDIDATE_COUNT }, (_, i) => candidate(i));
const BY_HASH = [...CANDIDATES].sort(
	(a, b) => stableHash(a.groupSignature) - stableHash(b.groupSignature),
);

function signatures(candidates: readonly DisclosureCandidate[]): string[] {
	return candidates.map((each) => each.groupSignature);
}

function permutations<T>(items: readonly T[]): T[][] {
	if (items.length <= 1) {
		return [[...items]];
	}

	return items.flatMap((item, i) =>
		permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
	);
}

/** A candidate whose signature hash `accepts`, made up beyond the shared list. */
function extraCandidate(accepts: (hash: number) => boolean): DisclosureCandidate {
	for (let i = CANDIDATE_COUNT; ; i++) {
		const made = candidate(i);

		if (accepts(stableHash(made.groupSignature))) {
			return made;
		}
	}
}

describe("selectDisclosures", () => {
	const hashOf = (index: number) => stableHash(BY_HASH[index]!.groupSignature);

	it("selects the lowest hashes", () => {
		expect(selectDisclosures(CANDIDATES, { max: 3 })).toEqual(BY_HASH.slice(0, 3));
	});

	it("ignores input order", () => {
		const five = CANDIDATES.slice(0, 5);
		const expected = signatures(selectDisclosures(five, { max: 3 }));

		for (const order of permutations(five)) {
			expect(signatures(selectDisclosures(order, { max: 3 }))).toEqual(expected);
		}
	});

	it("is unchanged by a group that hashes higher", () => {
		const added = extraCandidate((hash) => hash > hashOf(2));

		expect(selectDisclosures([...CANDIDATES, added], { max: 3 })).toEqual(BY_HASH.slice(0, 3));
	});

	it("replaces only the highest when a group hashes lower", () => {
		const added = extraCandidate((hash) => hash < hashOf(0));

		expect(selectDisclosures([added, ...CANDIDATES], { max: 3 })).toEqual([
			added,
			...BY_HASH.slice(0, 2),
		]);
	});

	it("is unchanged when an unselected group goes", () => {
		const fewer = CANDIDATES.filter((each) => each !== BY_HASH[5]);

		expect(selectDisclosures(fewer, { max: 3 })).toEqual(BY_HASH.slice(0, 3));
	});

	it("gives nothing for max 0 and everything for a max above the count", () => {
		expect(selectDisclosures(CANDIDATES, { max: 0 })).toEqual([]);
		expect(selectDisclosures(CANDIDATES, { max: CANDIDATE_COUNT + 1 })).toEqual(BY_HASH);
	});

	it.each([[-1], [1.5], [Number.NaN]])("refuses max %j", (max) => {
		expect(() => selectDisclosures(CANDIDATES, { max })).toThrow(RangeError);
	});

	it("does not mutate its input", () => {
		const input = [...CANDIDATES];
		selectDisclosures(input, { max: 3, skip: [BY_HASH[0]!.groupSignature] });

		expect(input).toEqual(CANDIDATES);
	});

	it("drops skipped groups", () => {
		expect(selectDisclosures(CANDIDATES, { max: 3, skip: [BY_HASH[1]!.groupSignature] })).toEqual([
			BY_HASH[0],
			BY_HASH[2],
			BY_HASH[3],
		]);
	});

	it("selects every kept group, in hash order with the rest", () => {
		const keep = [BY_HASH[9]!.groupSignature, BY_HASH[8]!.groupSignature];

		expect(selectDisclosures(CANDIDATES, { max: 3, keep })).toEqual([
			BY_HASH[0],
			BY_HASH[8],
			BY_HASH[9],
		]);
	});

	it("throws when keep is larger than max", () => {
		const [a, b, c] = signatures(BY_HASH);

		expect(() => selectDisclosures(CANDIDATES, { max: 2, keep: [c!, a!, b!] })).toThrow(/3.*2/);
		expect(() => selectDisclosures(CANDIDATES, { max: 0, keep: [a!] })).toThrow(RangeError);
		expect(() => selectDisclosures([], { max: 2, keep: [c!, a!, b!] })).toThrow(RangeError);
	});

	it("counts a signature listed twice once", () => {
		const a = BY_HASH[4]!.groupSignature;

		expect(selectDisclosures(CANDIDATES, { max: 1, keep: [a, a] })).toEqual([BY_HASH[4]]);
	});

	it("lets skip win over keep", () => {
		const a = BY_HASH[4]!.groupSignature;

		expect(selectDisclosures(CANDIDATES, { max: 1, keep: [a], skip: [a] })).toEqual([BY_HASH[0]]);
	});

	it("ignores signatures no candidate has", () => {
		const unknown = groupSignature("nowhere");

		expect(selectDisclosures(CANDIDATES, { max: 3, keep: [unknown], skip: [unknown] })).toEqual(
			BY_HASH.slice(0, 3),
		);
	});

	it("gives the same result for a skip or keep list in any order", () => {
		const [a, b, c, d] = signatures(BY_HASH.slice(5));

		for (const keep of permutations([a!, b!])) {
			for (const skip of permutations([c!, d!])) {
				expect(selectDisclosures(CANDIDATES, { max: 3, keep, skip })).toEqual([
					BY_HASH[0],
					BY_HASH[5],
					BY_HASH[6],
				]);
			}
		}
	});
});

describe("selectControls", () => {
	it("is selectDisclosures", () => {
		expect(selectControls).toBe(selectDisclosures);
	});
});

describe("risky names for dialog openers", () => {
	it("are the default risky names and names for adding to a cart", () => {
		const pattern = new RegExp(DEFAULT_RISKY_DIALOG_NAME_PATTERN, "i");

		expect(DEFAULT_RISKY_DIALOG_NAME_PATTERN).toBe(
			`(?:${DEFAULT_RISKY_NAME_PATTERN})|${riskyDialogNames()}`,
		);
		expect(
			["Add to cart", "Quick add", "Delete account", "Sign out"].filter(
				(name) => !pattern.test(name),
			),
		).toEqual([]);
		expect(pattern.test("Size guide")).toBe(false);
	});

	const pattern = new RegExp(DEFAULT_RISKY_DIALOG_NAME_PATTERN, "i");

	it.each([
		"Add to cart",
		"Add to shopping cart",
		"Add to shopping bag",
		"Add to your shopping cart",
		"Add item to cart",
		"Add 2 to cart",
		"Add 2 items to your shopping bag",
		"Added to bag",
		"Quick add",
		"Quick-add",
		"Quickadd",
		"Add to registry",
		"Add to my list",
		"Add to wish list",
		"Save for later",
		"Book now",
		"Reserve",
		"Reserve now",
	])("take %j", (name) => {
		expect(pattern.test(name)).toBe(true);
	});

	it.each([
		"Add",
		"Add item",
		"Add to calendar",
		"Add a comment",
		"Add a note",
		"Address",
		"Additional details",
		"Cart",
		"Size guide",
		"Save",
		"Booking details",
		"Reserved seating policy",
		"Quickly add notes",
	])("leave %j", (name) => {
		expect(pattern.test(name)).toBe(false);
	});

	it("are left to the page by default, and replaced by the caller's own pattern", async () => {
		const { adaptor, evaluate } = fakeAdaptor();
		await discoverControls(adaptor);
		await discoverControls(adaptor, { riskyNamePattern: "\\bdelete\\b" });

		expect(evaluate.mock.calls[0]?.[0]).toBe(discoverScript);
		expect(evaluate.mock.calls[0]).toHaveLength(9);
		expect(evaluate.mock.calls[1]?.slice(1)).toEqual([
			DISCOVERY_SKIP_LIMIT,
			"\\bdelete\\b",
			[],
			{},
			PLACE_HEADING_MAX,
			["disclosure", "tab", "dialog"],
			DEFAULT_MAX_TABS_PER_TABLIST,
			DEFAULT_MAX_OPENERS_PER_CONTAINER,
			"\\bdelete\\b",
		]);
	});
});

describe("dialogOpeners", () => {
	it("gives what the page script finds", async () => {
		const evaluate = vi.fn(async (_fn: PageFunction, ..._args: unknown[]) => ["#help", "#terms"]);
		const adaptor = { evaluate: asEvaluate(evaluate) } as unknown as BrowserAdaptor;

		await expect(dialogOpeners(adaptor)).resolves.toEqual(["#help", "#terms"]);
		expect(evaluate.mock.calls).toEqual([[dialogOpenersScript]]);
	});
});

describe("dialogsLast", () => {
	it("moves the dialogs to the end, keeping the order of each kind", () => {
		const kinds: ControlKind[] = ["dialog", "disclosure", "tab", "dialog", "disclosure"];
		const candidates = kinds.map((kind, index) => ({ ...candidate(index), kind }));
		const before = [...candidates];

		expect(dialogsLast(candidates).map(({ selector, kind }) => [selector, kind])).toEqual([
			["#c1", "disclosure"],
			["#c2", "tab"],
			["#c4", "disclosure"],
			["#c0", "dialog"],
			["#c3", "dialog"],
		]);
		expect(candidates).toEqual(before);
	});

	it("takes controls, leaving one with no kind where it is", () => {
		const controls: ExploreControl[] = [
			{ selector: "#help", kind: "dialog" },
			{ selector: "#faq" },
			{ selector: "#specs", kind: "tab" },
		];

		expect(dialogsLast(controls).map(({ selector }) => selector)).toEqual([
			"#faq",
			"#specs",
			"#help",
		]);
	});
});
