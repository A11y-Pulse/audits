import * as dom from "@a11y-pulse/browser-adaptor/dom";
import type {
	ActivationTarget,
	ControlKind,
	DiscoveredPage,
	DiscoverySkipReason,
	IneligibleReason,
	Located,
	PageSnapshot,
	PageState,
	Place,
	RestoreMismatch,
} from "./types.js";

// Use local names so the test runner preserves helper references in the serialized script.
const {
	ariaRole,
	DISCLOSURE_TRIGGER_HELPERS,
	everyElement,
	findDisclosureTriggers,
	getSelector,
	navigatesAway,
	nextPaintScript,
	submitsForm,
	triggerName,
	triggerRole,
	withHelpers,
} = dom;
/** cyrb53 over UTF-16 code units: a 53-bit hash that is the same on every run, engine and platform. */
export function stableHash(text: string): number {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;

	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ code, 2654435761);
		h2 = Math.imul(h2 ^ code, 1597334677);
	}

	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
	h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
	h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);

	return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * The signature's hash part: `stableHash(key)` as 14 lower-case hex digits. Closes over nothing but
 * `stableHash`, so it can run in the page.
 */
export function signatureHash(groupKey: string): string {
	const HEX_DIGITS = 14;
	const HEX = 16;

	return stableHash(groupKey).toString(HEX).padStart(HEX_DIGITS, "0");
}

type ExplorerStash = {
	trigger: HTMLElement | null;
	/** The kind the trigger was located as. */
	kind: ControlKind;
	focused: Element | null;
	/** Puts back, in reverse, each thing the popup guard changed. */
	unguard?: (() => void)[];
	popups: number;
};

/** The explorer's state on `window[stashKey]`, created on first use. */
function explorerStash(stashKey: string): ExplorerStash {
	const store = window as unknown as Record<string, ExplorerStash | undefined>;
	store[stashKey] ??= { trigger: null, kind: "disclosure", focused: null, popups: 0 };

	return store[stashKey];
}

/** Whether the element has a box on the page and is not made invisible. */
function isRendered(element: Element): boolean {
	const rect = element.getBoundingClientRect();

	if (rect.width <= 0 || rect.height <= 0) {
		return false;
	}

	return (
		typeof element.checkVisibility !== "function" ||
		element.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })
	);
}

/** The first element the trigger's `aria-controls` names that exists in the live document. */
function controlledPanel(trigger: Element | null): Element | null {
	for (const id of (trigger?.getAttribute("aria-controls") ?? "").split(/\s+/)) {
		const panel = id ? document.getElementById(id) : null;

		if (panel) {
			return panel;
		}
	}

	return null;
}

/**
 * Read the trigger's state attribute, null once it has left the document, and whether the surface
 * it reveals now is rendered. The surface is resolved afresh, so one mounted on opening is found.
 */
function readSurface(stashKey: string): Pick<PageSnapshot, "active" | "surfaceRendered"> {
	const { trigger } = explorerStash(stashKey);
	const surface = controlledPanel(trigger);

	return {
		active: trigger?.isConnected ? trigger.getAttribute("aria-expanded") : null,
		surfaceRendered: surface ? isRendered(surface) : null,
	};
}

/**
 * Find the one element `selector` matches in the main document, say whether it may be opened as a
 * control of `kind`, and stash it, its kind and the focused element.
 */
