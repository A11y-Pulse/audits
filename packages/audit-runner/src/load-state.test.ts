import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import type { NodeResult } from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	holdLoadState,
	LOAD_STATE_KEY_PREFIX,
	loadStateKey,
	matchOpenState,
	releaseLoadState,
} from "./load-state.js";
import type { OpenStateMatch, StateFindings } from "./to-axe/state-explorer.js";

/** An element as the page scripts use one: whether it is in the document, and what it holds. */
type FakeElement = { isConnected: boolean; contains: (other: unknown) => boolean };

/** The page: what each selector resolves to now. */
let page: Map<string, FakeElement>;

function element(): FakeElement {
	return { isConnected: true, contains: (other) => other === undefined };
}

/** An element that holds `inside`, and itself. */
function surface(...inside: FakeElement[]): FakeElement {
	const self: FakeElement = {
		isConnected: true,
		contains: (other) => other === self || inside.includes(other as FakeElement),
	};

	return self;
}

/** Take the element out of the document, and every selector that resolved to it. */
function remove(gone: FakeElement): void {
	gone.isConnected = false;

	for (const [selector, each] of page) {
		if (each === gone) {
			page.delete(selector);
		}
	}
}

/** A browser adaptor that runs each page script here, against the stubbed page. */
const browser = {
	evaluate: async (script: (...args: unknown[]) => unknown, ...args: unknown[]) => script(...args),
} as unknown as BrowserAdaptor;

/** axe-core's findings for the `label` rule, one node per selector. */
function findings(...selectors: (string | string[])[]): ReadonlyMap<string, StateFindings> {
	const nodes = selectors.map((selector) => ({
		target: typeof selector === "string" ? [selector] : selector,
		html: "<input>",
		any: [],
		all: [],
		none: [],
	})) as unknown as NodeResult[];
	const label = { id: "label", nodes } as unknown as StateFindings["violations"][number];

	return new Map([["axe-core", { violations: [label], incomplete: [] }]]);
}

type Open = { surface?: string | null; narrow?: boolean; loadState?: boolean };

/** What the page says of each node while a control is open. */
async function match(
	key: string,
	found: ReadonlyMap<string, StateFindings>,
	{ surface = null, narrow = false, loadState = true }: Open = {},
): Promise<OpenStateMatch[]> {
	return [...(await matchOpenState(browser, key, found, { loadState, surface, narrow })).values()];
}

