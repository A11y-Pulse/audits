// @vitest-environment happy-dom
import * as dom from "@a11y-pulse/browser-adaptor/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as signature from "./page-scripts.js";
import {
	activateScript,
	discoverScript,
	groupKey,
	guardPopupsScript,
	locateScript,
	placeOf,
	releaseScript,
	restoreFocusAndScrollScript,
	snapshotScript,
	stateScript,
	verifyScript,
} from "./page-scripts.js";
import type { DiscoveredPage, IneligibleReason } from "./types.js";

vi.mock("@a11y-pulse/browser-adaptor/dom", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@a11y-pulse/browser-adaptor/dom")>();

	return { ...actual, getSelector: vi.fn(actual.getSelector) };
});

// Use local names so the test runner preserves helper references in the serialized script.
const { DEFAULT_RISKY_NAME_PATTERN, getSelector, withHelpers } = dom;
const { signatureHash, stableHash } = signature;
const realGetSelector = (await vi.importActual<typeof dom>("@a11y-pulse/browser-adaptor/dom"))
	.getSelector;

const STASH_KEY = "__testStateExplorer";
const TOLERANCE_PX = 1;
const SCROLLED_PX = 5;
const RENDERED_SIZE_PX = 10;
const FAQ_ROW =
	'<ul><li class="faq-item"><button class="faq-q" type="button" aria-expanded="false" aria-controls="faq-3">Q</button></li></ul>';
const TOGGLE_PAGE =
	'<button aria-expanded="false" aria-controls="ship">x</button><div id="ship" hidden></div>';

function byId(id: string): HTMLElement {
	return document.getElementById(id) as HTMLElement;
}

function locate(html: string, selector = "button, a") {
	document.body.innerHTML = html;

	return locateScript(selector, STASH_KEY);
}

function ineligible(html: string, selector?: string) {
	const located = locate(html, selector);

	return located.found === "one" ? located.ineligible : located.found;
}

beforeEach(() => {
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
		const size = this.closest("[hidden]") ? 0 : RENDERED_SIZE_PX;

		return { x: 0, y: 0, left: 0, top: 0, right: size, bottom: size, width: size, height: size };
	} as () => DOMRect);
});

afterEach(() => {
	releaseScript(STASH_KEY);
	vi.restoreAllMocks();
	vi.mocked(getSelector).mockImplementation(realGetSelector);
	document.body.innerHTML = "";
	window.scrollTo(0, 0);
});

describe("locateScript", () => {
	it("finds one eligible trigger and names it", () => {
		const located = locate(
			'<button aria-expanded="false" aria-controls="ship">Shipping</button><div id="ship" hidden>x</div>',
		);

		expect(located).toEqual({
			found: "one",
			trigger: {
				selector: "button, a",
				html: '<button aria-expanded="false" aria-controls="ship"></button>',
				name: "Shipping",
				groupKey: "button||||body||ship",
				role: "button",
			},
			ineligible: null,
		});
	});

	it("gives the trigger's group key and role", () => {
		const located = locate(FAQ_ROW, ".faq-q");

		expect(located).toMatchObject({
			trigger: { groupKey: groupKey(document.querySelector(".faq-q")!), role: "button" },
		});
		expect(
			locate('<div role="tab" tabindex="0" aria-expanded="false">x</div>', "div"),
		).toMatchObject({ trigger: { role: "tab" } });
	});

	it("counts more than one match", () => {
		const html = '<button aria-expanded="false">a</button><button aria-expanded="false">b</button>';

		expect(locate(html)).toEqual({ found: "many", count: 2 });
	});

	it("finds no match", () => {
		expect(locate("<p>nothing</p>")).toEqual({ found: "none" });
	});

	it.each<{ html: string; selector?: string; reason: IneligibleReason | null }>([
		{ html: '<button aria-expanded="true">x</button>', reason: "not-collapsed" },
		{ html: "<button>x</button>", reason: "not-collapsed" },
		{ html: '<form><button aria-expanded="false">x</button></form>', reason: "submits-form" },
		{ html: '<form><button type="button" aria-expanded="false">x</button></form>', reason: null },
		{ html: '<a href="/other" aria-expanded="false">x</a>', reason: "navigating-link" },
		{ html: '<a href="#faq" aria-expanded="false">x</a>', reason: null },
		{ html: '<button disabled aria-expanded="false">x</button>', reason: "disabled" },
		{ html: '<button aria-disabled="true" aria-expanded="false">x</button>', reason: "disabled" },
		{ html: '<div inert><button aria-expanded="false">x</button></div>', reason: "disabled" },
		{
			html: '<svg><g tabindex="0" aria-expanded="false"></g></svg>',
			selector: "g",
			reason: "disabled",
		},
		{ html: '<button hidden aria-expanded="false">x</button>', reason: "hidden" },
		{
			html: '<button style="visibility: hidden" aria-expanded="false">x</button>',
			reason: "hidden",
		},
	])("gives $reason for $html", ({ html, selector, reason }) => {
		expect(ineligible(html, selector)).toBe(reason);
	});
});

