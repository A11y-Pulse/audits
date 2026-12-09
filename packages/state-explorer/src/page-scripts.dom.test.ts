// @vitest-environment happy-dom
import * as dom from "@a11y-pulse/browser-adaptor/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as signature from "./page-scripts.js";
import {
	activateScript,
	controlKind,
	dialogGroupKey,
	discoverScript,
	dismissScript,
	groupKey,
	guardPopupsScript,
	locateScript,
	placeOf,
	releaseScript,
	restoreFocusAndScrollScript,
	restoreUrlScript,
	settleSurfaceScript,
	snapshotScript,
	stateScript,
	tabGroupKey,
	verifyScript,
} from "./page-scripts.js";
import type {
	ControlKind,
	DiscoveredPage,
	DiscoverySkipReason,
	IneligibleReason,
} from "./types.js";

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
				kind: "disclosure",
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
			url: location.href,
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

		await restoreFocusAndScrollScript(STASH_KEY, before.scrollX, before.scrollY, before.url);

		expect(document.activeElement?.id).toBe("search");
		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("blurs when nothing was focused", async () => {
		document.body.innerHTML = '<button id="t" aria-expanded="false">x</button>';
		locateScript("#t", STASH_KEY);
		byId("t").focus();

		await restoreFocusAndScrollScript(STASH_KEY, 0, 0, location.href);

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
		await restore(STASH_KEY, 0, 0, location.href);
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

const TABLIST = `
	<div role="tablist" class="tab-list">
		<button id="one" type="button" role="tab" class="tab" aria-selected="true" aria-controls="panel-1">One</button>
		<button id="two" type="button" role="tab" class="tab" aria-selected="false" aria-controls="panel-2">Two</button>
		<button id="three" type="button" role="tab" class="tab" aria-selected="false">Three</button>
	</div>
	<div id="panel-1" role="tabpanel">One</div>
	<div id="panel-2" role="tabpanel" hidden>Two</div>
	<div id="panel-3" role="tabpanel" aria-labelledby="label three" hidden>Three</div>`;

/** Select `id` among its tablist's tabs, showing only its panel, as a page's tabs would. */
function selectTab(id: string): void {
	for (const tab of document.querySelectorAll("[role=tab]")) {
		tab.setAttribute("aria-selected", String(tab.id === id));
	}

	for (const panel of document.querySelectorAll<HTMLElement>("[role=tabpanel]")) {
		panel.hidden = panel.id !== `panel-${{ one: 1, two: 2, three: 3 }[id]}`;
	}
}

describe("controlKind", () => {
	it.each<[string, ControlKind | null, readonly ControlKind[] | undefined]>([
		['<button role="tab">x</button>', "tab", undefined],
		['<button role=" Tab ">x</button>', "tab", undefined],
		['<button aria-expanded="false">x</button>', "disclosure", undefined],
		['<button aria-haspopup="dialog" aria-expanded="false">x</button>', "dialog", undefined],
		['<button role="tab" aria-expanded="false">x</button>', "tab", undefined],
		['<button role="tab" aria-expanded="false">x</button>', "disclosure", ["disclosure"]],
		['<button role="tab">x</button>', "tab", ["tab"]],
		['<button aria-expanded="false">x</button>', null, ["tab", "dialog"]],
	])("takes %s for a %s with kinds %j", (html, kind, kinds) => {
		document.body.innerHTML = html;

		expect(controlKind(document.querySelector("button")!, kinds)).toBe(kind);
	});
});

describe("tabGroupKey", () => {
	function keyOf(html: string, selector: string): string {
		document.body.innerHTML = html;

		return tabGroupKey(document.querySelector(selector)!);
	}

	it("joins the tab's, its parent's and its tablist's tags and classes, and its position", () => {
		expect(
			keyOf(
				'<nav role="tablist" class="tabs-3 css-1q2w3e"><span class="wrap"><button role="tab" class="tab tab b x1n2onr6">x</button></span></nav>',
				"button",
			),
		).toBe("@tab|button|b tab|span|wrap|nav|tabs-#|0");
	});

	it("gives each tab of a tablist its own key", () => {
		document.body.innerHTML = TABLIST;
		const keys = Array.from(document.querySelectorAll("[role=tab]"), tabGroupKey);

		expect(new Set(keys).size).toBe(3);
		expect(keys[1]).toBe("@tab|button|tab|div|tab-list|div|tab-list|1");
	});

	it("is the same for the same tab of a repeated tablist, whatever its id, text or aria-controls", () => {
		const card = (id: string, controls: string) =>
			`<div role="tablist"><button role="tab">A</button><button id="${id}" role="tab" aria-controls="${controls}">${id}</button></div>`;

		expect(keyOf(card("first", "panel-1"), "#first")).toBe(
			keyOf(card("second", "other-22"), "#second"),
		);
	});

	it("counts only the tabs whose own tablist it is", () => {
		const html = `<div role="tablist" id="outer"><button role="tab">A</button><div role="tablist"><button role="tab">Inner</button></div><button id="last" role="tab">B</button></div>`;

		expect(keyOf(html, "#last")).toMatch(/\|1$/);
	});

	it("gives position -1 and no tablist for a tab outside one", () => {
		expect(keyOf('<div><button role="tab">x</button></div>', "button")).toBe(
			"@tab|button||div||||-1",
		);
	});

	it("never collides with a disclosure's group key", () => {
		document.body.innerHTML = TABLIST;
		const tab = document.getElementById("two")!;

		expect(tabGroupKey(tab)).not.toBe(groupKey(tab));
		expect(tabGroupKey(tab).startsWith("@")).toBe(true);
	});
});

describe("locateScript with tabs", () => {
	function locateTab(html: string, selector: string, kind: ControlKind | null = null) {
		document.body.innerHTML = html;

		return locateScript(selector, STASH_KEY, kind);
	}

	it("detects a tab when no kind is asked for, with the tab's group key", () => {
		const located = locateTab(TABLIST, "#two");

		expect(located).toEqual({
			found: "one",
			trigger: {
				selector: "#two",
				html: expect.stringContaining('id="two"'),
				name: "Two",
				groupKey: tabGroupKey(byId("two")),
				role: "tab",
				kind: "tab",
			},
			ineligible: null,
		});
	});

	it("takes the kind it is asked for over the markup", () => {
		expect(locateTab(TABLIST, "#two", "disclosure")).toMatchObject({
			trigger: { kind: "disclosure", groupKey: groupKey(byId("two")) },
			ineligible: "not-collapsed",
		});
		expect(locateTab(TABLIST, "#two", "tab")).toMatchObject({
			trigger: { kind: "tab" },
			ineligible: null,
		});
		expect(locate(TABLIST, "#two")).toMatchObject({
			trigger: { kind: "disclosure" },
			ineligible: "not-collapsed",
		});
	});

	const tablist = (tabs: string) => `<div role="tablist">${tabs}</div>`;
	const tab = (id: string, selected: boolean, extra = "") =>
		`<button id="${id}" type="button" role="tab" aria-selected="${selected}" ${extra}>${id}</button>`;

	it.each<[string, string, IneligibleReason | null]>([
		["the trigger is selected", tablist(tab("t", true) + tab("r", false)), "already-selected"],
		["no tab is selected", tablist(tab("t", false) + tab("r", false)), "no-selected-tab"],
		["it has no tablist", tab("t", false) + tab("r", true), "no-selected-tab"],
		[
			"two other tabs are selected",
			tablist(tab("t", false) + tab("r", true) + tab("s", true)),
			"no-selected-tab",
		],
		[
			"the selected tab is disabled",
			tablist(tab("t", false) + tab("r", true, "disabled")),
			"no-selected-tab",
		],
		[
			"the selected tab is hidden",
			tablist(tab("t", false) + tab("r", true, "hidden")),
			"no-selected-tab",
		],
		[
			"the selected tab is a link away",
			tablist(`${tab("t", false)}<a id="r" role="tab" aria-selected="true" href="/x">r</a>`),
			"no-selected-tab",
		],
		[
			"the selected tab is in a nested tablist",
			tablist(`${tab("t", false)}<div role="tablist">${tab("r", true)}</div>`),
			"no-selected-tab",
		],
		["the trigger is hidden", tablist(tab("t", false, "hidden") + tab("r", true)), "hidden"],
		["the trigger is disabled", tablist(tab("t", false, "disabled") + tab("r", true)), "disabled"],
		["it can be put back", tablist(tab("t", false) + tab("r", true)), null],
		[
			"it has no aria-selected",
			tablist(`<button id="t" role="tab">t</button>${tab("r", true)}`),
			null,
		],
	])("gives a tab %s %s", (_name, html, reason) => {
		expect(locateTab(html, "#t")).toMatchObject({ ineligible: reason });
	});
});

describe("tab state and activation", () => {
	it("reads aria-selected and finds the panel by aria-controls, else by aria-labelledby", () => {
		document.body.innerHTML = TABLIST;
		locateScript("#two", STASH_KEY, null);

		expect(stateScript(STASH_KEY)).toEqual({
			active: "false",
			surfaceRendered: false,
			surfaceId: "panel-2",
			popups: 0,
		});

		locateScript("#three", STASH_KEY, null);

		expect(stateScript(STASH_KEY)).toEqual({
			active: "false",
			surfaceRendered: false,
			surfaceId: "panel-3",
			popups: 0,
		});

		selectTab("three");

		expect(stateScript(STASH_KEY)).toMatchObject({ active: "true", surfaceRendered: true });
	});

	it("presses and releases the left button at the tab's centre, then clicks, without focusing it", () => {
		document.body.innerHTML = TABLIST;
		locateScript("#two", STASH_KEY, null);
		const seen: Record<string, unknown>[] = [];

		for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
			byId("two").addEventListener(type, (event) => {
				const mouse = event as MouseEvent;
				seen.push({
					type,
					button: mouse.button,
					buttons: mouse.buttons,
					clientX: mouse.clientX,
					clientY: mouse.clientY,
					bubbles: event.bubbles,
					cancelable: event.cancelable,
					composed: event.composed,
					pointerType: (event as PointerEvent).pointerType,
				});
			});
		}

		activateScript(STASH_KEY, "trigger");
		const centre = RENDERED_SIZE_PX / 2;
		const pressed = { button: 0, clientX: centre, clientY: centre, bubbles: true };

		expect(seen).toEqual([
			{
				type: "pointerdown",
				...pressed,
				buttons: 1,
				cancelable: true,
				composed: true,
				pointerType: "mouse",
			},
			{
				type: "mousedown",
				...pressed,
				buttons: 1,
				cancelable: true,
				composed: true,
				pointerType: undefined,
			},
			{
				type: "pointerup",
				...pressed,
				buttons: 0,
				cancelable: true,
				composed: true,
				pointerType: "mouse",
			},
			{
				type: "mouseup",
				...pressed,
				buttons: 0,
				cancelable: true,
				composed: true,
				pointerType: undefined,
			},
			expect.objectContaining({ type: "click", button: 0 }),
		]);
		expect(document.activeElement).toBe(document.body);
	});

	it("activates the tab that was selected as the restorer, and nothing for a disclosure", () => {
		document.body.innerHTML = TABLIST;
		const clicked: string[] = [];
		document.addEventListener("click", (event) => clicked.push((event.target as Element).id));

		locateScript("#two", STASH_KEY, null);
		activateScript(STASH_KEY, "restorer");
		locateScript("#two", STASH_KEY, "disclosure");
		activateScript(STASH_KEY, "restorer");

		expect(clicked).toEqual(["one"]);
	});

	it("clicks a disclosure without pressing a button", () => {
		locate(TOGGLE_PAGE);
		const pressed = vi.fn();
		document.querySelector("button")!.addEventListener("mousedown", pressed);

		activateScript(STASH_KEY, "trigger");

		expect(pressed).not.toHaveBeenCalled();
	});
});

describe("settleSurfaceScript", () => {
	const LIMIT_MS = 300;
	const LATE_MS = 50;

	beforeEach(() => {
		document.body.innerHTML = `
			<div role="tablist">
				<button id="one" role="tab" aria-selected="true">One</button>
				<button id="two" role="tab" aria-selected="false" aria-controls="panel">Two</button>
			</div>
			<div id="panel" role="tabpanel"></div>`;
		locateScript("#two", STASH_KEY, null);
	});

	it("waits for content to mount", async () => {
		setTimeout(() => {
			byId("panel").innerHTML = "<input>";
		}, LATE_MS);
		const startedAt = performance.now();
		await settleSurfaceScript(STASH_KEY, LIMIT_MS);

		expect(byId("panel").innerHTML).toBe("<input>");
		expect(performance.now() - startedAt).toBeLessThan(LIMIT_MS);
	});

	it("waits until the panel is no longer busy", async () => {
		byId("panel").textContent = "Loading";
		byId("panel").setAttribute("aria-busy", "true");
		setTimeout(() => byId("panel").removeAttribute("aria-busy"), LATE_MS);
		await settleSurfaceScript(STASH_KEY, LIMIT_MS);

		expect(byId("panel").hasAttribute("aria-busy")).toBe(false);
	});

	it("gives up at the limit", async () => {
		const startedAt = performance.now();
		await settleSurfaceScript(STASH_KEY, LATE_MS);

		expect(performance.now() - startedAt).toBeGreaterThanOrEqual(LATE_MS - 1);
		expect(byId("panel").innerHTML).toBe("");
	});

	it.each<[string, number, boolean]>([
		["a finite animation", 1, false],
		["an infinite animation", Number.POSITIVE_INFINITY, true],
	])("waits for %s on the panel or in it", async (_name, iterations, atOnce) => {
		byId("panel").innerHTML = "<p>Text</p>";
		const running = {
			playState: "running",
			effect: { getComputedTiming: () => ({ endTime: 100 * iterations }) },
		};
		const getAnimations = vi
			.spyOn(byId("panel"), "getAnimations")
			.mockReturnValue([running as unknown as Animation]);
		setTimeout(() => getAnimations.mockReturnValue([]), LATE_MS);
		const startedAt = performance.now();
		await settleSurfaceScript(STASH_KEY, LIMIT_MS);
		const waited = performance.now() - startedAt;

		expect(getAnimations).toHaveBeenCalledWith({ subtree: true });
		expect(waited < LATE_MS / 2).toBe(atOnce);
	});
});

describe("verifyScript for a tab", () => {
	function prepare() {
		document.body.innerHTML = `<input id="search">${TABLIST}`;
		byId("search").focus();
		locateScript("#two", STASH_KEY, null);

		return snapshotScript(STASH_KEY);
	}

	it("finds nothing changed once the first tab is selected again", () => {
		const before = prepare();
		selectTab("two");
		selectTab("one");

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("notices the tab still selected", () => {
		const before = prepare();
		selectTab("two");

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["selected", "panel"]);
	});

	it("notices another tab selected in place of the restorer", () => {
		const before = prepare();
		selectTab("three");

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["selected"]);
	});

	it("notices a restorer no longer in the document", () => {
		const before = prepare();
		byId("one").remove();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["selected"]);
	});

	it("reports in order, the URL last", () => {
		const before = prepare();
		selectTab("two");
		byId("two").focus();
		window.scrollTo(0, SCROLLED_PX);
		history.pushState(null, "", "#two");

		try {
			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([
				"selected",
				"panel",
				"focus",
				"scroll",
				"url",
			]);
		} finally {
			history.replaceState(null, "", before.url);
		}
	});
});

