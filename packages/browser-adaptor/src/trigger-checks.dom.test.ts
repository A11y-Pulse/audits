// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { navigatesAway, submitsForm, triggerName, triggerRole } from "./trigger-checks.js";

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