describe("stateScript", () => {
	it("gives the first aria-controls id that resolves", () => {
		locate(
			'<button aria-expanded="false" aria-controls="missing ship">x</button><div id="ship"></div>',
		);

		expect(stateScript(STASH_KEY).surfaceId).toBe("ship");
	});

	it("gives null when no aria-controls id resolves", () => {
		locate('<button aria-expanded="false" aria-controls="missing">x</button>');

		expect(stateScript(STASH_KEY).surfaceId).toBeNull();
	});
});

describe("snapshotScript", () => {
	it("reports a hidden panel as not rendered", () => {
		locate(TOGGLE_PAGE);

		expect(snapshotScript(STASH_KEY)).toEqual({
			active: "false",
			surfaceRendered: false,
			scrollX: 0,
			scrollY: 0,
			popups: 0,
		});
	});

	it("gives null when aria-controls is absent or names nothing", () => {
		locate('<button aria-expanded="false">x</button>');
		expect(snapshotScript(STASH_KEY).surfaceRendered).toBeNull();

		locate('<button aria-expanded="false" aria-controls="gone">x</button>');
		expect(snapshotScript(STASH_KEY).surfaceRendered).toBeNull();
	});

	it("uses the first controlled element whose ID resolves", () => {
		locate(
			'<button aria-expanded="false" aria-controls="missing first second">x</button><section id="first" hidden></section><section id="second"></section>',
		);

		expect(snapshotScript(STASH_KEY).surfaceRendered).toBe(false);
	});
});