describe("the URL", () => {
	it("is put back when the page changed it in the same document", async () => {
		document.body.innerHTML = '<button id="t" aria-expanded="false">x</button>';
		locateScript("#t", STASH_KEY);
		const before = snapshotScript(STASH_KEY);
		history.pushState({ page: 2 }, "", "?tab=specs#specs");

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["url"]);

		await restoreFocusAndScrollScript(STASH_KEY, 0, 0, before.url);

		expect(location.href).toBe(before.url);
		expect(history.state).toEqual({ page: 2 });
		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("is put back on its own, keeping the history state, and left alone when it has not changed", () => {
		const url = location.href;
		const replace = vi.spyOn(history, "replaceState");

		restoreUrlScript(url);

		expect(replace).not.toHaveBeenCalled();

		history.pushState({ page: 2 }, "", "#late");
		restoreUrlScript(url);

		expect(location.href).toBe(url);
		expect(history.state).toEqual({ page: 2 });
	});

	it("is left alone, focus and scroll still put back, when putting it back throws", async () => {
		document.body.innerHTML = '<input id="search"><button id="t" aria-expanded="false">x</button>';
		byId("search").focus();
		locateScript("#t", STASH_KEY);
		const replace = vi.spyOn(history, "replaceState").mockImplementation(() => {
			throw new DOMException("refused", "SecurityError");
		});
		byId("t").focus();

		await restoreFocusAndScrollScript(STASH_KEY, 0, 0, "http://elsewhere.test/");

		expect(replace).toHaveBeenCalledTimes(1);
		expect(document.activeElement?.id).toBe("search");
	});
});

describe("discoverScript with tabs", () => {
	const ALL: readonly ControlKind[] = ["disclosure", "tab", "dialog"];

	function discoverKinds(
		html: string,
		kinds: readonly ControlKind[] = ALL,
		options: { previous?: Record<string, string>; exclude?: string; max?: number } = {},
	): DiscoveredPage {
		document.body.innerHTML = html;

		return discoverScript(
			SKIP_LIMIT,
			DEFAULT_RISKY_NAME_PATTERN,
			options.exclude ?? [],
			options.previous ?? {},
			HEADING_MAX,
			kinds,
			options.max ?? 8,
		);
	}

	const strip = (tabs: string) => `<div role="tablist" class="strip">${tabs}</div>`;
	const tab = (id: string, selected: boolean, extra = "", name = id) =>
		`<button id="${id}" type="button" role="tab" aria-selected="${selected}" ${extra}>${name}</button>`;

	it("leaves tabs out for each reason, in order of the checks", () => {
		const page = discoverKinds(
			`${strip(tab("excluded", false) + tab("base", true))}
			<div id="host"></div>
			${tab("loose", false)}
			${strip(tab("selected", true) + tab("hidden", false, "hidden"))}
			${strip(`${tab("disabled", false, "data-disabled")}<a id="link" role="tab" aria-selected="false" href="/x">Link</a>${tab("base-2", true)}`)}
			<form>${strip(`<button id="submit" role="tab" aria-selected="false">Submit</button>${tab("base-3", true)}`)}</form>
			${strip(tab("risky", false, "", "Delete account") + tab("base-4", true))}
			${strip(tab("unselected", false) + tab("also-unselected", false))}`,
			ALL,
			{ exclude: "#excluded" },
		);

		expect(page.skipped.map(({ reason }) => reason)).toEqual<DiscoverySkipReason[]>([
			"excluded",
			"already-selected",
			"no-tablist",
			"already-selected",
			"hidden",
			"disabled",
			"navigating-link",
			"already-selected",
			"submits-form",
			"already-selected",
		]);
		expect(page.skippedCounts).toEqual({
			excluded: 1,
			"already-selected": 5,
			"no-tablist": 1,
			hidden: 1,
			disabled: 1,
			"navigating-link": 1,
			"submits-form": 1,
			"risky-name": 1,
			"no-selected-tab": 2,
		});
		expect(page.skipped.every(({ kind }) => kind === "tab")).toBe(true);
		expect(page.groups).toEqual([]);
	});

	it("leaves out a tab in a shadow root and one with no unique selector", () => {
		vi.mocked(getSelector).mockImplementation((element) =>
			element instanceof Element && element.id === "shared" ? "button" : realGetSelector(element),
		);
		document.body.innerHTML = `${strip(tab("shared", false) + tab("base", true))}<div id="host"></div>`;
		byId("host").attachShadow({ mode: "open" }).innerHTML = strip(
			tab("shadow", false) + tab("shadow-base", true),
		);
		const page = discoverScript(
			SKIP_LIMIT,
			DEFAULT_RISKY_NAME_PATTERN,
			[],
			{},
			HEADING_MAX,
			ALL,
			8,
		);

		expect(page.skippedCounts).toEqual({
			"no-unique-selector": 1,
			"already-selected": 1,
			"in-shadow-root": 2,
		});
	});

	it("caps each tablist, counting only the tabs that pass every other check", () => {
		const tabs = Array.from({ length: 5 }, (_, i) => tab(`t${i}`, false)).join("");
		const page = discoverKinds(
			strip(tab("first", true) + tab("hidden", false, "hidden") + tabs) +
				strip(tab("other", true) + tab("other-1", false)),
			ALL,
			{ max: 3 },
		);

		expect(page.groups.map(({ name, kind }) => [name, kind])).toEqual([
			["t0", "tab"],
			["t1", "tab"],
			["t2", "tab"],
			["other-1", "tab"],
		]);
		expect(page.skippedCounts).toEqual({ "already-selected": 2, hidden: 1, "tablist-cap": 2 });
		expect(page.found).toBe(9);
		expect(page.eligible).toBe(4);
	});

	it("groups a tab by its tab key, the same tab of repeated strips together", () => {
		const card = (n: number) =>
			`<article>${strip(tab(`d${n}`, true, "", "Details") + tab(`p${n}`, false, "", "Price"))}</article>`;
		const page = discoverKinds(card(1) + card(2) + card(3));

		expect(page.groups).toEqual([
			expect.objectContaining({
				kind: "tab",
				key: tabGroupKey(byId("p1")),
				size: 3,
				name: "Price",
				selector: realGetSelector(byId("p1")),
			}),
		]);
	});

	it("keeps a tab group's previous representative", () => {
		const card = (n: number) =>
			`<article>${strip(tab(`d${n}`, true) + tab(`p${n}`, false, "", `Price ${n}`))}</article>`;
		const html = card(1) + card(2) + card(3);
		const names = ["Price 1", "Price 2", "Price 3"];
		const kept = names.find((name) => name !== lowestHash(names))!;
		const fresh = discoverKinds(html);
		const key = tabGroupKey(byId("p1"));

		expect(fresh.groups[0]?.name).toBe(lowestHash(names));
		expect(
			discoverKinds(html, ALL, { previous: { [signatureHash(key)]: kept } }).groups[0]?.name,
		).toBe(kept);
	});

	it("gives a tab with aria-expanded to the tab pass only, and to the disclosure pass without tabs", () => {
		const html = strip(tab("base", true) + tab("expands", false, 'aria-expanded="false"'));
		const withTabs = discoverKinds(html);

		expect(withTabs.groups.map(({ kind, name }) => [kind, name])).toEqual([["tab", "expands"]]);
		expect(withTabs.found).toBe(2);
		expect(withTabs.skippedCounts).toEqual({ "already-selected": 1 });

		const disclosuresOnly = discoverKinds(html, ["disclosure"]);

		expect(disclosuresOnly.groups).toEqual([]);
		expect(disclosuresOnly.found).toBe(1);
		expect(disclosuresOnly.skipped).toEqual([
			expect.objectContaining({ kind: "disclosure", reason: "composite-item" }),
		]);
	});

	it("finds no disclosure without disclosure, and the same as before with only disclosure", () => {
		document.body.innerHTML = DISCOVERY_PAGE;
		withShadowTrigger();
		const before = discoverScript(SKIP_LIMIT, DEFAULT_RISKY_NAME_PATTERN, [], {}, HEADING_MAX);

		expect(
			discoverScript(
				SKIP_LIMIT,
				DEFAULT_RISKY_NAME_PATTERN,
				[],
				{},
				HEADING_MAX,
				["disclosure", "tab"],
				8,
			),
		).toEqual(before);
		expect(
			discoverScript(SKIP_LIMIT, DEFAULT_RISKY_NAME_PATTERN, [], {}, HEADING_MAX, ["tab"], 8),
		).toEqual({ groups: [], found: 0, eligible: 0, skippedCounts: {}, skipped: [] });
		expect(before.groups.every(({ kind }) => kind === "disclosure")).toBe(true);
		expect(before.skipped.every(({ kind }) => kind === "disclosure")).toBe(true);
	});
});

describe("serialised tab scripts", () => {
	it("run from their own source, as the page receives them", async () => {
		const [locate, activate, settle, state, verify] = [
			locateScript,
			activateScript,
			settleSurfaceScript,
			stateScript,
			verifyScript,
		].map((script) => new Function(`return (${script.toString()});`)());
		document.body.innerHTML = TABLIST;
		byId("two").addEventListener("mousedown", () => selectTab("two"));
		byId("one").addEventListener("mousedown", () => selectTab("one"));

		expect(locate("#two", STASH_KEY, null).trigger.kind).toBe("tab");
		const before = snapshotScript(STASH_KEY);
		activate(STASH_KEY, "trigger");
		await settle(STASH_KEY, 0);
		expect(state(STASH_KEY)).toMatchObject({ active: "true", surfaceRendered: true });
		activate(STASH_KEY, "restorer");
		expect(verify(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});
});

const DISMISS_PATTERN = "^(close|dismiss|cancel)( (this )?(dialog|modal|window|popup))?$|^[×✕✖]$";

/** A role="dialog" element appended to `body`, as a library mounts one. */
function mountDialog(id: string, html = "<p>Help</p>"): HTMLElement {
	const dialog = document.createElement("div");
	dialog.id = id;
	dialog.setAttribute("role", "dialog");
	dialog.innerHTML = html;
	document.body.append(dialog);

	return dialog;
}

describe("controlKind with dialogs", () => {
	it.each<[string, ControlKind | null, readonly ControlKind[] | undefined]>([
		['<button id="o" aria-haspopup=" Dialog ">x</button>', "dialog", undefined],
		[
			'<button id="o" aria-haspopup="menu" aria-expanded="false">x</button>',
			"disclosure",
			undefined,
		],
		[
			'<button id="o" commandfor="d" command="show-modal">x</button><dialog id="d"></dialog>',
			"dialog",
			undefined,
		],
		[
			'<button id="o" commandfor="d" command=" Show-Modal ">x</button><dialog id="d"></dialog>',
			"dialog",
			undefined,
		],
		[
			'<button id="o" commandfor="d" command="show-popover">x</button><dialog id="d"></dialog>',
			"disclosure",
			undefined,
		],
		[
			'<button id="o" commandfor="d" command="show-modal">x</button><div id="d"></div>',
			"disclosure",
			undefined,
		],
		[
			'<button id="o" commandfor="missing" command="show-modal">x</button>',
			"disclosure",
			undefined,
		],
		[
			'<div id="o" role="button" commandfor="d" command="show-modal">x</div><dialog id="d"></dialog>',
			"disclosure",
			undefined,
		],
		[
			'<button id="o" aria-controls="missing d">x</button><dialog id="d"></dialog>',
			"dialog",
			undefined,
		],
		[
			'<button id="o" aria-controls="d">x</button><div id="d" role="alertdialog"></div>',
			"dialog",
			undefined,
		],
		[
			'<button id="o" aria-controls="d">x</button><div id="d" role=" Dialog "></div>',
			"dialog",
			undefined,
		],
		[
			'<button id="o" aria-controls="d" aria-expanded="false">x</button><div id="d"></div>',
			"disclosure",
			undefined,
		],
		['<button id="o" role="tab" aria-haspopup="dialog">x</button>', "tab", undefined],
		[
			'<button id="o" role="tab" aria-haspopup="dialog">x</button>',
			"dialog",
			["disclosure", "dialog"],
		],
		[
			'<button id="o" aria-haspopup="dialog" aria-expanded="false">x</button>',
			"disclosure",
			["disclosure"],
		],
		['<button id="o" aria-haspopup="dialog">x</button>', "disclosure", ["disclosure", "tab"]],
		['<button id="o" aria-haspopup="dialog">x</button>', null, ["tab"]],
		['<button id="o">x</button>', null, ["dialog"]],
	])("takes %s for a %s with kinds %j", (html, kind, kinds) => {
		document.body.innerHTML = html;

		expect(controlKind(byId("o"), kinds)).toBe(kind);
	});
});

describe("dialogGroupKey", () => {
	function keyOf(html: string): string {
		document.body.innerHTML = html;

		return dialogGroupKey(byId("o"));
	}

	it("is the ids the opener names, digits replaced, so every opener of one dialog shares it", () => {
		expect(keyOf('<button id="o" aria-controls="help">x</button>')).toBe("@dialog|#help");
		expect(keyOf('<a id="o" class="footer-link" commandfor="help">x</a>')).toBe("@dialog|#help");
		expect(
			keyOf('<button id="o" aria-controls="modal-12 help" commandfor="modal-3">x</button>'),
		).toBe("@dialog|#help modal-#");
	});

	it("falls back to the structure for an opener that names nothing", () => {
		document.body.innerHTML =
			'<div class="bar"><button id="o" class="help-2" aria-haspopup="dialog">x</button></div>';

		expect(dialogGroupKey(byId("o"))).toBe(`@dialog|${groupKey(byId("o"))}`);
		expect(dialogGroupKey(byId("o"))).toBe("@dialog|button||dialog|help-#|div|bar|");
	});
});

describe("locateScript with dialogs", () => {
	const OPENER =
		'<button id="o" type="button" aria-haspopup="dialog" aria-controls="help">Help</button>';

	function locateDialog(html: string, kind: ControlKind | null = null) {
		document.body.innerHTML = html;

		return locateScript("#o", STASH_KEY, kind);
	}

	it("detects a dialog opener when no kind is asked for, with the dialog's group key", () => {
		expect(locateDialog(`${OPENER}<dialog id="help">Help</dialog>`)).toEqual({
			found: "one",
			trigger: {
				selector: "#o",
				html: expect.stringContaining('aria-haspopup="dialog"'),
				name: "Help",
				groupKey: "@dialog|#help",
				role: "button",
				kind: "dialog",
			},
			ineligible: null,
		});
	});

	it("takes the kind it is asked for over the markup", () => {
		expect(locateDialog(OPENER, "disclosure")).toMatchObject({
			trigger: { kind: "disclosure", groupKey: groupKey(byId("o")) },
			ineligible: "not-collapsed",
		});
		expect(locateDialog('<button id="o" type="button">Help</button>', "dialog")).toMatchObject({
			trigger: { kind: "dialog" },
			ineligible: null,
		});
	});

	it.each<[string, string, IneligibleReason | null]>([
		["its dialog is closed", `${OPENER}<dialog id="help">Help</dialog>`, null],
		["it names nothing", '<button id="o" type="button" aria-haspopup="dialog">Help</button>', null],
		[
			"it has aria-expanded true",
			'<button id="o" type="button" aria-haspopup="dialog" aria-expanded="true">Help</button>',
			"already-open",
		],
		["its dialog is open", `${OPENER}<dialog id="help" open>Help</dialog>`, "already-open"],
		[
			"the dialog its commandfor names is shown",
			'<button id="o" commandfor="help" command="show-modal">Help</button><dialog id="help" open>Help</dialog>',
			"already-open",
		],
		[
			"it is hidden with aria-expanded true",
			'<button id="o" hidden aria-haspopup="dialog" aria-expanded="true">Help</button>',
			"already-open",
		],
		["it is hidden", '<button id="o" hidden aria-haspopup="dialog">Help</button>', "hidden"],
		["it is disabled", '<button id="o" disabled aria-haspopup="dialog">Help</button>', "disabled"],
		[
			"it submits a form",
			'<form><button id="o" aria-haspopup="dialog">Help</button></form>',
			"submits-form",
		],
		["it links away", '<a id="o" href="/help" aria-haspopup="dialog">Help</a>', "navigating-link"],
	])("gives an opener %s %s", (_name, html, reason) => {
		expect(locateDialog(html)).toMatchObject({ ineligible: reason });
	});
});

describe("dialog state", () => {
	it("reads the dialog the opener names while it is rendered, and aria-expanded", () => {
		document.body.innerHTML =
			'<button id="o" aria-haspopup="dialog" aria-controls="help">Help</button><dialog id="help"><p>Help</p></dialog>';
		locateScript("#o", STASH_KEY, null);
		snapshotScript(STASH_KEY);

		expect(stateScript(STASH_KEY)).toEqual({
			active: null,
			surfaceRendered: false,
			surfaceId: "help",
			popups: 0,
		});

		(byId("help") as HTMLDialogElement).showModal();
		byId("o").setAttribute("aria-expanded", "true");

		expect(stateScript(STASH_KEY)).toEqual({
			active: "true",
			surfaceRendered: true,
			surfaceId: "help",
			popups: 0,
		});
	});

	it("takes the last dialog rendered since the snapshot when the named one is not rendered", () => {
		document.body.innerHTML =
			'<button id="o" aria-haspopup="dialog" aria-controls="gone">Help</button><div id="later" role="dialog" hidden>Later</div>';
		locateScript("#o", STASH_KEY, null);
		snapshotScript(STASH_KEY);

		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: null, surfaceId: null });

		const first = mountDialog("first");
		const second = mountDialog("second");
		second.hidden = true;

		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: true, surfaceId: "first" });

		second.hidden = false;

		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: true, surfaceId: "second" });

		first.remove();
		second.remove();
		byId("later").hidden = false;

		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: true, surfaceId: "later" });
	});

	it.each<[string, string, string]>([
		[
			"a dialog its aria-controls names over an element before it",
			'<button id="o" aria-haspopup="dialog" aria-controls="toolbar help">Help</button>',
			"help",
		],
		[
			"the element its commandfor names over a non-dialog its aria-controls names",
			'<button id="o" aria-controls="toolbar" commandfor="help" command="show-modal">Help</button>',
			"help",
		],
		[
			"a dialog its aria-controls names over the element its commandfor names",
			'<button id="o" aria-controls="help" commandfor="toolbar">Help</button>',
			"help",
		],
		[
			"the first element its aria-controls names, dialog or not, with nothing better",
			'<button id="o" aria-haspopup="dialog" aria-controls="missing toolbar">Help</button>',
			"toolbar",
		],
	])("takes %s", (_name, opener, surfaceId) => {
		document.body.innerHTML = `${opener}<div id="toolbar">Tools</div><dialog id="help"><p>Help</p></dialog>`;
		const located = locateScript("#o", STASH_KEY, "dialog");
		snapshotScript(STASH_KEY);

		expect(located).toMatchObject({ ineligible: surfaceId === "help" ? null : "already-open" });
		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceId });

		if (surfaceId === "help") {
			(byId("help") as HTMLDialogElement).showModal();

			expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: true, surfaceId: "help" });
		}
	});

	it("never takes a dialog rendered at the snapshot, such as a chat widget, for the surface", () => {
		document.body.innerHTML =
			'<button id="o" type="button">Help</button><div id="chat" role="dialog" aria-label="Chat">Chat</div>';
		locateScript("#o", STASH_KEY, "dialog");
		const before = snapshotScript(STASH_KEY);

		expect(before.surfaceRendered).toBeNull();
		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: null, surfaceId: null });

		mountDialog("help");

		expect(stateScript(STASH_KEY)).toMatchObject({ surfaceRendered: true, surfaceId: "help" });
	});
});

