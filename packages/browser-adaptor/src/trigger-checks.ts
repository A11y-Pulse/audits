import type { PageFunction } from "./adaptor.js";

/** Whether activating the element would follow a link to another document. */
export function navigatesAway(element: Element): boolean {
	const link = element.closest("a[href], area[href]");

	if (!link) {
		return false;
	}

	const href = (link.getAttribute("href") ?? "").trim();

	return !(href === "" || href.startsWith("#") || /^javascript:/i.test(href));
}

/** Whether activating the element would submit or reset its form. */
export function submitsForm(element: Element): boolean {
	if (element instanceof HTMLButtonElement) {
		return element.form !== null && element.type !== "button";
	}

	if (element instanceof HTMLInputElement) {
		return element.type === "submit" || element.type === "image" || element.type === "reset";
	}

	return false;
}

/** The trigger's name, near enough to match words in: labels first, then its own text. */
export function triggerName(element: Element): string {
	const root = element.getRootNode() as Document | ShadowRoot;
	let parts: string[] = [];

	for (const id of (element.getAttribute("aria-labelledby") ?? "").split(/\s+/)) {
		const label = id && typeof root.getElementById === "function" ? root.getElementById(id) : null;

		if (label) {
			parts.push(label.textContent ?? "");
		}
	}

	if (parts.join("").trim() === "") {
		parts = [element.getAttribute("aria-label") ?? ""];
	}

	if (parts.join("").trim() === "") {
		parts = [element.textContent ?? ""];

		for (const named of element.querySelectorAll("img[alt], [aria-label]")) {
			parts.push(named.getAttribute("alt") ?? named.getAttribute("aria-label") ?? "");
		}

		if (element instanceof HTMLInputElement) {
			parts.push(element.value);
		}

		parts.push(element.getAttribute("title") ?? "");
	}

	return parts.join(" ").replace(/\s+/g, " ").trim();
}

/**
 * Names not to activate, as the source of a case-insensitive pattern. A control that carries
 * `aria-expanded` but is named for an action that cannot be undone is left alone: what its handler
 * does cannot be known until it has run.
 */
export const DEFAULT_RISKY_NAME_PATTERN =
	"\\b(delete|remove|erase|log\\s?out|sign\\s?out|unsubscribe|pay|buy|purchase|send|order\\s+now|(place|confirm|complete|submit)\\s+(your\\s+|my\\s+)?order)\\b";

/** Why a trigger was found but left alone. */
export type DisclosureSkipReason =
	/** Matches the caller's `exclude` selector, so it is reserved for the caller. */
	| "excluded"
	/** Not rendered, so no one can operate it as the page stands. */
	| "hidden"
	/** Disabled, `aria-disabled` or inside inert content. */
	| "disabled"
	/** A link that would leave the page, or a control inside one. */
	| "navigating-link"
	/** A submit or reset button, which would send or clear its form. */
	| "submits-form"
	/** A checkbox, radio button or switch: operating it changes a value, and Enter in a native one submits its form. */
	| "checkable"
	/** Its name suggests an action that cannot be undone, such as "Delete account" or "Sign out". */
	| "risky-name"
	/** A text field or combobox, which opens by typing or arrow keys, not Enter. */
	| "text-entry"
	/** A tree item, grid row or similar, which expands with arrow keys inside its widget. */
	| "composite-item"
	/** Not focusable itself but wraps something that is: the state sits on a container. */
	| "state-on-container";

export type DisclosureTriggerOptions = {
	/** Also treat a button with `aria-controls`, no `aria-expanded` and a hidden target as a trigger. */
	includeControlsOnly?: boolean;
	/** Source of a case-insensitive pattern: a trigger whose name matches is skipped as `risky-name`. */
	riskyNamePattern?: string | null;
	/**
	 * A selector, or several, for triggers to skip as `excluded`. Each is resolved on its own and
	 * only applies when it matches exactly one element in the main document; one the page cannot
	 * parse matches nothing.
	 */
	exclude?: string | readonly string[];
};

export type FoundDisclosureTriggers = {
	/** In document order, shadow roots included. */
	eligible: Element[];
	skipped: { element: Element; reason: DisclosureSkipReason }[];
};

/** Every element under `root`, open shadow roots included, in document order, appended to `out`. */
export function everyElement(root: ParentNode, out: Element[]): Element[] {
	for (const element of root.querySelectorAll("*")) {
		out.push(element);

		if (element.shadowRoot) {
			everyElement(element.shadowRoot, out);
		}
	}

	return out;
}

