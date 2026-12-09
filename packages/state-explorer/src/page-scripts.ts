import * as dom from "@a11y-pulse/browser-adaptor/dom";
import type {
	ActivationTarget,
	ControlKind,
	DiscoveredPage,
	DiscoverySkipReason,
	DismissStep,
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
	excludedElements,
	findDisclosureTriggers,
	getSelector,
	isCheckableControl,
	isDisabledControl,
	isShown,
	isTextEntryControl,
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

/** What a dialog can lock behind it, as it was at the snapshot. */
type Background = {
	/** Each element child of `body`, held by reference, with its `lockOf`. */
	children: { element: Element; lock: string }[];
	/** `rootLocks`. */
	roots: string;
};

type ExplorerStash = {
	trigger: HTMLElement | null;
	/** The kind the trigger was located as. */
	kind: ControlKind;
	/** What puts the trigger back: for a tab, the tab that was selected when it was located. */
	restorer: HTMLElement | null;
	focused: Element | null;
	/** For a dialog, the dialog elements rendered at the snapshot. None of them is its surface. */
	shownDialogs: Element[];
	/** For a dialog, what it could lock behind it, as at the snapshot. */
	background: Background | null;
	/** For a dialog, the child of `body` that held it when it was last read as rendered. */
	dialogRoot: Element | null;
	/** Puts back, in reverse, each thing the popup guard changed. */
	unguard?: (() => void)[];
	popups: number;
};

/** The explorer's state on `window[stashKey]`, created on first use. */
function explorerStash(stashKey: string): ExplorerStash {
	const store = window as unknown as Record<string, ExplorerStash | undefined>;
	store[stashKey] ??= {
		trigger: null,
		kind: "disclosure",
		restorer: null,
		focused: null,
		shownDialogs: [],
		background: null,
		dialogRoot: null,
		popups: 0,
	};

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

/** The tab's tablist: its nearest ancestor whose explicit role is `tablist`. Calls `ariaRole`. */
function tablistOf(tab: Element): Element | null {
	for (let ancestor = tab.parentElement; ancestor; ancestor = ancestor.parentElement) {
		if (ariaRole(ancestor) === "tablist") {
			return ancestor;
		}
	}

	return null;
}

/**
 * The tablist's tabs in document order: the tabs inside it whose own tablist it is, so a nested
 * tablist's tabs are left out. Calls `ariaRole` and `tablistOf`.
 */
function tabsOf(tablist: Element): Element[] {
	return Array.from(tablist.querySelectorAll("[role]")).filter(
		(element) => ariaRole(element) === "tab" && tablistOf(element) === tablist,
	);
}

/**
 * The one other tab of the tab's tablist with `aria-selected="true"`. Null when it has no tablist,
 * or the tablist has no such tab or more than one. Calls `ariaRole`, `tablistOf` and `tabsOf`.
 */
function selectedTabOf(tab: Element): Element | null {
	const tablist = tablistOf(tab);
	const selected = tablist
		? tabsOf(tablist).filter(
				(other) => other !== tab && other.getAttribute("aria-selected") === "true",
			)
		: [];

	return selected.length === 1 ? selected[0]! : null;
}

/** Whether the element is a `<dialog>` or has the explicit role `dialog` or `alertdialog`. Calls `ariaRole`. */
function isDialogElement(element: Element): boolean {
	const role = ariaRole(element);

	return element.localName === "dialog" || role === "dialog" || role === "alertdialog";
}

/** The main document's dialog elements, in document order. Calls `ariaRole` and `isDialogElement`. */
function dialogElements(): Element[] {
	return Array.from(document.querySelectorAll("dialog, [role]")).filter((element) =>
		isDialogElement(element),
	);
}

/**
 * The element a dialog opener names: the first `aria-controls` id that resolves to a dialog
 * element, else the element its `commandfor` names, else the first `aria-controls` id that
 * resolves. Calls `ariaRole` and `isDialogElement`.
 */
function referencedDialog(trigger: Element | null): Element | null {
	const commandFor = trigger?.getAttribute("commandfor");
	const controlled = (trigger?.getAttribute("aria-controls") ?? "").split(/\s+/).flatMap((id) => {
		const element = id ? document.getElementById(id) : null;

		return element ? [element] : [];
	});

	return (
		controlled.find((element) => isDialogElement(element)) ??
		(commandFor ? document.getElementById(commandFor) : null) ??
		controlled[0] ??
		null
	);
}

/**
 * Whether the element's markup says it opens a dialog: `aria-haspopup="dialog"`, a `<button>` with
 * `command="show-modal"` whose `commandfor` names a `<dialog>`, or an `aria-controls` id that names
 * a dialog element. Calls `ariaRole` and `isDialogElement`.
 */
function opensDialog(element: Element): boolean {
	const lowered = (name: string): string | undefined =>
		element.getAttribute(name)?.trim().toLowerCase();
	const commandFor = element.getAttribute("commandfor");

	if (lowered("aria-haspopup") === "dialog") {
		return true;
	}

	if (
		element.localName === "button" &&
		commandFor &&
		lowered("command") === "show-modal" &&
		document.getElementById(commandFor)?.localName === "dialog"
	) {
		return true;
	}

	return (element.getAttribute("aria-controls") ?? "").split(/\s+/).some((id) => {
		const target = id ? document.getElementById(id) : null;

		return target !== null && isDialogElement(target);
	});
}

/**
 * Whether a dialog opener's dialog is open already: it has `aria-expanded="true"`, or the element
 * it names is rendered. Calls `ariaRole`, `isDialogElement`, `referencedDialog` and `isRendered`.
 */
function dialogOpenAlready(trigger: Element): boolean {
	const referenced = referencedDialog(trigger);

	return (
		trigger.getAttribute("aria-expanded") === "true" ||
		(referenced !== null && isRendered(referenced))
	);
}

/** What a dialog sets to hide or lock the element, as one string: `inert`, `aria-hidden`, `data-aria-hidden`. */
function lockOf(element: Element): string {
	return JSON.stringify([
		element.hasAttribute("inert"),
		element.getAttribute("aria-hidden"),
		element.getAttribute("data-aria-hidden"),
	]);
}

/**
 * What a dialog sets to stop scrolling or pointing, as one string: the computed `overflow-x`,
 * `overflow-y` and `pointer-events` of `html` and `body`.
 */
function rootLocks(): string {
	const LOCK_PROPERTIES = ["overflow-x", "overflow-y", "pointer-events"];

	return JSON.stringify(
		[document.documentElement, document.body].map((root) => {
			const style = root ? getComputedStyle(root) : null;

			return LOCK_PROPERTIES.map((property) => style?.getPropertyValue(property) ?? null);
		}),
	);
}

/** What a dialog could lock behind it now. Calls `lockOf` and `rootLocks`. */
function backgroundOf(): Background {
	return {
		children: Array.from(document.body?.children ?? [], (element) => ({
			element,
			lock: lockOf(element),
		})),
		roots: rootLocks(),
	};
}

/**
 * Whether something `before` recorded is locked differently now: a child still in the document,
 * other than `dialogRoot`, or a root. Elements added since are not looked at, so a portal root left
 * behind is not a lock. Nor is the child that holds the dialog, which a library may hide as it hides
 * the dialog. Calls `lockOf` and `rootLocks`.
 */
function backgroundChanged(before: Background, dialogRoot: Element | null): boolean {
	return (
		rootLocks() !== before.roots ||
		before.children.some(
			({ element, lock }) =>
				element !== dialogRoot && element.isConnected && lockOf(element) !== lock,
		)
	);
}

/** The child of `body` that is or holds the element, or null outside `body`. */
function bodyChildOf(element: Element): Element | null {
	let child: Element | null = element;

	while (child && child.parentElement !== document.body) {
		child = child.parentElement;
	}

	return child;
}

/**
 * The kind the element's markup says it is, trying each of `kinds` in the order tab, dialog,
 * disclosure. A disclosure takes anything, so null only when `kinds` leaves it out. Calls
 * `ariaRole`, `isDialogElement` and `opensDialog`.
 */
export function controlKind(
	element: Element,
	kinds: readonly ControlKind[] = ["disclosure", "tab", "dialog"],
): ControlKind | null {
	if (kinds.includes("tab") && ariaRole(element) === "tab") {
		return "tab";
	}

	if (kinds.includes("dialog") && opensDialog(element)) {
		return "dialog";
	}

	return kinds.includes("disclosure") ? "disclosure" : null;
}

/**
 * What the trigger reveals: the first element its `aria-controls` names that exists in the live
 * document, else for a tab the tab panel whose `aria-labelledby` names the tab. A dialog's is the
 * element it names while that is rendered, else the last dialog element rendered that is not one
 * of `shownDialogs`, else the element it names. Calls `isRendered`, `controlledPanel`, `ariaRole`,
 * `isDialogElement`, `dialogElements` and `referencedDialog`.
 */
function surfaceOf(
	trigger: Element | null,
	kind: ControlKind,
	shownDialogs: readonly Element[] = [],
): Element | null {
	if (kind === "dialog") {
		const referenced = referencedDialog(trigger);

		if (referenced && isRendered(referenced)) {
			return referenced;
		}

		const opened = dialogElements().filter(
			(element) => isRendered(element) && !shownDialogs.includes(element),
		);

		return opened.at(-1) ?? referenced;
	}

	const controlled = controlledPanel(trigger);

	if (controlled || kind !== "tab" || !trigger?.id) {
		return controlled;
	}

	for (const panel of document.querySelectorAll("[aria-labelledby]")) {
		const labels = (panel.getAttribute("aria-labelledby") ?? "").split(/\s+/);

		if (ariaRole(panel) === "tabpanel" && labels.includes(trigger.id)) {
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
	const { trigger, kind, shownDialogs } = explorerStash(stashKey);
	const surface = surfaceOf(trigger, kind, shownDialogs);
	const state = kind === "tab" ? "aria-selected" : "aria-expanded";

	return {
		active: trigger?.isConnected ? trigger.getAttribute(state) : null,
		surfaceRendered: surface ? isRendered(surface) : null,
	};
}

/** What `readSurface` and the other state readers need, in the order they can be declared. */
const SURFACE_HELPERS = [
	explorerStash,
	isRendered,
	controlledPanel,
	ariaRole,
	isDialogElement,
	dialogElements,
	referencedDialog,
	surfaceOf,
	readSurface,
];

/**
 * Find the one element `selector` matches in the main document, say whether it may be explored as
 * a control of `kind`, or of the kind its markup says when `kind` is null, and stash it, its kind,
 * the focused element and, for a tab, the tab that puts it back.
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
		keyTokens,
		keyClasses,
		groupKey,
		tablistOf,
		tabsOf,
		selectedTabOf,
		tabGroupKey,
		isDialogElement,
		referencedDialog,
		opensDialog,
		dialogOpenAlready,
		dialogGroupKey,
		controlKind,
	],
	function locateScript(
		selector: string,
		stashKey: string,
		kind: ControlKind | null = "disclosure",
	): Located {
		const matches = document.querySelectorAll(selector);

		if (matches.length === 0) {
			return { found: "none" };
		}

		if (matches.length > 1) {
			return { found: "many", count: matches.length };
		}

		const trigger = matches[0] as HTMLElement;
		const locatedKind = kind ?? controlKind(trigger)!;
		const restorer = locatedKind === "tab" ? (selectedTabOf(trigger) as HTMLElement | null) : null;
		const stash = explorerStash(stashKey);
		stash.trigger = trigger;
		stash.kind = locatedKind;
		stash.restorer = restorer;
		stash.focused = document.activeElement;
		stash.shownDialogs = [];
		stash.background = null;
		stash.dialogRoot = null;

		/** Why the explorer may not activate the element, whatever its kind, or null. */
		const unusable = (element: HTMLElement): IneligibleReason | null => {
			if (!isRendered(element)) {
				return "hidden";
			}

			if (
				typeof element.click !== "function" ||
				element.matches(":disabled, [aria-disabled='true'], [inert], [inert] *")
			) {
				return "disabled";
			}

			if (submitsForm(element)) {
				return "submits-form";
			}

			return navigatesAway(element) ? "navigating-link" : null;
		};

		const reason = (): IneligibleReason | null => {
			switch (locatedKind) {
				case "tab":
					if (trigger.getAttribute("aria-selected") === "true") {
						return "already-selected";
					}

					return unusable(trigger) ?? (restorer && !unusable(restorer) ? null : "no-selected-tab");
				case "dialog":
					return dialogOpenAlready(trigger) ? "already-open" : unusable(trigger);
				default:
					return trigger.getAttribute("aria-expanded") !== "false"
						? "not-collapsed"
						: unusable(trigger);
			}
		};

		const keys: Record<ControlKind, (element: Element) => string> = {
			disclosure: groupKey,
			tab: tabGroupKey,
			dialog: dialogGroupKey,
		};

		return {
			found: "one",
			trigger: {
				selector,
				html: (trigger.cloneNode(false) as Element).outerHTML,
				name: triggerName(trigger),
				groupKey: keys[locatedKind](trigger),
				role: triggerRole(trigger),
				kind: locatedKind,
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

/**
 * The values restoration is checked against. For a dialog, also stash the dialog elements rendered
 * now and what it could lock, by reference.
 */
export const snapshotScript = withHelpers(
	[...SURFACE_HELPERS, lockOf, rootLocks, backgroundOf],
	function snapshotScript(stashKey: string): PageSnapshot {
		const stash = explorerStash(stashKey);

		if (stash.kind === "dialog") {
			stash.shownDialogs = dialogElements().filter((element) => isRendered(element));
			stash.background = backgroundOf();
		}

		return {
			...readSurface(stashKey),
			scrollX: window.scrollX,
			scrollY: window.scrollY,
			url: location.href,
			popups: explorerStash(stashKey).popups,
		};
	},
);

/**
 * Activate the stashed `target` from inside the page, if it is still in the document. A tab gets
 * a left-button press and release at its centre before the click, as some tabs select on
 * `mousedown` and have no click handler. Nothing is focused and no key is sent.
 */
export const activateScript = withHelpers(
	[explorerStash],
	function activateScript(stashKey: string, target: ActivationTarget): void {
		const { trigger, restorer, kind } = explorerStash(stashKey);
		const element = target === "trigger" ? trigger : restorer;

		if (!element?.isConnected) {
			return;
		}

		if (kind === "tab") {
			const box = element.getBoundingClientRect();
			const init = {
				bubbles: true,
				cancelable: true,
				composed: true,
				view: window,
				button: 0,
				clientX: box.left + box.width / 2,
				clientY: box.top + box.height / 2,
			};
			const pointer = { pointerId: 1, pointerType: "mouse", isPrimary: true };
			const Pointer = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;

			element.dispatchEvent(new Pointer("pointerdown", { ...init, ...pointer, buttons: 1 }));
			element.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
			element.dispatchEvent(new Pointer("pointerup", { ...init, ...pointer, buttons: 0 }));
			element.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));

			if (!element.isConnected) {
				return;
			}
		}

		element.click();
	},
);

/**
 * The trigger's state now, the id of its surface and how many popups have been stopped. A dialog
 * read as rendered has the child of `body` that holds it stashed, as it may be gone by the check.
 */
export const stateScript = withHelpers(
	[...SURFACE_HELPERS, bodyChildOf],
	function stateScript(stashKey: string): PageState {
		const stash = explorerStash(stashKey);
		const { trigger, kind, shownDialogs, popups } = stash;
		const surface = surfaceOf(trigger, kind, shownDialogs);
		const state = readSurface(stashKey);

		if (kind === "dialog" && surface && state.surfaceRendered) {
			stash.dialogRoot = bodyChildOf(surface);
		}

		return { ...state, surfaceId: surface?.id || null, popups };
	},
);

/**
 * Wait, a frame at a time and at most `limit` milliseconds, until the surface has content, is not
 * `aria-busy` and has no finite animation or transition running on it or inside it. A surface
 * scanned before its content mounts, or mid-fade, gives findings that are not there.
 */
export const settleSurfaceScript = withHelpers(
	SURFACE_HELPERS,
	async function settleSurfaceScript(stashKey: string, limit: number): Promise<void> {
		const until = performance.now() + limit;

		const settled = (): boolean => {
			const { trigger, kind, shownDialogs } = explorerStash(stashKey);
			const surface = surfaceOf(trigger, kind, shownDialogs);

			if (!surface) {
				return true;
			}

			if (
				(surface.firstElementChild === null && (surface.textContent ?? "").trim() === "") ||
				surface.getAttribute("aria-busy") === "true"
			) {
				return false;
			}

			return (
				typeof surface.getAnimations !== "function" ||
				!surface
					.getAnimations({ subtree: true })
					.some(
						(animation) =>
							animation.playState === "running" &&
							Number.isFinite(animation.effect?.getComputedTiming().endTime ?? 0),
					)
			);
		};

		while (!settled() && performance.now() < until) {
			// A page that is not being rendered never gets its frames.
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, until - performance.now());
				requestAnimationFrame(() => {
					clearTimeout(timer);
					resolve();
				});
			});
		}
	},
);

/**
 * Try `step` to close the stashed dialog and say whether it did anything. `native-close` closes the
 * surface if it is an open `<dialog>`. `expanded-trigger` clicks the trigger if it is still in the
 * document with `aria-expanded="true"`. `dismiss-control` clicks the first rendered, enabled element
 * inside the surface whose name `dismissNamePattern` matches and that is button-like or a dismiss
 * hook, or that is a dismiss hook with no name, as long as it does not link away and submits no
 * form but one whose method is `dialog`. A hook with any other name, such as Delete, is left alone.
 */
export const dismissScript = withHelpers(
	[...SURFACE_HELPERS, navigatesAway, submitsForm, triggerName, isDisabledControl],
	function dismissScript(stashKey: string, step: DismissStep, dismissNamePattern: string): boolean {
		const DISMISS_HOOKS =
			'[data-bs-dismiss="modal"], [data-dismiss="modal"], [data-a11y-dialog-hide], [data-micromodal-close]';
		const CLOSE_COMMANDS = ["close", "request-close"];
		const { trigger, kind, shownDialogs } = explorerStash(stashKey);
		const surface = surfaceOf(trigger, kind, shownDialogs);

		if (step === "native-close") {
			const dialog = surface as HTMLDialogElement | null;

			if (dialog?.localName !== "dialog" || typeof dialog.close !== "function" || !dialog.open) {
				return false;
			}

			dialog.close();

			return true;
		}

		if (step === "expanded-trigger") {
			if (!trigger?.isConnected || trigger.getAttribute("aria-expanded") !== "true") {
				return false;
			}

			trigger.click();

			return true;
		}

		const dismissName = new RegExp(dismissNamePattern, "i");
		// Matched as `button[command="close" i]` would be: lower-cased, not trimmed.
		const hook = (element: Element): boolean =>
			element.matches(DISMISS_HOOKS) ||
			(element.localName === "button" &&
				CLOSE_COMMANDS.includes(element.getAttribute("command")?.toLowerCase() ?? ""));
		const buttonLike = (element: Element): boolean =>
			element.localName === "button" ||
			ariaRole(element) === "button" ||
			(element instanceof HTMLInputElement && element.type === "button");

		/** Whether clicking it stays on the page: no link away, and no submission but to a dialog. */
		const safe = (element: Element): boolean => {
			if (navigatesAway(element)) {
				return false;
			}

			if (!submitsForm(element)) {
				return true;
			}

			const { form, type } = element as HTMLButtonElement | HTMLInputElement;
			const method = element.getAttribute("formmethod") ?? form?.getAttribute("method") ?? "";

			// Not trimmed, as the browser would not: " dialog" is a GET.
			return type !== "reset" && method.toLowerCase() === "dialog";
		};

		/** Whether its name says it dismisses: a dismiss name, or no name on an icon-only hook. */
		const dismisses = (element: Element): boolean => {
			const name = triggerName(element);

			return dismissName.test(name)
				? buttonLike(element) || hook(element)
				: name === "" && hook(element);
		};

		const control = Array.from(surface?.querySelectorAll("*") ?? []).find(
			(element): element is HTMLElement =>
				element instanceof HTMLElement &&
				isRendered(element) &&
				!isDisabledControl(element) &&
				safe(element) &&
				dismisses(element),
		);

		if (!control) {
			return false;
		}

		control.click();

		return true;
	},
);

/** Put the URL back without a navigation if the page changed it in the same document. */
export function restoreUrlScript(url: string): void {
	if (location.href !== url) {
		try {
			history.replaceState(history.state, "", url);
		} catch {}
	}
}

/**
 * Put the URL back. Focus the stashed element again without scrolling, or blur if nothing was
 * focused, then scroll back. Scrolls back once more after the next paint, as a smooth scroll the
 * page started can move one more frame after it is cut short.
 */
export const restoreFocusAndScrollScript = withHelpers(
	[explorerStash, nextPaintScript, restoreUrlScript],
	async function restoreFocusAndScrollScript(
		stashKey: string,
		scrollX: number,
		scrollY: number,
		url: string,
	): Promise<void> {
		const { focused } = explorerStash(stashKey);
		const scrollBack = () => window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });

		restoreUrlScript(url);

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

/**
 * Which of the snapshot's values, and the focused element, differ from before. A tab also differs
 * when its restorer is not selected. A dialog has no `panel` check: it differs when its surface or
 * any dialog element not rendered at the snapshot is rendered, or when what it could lock behind it
 * is locked differently, leaving out the child of `body` that held it.
 */
export const verifyScript = withHelpers(
	[...SURFACE_HELPERS, lockOf, rootLocks, backgroundChanged],
	function verifyScript(
		stashKey: string,
		before: PageSnapshot,
		tolerance: number,
	): RestoreMismatch[] {
		const { kind, restorer, focused, shownDialogs, background, dialogRoot } =
			explorerStash(stashKey);
		const now = readSurface(stashKey);
		const expectedFocus = focused ?? document.body;
		const mismatches: RestoreMismatch[] = [];

		if (kind === "tab") {
			if (
				now.active !== before.active ||
				!restorer?.isConnected ||
				restorer.getAttribute("aria-selected") !== "true"
			) {
				mismatches.push("selected");
			}
		} else if (now.active !== before.active) {
			mismatches.push("expanded");
		}

		if (kind !== "dialog") {
			if (now.surfaceRendered !== before.surfaceRendered) {
				mismatches.push("panel");
			}
		} else {
			if (
				now.surfaceRendered === true ||
				dialogElements().some((element) => isRendered(element) && !shownDialogs.includes(element))
			) {
				mismatches.push("dialog");
			}

			if (!background || backgroundChanged(background, dialogRoot)) {
				mismatches.push("background");
			}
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

		if (location.href !== before.url) {
			mismatches.push("url");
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

/** Tokens as one field of a group key: digit runs become `#`, then deduplicated and sorted. */
function keyTokens(tokens: readonly string[]): string {
	const DIGIT_RUN = /\d+/g;
	const DIGITS_PLACEHOLDER = "#";

	return [...new Set(tokens.map((token) => token.replace(DIGIT_RUN, DIGITS_PLACEHOLDER)))]
		.sort()
		.join(" ");
}

/** The element's classes as one field of a group key, build-hash classes left out. Calls `keyTokens`. */
function keyClasses(owner: Element | null): string {
	const GENERATED_CLASS_PATTERN = "(^|[-_])(?=[a-z0-9]*\\d)(?=[a-z0-9]*[a-z])[a-z0-9]{5,}$";
	const generated = new RegExp(GENERATED_CLASS_PATTERN, "i");

	return owner
		? keyTokens(Array.from(owner.classList).filter((token) => !generated.test(token)))
		: "";
}

/**
 * The structure a control shares with the others in its group: tag, role, `aria-haspopup`, classes,
 * the parent's tag and classes, and the `aria-controls` ids, with digits and build-hash classes left
 * out. Never the name or text. Calls `keyTokens` and `keyClasses`.
 */
export function groupKey(element: Element): string {
	const lowered = (value: string | null): string => (value ?? "").trim().toLowerCase();
	const parent = element.parentElement;

	return [
		element.localName,
		lowered(element.getAttribute("role")),
		lowered(element.getAttribute("aria-haspopup")),
		keyClasses(element),
		parent?.localName ?? "",
		keyClasses(parent),
		keyTokens((element.getAttribute("aria-controls") ?? "").split(/\s+/).filter(Boolean)),
	].join("|");
}

/**
 * A tab's group key: `@tab|`, then its tag and classes, its parent's, its tablist's, and its
 * position among the tablist's tabs, -1 with no tablist. Classes follow `groupKey`. Leaves out
 * `aria-controls`, which some libraries put on the selected tab alone. Calls `keyTokens`,
 * `keyClasses`, `ariaRole`, `tablistOf` and `tabsOf`.
 */
export function tabGroupKey(tab: Element): string {
	const parent = tab.parentElement;
	const tablist = tablistOf(tab);

	return [
		"@tab",
		tab.localName,
		keyClasses(tab),
		parent?.localName ?? "",
		keyClasses(parent),
		tablist?.localName ?? "",
		keyClasses(tablist),
		String(tablist ? tabsOf(tablist).indexOf(tab) : -1),
	].join("|");
}

/**
 * A dialog opener's group key: `@dialog|#` and the ids its `aria-controls` and `commandfor` name,
 * digits as in `groupKey`, so every opener of one dialog is one group. With no ids, `@dialog|` and
 * its `groupKey`. Calls `keyTokens`, `keyClasses` and `groupKey`.
 */
export function dialogGroupKey(element: Element): string {
	const ids = [
		...(element.getAttribute("aria-controls") ?? "").split(/\s+/),
		...(element.getAttribute("commandfor") ?? "").split(/\s+/),
	].filter(Boolean);

	return ids.length > 0 ? `@dialog|#${keyTokens(ids)}` : `@dialog|${groupKey(element)}`;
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
 * Find every control of `kinds` that is safe to explore, group them by their kind's group key and
 * choose each group's representative. An element goes to the first of `kinds` that detects it, in
 * the order tab, dialog, disclosure. Reads only: nothing is clicked, focused or stashed.
 */
export const discoverScript = withHelpers(
	[
		...DISCLOSURE_TRIGGER_HELPERS,
		getSelector,
		isRendered,
		keyTokens,
		keyClasses,
		groupKey,
		tablistOf,
		tabsOf,
		selectedTabOf,
		tabGroupKey,
		isDialogElement,
		referencedDialog,
		opensDialog,
		dialogOpenAlready,
		dialogGroupKey,
		controlKind,
		stableHash,
		signatureHash,
		placeOf,
	],
	function discoverScript(
		skipLimit: number,
		riskyNamePattern: string,
		exclude: string | readonly string[],
		previous: Record<string, string>,
		headingMax: number,
		kinds: readonly ControlKind[] = ["disclosure"],
		maxTabsPerTablist = Number.POSITIVE_INFINITY,
	): DiscoveredPage {
		type Member = { element: Element; selector: string; name: string; hash: number };
		const groups = new Map<string, { kind: ControlKind; members: Member[] }>();
		const reasons = new Map<Element, { kind: ControlKind; reason: DiscoverySkipReason }>();
		const everything = everyElement(document, []);
		const excluded = excludedElements(exclude);
		const riskyName = new RegExp(riskyNamePattern, "i");
		let found = 0;

		const uniqueSelector = (element: Element): string | null => {
			const selector = getSelector(element);

			try {
				const matches = document.querySelectorAll(selector);

				return matches.length === 1 && matches[0] === element ? selector : null;
			} catch {
				return null;
			}
		};

		/**
		 * Count the element as found and give its unique selector, or leave it out for `reason`, or
		 * for having no unique selector, and give null.
		 */
		const admit = (
			element: Element,
			kind: ControlKind,
			reason: DiscoverySkipReason | null,
		): string | null => {
			found += 1;
			const selector = reason === null ? uniqueSelector(element) : null;

			if (selector === null) {
				reasons.set(element, { kind, reason: reason ?? "no-unique-selector" });
			}

			return selector;
		};

		const join = (element: Element, kind: ControlKind, selector: string, key: string): void => {
			const name = triggerName(element);
			const group = groups.get(key) ?? { kind, members: [] };
			group.members.push({ element, selector, name, hash: stableHash(name) });
			groups.set(key, group);
		};

		if (kinds.includes("tab")) {
			const disabled = (element: Element): boolean =>
				isDisabledControl(element) || element.hasAttribute("data-disabled");
			const taken = new Map<Element, number>();

			const tabReason = (tab: Element): DiscoverySkipReason | null => {
				if (excluded.has(tab)) {
					return "excluded";
				}

				if (tab.getRootNode() !== document) {
					return "in-shadow-root";
				}

				if (!tablistOf(tab)) {
					return "no-tablist";
				}

				if (tab.getAttribute("aria-selected") === "true") {
					return "already-selected";
				}

				if (!isShown(tab)) {
					return "hidden";
				}

				if (disabled(tab)) {
					return "disabled";
				}

				if (navigatesAway(tab)) {
					return "navigating-link";
				}

				if (submitsForm(tab)) {
					return "submits-form";
				}

				if (riskyName.test(triggerName(tab))) {
					return "risky-name";
				}

				const restorer = selectedTabOf(tab);

				return restorer &&
					isShown(restorer) &&
					!disabled(restorer) &&
					!navigatesAway(restorer) &&
					!submitsForm(restorer)
					? null
					: "no-selected-tab";
			};

			for (const tab of everything) {
				if (controlKind(tab, kinds) !== "tab") {
					continue;
				}

				const selector = admit(tab, "tab", tabReason(tab));

				if (selector === null) {
					continue;
				}

				// Only tabs that pass every other check count towards their tablist's cap.
				const tablist = tablistOf(tab)!;
				const count = taken.get(tablist) ?? 0;

				if (count >= maxTabsPerTablist) {
					reasons.set(tab, { kind: "tab", reason: "tablist-cap" });

					continue;
				}

				taken.set(tablist, count + 1);
				join(tab, "tab", selector, tabGroupKey(tab));
			}
		}

		if (kinds.includes("dialog")) {
			// The disclosure pass's safety checks, from the same helpers, then the dialog's state.
			const dialogReason = (element: Element): DiscoverySkipReason | null => {
				if (excluded.has(element)) {
					return "excluded";
				}

				if (element.getRootNode() !== document) {
					return "in-shadow-root";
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

				if (navigatesAway(element)) {
					return "navigating-link";
				}

				if (submitsForm(element)) {
					return "submits-form";
				}

				if (riskyName.test(triggerName(element))) {
					return "risky-name";
				}

				return dialogOpenAlready(element) ? "already-open" : null;
			};

			for (const element of everything) {
				if (controlKind(element, kinds) !== "dialog") {
					continue;
				}

				const selector = admit(element, "dialog", dialogReason(element));

				if (selector !== null) {
					join(element, "dialog", selector, dialogGroupKey(element));
				}
			}
		}

		if (kinds.includes("disclosure")) {
			const triggers = findDisclosureTriggers({
				includeControlsOnly: false,
				riskyNamePattern,
				exclude,
			});
			const claimed = (element: Element): boolean => controlKind(element, kinds) === "disclosure";

			const disclosureReason = (element: Element): DiscoverySkipReason | null => {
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

			for (const { element, reason } of triggers.skipped.filter(({ element }) =>
				claimed(element),
			)) {
				found += 1;
				reasons.set(element, { kind: "disclosure", reason });
			}

			for (const element of triggers.eligible.filter(claimed)) {
				const selector = admit(element, "disclosure", disclosureReason(element));

				if (selector !== null) {
					join(element, "disclosure", selector, groupKey(element));
				}
			}
		}

		const order = new Map(everything.map((element, index) => [element, index]));
		const byOrder = (a: Element, b: Element): number => order.get(a)! - order.get(b)!;
		const left = [...reasons.keys()].sort(byOrder);
		const skippedCounts: Partial<Record<DiscoverySkipReason, number>> = {};

		for (const element of left) {
			const { reason } = reasons.get(element)!;
			skippedCounts[reason] = (skippedCounts[reason] ?? 0) + 1;
		}

		const representatives = [...groups].map(([key, { kind, members }]) => {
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

			return { kind, key, size: members.length, chosen };
		});

		representatives.sort((a, b) => byOrder(a.chosen.element, b.chosen.element));

		const openingTag = (element: Element): string =>
			(element.cloneNode(false) as Element).outerHTML;

		return {
			groups: representatives.map(({ kind, key, size, chosen }) => ({
				kind,
				key,
				size,
				selector: chosen.selector,
				html: openingTag(chosen.element),
				name: chosen.name,
				place: placeOf(chosen.element, headingMax),
			})),
			found,
			eligible: [...groups.values()].reduce((total, { members }) => total + members.length, 0),
			skippedCounts,
			skipped: left.slice(0, skipLimit).map((element) => ({
				kind: reasons.get(element)!.kind,
				selector: getSelector(element),
				html: openingTag(element),
				reason: reasons.get(element)!.reason,
			})),
		};
	},
);