describe("verifyScript for a dialog", () => {
	const PAGE = `
		<input id="search">
		<div id="app"><button id="o" type="button" aria-haspopup="dialog">Help</button></div>
		<div id="chat" role="dialog" aria-label="Chat">Chat</div>`;

	function prepare(html = PAGE) {
		document.body.innerHTML = html;
		byId("search").focus();
		locateScript("#o", STASH_KEY, null);

		return snapshotScript(STASH_KEY);
	}

	it("finds nothing changed, a dialog shown at the snapshot included", () => {
		const before = prepare();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("notices a dialog rendered since the snapshot until it is hidden or gone", () => {
		const before = prepare();
		const dialog = mountDialog("help");

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["dialog"]);

		dialog.hidden = true;

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);

		dialog.remove();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("notices the dialog the opener names still open, and has no panel check", () => {
		const before = prepare(
			'<input id="search"><button id="o" aria-controls="help">Help</button><dialog id="help">Help</dialog>',
		);
		(byId("help") as HTMLDialogElement).show();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["dialog"]);

		(byId("help") as HTMLDialogElement).close();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("notices aria-expanded left changed", () => {
		const before = prepare();
		byId("o").setAttribute("aria-expanded", "true");

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["expanded"]);
	});

	it.each<[string, () => void]>([
		["inert", () => byId("app").setAttribute("inert", "")],
		["aria-hidden", () => byId("app").setAttribute("aria-hidden", "true")],
		["data-aria-hidden", () => byId("chat").setAttribute("data-aria-hidden", "true")],
		["aria-hidden removed", () => byId("chat").removeAttribute("aria-hidden")],
		[
			"body overflow-y",
			() => {
				document.body.style.overflowY = "hidden";
			},
		],
		[
			"html pointer-events",
			() => {
				document.documentElement.style.pointerEvents = "none";
			},
		],
	])("notices %s left on the page behind the dialog", (_name, lock) => {
		const before = prepare(`${PAGE.replace('role="dialog"', 'role="dialog" aria-hidden="false"')}`);
		lock();

		try {
			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["background"]);
		} finally {
			document.body.removeAttribute("style");
			document.documentElement.removeAttribute("style");
		}
	});

	describe("the child of body that holds the dialog", () => {
		const MODAL_PAGE = `${PAGE}
			<div id="modal" class="modal" hidden><div class="modal-dialog"><p>Help</p></div></div>
			<div id="layer"></div>`;

		/** Show `#modal` as a dialog, as Bootstrap does, and read the state while it is open. */
		function openModal(): void {
			byId("modal").hidden = false;
			byId("modal").setAttribute("role", "dialog");
			stateScript(STASH_KEY);
		}

		/** Hide `#modal` and mark it aria-hidden, as Bootstrap and Micromodal do on closing. */
		function hideModal(): void {
			byId("modal").hidden = true;
			byId("modal").removeAttribute("role");
			byId("modal").setAttribute("aria-hidden", "true");
		}

		it("is not counted as a lock when the dialog hides it", () => {
			const before = prepare(MODAL_PAGE);
			openModal();
			hideModal();

			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
		});

		it("is remembered after the dialog leaves the document, and the rest of the page still checked", () => {
			const before = prepare(MODAL_PAGE);
			const dialog = mountDialog("help");
			byId("layer").append(dialog);
			stateScript(STASH_KEY);
			dialog.remove();
			byId("layer").setAttribute("aria-hidden", "true");

			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);

			byId("app").setAttribute("inert", "");

			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["background"]);
		});

		it("is only left out once a read found the dialog rendered, and forgotten on the next locate", () => {
			const before = prepare(MODAL_PAGE);
			byId("modal").setAttribute("aria-hidden", "true");

			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual(["background"]);

			byId("modal").removeAttribute("aria-hidden");
			openModal();
			hideModal();
			locateScript("#o", STASH_KEY, null);
			const again = snapshotScript(STASH_KEY);
			byId("modal").removeAttribute("aria-hidden");

			expect(verifyScript(STASH_KEY, again, TOLERANCE_PX)).toEqual(["background"]);
		});
	});

	it("ignores elements added since the snapshot and recorded ones no longer in the document", () => {
		const before = prepare();
		const portal = document.createElement("div");
		portal.setAttribute("aria-hidden", "true");
		portal.setAttribute("inert", "");
		document.body.append(portal);
		byId("app").setAttribute("inert", "");
		byId("app").remove();

		expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});

	it("reports in order, the URL last", () => {
		const before = prepare();
		byId("o").setAttribute("aria-expanded", "true");
		mountDialog("help");
		byId("app").setAttribute("aria-hidden", "true");
		byId("o").focus();
		window.scrollTo(0, SCROLLED_PX);
		history.pushState(null, "", "#help");

		try {
			expect(verifyScript(STASH_KEY, before, TOLERANCE_PX)).toEqual([
				"expanded",
				"dialog",
				"background",
				"focus",
				"scroll",
				"url",
			]);
		} finally {
			history.replaceState(null, "", before.url);
		}
	});
});

