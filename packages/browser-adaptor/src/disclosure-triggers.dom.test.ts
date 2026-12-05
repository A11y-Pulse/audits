// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withHelpers } from "./compose.js";
import * as triggers from "./trigger-checks.js";

// Use local names so the test runner preserves helper references in the serialized script.
const { DEFAULT_RISKY_NAME_PATTERN, DISCLOSURE_TRIGGER_HELPERS, findDisclosureTriggers } = triggers;

function find(options: triggers.DisclosureTriggerOptions = {}) {
	const found = findDisclosureTriggers(options);

	return {
		eligible: found.eligible.map((element) => element.id),
		skipped: found.skipped.map(({ element, reason }) => [element.id, reason]),
	};
}

beforeEach(() => {
	// happy-dom does no layout. An element is laid out here unless it, or an ancestor, is `hidden`.
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
		const size = this.closest("[hidden]") ? 0 : 10;

		return { x: 0, y: 0, left: 0, top: 0, right: size, bottom: size, width: size, height: size };
	} as () => DOMRect);
});

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

describe("findDisclosureTriggers", () => {
	it("finds aria-expanded triggers in document order", () => {
		document.body.innerHTML = `
			<button id="faq" type="button" aria-expanded="false" aria-controls="faq-panel">FAQ</button>
			<div id="faq-panel" hidden>Answers</div>
			<ul role="menubar">
				<li><a id="more" href="#" role="menuitem" tabindex="-1" aria-expanded="true">More</a></li>
			</ul>
			<div id="custom" role="button" tabindex="0" aria-expanded="false">Custom</div>
		`;

		expect(find()).toEqual({ eligible: ["faq", "more", "custom"], skipped: [] });
	});

	it("leaves native details and select alone", () => {
		document.body.innerHTML = `
			<details aria-expanded="false"><summary aria-expanded="false">More</summary>Text</details>
			<select aria-expanded="false"><option aria-expanded="false">One</option></select>
		`;

		expect(find()).toEqual({ eligible: [], skipped: [] });
	});

	it("takes a button with only aria-controls for a trigger only when asked to and its target is not on show", () => {
		document.body.innerHTML = `
			<button id="hidden-target" type="button" aria-controls="a">Show</button>
			<div id="a" hidden></div>
			<button id="shown-target" type="button" aria-controls="b">Sort</button>
			<div id="b"></div>
			<button id="no-target" type="button" aria-controls="nowhere">Broken</button>
			<button id="tab" type="button" role="tab" aria-controls="c">Tab</button>
			<div id="c" hidden></div>
			<button id="dialog-opener" type="button" aria-haspopup="dialog" aria-controls="d">Open</button>
			<div id="d" hidden></div>
			<p id="paragraph" aria-controls="e">Text</p>
			<div id="e" hidden></div>
		`;

		expect(find().eligible).toEqual([]);
		expect(find({ includeControlsOnly: true }).eligible).toEqual(["hidden-target"]);
	});

	it("finds triggers inside open shadow roots, in document order", () => {
		document.body.innerHTML = `
			<button id="before" type="button" aria-expanded="false">Before</button>
			<div id="host"></div>
			<button id="after" type="button" aria-expanded="false">After</button>
		`;

		const root = (document.getElementById("host") as HTMLElement).attachShadow({ mode: "open" });

		root.innerHTML = `<button id="inner" type="button" aria-expanded="false">Menu</button>`;

		expect(find().eligible).toEqual(["before", "inner", "after"]);
	});

	it("skips triggers it must not or cannot operate, with the reason", () => {
		document.body.innerHTML = `
			<button id="hidden" type="button" aria-expanded="false" hidden>Menu</button>
			<button id="disabled" type="button" aria-expanded="false" disabled>Off</button>
			<button id="aria-disabled" type="button" aria-expanded="false" aria-disabled="true">Off</button>
			<div inert><button id="inert" type="button" aria-expanded="false">Inert</button></div>
			<fieldset disabled><button id="in-fieldset" type="button" aria-expanded="false">Off</button></fieldset>
			<input id="checkbox" type="checkbox" aria-expanded="false">
			<input id="combobox" role="combobox" aria-expanded="false">
			<div role="tree"><div id="treeitem" role="treeitem" tabindex="0" aria-expanded="false">Node</div></div>
			<a id="link" href="/other" aria-expanded="false">Other</a>
			<form>
				<button id="submit" aria-expanded="false">Save</button>
				<button id="plain" type="button" aria-expanded="false">Options</button>
			</form>
			<li id="container" aria-expanded="false"><button type="button">Section</button></li>
		`;

		expect(find()).toEqual({
			eligible: ["plain"],
			skipped: [
				["hidden", "hidden"],
				["disabled", "disabled"],
				["aria-disabled", "disabled"],
				["inert", "disabled"],
				["in-fieldset", "disabled"],
				["checkbox", "checkable"],
				["combobox", "text-entry"],
				["treeitem", "composite-item"],
				["link", "navigating-link"],
				["submit", "submits-form"],
				["container", "state-on-container"],
			],
		});
	});

	it("skips a risky name with the default pattern, and operates it with none", () => {
		document.body.innerHTML = `<button id="delete" type="button" aria-expanded="false">Delete account</button>`;

		expect(find({ riskyNamePattern: DEFAULT_RISKY_NAME_PATTERN })).toEqual({
			eligible: [],
			skipped: [["delete", "risky-name"]],
		});
		expect(find({ riskyNamePattern: null })).toEqual({ eligible: ["delete"], skipped: [] });
	});

	it.each([
		["#shipping", ["returns"], [["shipping", "excluded"]]],
		["button", ["shipping", "returns"], []],
		["#missing", ["shipping", "returns"], []],
		["[", ["shipping", "returns"], []],
		[
			["#shipping", "#returns"],
			[],
			[
				["shipping", "excluded"],
				["returns", "excluded"],
			],
		],
		[["#missing", "#returns"], ["shipping"], [["returns", "excluded"]]],
		[["button", "#shipping"], ["returns"], [["shipping", "excluded"]]],
		[["[", "#returns"], ["shipping"], [["returns", "excluded"]]],
	])("excludes a trigger only when %j identifies it uniquely", (exclude, eligible, skipped) => {
		document.body.innerHTML = `
			<button id="shipping" type="button" aria-expanded="false">Shipping</button>
			<button id="returns" type="button" aria-expanded="false">Returns</button>
		`;

		expect(find({ exclude })).toEqual({ eligible, skipped });
	});

	it("needs nothing but DISCLOSURE_TRIGGER_HELPERS once composed", () => {
		document.body.innerHTML = `
			<button id="faq" type="button" aria-expanded="false">FAQ</button>
			<button id="delete" type="button" aria-expanded="false">Delete account</button>
		`;

		const composed = withHelpers(DISCLOSURE_TRIGGER_HELPERS, (pattern: string) => {
			const found = findDisclosureTriggers({ riskyNamePattern: pattern });

			return [found.eligible.length, found.skipped.length];
		});
		const standalone = new Function(`return (${composed.toString()});`)();

		expect(standalone(DEFAULT_RISKY_NAME_PATTERN)).toEqual([1, 1]);
	});
});