export const locateScript = withHelpers(
	[
		explorerStash,
		isRendered,
		navigatesAway,
		submitsForm,
		triggerName,
		ariaRole,
		triggerRole,
		groupKey,
	],
	function locateScript(
		selector: string,
		stashKey: string,
		kind: ControlKind = "disclosure",
	): Located {
		const matches = document.querySelectorAll(selector);

		if (matches.length === 0) {
			return { found: "none" };
		}

		if (matches.length > 1) {
			return { found: "many", count: matches.length };
		}

		const trigger = matches[0] as HTMLElement;
		const stash = explorerStash(stashKey);
		stash.trigger = trigger;
		stash.kind = kind;
		stash.focused = document.activeElement;

		const reason = (): IneligibleReason | null => {
			if (trigger.getAttribute("aria-expanded") !== "false") {
				return "not-collapsed";
			}

			if (!isRendered(trigger)) {
				return "hidden";
			}

			if (
				typeof trigger.click !== "function" ||
				trigger.matches(":disabled, [aria-disabled='true'], [inert], [inert] *")
			) {
				return "disabled";
			}

			if (submitsForm(trigger)) {
				return "submits-form";
			}

			return navigatesAway(trigger) ? "navigating-link" : null;
		};

		return {
			found: "one",
			trigger: {
				selector,
				html: (trigger.cloneNode(false) as Element).outerHTML,
				name: triggerName(trigger),
				groupKey: groupKey(trigger),
				role: triggerRole(trigger),
			},
			ineligible: reason(),
		};
	},
);

/**
 * Whether a link or form submission aimed by `element`, and `submitter` when it has one, opens
 * another browsing context.
 */
function opensWindow(element: Element, submitter: Element | null = null): boolean {
	const target =
		submitter?.getAttribute("formtarget") ??
		element.getAttribute("target") ??
		document.querySelector("base[target]")?.getAttribute("target") ??
		"";

	return !["", "_self", "_parent", "_top"].includes(target.trim().toLowerCase());
}

/**
 * Define `key` on `target` as `value`, keeping the flags it had, and return what puts it back
 * exactly: its own descriptor again, or nothing when it was inherited.
 */
function replaceProperty(target: object, key: string, value: unknown): () => void {
	const original = Object.getOwnPropertyDescriptor(target, key) ?? null;
	Object.defineProperty(target, key, {
		configurable: original?.configurable ?? true,
		enumerable: original?.enumerable ?? true,
		writable: original?.writable ?? true,
		value,
	});

	return () => {
		if (original) {
			Object.defineProperty(target, key, original);
		} else if (!Reflect.deleteProperty(target, key)) {
			throw new Error(`The page's ${key} could not be put back`);
		}
	};
}

/** Undo the popup guard's changes, latest first, then remove the stash. */
function unguard(stashKey: string): void {
	const stash = explorerStash(stashKey);

	try {
		for (const undo of (stash.unguard ?? []).reverse()) {
			undo();
		}
	} finally {
		delete (window as unknown as Record<string, unknown>)[stashKey];
	}
}

/**
 * Stop the page opening another window, counting each attempt: `window.open` opens nothing, and a
 * link activation or form submission aimed at another browsing context is cancelled, whether it
 * comes from a click, a submit event, `form.submit()` or `form.requestSubmit()`. Refuses to when an
 * exploration already holds the page.
 */
export const guardPopupsScript = withHelpers(
	[explorerStash, opensWindow, replaceProperty, unguard],
	function guardPopupsScript(stashKey: string): void {
		if (stashKey in window) {
			throw new Error("A disclosure exploration is already active on this page");
		}

		const stash = explorerStash(stashKey);
		const undo: (() => void)[] = [];
		stash.unguard = undo;

		const stopped = (event?: Event): void => {
			event?.preventDefault();
			stash.popups += 1;
		};

		const onClick = (event: MouseEvent): void => {
			const activated = event
				.composedPath()
				.find(
					(node): node is HTMLElement =>
						node instanceof HTMLElement && node.matches("a[href], area[href], button, input"),
				);

			if (!activated || event.defaultPrevented) {
				return;
			}

			if (activated.matches("a, area")) {
				if (opensWindow(activated) || event.ctrlKey || event.metaKey || event.shiftKey) {
					stopped(event);
				}

				return;
			}

			const { form, type } = activated as HTMLButtonElement | HTMLInputElement;

			if (form && ["submit", "image"].includes(type) && opensWindow(form, activated)) {
				stopped(event);
			}
		};

		const onSubmit = (event: Event): void => {
			const submitter = (event as SubmitEvent).submitter ?? null;

			if (event.target instanceof HTMLFormElement && opensWindow(event.target, submitter)) {
				stopped(event);
			}
		};

		try {
			undo.push(
				replaceProperty(window, "open", () => {
					stopped();

					return null;
				}),
			);

			const form = HTMLFormElement.prototype;
			const { submit, requestSubmit } = form;
			undo.push(
				replaceProperty(form, "submit", function (this: HTMLFormElement) {
					if (opensWindow(this)) {
						stopped();

						return;
					}

					submit.call(this);
				}),
			);

			if (typeof requestSubmit === "function") {
				undo.push(
					replaceProperty(
						form,
						"requestSubmit",
						function (this: HTMLFormElement, submitter?: HTMLElement | null) {
							if (opensWindow(this, submitter ?? null)) {
								stopped();

								return;
							}

							requestSubmit.call(this, submitter);
						},
					),
				);
			}

			window.addEventListener("click", onClick, true);
			window.addEventListener("submit", onSubmit, true);
			undo.push(() => {
				window.removeEventListener("click", onClick, true);
				window.removeEventListener("submit", onSubmit, true);
			});
		} catch (error) {
			unguard(stashKey);
			throw error;
		}
	},
);