describe("popup guard", () => {
	it("stubs window.open and puts it back", () => {
		const original = window.open;
		const descriptor = Object.getOwnPropertyDescriptor(window, "open");
		guardPopupsScript(STASH_KEY);

		expect(window.open("/x")).toBeNull();
		expect(stateScript(STASH_KEY).popups).toBe(1);

		window.open("/y");

		expect(releaseScript(STASH_KEY)).toBe(2);
		expect(window.open).toBe(original);
		expect(Object.getOwnPropertyDescriptor(window, "open")).toEqual(descriptor);
		expect(Object.hasOwn(window, STASH_KEY)).toBe(false);
	});

	it("puts back the page's own window.open exactly as it was defined", () => {
		const descriptor = Object.getOwnPropertyDescriptor(window, "open")!;
		const pageOpen = vi.fn();
		Object.defineProperty(window, "open", {
			value: pageOpen,
			writable: true,
			configurable: true,
			enumerable: false,
		});

		try {
			guardPopupsScript(STASH_KEY);
			window.open("/x");
			releaseScript(STASH_KEY);

			expect(pageOpen).not.toHaveBeenCalled();
			expect(Object.getOwnPropertyDescriptor(window, "open")).toEqual({
				value: pageOpen,
				writable: true,
				configurable: true,
				enumerable: false,
			});
		} finally {
			Object.defineProperty(window, "open", descriptor);
		}
	});

	it("removes the stub when the page had no window.open of its own", () => {
		const descriptor = Object.getOwnPropertyDescriptor(window, "open")!;
		Reflect.deleteProperty(window, "open");
		const inherited = window.open;

		try {
			guardPopupsScript(STASH_KEY);
			releaseScript(STASH_KEY);

			expect(Object.hasOwn(window, "open")).toBe(false);
			expect(window.open).toBe(inherited);
		} finally {
			Object.defineProperty(window, "open", descriptor);
		}
	});

	/** Click `id` and say whether the guard cancelled what the click would have done. */
	function cancelled(id: string): boolean {
		let prevented = false;
		const watch = (event: Event) => {
			prevented = event.defaultPrevented;
			event.preventDefault();
		};
		window.addEventListener("click", watch);

		try {
			byId(id).click();
		} finally {
			window.removeEventListener("click", watch);
		}

		return prevented;
	}

	it.each([
		["a link to a new window", '<a id="go" href="/x" target="_blank">x</a>', true],
		["a link to a named window", '<a id="go" href="/x" target="offers">x</a>', true],
		["a link to the same window", '<a id="go" href="/x" target="_self">x</a>', false],
		["a link with no target", '<a id="go" href="/x">x</a>', false],
		[
			"a link inherits a new-window base target",
			'<base target="_blank"><a id="go" href="/x">x</a>',
			true,
		],
		[
			"a submit button of a new-window form",
			'<form target="_blank"><button id="go">x</button></form>',
			true,
		],
		[
			"a button whose formtarget is a new window",
			'<form><button id="go" formtarget="_blank">x</button></form>',
			true,
		],
		[
			"a button whose formtarget overrides a new-window form",
			'<form target="_blank"><button id="go" formtarget="_self">x</button></form>',
			false,
		],
		[
			"a plain button in a new-window form",
			'<form target="_blank"><button id="go" type="button">x</button></form>',
			false,
		],
	])("decides whether a click on %s opens a window", (_name, html, opens) => {
		document.body.innerHTML = html;
		guardPopupsScript(STASH_KEY);

		expect(cancelled("go")).toBe(opens);
		expect(releaseScript(STASH_KEY)).toBe(opens ? 1 : 0);
	});

	it("cancels a submission aimed at a new window and counts it", () => {
		document.body.innerHTML = '<form id="f" target="_blank"></form><form id="g"></form>';
		guardPopupsScript(STASH_KEY);
		const submitted = (id: string) => {
			const event = new Event("submit", { bubbles: true, cancelable: true });
			byId(id).dispatchEvent(event);

			return event.defaultPrevented;
		};

		expect(submitted("f")).toBe(true);
		expect(submitted("g")).toBe(false);
		expect(releaseScript(STASH_KEY)).toBe(1);
	});

	it.each(["submit", "requestSubmit"] as const)(
		"stubs form.%s for a new-window form only, and puts it back",
		(method) => {
			const form = HTMLFormElement.prototype;
			const descriptor = Object.getOwnPropertyDescriptor(form, method)!;
			const native = vi.fn();
			Object.defineProperty(form, method, { ...descriptor, value: native });
			document.body.innerHTML = '<form id="f" target="_blank"></form><form id="g"></form>';

			try {
				guardPopupsScript(STASH_KEY);
				(byId("f") as HTMLFormElement)[method]();
				(byId("g") as HTMLFormElement)[method]();

				expect(native).toHaveBeenCalledTimes(1);
				expect((native.mock.contexts[0] as HTMLFormElement).id).toBe("g");
				expect(releaseScript(STASH_KEY)).toBe(1);
				expect(Object.getOwnPropertyDescriptor(form, method)).toEqual({
					...descriptor,
					value: native,
				});
			} finally {
				Object.defineProperty(form, method, descriptor);
			}
		},
	);

	it("stops cancelling once released", () => {
		document.body.innerHTML = '<a id="go" href="/x" target="_blank">x</a>';
		guardPopupsScript(STASH_KEY);
		releaseScript(STASH_KEY);

		expect(cancelled("go")).toBe(false);
	});

	it("refuses a second guard and keeps the first", () => {
		guardPopupsScript(STASH_KEY);
		const guard = window.open;

		expect(() => guardPopupsScript(STASH_KEY)).toThrow("already active on this page");
		expect(window.open).toBe(guard);
	});
});