describe("dismissScript", () => {
	/** Locate and snapshot `#o` as a dialog opener, then show the dialog `#d` its click would open. */
	function openDialog(html: string): string[] {
		document.body.innerHTML = html;
		const clicked: string[] = [];
		document.addEventListener("click", (event) => clicked.push((event.target as Element).id));
		// A dialog form's submission would otherwise go to the page.
		document.addEventListener("submit", (event) => event.preventDefault());
		locateScript("#o", STASH_KEY, "dialog");
		snapshotScript(STASH_KEY);
		byId("d").hidden = false;

		return clicked;
	}

	const dialog = (inside: string) =>
		`<button id="o" type="button" aria-haspopup="dialog" aria-controls="d">Help</button><div id="d" role="dialog" hidden><p>Help</p>${inside}</div>`;

	it("closes the surface with native-close only when it is an open dialog element", () => {
		document.body.innerHTML =
			'<button id="o" commandfor="d" command="show-modal">Help</button><dialog id="d"><p>Help</p></dialog>';
		locateScript("#o", STASH_KEY, null);
		snapshotScript(STASH_KEY);
		const native = byId("d") as HTMLDialogElement;
		native.showModal();

		expect(dismissScript(STASH_KEY, "native-close", DISMISS_PATTERN)).toBe(true);
		expect(native.open).toBe(false);
		expect(dismissScript(STASH_KEY, "native-close", DISMISS_PATTERN)).toBe(false);

		openDialog(dialog(""));

		expect(dismissScript(STASH_KEY, "native-close", DISMISS_PATTERN)).toBe(false);
	});

	it("clicks the trigger with expanded-trigger only while it is in the document and expanded", () => {
		const clicked = openDialog(dialog(""));

		expect(dismissScript(STASH_KEY, "expanded-trigger", DISMISS_PATTERN)).toBe(false);

		byId("o").setAttribute("aria-expanded", "false");

		expect(dismissScript(STASH_KEY, "expanded-trigger", DISMISS_PATTERN)).toBe(false);

		byId("o").setAttribute("aria-expanded", "true");

		expect(dismissScript(STASH_KEY, "expanded-trigger", DISMISS_PATTERN)).toBe(true);
		expect(clicked).toEqual(["o"]);

		byId("o").remove();

		expect(dismissScript(STASH_KEY, "expanded-trigger", DISMISS_PATTERN)).toBe(false);
		expect(clicked).toEqual(["o"]);
	});

	it.each<[string, string]>([
		["a Close button", '<button id="x" type="button">Close</button>'],
		[
			"an icon button named Close dialog",
			'<button id="x" type="button" aria-label="Close dialog"><svg></svg></button>',
		],
		["an input button named Cancel", '<input id="x" type="button" value="Cancel">'],
		["a role=button named ×", '<span id="x" role="button" tabindex="0">×</span>'],
		[
			"a data-bs-dismiss icon button",
			'<button id="x" type="button" class="btn-close" data-bs-dismiss="modal"></button>',
		],
		[
			"a data-dismiss fragment link named Close",
			'<a id="x" href="#" data-dismiss="modal">Close</a>',
		],
		[
			"a data-a11y-dialog-hide element named Close dialog",
			'<div id="x" data-a11y-dialog-hide aria-label="Close dialog">×</div>',
		],
		["a data-micromodal-close element with no name", '<span id="x" data-micromodal-close></span>'],
		[
			"a close command button",
			'<button id="x" type="button" command="Close" commandfor="d"></button>',
		],
		[
			"a request-close command button",
			'<button id="x" type="button" command="request-close" commandfor="d"></button>',
		],
		[
			"a dialog form's submit button",
			'<form method="DIALOG"><button id="x">Cancel</button></form>',
		],
		[
			"a submit button sent to a dialog",
			'<form method="post"><button id="x" formmethod="dialog">Cancel</button></form>',
		],
		[
			"the first of two, in document order",
			'<button id="x" type="button">Dismiss</button><button id="y" type="button">Close</button>',
		],
		[
			"a Cancel hook after a Delete hook",
			'<button id="y" type="button" data-bs-dismiss="modal">Delete</button><button id="x" type="button" data-bs-dismiss="modal">Cancel</button>',
		],
	])("clicks %s with dismiss-control", (_name, inside) => {
		const clicked = openDialog(dialog(inside));

		expect(dismissScript(STASH_KEY, "dismiss-control", DISMISS_PATTERN)).toBe(true);
		expect(clicked).toEqual(["x"]);
	});

	it.each<[string, string]>([
		[
			"only Delete account and a submit button",
			'<button id="x" type="button">Delete account</button><form method="post"><button id="y">Close</button></form>',
		],
		["a link away", '<a id="x" href="/elsewhere" role="button">Cancel</a>'],
		[
			"a link away with a dismiss hook",
			'<a id="x" href="/elsewhere" data-dismiss="modal">Close</a>',
		],
		[
			"only a hook named Delete",
			'<button id="x" type="button" data-bs-dismiss="modal">Delete</button>',
		],
		["only a hook named OK", '<button id="x" type="button" data-micromodal-close>OK</button>'],
		[
			"only a hook named in another language",
			'<button id="x" type="button" data-a11y-dialog-hide>Schließen</button>',
		],
		[
			"only a close command button named Send",
			'<button id="x" type="button" command="close">Send</button>',
		],
		["a submit button of a GET form", '<form><input id="x" type="submit" value="Cancel"></form>'],
		[
			"a dialog form's button sent elsewhere",
			'<form method="dialog"><button id="x" formmethod="post">Cancel</button></form>',
		],
		[
			"a dialog form's reset button",
			'<form method="dialog"><button id="x" type="reset">Cancel</button></form>',
		],
		[
			"a form method that only looks like dialog",
			'<form method=" dialog"><button id="x">Cancel</button></form>',
		],
		["a hidden Close button", '<button id="x" type="button" hidden>Close</button>'],
		["a disabled Close button", '<button id="x" type="button" disabled>Close</button>'],
		[
			"an aria-disabled Close button",
			'<button id="x" type="button" aria-disabled="true">Close</button>',
		],
		["a Close account button", '<button id="x" type="button">Close account</button>'],
		["a Close label that is not button-like", '<span id="x">Close</span>'],
	])("clicks nothing in a dialog with %s", (_name, inside) => {
		const clicked = openDialog(dialog(inside));

		expect(dismissScript(STASH_KEY, "dismiss-control", DISMISS_PATTERN)).toBe(false);
		expect(clicked).toEqual([]);
	});

	it("looks only inside the surface", () => {
		const clicked = openDialog(
			`<button id="x" type="button">Close</button>${dialog("")}`.replace(
				'role="dialog" hidden>',
				'role="dialog" hidden data-bs-dismiss="modal">',
			),
		);

		expect(dismissScript(STASH_KEY, "dismiss-control", DISMISS_PATTERN)).toBe(false);
		expect(clicked).toEqual([]);
	});
});