/** The values restoration is checked against. */
export const snapshotScript = withHelpers(
	[explorerStash, isRendered, controlledPanel, readSurface],
	function snapshotScript(stashKey: string): PageSnapshot {
		return {
			...readSurface(stashKey),
			scrollX: window.scrollX,
			scrollY: window.scrollY,
			popups: explorerStash(stashKey).popups,
		};
	},
);

/** Click the stashed `target` from inside the page, if it is still in the document. */
export const activateScript = withHelpers(
	[explorerStash],
	function activateScript(stashKey: string, target: ActivationTarget): void {
		const { trigger } = explorerStash(stashKey);
		const element = target === "trigger" ? trigger : null;

		if (element?.isConnected) {
			element.click();
		}
	},
);

/** The trigger's state now, the id of its surface and how many popups have been stopped. */
export const stateScript = withHelpers(
	[explorerStash, isRendered, controlledPanel, readSurface],
	function stateScript(stashKey: string): PageState {
		const { trigger, popups } = explorerStash(stashKey);

		return {
			...readSurface(stashKey),
			surfaceId: controlledPanel(trigger)?.id ?? null,
			popups,
		};
	},
);

/**
 * Focus the stashed element again without scrolling, or blur if nothing was focused, then scroll
 * back. Scrolls back once more after the next paint, as a smooth scroll the page started can move
 * one more frame after it is cut short.
 */
export const restoreFocusAndScrollScript = withHelpers(
	[explorerStash, nextPaintScript],
	async function restoreFocusAndScrollScript(
		stashKey: string,
		scrollX: number,
		scrollY: number,
	): Promise<void> {
		const { focused } = explorerStash(stashKey);
		const scrollBack = () => window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });

		if (focused && focused !== document.body && focused instanceof HTMLElement) {
			focused.focus({ preventScroll: true });
		} else if (document.activeElement instanceof HTMLElement) {
			document.activeElement.blur();
		}

		scrollBack();
		await nextPaintScript();
		scrollBack();
	},
);

/** Which of the snapshot's values, and the focused element, differ from before. */
export const verifyScript = withHelpers(
	[explorerStash, isRendered, controlledPanel, readSurface],
	function verifyScript(
		stashKey: string,
		before: PageSnapshot,
		tolerance: number,
	): RestoreMismatch[] {
		const now = readSurface(stashKey);
		const expectedFocus = explorerStash(stashKey).focused ?? document.body;
		const mismatches: RestoreMismatch[] = [];

		if (now.active !== before.active) {
			mismatches.push("expanded");
		}

		if (now.surfaceRendered !== before.surfaceRendered) {
			mismatches.push("panel");
		}

		if ((document.activeElement ?? document.body) !== expectedFocus) {
			mismatches.push("focus");
		}

		if (
			Math.abs(window.scrollX - before.scrollX) > tolerance ||
			Math.abs(window.scrollY - before.scrollY) > tolerance
		) {
			mismatches.push("scroll");
		}

		return mismatches;
	},
);