/**
 * Whether the element is on show to the user. With `anywhere`, an element parked outside the
 * document still counts: only whether it is rendered at all is asked.
 */
export function isShown(element: Element, anywhere = false): boolean {
	const rect = element.getBoundingClientRect();

	if (rect.width <= 0 || rect.height <= 0) {
		return false;
	}

	// Parked off the top or either side of the document, where no scrolling reaches it.
	const pageWidth = Math.max(document.documentElement.scrollWidth, window.innerWidth);

	if (
		!anywhere &&
		(rect.right + window.scrollX <= 0 ||
			rect.bottom + window.scrollY <= 0 ||
			rect.left + window.scrollX >= pageWidth)
	) {
		return false;
	}

	if (typeof element.checkVisibility !== "function") {
		return true;
	}

	return element.checkVisibility({
		opacityProperty: true,
		visibilityProperty: true,
		// The older names, for engines that shipped before the rename.
		checkOpacity: true,
		checkVisibilityCSS: true,
	});
}

/** The explicit `role`, lower-cased, or null. */
export function ariaRole(element: Element): string | null {
	return element.getAttribute("role")?.trim().toLowerCase() || null;
}

/**
 * The trigger's explicit role, else the implicit role of the elements a trigger can be: `button`
 * for `<button>` and `<input type="button">`, `link` for `<a href>`. Otherwise null.
 */
export function triggerRole(element: Element): string | null {
	const explicit = ariaRole(element);

	if (explicit !== null) {
		return explicit;
	}

	if (
		element.localName === "button" ||
		(element instanceof HTMLInputElement && element.type === "button")
	) {
		return "button";
	}

	return element.localName === "a" && element.hasAttribute("href") ? "link" : null;
}

/** The elements the `aria-controls` ids resolve to, within the element's own root. */
export function controlledElements(element: Element): Element[] {
	const root = element.getRootNode() as Document | ShadowRoot;
	const found: Element[] = [];

	for (const id of (element.getAttribute("aria-controls") ?? "").split(/\s+/)) {
		const target = id && typeof root.getElementById === "function" ? root.getElementById(id) : null;

		if (target) {
			found.push(target);
		}
	}

	return found;
}

/** Whether the element is disabled, `aria-disabled`, inert or inside a disabled fieldset. */
export function isDisabledControl(element: Element): boolean {
	return (
		(element as HTMLButtonElement).disabled === true ||
		element.getAttribute("aria-disabled") === "true" ||
		element.closest("[inert]") !== null ||
		element.closest("fieldset[disabled]") !== null
	);
}

/**
 * Whether the element holds a checked state. Operating it changes the value, and Enter in a native
 * one submits its form. Calls `ariaRole`, which must be composed with it.
 */
export function isCheckableControl(element: Element): boolean {
	const CHECKABLE_ROLES = ["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"];

	if (element instanceof HTMLInputElement) {
		return element.type === "checkbox" || element.type === "radio";
	}

	const elementRole = ariaRole(element);

	return elementRole !== null && CHECKABLE_ROLES.includes(elementRole);
}

/**
 * Whether the element takes typed text, so it opens by typing or arrow keys, not Enter. Calls
 * `ariaRole`, which must be composed with it.
 */