describe("activateScript and stateScript", () => {
	it("clicks the stashed trigger and reads the open state", () => {
		locate(TOGGLE_PAGE);
		const trigger = document.querySelector("button") as HTMLButtonElement;
		trigger.addEventListener("click", () => {
			trigger.setAttribute("aria-expanded", "true");
			byId("ship").hidden = false;
		});

		activateScript(STASH_KEY, "trigger");

		expect(stateScript(STASH_KEY)).toEqual({
			active: "true",
			surfaceRendered: true,
			surfaceId: "ship",
			popups: 0,
		});
	});

	it("leaves a trigger no longer in the document alone", () => {
		locate(TOGGLE_PAGE);
		const trigger = document.querySelector("button") as HTMLButtonElement;
		const listener = vi.fn();
		trigger.addEventListener("click", listener);
		trigger.remove();

		activateScript(STASH_KEY, "trigger");

		expect(listener).not.toHaveBeenCalled();
	});
});

describe("a panel replaced while open", () => {
	const REPLACED_PAGE =
		'<input id="search"><button id="t" aria-expanded="false" aria-controls="ship">x</button><div id="ship" hidden></div>';

	function replacePanel(hidden: boolean): void {
		const panel = document.createElement("div");
		panel.id = "ship";
		panel.hidden = hidden;
		byId("ship").replaceWith(panel);
	}

	it("is read from the live document on every read", () => {
		document.body.innerHTML = REPLACED_PAGE;
		byId("search").focus();
		locateScript("#t", STASH_KEY);
		const before = snapshotScript(STASH_KEY);
		byId("t").setAttribute("aria-expanded", "true");
		replacePanel(false);

		expect(stateScript(STASH_KEY)).toEqual({
			active: "true",
			surfaceRendered: true,
			surfaceId: "ship",
			popups: 0,
		});
		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["expanded", "panel"]);

		byId("t").setAttribute("aria-expanded", "false");
		replacePanel(true);

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("reports a panel replaced with a visible element after closing", () => {
		document.body.innerHTML = REPLACED_PAGE;
		locateScript("#t", STASH_KEY);
		const before = snapshotScript(STASH_KEY);
		replacePanel(false);

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["panel"]);
	});

	it("reports no expanded state for a trigger no longer in the document", () => {
		document.body.innerHTML = REPLACED_PAGE;
		locateScript("#t", STASH_KEY);
		byId("t").remove();

		expect(stateScript(STASH_KEY)).toEqual({
			active: null,
			surfaceRendered: false,
			surfaceId: "ship",
			popups: 0,
		});
	});

	it("is snapshotted as it is when the snapshot is taken", () => {
		document.body.innerHTML = REPLACED_PAGE;
		locateScript("#t", STASH_KEY);
		replacePanel(false);

		expect(snapshotScript(STASH_KEY).surfaceRendered).toBe(true);
	});
});

describe("verifyScript", () => {
	const PAGE =
		'<input id="search"><button id="t" aria-expanded="false" aria-controls="ship">x</button><div id="ship" hidden></div>';

	function prepare() {
		document.body.innerHTML = PAGE;
		byId("search").focus();
		locateScript("#t", STASH_KEY);

		return snapshotScript(STASH_KEY);
	}

	it("finds nothing changed", () => {
		const before = prepare();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("notices focus that moved", () => {
		const before = prepare();
		byId("t").focus();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["focus"]);
	});

	it("notices a panel still open", () => {
		const before = prepare();
		byId("t").setAttribute("aria-expanded", "true");
		byId("ship").hidden = false;

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["expanded", "panel"]);
	});

	it("notices a panel left rendered after aria-expanded reset", () => {
		const before = prepare();
		byId("ship").hidden = false;

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["panel"]);
	});

	it("notices scroll beyond the tolerance", () => {
		const before = prepare();
		window.scrollTo(0, SCROLLED_PX);

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["scroll"]);
	});
});