describe("discoverScript with dialogs", () => {
	const ALL: readonly ControlKind[] = ["disclosure", "tab", "dialog"];

	function discoverKinds(
		html: string,
		kinds: readonly ControlKind[] = ALL,
		options: { previous?: Record<string, string>; exclude?: string } = {},
	): DiscoveredPage {
		document.body.innerHTML = html;

		return discoverScript(
			SKIP_LIMIT,
			DEFAULT_RISKY_NAME_PATTERN,
			options.exclude ?? [],
			options.previous ?? {},
			HEADING_MAX,
			kinds,
			8,
		);
	}

	const opener = (id: string, extra = "", name = id) =>
		`<button id="${id}" type="button" aria-haspopup="dialog" ${extra}>${name}</button>`;

	it("leaves openers out for each reason, in order of the checks", () => {
		vi.mocked(getSelector).mockImplementation((element) =>
			element instanceof Element && element.id === "shared" ? "button" : realGetSelector(element),
		);
		document.body.innerHTML = `
			${opener("excluded", "hidden")}
			<div id="host"></div>
			${opener("hidden", 'hidden aria-expanded="true"', "Delete account")}
			${opener("disabled", 'disabled aria-expanded="true"')}
			<input id="checkable" type="checkbox" aria-haspopup="dialog">
			<input id="text" type="text" aria-haspopup="dialog">
			<a id="link" href="/help" aria-haspopup="dialog">Help</a>
			<form><button id="submit" aria-haspopup="dialog">Help</button></form>
			${opener("risky", 'aria-expanded="true"', "Delete account")}
			${opener("open", 'aria-expanded="true"')}
			${opener("shown", 'aria-controls="chat"')}
			<div id="chat" role="dialog">Chat</div>
			${opener("shared")}
			${opener("eligible")}`;
		byId("host").attachShadow({ mode: "open" }).innerHTML = opener("shadow");
		const page = discoverScript(
			SKIP_LIMIT,
			DEFAULT_RISKY_NAME_PATTERN,
			"#excluded",
			{},
			HEADING_MAX,
			ALL,
			8,
		);

		expect(page.skipped.map(({ reason }) => reason)).toEqual<DiscoverySkipReason[]>([
			"excluded",
			"in-shadow-root",
			"hidden",
			"disabled",
			"checkable",
			"text-entry",
			"navigating-link",
			"submits-form",
			"risky-name",
			"already-open",
		]);
		expect(page.skippedCounts).toEqual({
			excluded: 1,
			"in-shadow-root": 1,
			hidden: 1,
			disabled: 1,
			checkable: 1,
			"text-entry": 1,
			"navigating-link": 1,
			"submits-form": 1,
			"risky-name": 1,
			"already-open": 2,
			"no-unique-selector": 1,
		});
		expect(page.skipped.every(({ kind }) => kind === "dialog")).toBe(true);
		expect(page.groups.map(({ kind, name }) => [kind, name])).toEqual([["dialog", "eligible"]]);
		expect(page.found).toBe(13);
		expect(page.eligible).toBe(1);
	});

	it("groups every opener of one dialog together, however each is built", () => {
		const page = discoverKinds(`
			<header><button class="nav-cta" type="button" aria-haspopup="dialog" aria-controls="newsletter">Subscribe</button></header>
			<main>
				<button type="button" aria-controls="newsletter">Get updates</button>
				<p><a href="#" class="inline" aria-controls="newsletter" aria-haspopup="dialog">Sign up</a></p>
				<button commandfor="newsletter" command="show-modal">Join</button>
				<div class="card"><button class="card-cta" commandfor="newsletter" command="show-modal">Join us</button></div>
			</main>
			<footer><button aria-haspopup="dialog" commandfor="newsletter" aria-expanded="false">Newsletter</button></footer>
			<dialog id="newsletter"><p>Newsletter</p></dialog>`);

		expect(page.groups).toEqual([
			expect.objectContaining({ kind: "dialog", key: "@dialog|#newsletter", size: 6 }),
		]);
		expect(page.found).toBe(6);
	});

	it("keeps a dialog group's previous representative", () => {
		const html = ["Help 1", "Help 2", "Help 3"]
			.map((name) => opener(name.replace(" ", "-"), 'aria-controls="help"', name))
			.join("");
		const names = ["Help 1", "Help 2", "Help 3"];
		const kept = names.find((name) => name !== lowestHash(names))!;

		expect(discoverKinds(html).groups[0]?.name).toBe(lowestHash(names));
		expect(
			discoverKinds(html, ALL, { previous: { [signatureHash("@dialog|#help")]: kept } }).groups[0]
				?.name,
		).toBe(kept);
	});

	it("claims an opener with aria-expanded once, as a dialog, and leaves it to the disclosure pass without dialogs", () => {
		const html = opener("both", 'aria-expanded="false"', "Help");
		const withDialogs = discoverKinds(html);

		expect(withDialogs.groups.map(({ kind, name }) => [kind, name])).toEqual([["dialog", "Help"]]);
		expect(withDialogs.found).toBe(1);
		expect(withDialogs.skipped).toEqual([]);
		expect(discoverKinds(html, ["tab", "dialog"]).groups).toHaveLength(1);

		const disclosuresOnly = discoverKinds(html, ["disclosure", "tab"]);

		expect(disclosuresOnly.groups).toEqual([]);
		expect(disclosuresOnly.found).toBe(1);
		expect(disclosuresOnly.skipped).toEqual([
			expect.objectContaining({ kind: "disclosure", reason: "opens-dialog" }),
		]);
	});

	it("takes the opener in the disclosure page as a dialog and changes nothing else", () => {
		document.body.innerHTML = DISCOVERY_PAGE;
		withShadowTrigger();
		const before = discoverScript(SKIP_LIMIT, DEFAULT_RISKY_NAME_PATTERN, [], {}, HEADING_MAX);
		const after = discoverScript(
			SKIP_LIMIT,
			DEFAULT_RISKY_NAME_PATTERN,
			[],
			{},
			HEADING_MAX,
			ALL,
			8,
		);

		expect(after.groups.filter(({ kind }) => kind === "disclosure")).toEqual(before.groups);
		expect(after.groups.filter(({ kind }) => kind === "dialog")).toEqual([
			expect.objectContaining({ name: "Help", key: `@dialog|${groupKey(byId("dialog"))}` }),
		]);
		expect(after.skipped).toEqual(before.skipped.filter(({ reason }) => reason !== "opens-dialog"));
		expect(after.found).toBe(before.found);
		expect(after.eligible).toBe(before.eligible + 1);
	});
});