export function isTextEntryControl(element: Element): boolean {
	if (ariaRole(element) === "combobox" || element instanceof HTMLTextAreaElement) {
		return true;
	}

	if (element instanceof HTMLInputElement) {
		return !["button", "checkbox", "radio"].includes(element.type);
	}

	return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * Whether the element only wraps a control: it is not focusable, has no `tabindex`, and holds
 * something focusable, so a state or hint on it sits on a container.
 */
export function isStateOnContainer(element: Element): boolean {
	const FOCUSABLE =
		"a[href],button,input,select,textarea,summary,[tabindex],[contenteditable=''],[contenteditable=true]";
	const focusable = element instanceof HTMLElement && element.tabIndex >= 0;

	return (
		!focusable && !element.hasAttribute("tabindex") && element.querySelector(FOCUSABLE) !== null
	);
}

/**
 * The elements `exclude` names. Each selector is resolved on its own and only counts when it matches
 * exactly one element in the main document; one the page cannot parse names nothing.
 */
export function excludedElements(exclude: string | readonly string[] | undefined): Set<Element> {
	const selectors: readonly (string | undefined)[] =
		typeof exclude === "string" ? [exclude] : (exclude ?? []);
	const excluded = new Set<Element>();

	for (const selector of selectors) {
		if (selector === undefined) {
			continue;
		}

		try {
			const matches = document.querySelectorAll(selector);

			if (matches.length === 1) {
				excluded.add(matches[0]!);
			}
		} catch {}
	}

	return excluded;
}

/**
 * Find the page's disclosure triggers, in document order, and sort them into those that are safe
 * to operate and those to leave alone, with the reason.
 *
 * A trigger is an element with `aria-expanded`. With `includeControlsOnly`, so is a button-like
 * element whose `aria-controls` names content that is not rendered. Native `<details>` and
 * `<select>` are not triggers.
 */
export function findDisclosureTriggers(
	options: DisclosureTriggerOptions = {},
): FoundDisclosureTriggers {
	const COMPOSITE_ITEM = new Set([
		"treeitem",
		"row",
		"gridcell",
		"columnheader",
		"rowheader",
		"option",
		"tab",
	]);
	const NOT_A_DISCLOSURE = new Set([
		"tab",
		"combobox",
		"scrollbar",
		"slider",
		"spinbutton",
		"textbox",
		"searchbox",
		"radio",
		"checkbox",
		"switch",
		"option",
		"treeitem",
		"row",
		"gridcell",
	]);
	const riskyName = options.riskyNamePattern ? new RegExp(options.riskyNamePattern, "i") : null;

	function isButtonLike(element: Element): boolean {
		const tag = element.localName;

		return (
			tag === "button" ||
			ariaRole(element) === "button" ||
			ariaRole(element) === "menuitem" ||
			(element instanceof HTMLInputElement && element.type === "button") ||
			(tag === "a" && !navigatesAway(element)) ||
			element.hasAttribute("tabindex")
		);
	}

	/** Whether `element` declares itself a disclosure trigger. */
	function isTrigger(element: Element): boolean {
		const tag = element.localName;

		if (tag === "details" || tag === "summary" || tag === "select" || tag === "option") {
			return false;
		}

		if (element.hasAttribute("aria-expanded")) {
			return true;
		}

		if (!options.includeControlsOnly || !element.hasAttribute("aria-controls")) {
			return false;
		}

		// With no expanded state, only a button whose target is not on show can be a disclosure.
		// A dialog's opener is not one: a dialog has no expanded state to report.
		const elementRole = ariaRole(element);
		const popup = element.getAttribute("aria-haspopup");

		if (
			(elementRole !== null && NOT_A_DISCLOSURE.has(elementRole)) ||
			popup === "dialog" ||
			!isButtonLike(element) ||
			isTextEntryControl(element)
		) {
			return false;
		}

		const targets = controlledElements(element);

		return targets.length > 0 && targets.every((target) => !isShown(target));
	}

	const excluded = excludedElements(options.exclude);

	function skipReason(element: Element): DisclosureSkipReason | null {
		if (excluded.has(element)) {
			return "excluded";
		}

		if (!isShown(element)) {
			return "hidden";
		}

		if (isDisabledControl(element)) {
			return "disabled";
		}

		if (isCheckableControl(element)) {
			return "checkable";
		}

		if (isTextEntryControl(element)) {
			return "text-entry";
		}

		const elementRole = ariaRole(element);

		if (elementRole !== null && COMPOSITE_ITEM.has(elementRole)) {
			return "composite-item";
		}

		if (navigatesAway(element)) {
			return "navigating-link";
		}

		if (submitsForm(element)) {
			return "submits-form";
		}

		if (riskyName?.test(triggerName(element))) {
			return "risky-name";
		}

		return isStateOnContainer(element) ? "state-on-container" : null;
	}

	const found: FoundDisclosureTriggers = { eligible: [], skipped: [] };

	for (const element of everyElement(document, [])) {
		if (!isTrigger(element)) {
			continue;
		}

		const reason = skipReason(element);

		if (reason === null) {
			found.eligible.push(element);
		} else {
			found.skipped.push({ element, reason });
		}
	}

	return found;
}

/** Every helper `findDisclosureTriggers` needs, itself included, to compose with `withHelpers`. */
export const DISCLOSURE_TRIGGER_HELPERS: PageFunction[] = [
	navigatesAway,
	submitsForm,
	triggerName,
	everyElement,
	isShown,
	ariaRole,
	triggerRole,
	controlledElements,
	isDisabledControl,
	isCheckableControl,
	isTextEntryControl,
	isStateOnContainer,
	excludedElements,
	findDisclosureTriggers,
];
