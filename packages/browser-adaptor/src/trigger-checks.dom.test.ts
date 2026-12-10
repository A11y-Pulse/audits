// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import {
	excludedElements,
	isCheckableControl,
	isDisabledControl,
	isStateOnContainer,
	isTextEntryControl,
	navigatesAway,
	submitsForm,
	triggerName,
	triggerRole,
} from "./trigger-checks.js";

function byId(id: string): Element {
	return document.getElementById(id) as Element;
}

afterEach(() => {
	document.body.innerHTML = "";
});

describe("navigatesAway", () => {
	it("is false for a fragment, an empty href and a javascript: href", () => {
		document.body.innerHTML = `
			<a id="hash" href="#faq">FAQ</a>
			<a id="empty" href="">Here</a>
			<a id="js" href="javascript:void(0)">Menu</a>
		`;

		expect(navigatesAway(byId("hash"))).toBe(false);
		expect(navigatesAway(byId("empty"))).toBe(false);
		expect(navigatesAway(byId("js"))).toBe(false);
	});

	it("is true for a link to another page, and for a control inside one", () => {
		document.body.innerHTML = `
			<a id="other" href="/other">Other</a>
			<a href="/more"><span id="inside" role="button" tabindex="0">More</span></a>
		`;

		expect(navigatesAway(byId("other"))).toBe(true);
		expect(navigatesAway(byId("inside"))).toBe(true);
	});

	it("is true for an image map area that leaves the page, and false for one that does not", () => {
		document.body.innerHTML = `
			<map name="regions">
				<area id="other" href="/other" alt="Other">
				<area id="hash" href="#north" alt="North">
			</map>
		`;

		expect(navigatesAway(byId("other"))).toBe(true);
		expect(navigatesAway(byId("hash"))).toBe(false);
	});

	it("is false for an element that is not in a link", () => {
		document.body.innerHTML = `<button id="plain" type="button">Options</button>`;

		expect(navigatesAway(byId("plain"))).toBe(false);
	});
});

describe("submitsForm", () => {
	it("is true for a button in a form with no type, and false with type=button", () => {
		document.body.innerHTML = `
			<form>
				<button id="untyped">Send</button>
				<button id="plain" type="button">Options</button>
			</form>
		`;

		expect(submitsForm(byId("untyped"))).toBe(true);
		expect(submitsForm(byId("plain"))).toBe(false);
	});

	it("is true for a reset button", () => {
		document.body.innerHTML = `<form><button id="reset" type="reset">Clear</button></form>`;

		expect(submitsForm(byId("reset"))).toBe(true);
	});

	it("is false for a button outside any form", () => {
		document.body.innerHTML = `<button id="loose">Send</button>`;

		expect(submitsForm(byId("loose"))).toBe(false);
	});

	it("is true for submit, image and reset inputs, and false for a button input", () => {
		document.body.innerHTML = `
			<form>
				<input id="submit" type="submit">
				<input id="image" type="image" alt="Go">
				<input id="reset" type="reset">
				<input id="button" type="button" value="Options">
			</form>
		`;

		expect(submitsForm(byId("submit"))).toBe(true);
		expect(submitsForm(byId("image"))).toBe(true);
		expect(submitsForm(byId("reset"))).toBe(true);
		expect(submitsForm(byId("button"))).toBe(false);
	});
});

describe("triggerName", () => {
	it("takes aria-labelledby first", () => {
		document.body.innerHTML = `
			<span id="word">Remove</span>
			<button id="trigger" type="button" aria-labelledby="word" aria-label="Options">Card</button>
		`;

		expect(triggerName(byId("trigger"))).toBe("Remove");
	});

	it("takes aria-label over the text", () => {
		document.body.innerHTML = `<button id="trigger" type="button" aria-label="Options">Delete</button>`;

		expect(triggerName(byId("trigger"))).toBe("Options");
	});

	it("falls back to the text, alt, value and title, with whitespace collapsed", () => {
		document.body.innerHTML = `
			<button id="text" type="button">Delete
				account</button>
			<button id="image" type="button"><img alt="Log out" src="x.png"></button>
			<input id="value" type="button" value="Order now">
			<button id="title" type="button" title="Unsubscribe"></button>
		`;

		expect(triggerName(byId("text"))).toBe("Delete account");
		expect(triggerName(byId("image"))).toBe("Log out");
		expect(triggerName(byId("value"))).toBe("Order now");
		expect(triggerName(byId("title"))).toBe("Unsubscribe");
	});
});