describe("serialised dialog scripts", () => {
	it("run from their own source, as the page receives them", async () => {
		const [locate, snapshot, state, settle, dismiss, verify] = [
			locateScript,
			snapshotScript,
			stateScript,
			settleSurfaceScript,
			dismissScript,
			verifyScript,
		].map((script) => new Function(`return (${script.toString()});`)());
		document.body.innerHTML =
			'<input id="search"><div id="app"><button id="o" type="button" aria-haspopup="dialog">Help</button></div>';
		byId("search").focus();

		expect(locate("#o", STASH_KEY, null).trigger.kind).toBe("dialog");
		const before = snapshot(STASH_KEY);
		mountDialog("help", '<button id="close" type="button">Close</button>');
		byId("app").setAttribute("aria-hidden", "true");
		byId("close").addEventListener("click", () => {
			byId("help").remove();
			byId("app").removeAttribute("aria-hidden");
		});
		await settle(STASH_KEY, 0);
		expect(state(STASH_KEY)).toMatchObject({ surfaceRendered: true, surfaceId: "help" });
		expect(verify(STASH_KEY, before, TOLERANCE_PX)).toEqual(["dialog", "background"]);
		expect(dismiss(STASH_KEY, "native-close", DISMISS_PATTERN)).toBe(false);
		expect(dismiss(STASH_KEY, "dismiss-control", DISMISS_PATTERN)).toBe(true);
		expect(verify(STASH_KEY, before, TOLERANCE_PX)).toEqual([]);
	});
});