/**
 * Put back everything the popup guard changed, remove the stash and say how many popups were
 * stopped in all.
 */
export const releaseScript = withHelpers(
	[explorerStash, unguard],
	function releaseScript(stashKey: string): number {
		const { popups } = explorerStash(stashKey);
		unguard(stashKey);

		return popups;
	},
);

/**
 * The structure a control shares with the others in its group: tag, role, `aria-haspopup`, classes,
 * the parent's tag and classes, and the `aria-controls` ids, with digits and build-hash classes left
 * out. Never the name or text.
 */
export function groupKey(element: Element): string {
	const GENERATED_CLASS_PATTERN = "(^|[-_])(?=[a-z0-9]*\\d)(?=[a-z0-9]*[a-z])[a-z0-9]{5,}$";
	const DIGIT_RUN = /\d+/g;
	const DIGITS_PLACEHOLDER = "#";
	const generated = new RegExp(GENERATED_CLASS_PATTERN, "i");
	const lowered = (value: string | null): string => (value ?? "").trim().toLowerCase();
	const pattern = (tokens: string[]): string =>
		[...new Set(tokens.map((token) => token.replace(DIGIT_RUN, DIGITS_PLACEHOLDER)))]
			.sort()
			.join(" ");
	const classes = (owner: Element | null): string =>
		owner ? pattern(Array.from(owner.classList).filter((token) => !generated.test(token))) : "";
	const parent = element.parentElement;

	return [
		element.localName,
		lowered(element.getAttribute("role")),
		lowered(element.getAttribute("aria-haspopup")),
		classes(element),
		parent?.localName ?? "",
		classes(parent),
		pattern((element.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean)),
	].join("|");
}

/**
 * The role of the element's nearest landmark and the text of the nearest heading before it within
 * that landmark (the whole document when there is none), cut to `headingMax` characters.
 */
export function placeOf(element: Element, headingMax: number): Place {
	const LANDMARK_ROLES = new Set([
		"banner",
		"complementary",
		"contentinfo",
		"form",
		"main",
		"navigation",
		"region",
		"search",
	]);
	const IMPLICIT_ROLES: Record<string, string> = {
		aside: "complementary",
		main: "main",
		nav: "navigation",
	};
	const SECTIONING = "article, aside, main, nav, section";
	const HEADINGS = "h1, h2, h3, h4, h5, h6, [role=heading]";

	const hasName = (candidate: Element): boolean => {
		if ((candidate.getAttribute("aria-label") ?? "").trim() !== "") {
			return true;
		}

		return (candidate.getAttribute("aria-labelledby") ?? "")
			.split(/\s+/)
			.some((id) => id !== "" && (document.getElementById(id)?.textContent ?? "").trim() !== "");
	};

	const landmarkRole = (candidate: Element): string | null => {
		const explicit = (candidate.getAttribute("role") ?? "").trim().toLowerCase().split(/\s+/)[0];

		if (explicit) {
			return LANDMARK_ROLES.has(explicit) ? explicit : null;
		}

		const tag = candidate.localName;

		if (tag === "header" || tag === "footer") {
			if (candidate.parentElement?.closest(SECTIONING)) {
				return null;
			}

			return tag === "header" ? "banner" : "contentinfo";
		}

		if (tag === "section" || tag === "form") {
			return hasName(candidate) ? (tag === "section" ? "region" : "form") : null;
		}

		return IMPLICIT_ROLES[tag] ?? null;
	};

	let landmark: Element | null = element.parentElement;

	while (landmark && landmarkRole(landmark) === null) {
		landmark = landmark.parentElement;
	}

	let heading: Element | null = null;

	for (const candidate of (landmark ?? document).querySelectorAll(HEADINGS)) {
		const before =
			candidate.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING &&
			!candidate.contains(element);

		if (!before) {
			break;
		}

		heading = candidate;
	}

	const text = (heading?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, headingMax);

	return { landmark: landmark ? landmarkRole(landmark) : null, heading: text || null };
}