describe("restoreFocusAndScrollScript", () => {
	it("puts focus and scroll back", async () => {
		document.body.innerHTML = '<input id="search"><button id="t" aria-expanded="false">x</button>';
		byId("search").focus();
		locateScript("#t", STASH_KEY);
		const before = snapshotScript(STASH_KEY);
		byId("t").focus();
		window.scrollTo(0, SCROLLED_PX);

		await restoreFocusAndScrollScript(STASH_KEY, before.scrollX, before.scrollY);

		expect(document.activeElement?.id).toBe("search");
		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("blurs when nothing was focused", async () => {
		document.body.innerHTML = '<button id="t" aria-expanded="false">x</button>';
		locateScript("#t", STASH_KEY);
		byId("t").focus();

		await restoreFocusAndScrollScript(STASH_KEY, 0, 0);

		expect(document.activeElement).toBe(document.body);
	});
});

describe("serialised", () => {
	it("runs each script from its own source, as the page receives it", async () => {
		const scripts = [
			locateScript,
			guardPopupsScript,
			snapshotScript,
			activateScript,
			stateScript,
			restoreFocusAndScrollScript,
			verifyScript,
			releaseScript,
		];
		const [locate, guard, snapshot, activate, state, restore, verify, release] = scripts.map(
			(script) => new Function(`return (${script.toString()});`)(),
		);
		document.body.innerHTML =
			'<button id="t" aria-expanded="false" aria-controls="ship">Shipping</button><div id="ship" hidden></div>';

		guard(STASH_KEY);
		expect(locate("#t", STASH_KEY).trigger.name).toBe("Shipping");
		const before = snapshot(STASH_KEY);
		activate(STASH_KEY, "trigger");
		expect(state(STASH_KEY).popups).toBe(0);
		await restore(STASH_KEY, 0, 0);
		expect(verify(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
		release(STASH_KEY);
	});
});

const SKIP_LIMIT = 10;
const HEADING_MAX = 80;
const LONG_HEADING_LENGTH = 200;
const FAQ_NAMES = ["Question 1", "Question 2", "Question 3", "Question 4"];

function faqRow(name: string, id: string): string {
	return `<li class="faq-item"><button class="faq-q" type="button" aria-expanded="false" aria-controls="${id}">${name}</button><div id="${id}" hidden>Answer</div></li>`;
}

function faqList(names: readonly string[]): string {
	return `<ul>${names.map((name, index) => faqRow(name, `faq-${index + 1}`)).join("")}</ul>`;
}

const NAME_TRIES = 50;

/** The first of "`prefix` 0", "`prefix` 1" and so on whose hash `accepts`. */
function nameWhoseHash(prefix: string, accepts: (hash: number) => boolean): string {
	const name = Array.from({ length: NAME_TRIES }, (_, i) => `${prefix} ${i}`).find((candidate) =>
		accepts(stableHash(candidate)),
	);

	if (!name) {
		throw new Error(`No name starting "${prefix}" has a suitable hash`);
	}

	return name;
}

/** The name in `names` that hashes lowest, first in order on a tie. */
function lowestHash(names: readonly string[]): string {
	return names.reduce((best, name) => (stableHash(name) < stableHash(best) ? name : best));
}

function discover(
	html: string,
	previous: Record<string, string> = {},
	options: { exclude?: string | string[]; pattern?: string } = {},
): DiscoveredPage {
	document.body.innerHTML = html;

	return discoverScript(
		SKIP_LIMIT,
		options.pattern ?? DEFAULT_RISKY_NAME_PATTERN,
		options.exclude ?? [],
		previous,
		HEADING_MAX,
	);
}

function faqGroup(page: DiscoveredPage) {
	return page.groups.find((group) => group.key.includes("faq-q"));
}

const FAQ_KEY = "button|||faq-q|li|faq-item|faq-#";

const DISCOVERY_PAGE = `
	<main>
		<h2>FAQ</h2>
		${faqList(FAQ_NAMES)}
		<div class="accordion">
			<button id="ship-toggle" class="accordion-trigger" type="button" aria-expanded="false" aria-controls="ship">Shipping</button>
			<div id="ship" hidden></div>
		</div>
		<div class="toolbar">
			<button class="menu-button" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="menu">Menu</button>
			<ul id="menu" hidden></ul>
			<button id="delete" type="button" aria-expanded="false">Delete account</button>
			<button id="open" type="button" aria-expanded="true">Open already</button>
			<form><button id="submit" aria-expanded="false">Details</button></form>
			<a id="link" href="/other" aria-expanded="false">Other page</a>
			<button id="disabled" type="button" disabled aria-expanded="false">Locked</button>
			<button id="dialog" type="button" aria-haspopup="dialog" aria-expanded="false">Help</button>
			<div id="host"></div>
		</div>
	</main>`;

function withShadowTrigger(): void {
	document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML =
		'<button type="button" aria-expanded="false">Shadow</button>';
}

describe("groupKey", () => {
	function keyOf(html: string, selector = "button"): string {
		document.body.innerHTML = html;

		return groupKey(document.querySelector(selector)!);
	}

	it("joins the seven structural fields", () => {
		expect(
			keyOf(
				'<ul><li class="faq-item"><button class="faq-q" aria-expanded="false" aria-controls="faq-12">Q</button></li></ul>',
			),
		).toBe(FAQ_KEY);
	});

	it("is equal for FAQ rows that differ only in id, text and panel number", () => {
		expect(
			keyOf(
				'<ul><li class="faq-item"><button id="a" class="faq-q" aria-controls="faq-1">One</button></li></ul>',
			),
		).toBe(
			keyOf(
				'<ul><li class="faq-item"><button id="b" class="faq-q" aria-controls="faq-12">Two</button></li></ul>',
			),
		);
	});

	it("ignores class order and duplicate classes", () => {
		expect(keyOf('<div><button class="b a a">x</button></div>')).toBe(
			keyOf('<div><button class="a b">x</button></div>'),
		);
	});

	it("drops generated classes, keeps hand-written ones and replaces digits", () => {
		expect(
			keyOf(
				'<div class="faq-item x1n2onr6"><button class="css-1q2w3e Accordion_trigger__3kX9a col-12 faq-item">x</button></div>',
			),
		).toBe("button|||col-# faq-item|div|faq-item|");
	});

	it.each([
		['<li class="faq-item"><button class="other" aria-controls="faq-1">x</button></li>'],
		['<div class="faq-item"><button class="faq-q" aria-controls="faq-1">x</button></div>'],
		['<li class="row"><button class="faq-q" aria-controls="faq-1">x</button></li>'],
		['<li class="faq-item"><button class="faq-q" role="tab" aria-controls="faq-1">x</button></li>'],
		[
			'<li class="faq-item"><button class="faq-q" aria-haspopup="menu" aria-controls="faq-1">x</button></li>',
		],
		['<li class="faq-item"><button class="faq-q" aria-controls="menu-1">x</button></li>'],
	])("differs when one field differs: %s", (html) => {
		const base = keyOf(
			'<ul><li class="faq-item"><button class="faq-q" aria-controls="faq-1">x</button></li></ul>',
		);

		expect(keyOf(`<ul>${html}</ul>`)).not.toBe(base);
	});
});

describe("placeOf", () => {
	function place(html: string, selector = "button") {
		document.body.innerHTML = html;

		return placeOf(document.querySelector(selector)!, HEADING_MAX);
	}

	it("gives banner for a top-level header and no heading", () => {
		expect(place("<header><button>Menu</button></header>")).toEqual({
			landmark: "banner",
			heading: null,
		});
	});

	it("gives no banner for a header inside an article", () => {
		expect(place("<article><header><button>Menu</button></header></article>").landmark).toBeNull();
	});

	it("gives the main landmark and the heading before the control", () => {
		expect(place(DISCOVERY_PAGE, ".faq-q")).toEqual({ landmark: "main", heading: "FAQ" });
	});

	it("does not use a heading in another landmark earlier in the document", () => {
		expect(place("<nav><h2>Links</h2></nav><main><button>x</button></main>")).toEqual({
			landmark: "main",
			heading: null,
		});
	});

	it("takes an explicit landmark role", () => {
		expect(place('<div role="navigation"><button>x</button></div>').landmark).toBe("navigation");
	});

	it("counts a section only when it has a name", () => {
		expect(place("<section><button>x</button></section>").landmark).toBeNull();
		expect(place('<section aria-label="Delivery"><button>x</button></section>').landmark).toBe(
			"region",
		);
	});

	it("cuts a long heading", () => {
		const heading = "h".repeat(LONG_HEADING_LENGTH);

		expect(place(`<h2>${heading}</h2><button>x</button>`).heading).toBe(
			heading.slice(0, HEADING_MAX),
		);
	});

	it("gives null for both on a page with no landmarks or headings", () => {
		expect(place("<div><button>x</button></div>")).toEqual({ landmark: null, heading: null });
	});

	it("never changes the group key", () => {
		document.body.innerHTML = "<main><h2>One</h2><div><button>x</button></div></main>";
		const before = groupKey(document.querySelector("button")!);
		document.querySelector("h2")!.textContent = "Two";

		expect(groupKey(document.querySelector("button")!)).toBe(before);
	});
});

describe("discoverScript", () => {
	it("groups the eligible triggers and lists the rest in document order", () => {
		document.body.innerHTML = DISCOVERY_PAGE;
		withShadowTrigger();
		const page = discoverScript(SKIP_LIMIT, DEFAULT_RISKY_NAME_PATTERN, [], {}, HEADING_MAX);

		expect(page.groups.map(({ name, size }) => [name, size])).toEqual([
			[lowestHash(FAQ_NAMES), 4],
			["Shipping", 1],
			["Menu", 1],
		]);
		expect(faqGroup(page)?.key).toBe(FAQ_KEY);
		expect(page.skipped.map(({ reason }) => reason)).toEqual([
			"risky-name",
			"not-collapsed",
			"submits-form",
			"navigating-link",
			"disabled",
			"opens-dialog",
			"in-shadow-root",
		]);
		expect(page.skippedCounts).toEqual({
			"risky-name": 1,
			"not-collapsed": 1,
			"submits-form": 1,
			"navigating-link": 1,
			disabled: 1,
			"opens-dialog": 1,
			"in-shadow-root": 1,
		});
		expect(page.found).toBe(13);
		expect(page.eligible).toBe(6);
		expect(page.groups[0]?.html).toMatch(/^<button class="faq-q"[^>]*><\/button>$/);
	});

	it("gives selectors that each match only their element", () => {
		const page = discover(DISCOVERY_PAGE);

		for (const group of page.groups) {
			const matches = document.querySelectorAll(group.selector);

			expect(matches).toHaveLength(1);
			expect(dom.triggerName(matches[0]!)).toBe(group.name);
		}
	});

	it("skips a member whose selector is shared, and lets the next lowest hash represent the group", () => {
		const lowest = lowestHash(FAQ_NAMES);
		vi.mocked(getSelector).mockImplementation((element) =>
			element instanceof Element && element.textContent === lowest
				? "button"
				: realGetSelector(element),
		);
		const page = discover(DISCOVERY_PAGE);

		expect(faqGroup(page)).toMatchObject({
			size: 3,
			name: lowestHash(FAQ_NAMES.filter((name) => name !== lowest)),
		});
		expect(page.skippedCounts["no-unique-selector"]).toBe(1);
	});

	it("drops a group none of whose members has a unique selector", () => {
		vi.mocked(getSelector).mockImplementation((element) =>
			element instanceof Element && element.classList.contains("faq-q")
				? ".faq-q"
				: realGetSelector(element),
		);
		const page = discover(DISCOVERY_PAGE);

		expect(faqGroup(page)).toBeUndefined();
		expect(page.skippedCounts["no-unique-selector"]).toBe(4);
	});

	describe("chooses by name hash without a previous representative", () => {
		const lower = nameWhoseHash("Extra", (hash) => hash < Math.min(...FAQ_NAMES.map(stableHash)));

		it("keeps the representative when a row that hashes higher is added above", () => {
			const names = [...FAQ_NAMES];
			const candidate = nameWhoseHash("Above", (hash) => hash > stableHash(lowestHash(names)));

			expect(faqGroup(discover(faqList([candidate, ...names])))?.name).toBe(lowestHash(names));
		});

		it("switches to a row added above that hashes lower", () => {
			expect(faqGroup(discover(faqList([lower, ...FAQ_NAMES])))?.name).toBe(lower);
		});

		it("takes the first of four rows with empty names", () => {
			const page = discover(faqList(["", "", "", ""]));

			expect(faqGroup(page)?.selector).toBe(realGetSelector(document.querySelector(".faq-q")));
		});
	});

	describe("keeps the previous representative while it is in the group", () => {
		const third = FAQ_NAMES[2]!;
		const previous = { [signatureHash(FAQ_KEY)]: third };
		const lower = nameWhoseHash("Extra", (hash) => hash < Math.min(...FAQ_NAMES.map(stableHash)));

		it("keeps a representative that is not the lowest hash", () => {
			expect(lowestHash(FAQ_NAMES)).not.toBe(third);
			expect(faqGroup(discover(faqList(FAQ_NAMES), previous))?.name).toBe(third);
		});

		it("keeps it after adding a lower row, rows above it, and reordering", () => {
			expect(faqGroup(discover(faqList([...FAQ_NAMES, lower]), previous))?.name).toBe(third);
			expect(faqGroup(discover(faqList(["New 1", "New 2", ...FAQ_NAMES]), previous))?.name).toBe(
				third,
			);
			expect(faqGroup(discover(faqList([...FAQ_NAMES].reverse()), previous))?.name).toBe(third);
		});

		it("falls back to the hash rule once it is removed or renamed", () => {
			const without = FAQ_NAMES.filter((name) => name !== third);
			const renamed = FAQ_NAMES.map((name) => (name === third ? "Question three" : name));

			expect(faqGroup(discover(faqList(without), previous))?.name).toBe(lowestHash(without));
			expect(faqGroup(discover(faqList(renamed), previous))?.name).toBe(lowestHash(renamed));
		});

		it("falls back to the hash rule for a name no member has", () => {
			const unknown = { [signatureHash(FAQ_KEY)]: "Nobody" };

			expect(faqGroup(discover(faqList(FAQ_NAMES), unknown))?.name).toBe(lowestHash(FAQ_NAMES));
		});

		it("takes the first of two members with the previous name", () => {
			const page = discover(faqList([FAQ_NAMES[0]!, third, FAQ_NAMES[1]!, third]), previous);

			expect(faqGroup(page)?.selector).toBe(
				realGetSelector(document.querySelectorAll(".faq-q")[1]!),
			);
		});

		it("uses the hash rule among the others when the previous member has no unique selector", () => {
			vi.mocked(getSelector).mockImplementation((element) =>
				element instanceof Element && element.textContent === third
					? "button"
					: realGetSelector(element),
			);
			const others = FAQ_NAMES.filter((name) => name !== third);

			expect(faqGroup(discover(faqList(FAQ_NAMES), previous))?.name).toBe(lowestHash(others));
		});

		it("is not affected by another group's previous name", () => {
			const elsewhere = { [signatureHash("button|||other|li||")]: third };

			expect(faqGroup(discover(faqList(FAQ_NAMES), elsewhere))?.name).toBe(lowestHash(FAQ_NAMES));
		});
	});

	it.each([["#ship-toggle"], [["#ship-toggle", ".menu-button"]]])(
		"leaves out excluded controls: %j",
		(exclude) => {
			const page = discover(DISCOVERY_PAGE, {}, { exclude });
			const excluded = typeof exclude === "string" ? 1 : 2;

			expect(page.groups).toHaveLength(3 - excluded);
			expect(page.skippedCounts.excluded).toBe(excluded);
		},
	);

	it("uses the caller's risky-name pattern", () => {
		const page = discover(
			'<div><button type="button" aria-expanded="false">Radera konto</button><button type="button" class="x" aria-expanded="false">Delete account</button></div>',
			{},
			{ pattern: "\\b(radera)\\b" },
		);

		expect(page.groups.map(({ name }) => name)).toEqual(["Delete account"]);
		expect(page.skipped).toEqual([
			expect.objectContaining({ reason: "risky-name", selector: "button:nth-of-type(1)" }),
		]);
	});
});

describe("stableHash in the page", () => {
	it("gives the host's values once composed and serialised", () => {
		const probe = withHelpers([stableHash, signatureHash], function probe(text: string) {
			return [stableHash(text), signatureHash(text)];
		});
		const page = new Function(`return (${probe.toString()});`)();

		for (const text of ["", "a", "Fråga", FAQ_KEY]) {
			expect(page(text)).toEqual([stableHash(text), signatureHash(text)]);
		}
	});
});