describe("triggerRole", () => {
	it.each([
		['<div role="tab">x</div>', "tab"],
		["<button>x</button>", "button"],
		['<input type="button" value="x">', "button"],
		['<a href="#x">x</a>', "link"],
		["<a>x</a>", null],
		["<div>x</div>", null],
	])("gives the role of %s", (html, role) => {
		document.body.innerHTML = html;

		expect(triggerRole(document.body.firstElementChild!)).toBe(role);
	});
});

describe("isDisabledControl", () => {
	it.each([
		['<button id="target" disabled>x</button>', true],
		['<div id="target" role="button" tabindex="0" aria-disabled="true">x</div>', true],
		['<div inert><button id="target">x</button></div>', true],
		['<fieldset disabled><button id="target">x</button></fieldset>', true],
		['<button id="target" aria-disabled="false">x</button>', false],
		['<fieldset><button id="target">x</button></fieldset>', false],
		['<div role="button" tabindex="0" id="target">x</div>', false],
	])("for %s, answers %s", (html, disabled) => {
		document.body.innerHTML = html;

		expect(isDisabledControl(byId("target"))).toBe(disabled);
	});
});

describe("isCheckableControl", () => {
	it.each([
		['<input id="target" type="checkbox">', true],
		['<input id="target" type="radio">', true],
		['<div id="target" role="checkbox" tabindex="0">x</div>', true],
		['<div id="target" role="radio" tabindex="0">x</div>', true],
		['<button id="target" role=" Switch ">x</button>', true],
		['<div id="target" role="menuitemcheckbox" tabindex="-1">x</div>', true],
		['<div id="target" role="menuitemradio" tabindex="-1">x</div>', true],
		['<input id="target" type="text" role="switch">', false],
		['<input id="target" type="button" value="x">', false],
		['<button id="target" aria-pressed="false">x</button>', false],
		['<div id="target" role="menuitem" tabindex="-1">x</div>', false],
	])("for %s, answers %s", (html, checkable) => {
		document.body.innerHTML = html;

		expect(isCheckableControl(byId("target"))).toBe(checkable);
	});
});

describe("isTextEntryControl", () => {
	it.each([
		['<input id="target">', true],
		['<input id="target" type="search">', true],
		['<textarea id="target"></textarea>', true],
		['<div id="target" role="combobox" tabindex="0">x</div>', true],
		['<button id="target" role="combobox">x</button>', true],
		['<div id="target" contenteditable="true">x</div>', true],
		['<div contenteditable="true"><span id="target">x</span></div>', true],
		['<input id="target" type="button" value="x">', false],
		['<input id="target" type="checkbox">', false],
		['<input id="target" type="radio">', false],
		['<button id="target">x</button>', false],
		['<div id="target" role="button" tabindex="0">x</div>', false],
	])("for %s, answers %s", (html, textEntry) => {
		document.body.innerHTML = html;

		expect(isTextEntryControl(byId("target"))).toBe(textEntry);
	});
});

describe("isStateOnContainer", () => {
	it.each([
		['<div id="target" aria-expanded="false"><button>x</button></div>', true],
		['<li id="target" aria-haspopup="dialog"><a href="#help">Help</a></li>', true],
		['<div id="target"><span tabindex="-1">x</span></div>', true],
		['<div id="target"><span contenteditable="true">x</span></div>', true],
		['<div id="target" tabindex="-1"><button>x</button></div>', false],
		['<div id="target" role="button" tabindex="0"><button>x</button></div>', false],
		['<button id="target"><span>x</span></button>', false],
		['<button id="target"><a href="#more">More</a></button>', false],
		['<a id="target" href="#x"><span>x</span></a>', false],
		['<div id="target"><a>no href</a><span>x</span></div>', false],
		['<div id="target">x</div>', false],
	])("for %s, answers %s", (html, container) => {
		document.body.innerHTML = html;

		expect(isStateOnContainer(byId("target"))).toBe(container);
	});
});

describe("excludedElements", () => {
	it.each<[string | string[] | undefined, string[]]>([
		[undefined, []],
		["#shipping", ["shipping"]],
		[
			["#shipping", "#returns"],
			["shipping", "returns"],
		],
		["button", []],
		[["[", "#missing", "#returns"], ["returns"]],
	])("for %j, gives the elements each selector matches alone", (exclude, ids) => {
		document.body.innerHTML = `
			<button id="shipping" type="button">Shipping</button>
			<button id="returns" type="button">Returns</button>
		`;

		expect(Array.from(excludedElements(exclude), (element) => element.id)).toEqual(ids);
	});
});