/**
 * Find every collapsed disclosure that is safe to open, group them by `groupKey` and choose each
 * group's representative. Reads only: nothing is clicked, focused or stashed.
 */
export const discoverScript = withHelpers(
	[...DISCLOSURE_TRIGGER_HELPERS, getSelector, groupKey, stableHash, signatureHash, placeOf],
	function discoverScript(
		skipLimit: number,
		riskyNamePattern: string,
		exclude: string | readonly string[],
		previous: Record<string, string>,
		headingMax: number,
	): DiscoveredPage {
		const found = findDisclosureTriggers({ includeControlsOnly: false, riskyNamePattern, exclude });
		const reasons = new Map<Element, DiscoverySkipReason>(
			found.skipped.map(({ element, reason }) => [element, reason]),
		);
		type Member = { element: Element; selector: string; name: string; hash: number };
		const groups = new Map<string, Member[]>();

		const uniqueSelector = (element: Element): string | null => {
			const selector = getSelector(element);

			try {
				const matches = document.querySelectorAll(selector);

				return matches.length === 1 && matches[0] === element ? selector : null;
			} catch {
				return null;
			}
		};

		const extraReason = (element: Element): DiscoverySkipReason | null => {
			if (element.getRootNode() !== document) {
				return "in-shadow-root";
			}

			if (element.getAttribute("aria-expanded") !== "false") {
				return "not-collapsed";
			}

			return element.getAttribute("aria-haspopup")?.trim().toLowerCase() === "dialog"
				? "opens-dialog"
				: null;
		};

		for (const element of found.eligible) {
			const reason = extraReason(element);
			const selector = reason === null ? uniqueSelector(element) : null;

			if (selector === null) {
				reasons.set(element, reason ?? "no-unique-selector");

				continue;
			}

			const key = groupKey(element);
			const name = triggerName(element);
			const members = groups.get(key) ?? [];
			members.push({ element, selector, name, hash: stableHash(name) });
			groups.set(key, members);
		}

		const order = new Map(everyElement(document, []).map((element, index) => [element, index]));
		const byOrder = (a: Element, b: Element): number => order.get(a)! - order.get(b)!;
		const left = [...reasons.keys()].sort(byOrder);
		const skippedCounts: Partial<Record<DiscoverySkipReason, number>> = {};

		for (const element of left) {
			const reason = reasons.get(element)!;
			skippedCounts[reason] = (skippedCounts[reason] ?? 0) + 1;
		}

		const representatives = [...groups].map(([key, members]) => {
			const previousName = previous[signatureHash(key)];
			// Ties go to the first member in document order: `find` and the strict `<` keep the earliest.
			let chosen = members.find((member) => member.name === previousName);

			if (!chosen) {
				chosen = members[0]!;

				for (const member of members) {
					if (member.hash < chosen.hash) {
						chosen = member;
					}
				}
			}

			return { key, size: members.length, chosen };
		});

		representatives.sort((a, b) => byOrder(a.chosen.element, b.chosen.element));

		const openingTag = (element: Element): string =>
			(element.cloneNode(false) as Element).outerHTML;

		return {
			groups: representatives.map(({ key, size, chosen }) => ({
				key,
				size,
				selector: chosen.selector,
				html: openingTag(chosen.element),
				name: chosen.name,
				place: placeOf(chosen.element, headingMax),
			})),
			found: found.eligible.length + found.skipped.length,
			eligible: [...groups.values()].reduce((total, members) => total + members.length, 0),
			skippedCounts,
			skipped: left.slice(0, skipLimit).map((element) => ({
				selector: getSelector(element),
				html: openingTag(element),
				reason: reasons.get(element)!,
			})),
		};
	},
);