beforeEach(() => {
	page = new Map();
	vi.stubGlobal("window", {});
	vi.stubGlobal("document", {
		querySelector: (selector: string) => {
			if (selector.startsWith(">")) {
				throw new SyntaxError(`'${selector}' is not a valid selector.`);
			}

			return page.get(selector) ?? null;
		},
		querySelectorAll: () => [],
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("matchOpenState", () => {
	it("says an element the rule reported at load is seen, whatever its selector and wherever it is", async () => {
		const input = element();
		page.set("input", input);
		const key = loadStateKey();
		await holdLoadState(browser, key, findings("input"));
		page.set("main > input", input);
		page.set("#help", surface());
		page.set("#ship", surface(input));

		expect(await match(key, findings("main > input"), { surface: "#help", narrow: true })).toEqual([
			"seen",
		]);
		expect(await match(key, findings("main > input"), { surface: "#ship" })).toEqual(["seen"]);
		expect(await match(key, findings("main > input"))).toEqual(["seen"]);
	});

	it("says an element a control explored earlier revealed is seen when the next reveals it", async () => {
		const key = loadStateKey();
		await holdLoadState(browser, key, findings());
		const notice = element();
		page.set("#notice input", notice);
		page.set("#notice", surface(notice));

		expect(await match(key, findings("#notice input"), { surface: "#notice" })).toEqual(["new"]);
		expect(await match(key, findings("#notice input"), { surface: "#notice" })).toEqual(["seen"]);
	});

	it("says an element outside the dialog is outside, and does not hold it", async () => {
		const key = loadStateKey();
		await holdLoadState(browser, key, findings());
		const behind = element();
		const question = element();
		page.set("main", behind);
		page.set("#question", question);
		page.set("#help", surface(question));

		expect(
			await match(key, findings("main", "#question"), { surface: "#help", narrow: true }),
		).toEqual(["outside", "new"]);
		expect(await match(key, findings("main"))).toEqual(["new"]);
	});

	it("leaves out nothing outside what a tab or a disclosure opened", async () => {
		const key = loadStateKey();
		await holdLoadState(browser, key, findings());
		page.set("#notice", element());
		page.set("#panel", surface());

		expect(await match(key, findings("#notice"), { surface: "#panel" })).toEqual(["new"]);
	});

	it("says an element inside what the control opened is new, though one at its selector has left the document", async () => {
		// Tabs that keep only the active panel, each with an input of the same markup.
		const overview = element();
		page.set("input", overview);
		const key = loadStateKey();
		await holdLoadState(browser, key, findings("input"));
		remove(overview);
		const specs = element();
		page.set("input", specs);
		page.set("#panel-specs", surface(specs));

		expect(await match(key, findings("input"), { surface: "#panel-specs" })).toEqual(["new"]);

		remove(specs);
		const reviews = element();
		page.set("input", reviews);
		page.set("#panel-reviews", surface(reviews));

		expect(await match(key, findings("input"), { surface: "#panel-reviews" })).toEqual(["new"]);
	});

	it("says an element outside what the control opened is seen when one at its selector has left the document", async () => {
		// Tabs rendered again, and so with other aria-selected and tabindex, when one is selected.
		const tab = element();
		page.set("#tab-0", tab);
		const key = loadStateKey();
		await holdLoadState(browser, key, findings("#tab-0"));
		remove(tab);
		page.set("#tab-0", element());
		page.set("#panel-1", surface());

		expect(await match(key, findings("#tab-0"), { surface: "#panel-1" })).toEqual(["seen"]);
		expect(await match(key, findings("#tab-0"), { surface: "#panel-1", narrow: true })).toEqual([
			"outside",
		]);
	});

	it("says an element is seen when the control opened nothing it can name and one at its selector has left the document", async () => {
		const coupon = element();
		page.set("#coupon", coupon);
		const key = loadStateKey();
		await holdLoadState(browser, key, findings("#coupon"));
		remove(coupon);
		page.set("#coupon", element());

		expect(await match(key, findings("#coupon"))).toEqual(["seen"]);
		// A surface selector that no longer resolves names nothing, and narrows nothing.
		expect(await match(key, findings("#coupon"), { surface: "#gone", narrow: true })).toEqual([
			"seen",
		]);
	});

	it("says an element is new when one at its selector was reported and is still in the document", async () => {
		const first = element();
		page.set("input", first);
		const key = loadStateKey();
		await holdLoadState(browser, key, findings("input"));
		// Content added above it takes the selector.
		page.set("input", element());

		expect(await match(key, findings("input"))).toEqual(["new"]);
	});

	it("takes one its selector no longer resolved to when it was held for one that has left", async () => {
		const key = loadStateKey();
		await holdLoadState(browser, key, findings("#late"));
		const late = element();
		page.set("#late", late);
		page.set("#panel", surface(late));

		expect(await match(key, findings("#late"))).toEqual(["seen"]);
		expect(await match(key, findings("#late"), { surface: "#panel" })).toEqual(["new"]);
	});

	it("says a new element is new and holds it, and one of another rule is told apart", async () => {
		const key = loadStateKey();
		const input = element();
		page.set("input", input);
		await holdLoadState(browser, key, findings());

		expect(await match(key, findings("input"))).toEqual(["new"]);
		expect(await match(key, findings("input"))).toEqual(["seen"]);

		const other = new Map([
			["filename-alt-text", [...findings("input").values()][0]!],
		]) as ReadonlyMap<string, StateFindings>;

		expect(await match(key, other)).toEqual(["new"]);
	});

	it("cannot say what a target that does not resolve, or is not one selector, is about", async () => {
		const key = loadStateKey();
		await holdLoadState(browser, key, findings());
		page.set("#help", surface());

		expect(
			await match(key, findings("#missing", ">bad", ["iframe", "#a"]), {
				surface: "#help",
				narrow: true,
			}),
		).toEqual(["unknown", "unknown", "unknown"]);
	});

	it("says only what is outside a dialog without the load state, and asks nothing else", async () => {
		const evaluate = vi.spyOn(browser, "evaluate");
		const question = element();
		page.set("main", element());
		page.set("#question", question);
		page.set("#help", surface(question));
		const key = loadStateKey();

		expect(
			await match(key, findings("main", "#question"), {
				surface: "#help",
				narrow: true,
				loadState: false,
			}),
		).toEqual(["outside", "unknown"]);
		expect(await match(key, findings("main"), { surface: "#help", loadState: false })).toEqual([]);
		expect(evaluate).toHaveBeenCalledOnce();
		evaluate.mockRestore();
	});
});

describe("the load state's key", () => {
	it("is new for each run, held where nothing that lists the window's properties finds it, and released alone", async () => {
		const input = element();
		page.set("input", input);
		const [first, second] = [loadStateKey(), loadStateKey()];

		await holdLoadState(browser, first, findings("input"));
		await holdLoadState(browser, second, findings());

		expect(first.startsWith(LOAD_STATE_KEY_PREFIX)).toBe(true);
		expect(second).not.toBe(first);
		expect(Object.keys(window)).toEqual([]);

		await releaseLoadState(browser, second);

		expect(Object.getOwnPropertyNames(window)).toEqual([first]);
		expect(await match(first, findings("input"))).toEqual(["seen"]);
		expect(await match(second, findings("input"))).toEqual(["unknown"]);
	});
});
