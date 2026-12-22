import * as dom from "@a11y-pulse/browser-adaptor/dom";
import type {
	ActivationTarget,
	ControlKind,
	DialogFocusResult,
	DialogFocusTarget,
	DiscoveredPage,
	DiscoverySkipReason,
	DismissStep,
	IneligibleReason,
	Located,
	LocatedTrigger,
	PageSnapshot,
	PageState,
	Place,
	RestoreMismatch,
} from "./types.js";

// Use local names so the test runner preserves helper references in the serialized script.
const {
	ariaRole,
	controlledElements,
	DISCLOSURE_TRIGGER_HELPERS,
	everyElement,
	excludedElements,
	findDisclosureTriggers,
	getSelector,
	isCheckableControl,
	isDisabledControl,
	isShown,
	isStateOnContainer,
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
	/** For a tab, its tablist when it was located. */
	tablist: Element | null;
	/** For a tab, how many tabs its tablist had, and where the trigger and restorer were among them. */
	tabs: { count: number; trigger: number; restorer: number };
	/** For a tab, whether the restorer's panel was rendered at the snapshot. */
	restorerPanel: boolean;
	focused: Element | null;
	/** For a dialog, the dialog elements shown at the snapshot. None of them is its surface. */
	shownDialogs: Element[];
	/**
	 * For a dialog, those of `shownDialogs` still shown just before the first close step. Only one of
	 * these that is not shown afterwards can have been closed by a close step.
	 */
	stillShown: Element[];
	/** For a dialog, the elements matching `:popover-open` at the snapshot. */
	popovers: Element[];
	/** For a dialog, what it could lock behind it, as at the snapshot. */
	background: Background | null;
	/** For a dialog, the child of `body` that held it when it was last read as shown. */
	dialogRoot: Element | null;
	/** For a dialog, whether a read since the click has found it shown. */
	dialogSeen: boolean;
	/** For a dialog, whether its opener sat in a modal dialog at the snapshot, which Escape could close. */
	modalShown: boolean;
	dialogFocus?: {
		surface: Element;
		modality: DialogFocusResult["modality"];
		originalUrl: string;
		openedUrl: string;
		stops: Element[];
	};
	finishEnter?: () => boolean;
	/**
	 * The main document's elements other than the trigger that had `aria-expanded="true"` and were
	 * rendered at the snapshot. Opening the control can collapse one, as a one-open accordion does.
	 */
	others: Element[];
	/** Those of `others` clicked to expand them again. */
	reopened: HTMLElement[];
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
		tablist: null,
		tabs: { count: 0, trigger: -1, restorer: -1 },
		restorerPanel: false,
		focused: null,
		shownDialogs: [],
		stillShown: [],
		popovers: [],
		background: null,
		dialogRoot: null,
		dialogSeen: false,
		modalShown: false,
		others: [],
		reopened: [],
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

/**
 * The viewport's size less its scrollbars, which `innerWidth` and `innerHeight` count: a drawer
 * parked just past the right edge sits under a scrollbar that takes space. The root element gives
 * it, or `body` in quirks mode.
 */
function viewportSize(): { width: number; height: number } {
	const root =
		document.compatMode === "BackCompat" && document.body
			? document.body
			: document.documentElement;

	return { width: root.clientWidth, height: root.clientHeight };
}

/**
 * Whether a dialog element is on show: `isShown`, and when it or an ancestor is fixed, its box
 * overlaps the viewport, which a drawer parked below or beside it with a transform does not.
 * Calls `isShown` and `viewportSize`.
 */
function dialogShown(element: Element): boolean {
	if (!isShown(element)) {
		return false;
	}

	let fixed = false;

	for (let node: Element | null = element; node && !fixed; node = node.parentElement) {
		fixed = getComputedStyle(node).position === "fixed";
	}

	const viewport = viewportSize();
	const box = element.getBoundingClientRect();

	return (
		!fixed ||
		(box.right > 0 && box.bottom > 0 && box.left < viewport.width && box.top < viewport.height)
	);
}

/** Whether `data-disabled` disables the element, as Radix writes it: present, and not `"false"`. */
function dataDisabled(element: Element): boolean {
	const value = element.getAttribute("data-disabled");

	return value !== null && value !== "false";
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

/** A modal dialog on show, and whether it is a native one, matching `:modal`. */
type ShownModal = { dialog: Element; native: boolean };

/**
 * The modal dialogs shown now, in the main document and its open shadow roots, where consent tools
 * often render: the elements matching `:modal`, where the engine knows it, and the other shown
 * dialog elements with `aria-modal="true"`. Calls `everyElement`, `ariaRole`, `isDialogElement`,
 * `isShown`, `viewportSize` and `dialogShown`.
 */
function shownModals(): ShownModal[] {
	const elements = everyElement(document, []);
	const roots: ParentNode[] = [document];
	const native: Element[] = [];

	for (const element of elements) {
		if (element.shadowRoot) {
			roots.push(element.shadowRoot);
		}
	}

	for (const root of roots) {
		try {
			native.push(...Array.from(root.querySelectorAll(":modal")));
		} catch {}
	}

	const marked = elements.filter(
		(element) =>
			!native.includes(element) &&
			isDialogElement(element) &&
			element.getAttribute("aria-modal") === "true" &&
			dialogShown(element),
	);

	return [
		...native.map((dialog) => ({ dialog, native: true })),
		...marked.map((dialog) => ({ dialog, native: false })),
	];
}

/**
 * Whether the element is `container` or inside it as rendered: a slotted element counts as inside
 * its slot, and a shadow root as inside its host. So a control slotted into a dialog that a
 * component renders in its shadow root is inside that dialog.
 */
function renderedInside(container: Element, element: Element): boolean {
	let node: Node | null = element;

	while (node && node !== container) {
		const slot: Node | null = node instanceof Element ? node.assignedSlot : null;
		node = slot ?? (node instanceof ShadowRoot ? node.host : node.parentNode);
	}

	return node === container;
}

/** The child of `body` that holds the element, out of shadow roots to their hosts, or null. */
function topLevelOf(element: Element): Element | null {
	let node: Node | null = element;

	while (node && node.parentNode !== document.body) {
		node = node instanceof ShadowRoot ? node.host : node.parentNode;
	}

	return node instanceof Element ? node : null;
}

/**
 * Whether the modal dialog keeps a person from the element outside it. A native one always does.
 * One that only says `aria-modal="true"` does when the element is inert or under
 * `aria-hidden="true"`, when `html` or `body` takes no pointer events, or when what is at the centre
 * of the viewport is in the same child of `body` as the dialog, so the dialog or its backdrop
 * covers the middle of the page. A chat box in a corner marked modal blocks nothing. Calls
 * `viewportSize` and `topLevelOf`.
 */
function blocksPage(modal: ShownModal, element: Element): boolean {
	if (modal.native || element.closest("[inert], [aria-hidden='true']")) {
		return true;
	}

	const roots = [document.documentElement, document.body];

	if (roots.some((root) => root && getComputedStyle(root).pointerEvents === "none")) {
		return true;
	}

	const { width, height } = viewportSize();
	const centre = document.elementFromPoint(width / 2, height / 2);
	const top = topLevelOf(modal.dialog);

	return centre !== null && top !== null && topLevelOf(centre) === top;
}

/**
 * Whether a modal dialog is shown that the element is not inside and that blocks it. `modals` are
 * the modal dialogs shown, from `shownModals` unless given. Calls `renderedInside`, `topLevelOf`,
 * `blocksPage`, `shownModals` and what they call.
 */
function behindModal(element: Element, modals: readonly ShownModal[] = shownModals()): boolean {
	return modals.some(
		(modal) => !renderedInside(modal.dialog, element) && blocksPage(modal, element),
	);
}

/**
 * Why the explorer may not click the element, or null: it is not rendered, is behind a modal
 * dialog, has no `click` or is disabled, submits or resets a form, or has a link that leaves the
 * page. With `tab`, one that has `data-disabled`, is checkable or takes text counts as disabled.
 * Calls `isRendered`, `behindModal` and what it calls, `dataDisabled`, `isCheckableControl`,
 * `isTextEntryControl`, `submitsForm` and `navigatesAway`.
 */
function clickBlocker(element: Element, tab = false): IneligibleReason | null {
	if (!isRendered(element)) {
		return "hidden";
	}

	if (behindModal(element)) {
		return "behind-modal";
	}

	if (
		typeof (element as HTMLElement).click !== "function" ||
		element.matches(":disabled, [aria-disabled='true'], [inert], [inert] *") ||
		(tab && (dataDisabled(element) || isCheckableControl(element) || isTextEntryControl(element)))
	) {
		return "disabled";
	}

	if (submitsForm(element)) {
		return "submits-form";
	}

	return navigatesAway(element) ? "navigating-link" : null;
}

/**
 * Those of `elements` still in the document and rendered that no longer have
 * `aria-expanded="true"`. Calls `isRendered`.
 */
function collapsedSince(elements: readonly Element[]): Element[] {
	return elements.filter(
		(element) =>
			element.isConnected &&
			element.getAttribute("aria-expanded") !== "true" &&
			isRendered(element),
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
 * it names is shown. Calls `ariaRole`, `isDialogElement`, `referencedDialog`, `isShown` and
 * `dialogShown`.
 */
function dialogOpenAlready(trigger: Element): boolean {
	const referenced = referencedDialog(trigger);

	return (
		trigger.getAttribute("aria-expanded") === "true" ||
		(referenced !== null && dialogShown(referenced))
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

/** The main document's elements matching `:popover-open`, or none where the engine cannot say. */
function openPopovers(): Element[] {
	try {
		return Array.from(document.querySelectorAll(":popover-open"));
	} catch {
		return [];
	}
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
 * element it names while that is shown, else the last dialog element shown that is not one of
 * `shownDialogs`, else the element it names. Calls `isShown`, `dialogShown`, `controlledPanel`,
 * `ariaRole`, `isDialogElement`, `dialogElements` and `referencedDialog`.
 */
function surfaceOf(
	trigger: Element | null,
	kind: ControlKind,
	shownDialogs: readonly Element[] = [],
): Element | null {
	if (kind === "dialog") {
		const referenced = referencedDialog(trigger);

		if (referenced && dialogShown(referenced)) {
			return referenced;
		}

		const opened = dialogElements().filter(
			(element) => dialogShown(element) && !shownDialogs.includes(element),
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
 * The stashed trigger or restorer. A tab that has left the document is stood in for by the tab now
 * at its position, while its tablist is in the document with as many tabs as when it was located,
 * as a tablist that renders its tabs afresh on each selection has. Calls `ariaRole`, `tablistOf`
 * and `tabsOf`.
 */
function stashedElement(stash: ExplorerStash, target: ActivationTarget): HTMLElement | null {
	const element = target === "trigger" ? stash.trigger : stash.restorer;
	const { kind, tablist, tabs } = stash;

	if (kind !== "tab" || !element || element.isConnected || !tablist?.isConnected) {
		return element;
	}

	const now = tabsOf(tablist);

	return now.length === tabs.count
		? ((now[tabs[target]] as HTMLElement | undefined) ?? element)
		: element;
}

/**
 * Read the trigger's state attribute, null once it has left the document, and whether the surface
 * it reveals now is rendered, or for a dialog shown. The surface is resolved afresh, so one mounted
 * on opening is found.
 */
function readSurface(stashKey: string): Pick<PageSnapshot, "active" | "surfaceRendered"> {
	const stash = explorerStash(stashKey);
	const { kind, shownDialogs } = stash;
	const trigger = stashedElement(stash, "trigger");
	const surface = surfaceOf(trigger, kind, shownDialogs);
	const state = kind === "tab" ? "aria-selected" : "aria-expanded";
	let surfaceRendered: boolean | null = null;

	if (surface) {
		surfaceRendered = kind === "dialog" ? dialogShown(surface) : isRendered(surface);
	}

	return { active: trigger?.isConnected ? trigger.getAttribute(state) : null, surfaceRendered };
}

/** What `readSurface` and the other state readers need, in the order they can be declared. */
const SURFACE_HELPERS = [
	explorerStash,
	isRendered,
	isShown,
	viewportSize,
	dialogShown,
	controlledPanel,
	ariaRole,
	tablistOf,
	tabsOf,
	stashedElement,
	isDialogElement,
	dialogElements,
	referencedDialog,
	surfaceOf,
	readSurface,
];

/**
 * Find the one element `selector` matches in the main document, say whether it may be explored as
 * a control of `kind`, or of the kind its markup says when `kind` is null, and stash it, its kind,
 * the focused element and, for a tab, the tab that puts it back and where both sit in the tablist.
 */
export const locateScript = withHelpers(
	[
		explorerStash,
		isRendered,
		isShown,
		viewportSize,
		dialogShown,
		dataDisabled,
		navigatesAway,
		submitsForm,
		triggerName,
		ariaRole,
		triggerRole,
		isCheckableControl,
		isTextEntryControl,
		keyTokens,
		keyClasses,
		groupKey,
		tablistOf,
		tabsOf,
		selectedTabOf,
		tabGroupKey,
		isDialogElement,
		everyElement,
		shownModals,
		renderedInside,
		topLevelOf,
		blocksPage,
		behindModal,
		clickBlocker,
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
		const tablist = locatedKind === "tab" ? tablistOf(trigger) : null;
		const tabs = tablist ? tabsOf(tablist) : [];
		const stash = explorerStash(stashKey);
		stash.trigger = trigger;
		stash.kind = locatedKind;
		stash.restorer = restorer;
		stash.tablist = tablist;
		stash.tabs = {
			count: tabs.length,
			trigger: tabs.indexOf(trigger),
			restorer: restorer ? tabs.indexOf(restorer) : -1,
		};
		stash.restorerPanel = false;
		stash.focused = document.activeElement;
		stash.shownDialogs = [];
		stash.stillShown = [];
		stash.popovers = [];
		stash.background = null;
		stash.dialogRoot = null;
		stash.dialogSeen = false;
		stash.modalShown = false;
		stash.dialogFocus = undefined;
		stash.others = [];
		stash.reopened = [];

		/** Why the explorer may not activate the element, whatever its kind, or null. */
		const unusable = (element: HTMLElement): IneligibleReason | null =>
			clickBlocker(element, locatedKind === "tab");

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
		stash.finishEnter?.();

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
			throw new Error("An exploration is already active on this page");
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
 * The values restoration is checked against. Also stash, by reference, the rendered elements of the
 * main document other than the trigger that have `aria-expanded="true"`. For a dialog, also stash
 * the dialog elements shown now, the open popovers and what it could lock, by reference, and whether
 * its opener sits in a modal dialog. For a tab, stash whether the restorer's panel is rendered.
 */
export const snapshotScript = withHelpers(
	[
		...SURFACE_HELPERS,
		lockOf,
		rootLocks,
		backgroundOf,
		openPopovers,
		everyElement,
		shownModals,
		renderedInside,
	],
	function snapshotScript(stashKey: string): PageSnapshot {
		const stash = explorerStash(stashKey);
		const { trigger } = stash;
		stash.others = Array.from(document.querySelectorAll("[aria-expanded]")).filter(
			(element) =>
				element !== trigger &&
				element.getAttribute("aria-expanded") === "true" &&
				isRendered(element),
		);
		stash.reopened = [];

		if (stash.kind === "dialog") {
			stash.shownDialogs = dialogElements().filter((element) => dialogShown(element));
			stash.stillShown = [...stash.shownDialogs];
			stash.popovers = openPopovers();
			stash.background = backgroundOf();
			stash.modalShown =
				trigger !== null && shownModals().some(({ dialog }) => renderedInside(dialog, trigger));
		}

		if (stash.kind === "tab") {
			const panel = surfaceOf(stashedElement(stash, "restorer"), "tab");
			stash.restorerPanel = panel !== null && isRendered(panel);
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
	[explorerStash, ariaRole, tablistOf, tabsOf, stashedElement],
	function activateScript(stashKey: string, target: ActivationTarget): void {
		const stash = explorerStash(stashKey);
		const { kind } = stash;
		const element = stashedElement(stash, target);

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
 * The trigger's state now, the id of its surface and how many popups have been stopped, and for a
 * dialog whether a popover has opened since the snapshot. A dialog read as shown is remembered as
 * seen, and has the child of `body` that holds it stashed, as it may be gone by the check.
 */
export const stateScript = withHelpers(
	[...SURFACE_HELPERS, bodyChildOf, openPopovers],
	function stateScript(stashKey: string): PageState {
		const stash = explorerStash(stashKey);
		const { kind, shownDialogs, popups } = stash;
		const surface = surfaceOf(stashedElement(stash, "trigger"), kind, shownDialogs);
		const state = readSurface(stashKey);

		if (kind !== "dialog") {
			return { ...state, surfaceId: surface?.id || null, popups };
		}

		if (surface && state.surfaceRendered) {
			stash.dialogSeen = true;
			stash.dialogRoot = bodyChildOf(surface);
		}

		const popover = openPopovers().some((element) => !stash.popovers.includes(element));

		return { ...state, surfaceId: surface?.id || null, popups, popover };
	},
);

/**
 * Whether an Escape would go to the stashed dialog: no modal dialog was shown at the snapshot, or
 * the dialog is a `<dialog>` shown modally since, so the topmost one. Otherwise it would close the
 * modal dialog the opener sits in, such as the consent dialog around a preferences button.
 */
export const escapeSafeScript = withHelpers(
	[...SURFACE_HELPERS, openPopovers, renderedInside, dialogModality, dialogStatus],
	function escapeSafeScript(stashKey: string, keyboardDialog = false): boolean {
		const stash = explorerStash(stashKey);

		if (keyboardDialog) {
			return dialogStatus(stash) === "open";
		}

		const surface = surfaceOf(stashedElement(stash, "trigger"), stash.kind, stash.shownDialogs);

		if (!stash.modalShown) {
			return true;
		}

		try {
			return surface?.localName === "dialog" && surface.matches(":modal");
		} catch {
			return false;
		}
	},
);

/**
 * Whether what the control changed around it is as it was at the snapshot. For a dialog, that is
 * what it could lock behind it, leaving out the child of `body` that held it, as the `background`
 * check finds. For a tab, the restorer's panel is rendered if it was. True for a disclosure.
 */
export const putBackScript = withHelpers(
	[...SURFACE_HELPERS, lockOf, rootLocks, backgroundChanged],
	function putBackScript(stashKey: string): boolean {
		const stash = explorerStash(stashKey);
		const { kind, background, dialogRoot } = stash;

		if (kind === "dialog") {
			return background !== null && !backgroundChanged(background, dialogRoot);
		}

		if (kind !== "tab" || !stash.restorerPanel) {
			return true;
		}

		const panel = surfaceOf(stashedElement(stash, "restorer"), "tab");

		return panel !== null && isRendered(panel);
	},
);

/** The element's selector from `getSelector`, or null unless it matches only the element now. */
function uniqueSelector(element: Element): string | null {
	const selector = getSelector(element);

	try {
		const matches = document.querySelectorAll(selector);

		return matches.length === 1 && matches[0] === element ? selector : null;
	} catch {
		return null;
	}
}

/**
 * A selector that matches only the surface now, from `getSelector`, or null when there is no
 * surface or no such selector.
 */
export const surfaceSelectorScript = withHelpers(
	[...SURFACE_HELPERS, getSelector, uniqueSelector],
	function surfaceSelectorScript(stashKey: string): string | null {
		const stash = explorerStash(stashKey);
		const surface = surfaceOf(stashedElement(stash, "trigger"), stash.kind, stash.shownDialogs);

		return surface ? uniqueSelector(surface) : null;
	},
);

export type DialogPosition = {
	status: "open" | "closed" | "dialog-changed" | "navigation" | "focus-changed";
	modality: DialogFocusResult["modality"];
	target: DialogFocusTarget;
	token: number;
	dismiss: boolean;
	triggerPresent: boolean;
};

function dialogModality(surface: Element): DialogFocusResult["modality"] {
	if (!isDialogElement(surface)) {
		return "ambiguous";
	}

	try {
		if (surface.matches(":modal")) {
			return "native";
		}
	} catch {}

	const modal = surface.getAttribute("aria-modal")?.toLowerCase();

	if (modal === "true") {
		return "aria";
	}

	return modal === "false" || surface.localName === "dialog" ? "non-modal" : "ambiguous";
}

function submitsOutsideDialog(element: Element): boolean {
	if (!submitsForm(element)) {
		return false;
	}

	const { form, type } = element as HTMLButtonElement | HTMLInputElement;
	const method = element.getAttribute("formmethod") ?? form?.getAttribute("method") ?? "";

	// Whitespace around the method makes the browser fall back to GET.
	return type === "reset" || method.toLowerCase() !== "dialog";
}

function keyboardSafe(element: Element, dismiss = false): boolean {
	const link = element.closest("a[href], area[href]");

	return (
		element instanceof HTMLElement &&
		element.isConnected &&
		isShown(element) &&
		!isDisabledControl(element) &&
		!dataDisabled(element) &&
		!isCheckableControl(element) &&
		!isTextEntryControl(element) &&
		!(dismiss ? submitsOutsideDialog(element) : submitsForm(element)) &&
		(link === null || (link === element && link.getAttribute("href")?.startsWith("#") === true)) &&
		!element.matches("select, iframe, object, embed") &&
		!element.closest("[aria-disabled='true']") &&
		!element.parentElement?.closest("button, select, textarea")
	);
}

function dialogStatus(stash: ExplorerStash): DialogPosition["status"] {
	const { trigger, shownDialogs, dialogFocus } = stash;

	if (
		!dialogFocus ||
		!stash.unguard ||
		(location.href !== dialogFocus.originalUrl &&
			location.href !== dialogFocus.openedUrl &&
			!(location.hash === "" && location.href === `${dialogFocus.originalUrl}#`))
	) {
		return "navigation";
	}

	const { surface, modality } = dialogFocus;

	if (
		stash.modalShown ||
		shownDialogs.includes(surface) ||
		dialogElements().some(
			(other) => other !== surface && !shownDialogs.includes(other) && dialogShown(other),
		) ||
		openPopovers().some(
			(other) =>
				!stash.popovers.includes(other) &&
				!renderedInside(surface, other) &&
				!renderedInside(other, surface),
		)
	) {
		return "dialog-changed";
	}

	if (!surface.isConnected || !dialogShown(surface)) {
		return "closed";
	}

	if (
		surfaceOf(trigger, "dialog", shownDialogs) !== surface ||
		dialogModality(surface) !== modality
	) {
		return "dialog-changed";
	}

	const focused = document.activeElement;

	if (focused?.matches("iframe, object, embed") || focused?.shadowRoot?.activeElement) {
		return "focus-changed";
	}

	return "open";
}

function actionText(element: Element): string {
	const text = element instanceof HTMLInputElement ? element.value : element.textContent;

	return (text ?? "").replace(/\s+/g, " ").trim();
}

function dismissesByKey(element: Element, pattern: string): boolean {
	if (
		(!element.matches("button, input[type=button]") && ariaRole(element) !== "button") ||
		element.closest("a[href], area[href]") ||
		!keyboardSafe(element, true)
	) {
		return false;
	}

	const dismiss = new RegExp(pattern, "i");
	const label = actionText(element);

	// An accessible name can mask a different visible action.
	return (
		dismiss.test(triggerName(element)) && (!label || /^x$/i.test(label) || dismiss.test(label))
	);
}

const KEYBOARD_HELPERS = [
	...SURFACE_HELPERS,
	dataDisabled,
	isDisabledControl,
	isCheckableControl,
	isTextEntryControl,
	submitsForm,
	navigatesAway,
	triggerName,
	submitsOutsideDialog,
	keyboardSafe,
	actionText,
	dismissesByKey,
	dialogModality,
	dialogStatus,
	openPopovers,
];

export const dialogPositionScript = withHelpers(
	[...KEYBOARD_HELPERS, getSelector, renderedInside],
	function dialogPositionScript(
		stashKey: string,
		url: string,
		dismissPattern: string,
		pin: boolean,
	): DialogPosition {
		const stash = explorerStash(stashKey);
		const { trigger, shownDialogs } = stash;

		if (pin) {
			const surface = surfaceOf(trigger, "dialog", shownDialogs);

			if (surface && !stash.dialogFocus) {
				stash.dialogFocus = {
					surface,
					modality: dialogModality(surface),
					originalUrl: url,
					openedUrl: location.href,
					stops: [],
				};
			}
		}

		const observation = stash.dialogFocus;
		const surface = observation?.surface;
		const focused = document.activeElement ?? document.body;
		const kind = (): DialogFocusTarget["kind"] => {
			if (!document.hasFocus()) {
				return "browser";
			}

			if (focused === document.body || focused === document.documentElement) {
				return "document";
			}

			if (focused === trigger) {
				return "trigger";
			}

			return surface && renderedInside(surface, focused) ? "inside" : "background";
		};
		const target: DialogFocusTarget = {
			kind: kind(),
			selector: document.hasFocus() ? getSelector(focused) : null,
		};
		// A selector can resolve to a different control after the page re-renders.
		const stops = observation?.stops ?? [];

		if (!stops.includes(focused)) {
			stops.push(focused);
		}

		return {
			status: dialogStatus(stash),
			modality: observation?.modality ?? "ambiguous",
			target,
			token: stops.indexOf(focused),
			dismiss: target.kind === "inside" && dismissesByKey(focused, dismissPattern),
			triggerPresent: trigger?.isConnected === true,
		};
	},
);

type DialogActivation =
	{ opener: LocatedTrigger; riskyNamePattern: string } | { token: number; dismissPattern: string };

export const guardDialogEnterScript = withHelpers(
	[
		...KEYBOARD_HELPERS,
		dialogOpenAlready,
		everyElement,
		shownModals,
		renderedInside,
		topLevelOf,
		blocksPage,
		behindModal,
		keyTokens,
		keyClasses,
		groupKey,
		dialogGroupKey,
		nextPaintScript,
	],
	async function guardDialogEnterScript(
		stashKey: string,
		url: string,
		action: DialogActivation,
	): Promise<boolean> {
		const stash = explorerStash(stashKey);
		const element = "opener" in action ? stash.trigger : stash.dialogFocus?.stops[action.token];

		if (!(element instanceof HTMLElement)) {
			return false;
		}

		const attributes = [
			"role",
			"aria-haspopup",
			"aria-controls",
			"command",
			"commandfor",
			"href",
			"type",
			"popovertarget",
		];
		const original = attributes.map((name) => element.getAttribute(name));
		const safe = (): boolean => {
			if (!stash.unguard || !document.hasFocus() || behindModal(element)) {
				return false;
			}

			if ("opener" in action) {
				const { opener, riskyNamePattern } = action;
				const matches = document.querySelectorAll(opener.selector);
				const risky = new RegExp(riskyNamePattern, "i");

				return (
					location.href === url &&
					matches.length === 1 &&
					matches[0] === element &&
					!stash.modalShown &&
					keyboardSafe(element) &&
					attributes.every((name, index) => element.getAttribute(name) === original[index]) &&
					triggerName(element) === opener.name &&
					!risky.test(opener.name) &&
					!risky.test(actionText(element)) &&
					!dialogOpenAlready(element)
				);
			}

			const surface = stash.dialogFocus?.surface;

			return (
				surface?.isConnected === true &&
				dialogStatus(stash) === "open" &&
				renderedInside(surface, element) &&
				dismissesByKey(element, action.dismissPattern)
			);
		};

		if ("opener" in action) {
			// Focus styles can change the classes used for grouping.
			if (dialogGroupKey(element) !== action.opener.groupKey || !safe()) {
				return false;
			}

			element.focus({ preventScroll: true });
			await nextPaintScript();
		}

		if (document.activeElement !== element || !safe()) {
			return false;
		}

		// A keydown handler can move focus before the browser dispatches keypress and click.
		let accepted = false;
		const events = ["keydown", "keypress", "keyup", "click"];
		const guard = (event: Event): void => {
			if (event instanceof KeyboardEvent && event.key !== "Enter") {
				return;
			}

			const allowed =
				event.composedPath()[0] === element && document.activeElement === element && safe();

			if (event.type === "keydown") {
				accepted = allowed;
			}

			if (!accepted || !allowed) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
		};

		for (const type of events) {
			window.addEventListener(type, guard, true);
		}

		stash.finishEnter = () => {
			for (const type of events) {
				window.removeEventListener(type, guard, true);
			}

			stash.finishEnter = undefined;

			return accepted;
		};

		return true;
	},
);

export const finishDialogEnterScript = withHelpers(
	[explorerStash],
	function finishDialogEnterScript(stashKey: string): boolean {
		return explorerStash(stashKey).finishEnter?.() ?? false;
	},
);

/** Whether a finite animation or transition is running on the element, its pseudo-elements or inside it. */
function animating(element: Element | null): boolean {
	return (
		element !== null &&
		typeof element.getAnimations === "function" &&
		element
			.getAnimations({ subtree: true })
			.some(
				(animation) =>
					animation.playState === "running" &&
					Number.isFinite(animation.effect?.getComputedTiming().endTime ?? 0),
			)
	);
}

/** Wait for the next frame, or until `until`, as a page that is not being rendered gets no frames. */
function nextFrame(until: number): Promise<void> {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(resolve, until - performance.now());
		requestAnimationFrame(() => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/**
 * Wait, a frame at a time and at most `limit` milliseconds, until what the control shows has
 * settled. With `target` `"trigger"`, that is the control's surface before the scan; with
 * `"restorer"`, the panel of the tab selected again once a tab is put back, which the next
 * control's scan would see. Settled is: no finite animation or transition running on the surface
 * or inside it, on the element activated, or for a tab anywhere in its tablist, as tab buttons fade
 * their colours; and an opacity above 0 that is the same as on the frame before. The opacity is the
 * product of the surface's own and its ancestors', which a fade run by a timer or by script changes
 * without an animation. A tab's or dialog's own surface must also have content and not be
 * `aria-busy`, and a tab whose `aria-controls` names a panel not in the document yet is waited for.
 * A surface scanned before its content mounts, mid-fade or mid-transition, gives findings that are
 * not there, and a panel scanned while it grows is clipped.
 */
export const settleSurfaceScript = withHelpers(
	[...SURFACE_HELPERS, animating, nextFrame],
	async function settleSurfaceScript(
		stashKey: string,
		limit: number,
		target: ActivationTarget = "trigger",
	): Promise<void> {
		const until = performance.now() + limit;
		let lastOpacity: number | null = null;

		const opacityOf = (element: Element): number => {
			let opacity = 1;

			for (let node: Element | null = element; node; node = node.parentElement) {
				const own = Number.parseFloat(getComputedStyle(node).opacity);
				opacity *= Number.isFinite(own) ? own : 1;
			}

			return opacity;
		};

		const settled = (): boolean => {
			const stash = explorerStash(stashKey);
			const { kind } = stash;
			const element = stashedElement(stash, target);
			const own = target === "trigger";
			const surface = own
				? surfaceOf(element, kind, stash.shownDialogs)
				: surfaceOf(element, "tab");
			// Only a tab's or dialog's own surface is waited for to mount.
			const mounts = own && kind !== "disclosure";

			if (animating(element) || (kind === "tab" && element && animating(tablistOf(element)))) {
				return false;
			}

			if (!surface) {
				return (
					!mounts || kind !== "tab" || (element?.getAttribute("aria-controls") ?? "").trim() === ""
				);
			}

			if (
				mounts &&
				((surface.firstElementChild === null && (surface.textContent ?? "").trim() === "") ||
					surface.getAttribute("aria-busy") === "true")
			) {
				return false;
			}

			const before = lastOpacity;
			lastOpacity = opacityOf(surface);

			if (lastOpacity === 0 || lastOpacity !== before) {
				return false;
			}

			return !animating(surface);
		};

		while (!settled() && performance.now() < until) {
			await nextFrame(until);
		}
	},
);

/**
 * Get ready to close the control. Wait, a frame at a time and at most `limit` milliseconds, while a
 * finite animation or transition runs on its surface or its trigger: a library can ignore a click
 * made mid-transition, as Bootstrap's collapse does. Then, for a dialog, note which dialogs shown at
 * the snapshot are still shown, as one that has since hidden by itself was not closed by a step.
 */
export const prepareCloseScript = withHelpers(
	[...SURFACE_HELPERS, animating, nextFrame],
	async function prepareCloseScript(stashKey: string, limit: number): Promise<void> {
		const until = performance.now() + limit;

		const moving = (): boolean => {
			const stash = explorerStash(stashKey);
			const trigger = stashedElement(stash, "trigger");

			return animating(trigger) || animating(surfaceOf(trigger, stash.kind, stash.shownDialogs));
		};

		while (moving() && performance.now() < until) {
			await nextFrame(until);
		}

		const stash = explorerStash(stashKey);
		stash.stillShown = stash.shownDialogs.filter((element) => dialogShown(element));
	},
);

/**
 * Wait, a frame at a time until `until`, while a finite animation or transition runs on any of the
 * elements `watched` gives, or inside one. Calls `animating` and `nextFrame`.
 */
async function whileAnimating(
	watched: () => readonly (Element | null)[],
	until: number,
): Promise<void> {
	while (watched().some((element) => animating(element)) && performance.now() < until) {
		await nextFrame(until);
	}
}

/**
 * Expand again each of the elements expanded at the snapshot that the exploration collapsed: one
 * still in the document and rendered that no longer has `aria-expanded="true"`. One is clicked,
 * once, only when the explorer may click it as it may a trigger and its name does not match
 * `riskyNamePattern`, as nobody chose it. Before the clicks, wait at most `limit` milliseconds while
 * a finite animation or transition runs on the control's surface or on what those elements control,
 * then one frame more: Bootstrap's collapse ignores a click while its panel moves. Resolves to how
 * many it clicked, at once when there are none to click.
 */
export const reopenOthersScript = withHelpers(
	[
		...SURFACE_HELPERS,
		dataDisabled,
		isCheckableControl,
		isTextEntryControl,
		submitsForm,
		navigatesAway,
		triggerName,
		everyElement,
		shownModals,
		renderedInside,
		topLevelOf,
		blocksPage,
		behindModal,
		clickBlocker,
		collapsedSince,
		controlledElements,
		animating,
		nextFrame,
		whileAnimating,
	],
	async function reopenOthersScript(
		stashKey: string,
		limit: number,
		riskyNamePattern: string,
	): Promise<number> {
		const until = performance.now() + limit;
		const stash = explorerStash(stashKey);
		const riskyName = new RegExp(riskyNamePattern, "i");
		const clickable = (element: Element): element is HTMLElement =>
			collapsedSince([element]).length === 1 &&
			clickBlocker(element) === null &&
			!riskyName.test(triggerName(element));
		const collapsed = stash.others.filter(clickable);
		stash.reopened = [];

		if (collapsed.length === 0) {
			return 0;
		}

		await whileAnimating(
			() => [
				surfaceOf(stashedElement(stash, "trigger"), stash.kind, stash.shownDialogs),
				...collapsed.flatMap((element) => controlledElements(element)),
			],
			until,
		);
		// A library learns that a transition has ended from `transitionend`, which Chromium can fire
		// after a page call has seen the transition stop, as when the control's panel just closed.
		await nextFrame(performance.now() + limit);

		// Looked at again, as the page, or the click before, can have expanded or changed it since.
		for (const element of collapsed) {
			if (clickable(element)) {
				element.click();
				stash.reopened.push(element);
			}
		}

		return stash.reopened.length;
	},
);

/**
 * Whether each element clicked to expand again has `aria-expanded="true"`, or has left the document
 * or is not rendered, which the check ignores.
 */
export const reopenedScript = withHelpers(
	[explorerStash, isRendered, collapsedSince],
	function reopenedScript(stashKey: string): boolean {
		return collapsedSince(explorerStash(stashKey).reopened).length === 0;
	},
);

/**
 * Wait at most `limit` milliseconds while a finite animation or transition runs on an element
 * clicked to expand again or on what it controls. The next control's scan would see a panel still
 * growing, and a library can ignore the next control's click while a sibling moves.
 */
export const settleReopenedScript = withHelpers(
	[explorerStash, controlledElements, animating, nextFrame, whileAnimating],
	async function settleReopenedScript(stashKey: string, limit: number): Promise<void> {
		const until = performance.now() + limit;
		const { reopened } = explorerStash(stashKey);

		await whileAnimating(
			() => reopened.flatMap((element) => [element, ...controlledElements(element)]),
			until,
		);
	},
);

/**
 * Try `step` to close the stashed dialog and say whether it did anything. `native-close` closes the
 * surface if it is a shown, open `<dialog>`, and hides each popover opened since the snapshot.
 * `expanded-trigger` clicks the trigger if it is still in
 * the document with `aria-expanded="true"`, and either the dialog is shown or no read since the
 * click has seen it: a trigger left expanded by a dialog that has closed is not clicked, as its
 * click could open the dialog again. `dismiss-control` clicks the first rendered, enabled
 * element inside the shown surface whose name `dismissNamePattern` matches and that is button-like
 * or a dismiss hook, as long as it does not link away and submits no form but one whose method is
 * `dialog`. Only when there is none does it click a dismiss hook with no name, such as an icon-only
 * close button, and only when that is the one dismiss hook rendered in the surface, named or not,
 * and the surface's role is not `alertdialog`: beside another hook, it could be the confirm button.
 * A hook with any other name, such as Delete, is left alone.
 */
export const dismissScript = withHelpers(
	[...KEYBOARD_HELPERS, renderedInside],
	function dismissScript(
		stashKey: string,
		step: DismissStep,
		dismissNamePattern: string,
		keyboardDialog = false,
	): boolean {
		const DISMISS_HOOKS =
			'[data-bs-dismiss="modal"], [data-dismiss="modal"], [data-a11y-dialog-hide], [data-micromodal-close]';
		const CLOSE_COMMANDS = ["close", "request-close"];
		const stash = explorerStash(stashKey);
		const { trigger, kind, shownDialogs, dialogSeen, popovers } = stash;
		const surface = surfaceOf(trigger, kind, shownDialogs);
		const shown = surface !== null && dialogShown(surface);

		if (keyboardDialog) {
			const status = dialogStatus(stash);
			const popoverOnly = step === "native-close" && stash.unguard && !shown && !stash.dialogFocus;

			if (
				step === "expanded-trigger" ||
				(!popoverOnly && status !== "open" && status !== "focus-changed")
			) {
				return false;
			}
		}

		if (step === "expanded-trigger") {
			if (
				!trigger?.isConnected ||
				trigger.getAttribute("aria-expanded") !== "true" ||
				(dialogSeen && !shown)
			) {
				return false;
			}

			trigger.click();

			return true;
		}

		if (step === "native-close") {
			const dialog = surface as HTMLDialogElement | null;
			let closed = false;

			if (
				shown &&
				dialog?.localName === "dialog" &&
				typeof dialog.close === "function" &&
				dialog.open
			) {
				dialog.close();
				closed = true;
			}

			// A popover is not explored, but one the click opened is closed again.
			for (const popover of openPopovers()) {
				if (!popovers.includes(popover) && popover instanceof HTMLElement) {
					try {
						popover.hidePopover();
						closed = true;
					} catch {}
				}
			}

			return closed;
		}

		if (!surface || !shown) {
			return false;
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

		const inside = Array.from(surface.querySelectorAll("*"));
		const clickable = (element: Element): element is HTMLElement =>
			element instanceof HTMLElement &&
			isRendered(element) &&
			!isDisabledControl(element) &&
			(!keyboardDialog || dismissesByKey(element, dismissNamePattern)) &&
			!navigatesAway(element) &&
			!submitsOutsideDialog(element);
		const named = inside.find(
			(element): element is HTMLElement =>
				clickable(element) &&
				dismissName.test(triggerName(element)) &&
				(buttonLike(element) || hook(element)),
		);
		// An alertdialog's one button usually confirms.
		const hooks = inside.filter((element) => hook(element) && isRendered(element));
		const lone = hooks.length === 1 && ariaRole(surface) !== "alertdialog" ? hooks[0] : undefined;
		const control =
			named ?? (lone && triggerName(lone) === "" && clickable(lone) ? lone : undefined);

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
 * page started can move one more frame after it is cut short. After a tab or dialog, a focused
 * element that has left the document, such as one in a tab panel that unmounted, is forgotten and
 * the active element blurred, so `body` is expected to have focus.
 */
export const restoreFocusAndScrollScript = withHelpers(
	[explorerStash, nextPaintScript, restoreUrlScript],
	async function restoreFocusAndScrollScript(
		stashKey: string,
		scrollX: number,
		scrollY: number,
		url: string,
	): Promise<void> {
		const stash = explorerStash(stashKey);
		const scrollBack = () => window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });

		if (stash.kind !== "disclosure" && stash.focused?.isConnected === false) {
			stash.focused = null;
		}

		const { focused } = stash;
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
 * The element focus is put back on: the one focused when the control was located, else `body`.
 * After a tab or dialog, `body` too when that element has left the document.
 */
function expectedFocus(stash: ExplorerStash): Element | null {
	const gone = stash.kind !== "disclosure" && stash.focused?.isConnected === false;

	return gone ? document.body : (stash.focused ?? document.body);
}

/** Whether focus is anywhere but where it was put back, as a page can move it later. */
export const focusMovedScript = withHelpers(
	[explorerStash, expectedFocus],
	function focusMovedScript(stashKey: string): boolean {
		return (document.activeElement ?? document.body) !== expectedFocus(explorerStash(stashKey));
	},
);

/**
 * Which of the snapshot's values, and the focused element, differ from before. A disclosure's must
 * be exactly as before. For a tab or a dialog's trigger, a missing state attribute is `"false"`, and
 * for a tab a missing panel is a hidden one. A tab also differs when it or its restorer has left the
 * document, when the restorer is not selected, or when the restorer's panel was rendered and is not.
 * A dialog has no `panel` check: it differs when its surface is shown, when any dialog element not
 * shown at the snapshot is shown, or one still shown before the first close step is not, when a
 * popover opened since the snapshot is still open, or when what it could lock behind it is locked
 * differently, leaving out the child of `body` that held it. Every kind differs in `others` when an
 * element expanded at the snapshot is in the document and rendered without `aria-expanded="true"`.
 * After a tab or dialog, a focused element that has left the document is expected to have left
 * focus on `body`.
 */
export const verifyScript = withHelpers(
	[
		...SURFACE_HELPERS,
		lockOf,
		rootLocks,
		backgroundChanged,
		expectedFocus,
		openPopovers,
		collapsedSince,
	],
	function verifyScript(
		stashKey: string,
		before: PageSnapshot,
		tolerance: number,
	): RestoreMismatch[] {
		const stash = explorerStash(stashKey);
		const { kind, shownDialogs, stillShown, popovers, background, dialogRoot } = stash;
		const restorer = stashedElement(stash, "restorer");
		const now = readSurface(stashKey);
		const loosely = (value: boolean | string | null) => value === true || value === "true";
		const mismatches: RestoreMismatch[] = [];

		if (kind === "disclosure") {
			if (now.active !== before.active) {
				mismatches.push("expanded");
			}

			if (now.surfaceRendered !== before.surfaceRendered) {
				mismatches.push("panel");
			}
		} else if (kind === "tab") {
			if (
				loosely(now.active) !== loosely(before.active) ||
				!stashedElement(stash, "trigger")?.isConnected ||
				!restorer?.isConnected ||
				restorer.getAttribute("aria-selected") !== "true"
			) {
				mismatches.push("selected");
			}

			const restorerPanel = surfaceOf(restorer, "tab");

			if (
				loosely(now.surfaceRendered) !== loosely(before.surfaceRendered) ||
				(stash.restorerPanel && !(restorerPanel && isRendered(restorerPanel)))
			) {
				mismatches.push("panel");
			}
		} else {
			if (loosely(now.active) !== loosely(before.active)) {
				mismatches.push("expanded");
			}

			if (
				now.surfaceRendered === true ||
				dialogElements().some(
					(element) => dialogShown(element) && !shownDialogs.includes(element),
				) ||
				stillShown.some((element) => !dialogShown(element)) ||
				openPopovers().some((element) => !popovers.includes(element))
			) {
				mismatches.push("dialog");
			}

			if (!background || backgroundChanged(background, dialogRoot)) {
				mismatches.push("background");
			}
		}

		if (collapsedSince(stash.others).length > 0) {
			mismatches.push("others");
		}

		if ((document.activeElement ?? document.body) !== expectedFocus(stash)) {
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
 * A dialog opener's group key: `@dialog|`, its `groupKey`, the ids its `commandfor` names with
 * digits as in `groupKey`, then how many earlier children of its parent have the same key so far.
 * Which dialog an opener opens is not known until it is opened, so look-alike openers in one
 * container are separate groups, and the same opener repeated in many containers is one group.
 * `structures` keeps each element's key so far across calls. Calls `keyTokens`, `keyClasses` and
 * `groupKey`.
 */
export function dialogGroupKey(
	element: Element,
	structures: Map<Element, string> = new Map(),
): string {
	const structure = (each: Element): string => {
		let key = structures.get(each);

		if (key === undefined) {
			const commandFor = (each.getAttribute("commandfor") ?? "").split(/\s+/).filter(Boolean);
			key = `@dialog|${groupKey(each)}|${keyTokens(commandFor)}`;
			structures.set(each, key);
		}

		return key;
	};
	const key = structure(element);
	let position = 0;

	for (
		let sibling = element.previousElementSibling;
		sibling;
		sibling = sibling.previousElementSibling
	) {
		if (sibling.localName === element.localName && structure(sibling) === key) {
			position += 1;
		}
	}

	return `${key}|${position}`;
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
 * Names that a dialog opener is left alone for besides the risky names, as the source of a
 * case-insensitive pattern: an opener named for adding to a cart or a list, saving for later,
 * booking or reserving does that, then shows a drawer. Up to three words may come between "add" and
 * "to", and between "to" and the cart, as in "Add 2 items to your shopping bag". A bare "Add" is
 * left alone, as harmless openers use it. A function, so that a page script can declare it.
 */
export function riskyDialogNames(): string {
	return "\\b(add(ed)?(\\s+\\S+){0,3}?\\s+to(\\s+\\S+){0,3}?\\s+(cart|bag|basket|trolley|order|registry|list|wish\\s?list|favou?rites)|quick[\\s-]?add|save\\s+for\\s+later|book\\s+now|reserve(\\s+now)?)\\b";
}

/**
 * Find every control of `kinds` that is safe to explore, group them by their kind's group key and
 * choose each group's representative. An element goes to the first of `kinds` that detects it, in
 * the order tab, dialog, disclosure. Dialog openers are checked against `dialogRiskyNamePattern`,
 * by default `riskyNamePattern` with `riskyDialogNames` added. Reads only: nothing is clicked,
 * focused or stashed.
 */
export const discoverScript = withHelpers(
	[
		...DISCLOSURE_TRIGGER_HELPERS,
		getSelector,
		uniqueSelector,
		isRendered,
		viewportSize,
		dialogShown,
		dataDisabled,
		keyTokens,
		keyClasses,
		groupKey,
		tablistOf,
		tabsOf,
		selectedTabOf,
		tabGroupKey,
		isDialogElement,
		shownModals,
		renderedInside,
		topLevelOf,
		blocksPage,
		behindModal,
		referencedDialog,
		opensDialog,
		dialogOpenAlready,
		dialogGroupKey,
		controlKind,
		riskyDialogNames,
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
		maxOpenersPerContainer = Number.POSITIVE_INFINITY,
		dialogRiskyNamePattern = `(?:${riskyNamePattern})|${riskyDialogNames()}`,
	): DiscoveredPage {
		type Member = { element: Element; selector: string; name: string; hash: number };
		const groups = new Map<string, { kind: ControlKind; members: Member[] }>();
		const reasons = new Map<Element, { kind: ControlKind; reason: DiscoverySkipReason }>();
		const everything = everyElement(document, []);
		const excluded = excludedElements(exclude);
		const riskyName = new RegExp(riskyNamePattern, "i");
		const modals = shownModals();
		let found = 0;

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

		/** Whether the element has no `click` the explorer could call, or is disabled. */
		const unclickable = (element: Element): boolean =>
			!(element instanceof HTMLElement) ||
			typeof element.click !== "function" ||
			isDisabledControl(element);

		if (kinds.includes("tab")) {
			const taken = new Map<Element, number>();

			/** Why the explorer could not activate a tab, or the tab that puts it back, or null. */
			const unusable = (tab: Element): DiscoverySkipReason | null => {
				if (!isShown(tab)) {
					return "hidden";
				}

				if (unclickable(tab) || dataDisabled(tab)) {
					return "disabled";
				}

				if (isCheckableControl(tab)) {
					return "checkable";
				}

				if (isTextEntryControl(tab)) {
					return "text-entry";
				}

				if (navigatesAway(tab)) {
					return "navigating-link";
				}

				return submitsForm(tab) ? "submits-form" : null;
			};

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

				const reason = unusable(tab);

				if (reason !== null) {
					return reason;
				}

				if (riskyName.test(triggerName(tab))) {
					return "risky-name";
				}

				if (behindModal(tab, modals)) {
					return "behind-modal";
				}

				const restorer = selectedTabOf(tab);

				return restorer && unusable(restorer) === null && !behindModal(restorer, modals)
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
			const riskyDialogName = new RegExp(dialogRiskyNamePattern, "i");
			const structures = new Map<Element, string>();
			// Per parent, how many openers of each structure are candidates so far.
			const taken = new Map<ParentNode | null, Map<string, number>>();

			// The disclosure pass's safety checks, from the same helpers, then the opener's state and the
			// page's.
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

				if (unclickable(element)) {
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

				if (riskyDialogName.test(triggerName(element))) {
					return "risky-name";
				}

				if (isStateOnContainer(element)) {
					return "state-on-container";
				}

				if (dialogOpenAlready(element)) {
					return "already-open";
				}

				return behindModal(element, modals) ? "behind-modal" : null;
			};

			for (const element of everything) {
				if (controlKind(element, kinds) !== "dialog") {
					continue;
				}

				const selector = admit(element, "dialog", dialogReason(element));

				if (selector === null) {
					continue;
				}

				// Look-alike siblings may all open one dialog, such as a strip of thumbnails opening one
				// lightbox. Only openers that pass every other check count towards the cap.
				const key = dialogGroupKey(element, structures);
				const container = element.parentNode;
				const alike = taken.get(container) ?? new Map<string, number>();
				const count = alike.get(structures.get(element)!) ?? 0;

				if (count >= maxOpenersPerContainer) {
					reasons.set(element, { kind: "dialog", reason: "opener-cap" });

					continue;
				}

				alike.set(structures.get(element)!, count + 1);
				taken.set(container, alike);
				join(element, "dialog", selector, key);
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

				if (element.getAttribute("aria-haspopup")?.trim().toLowerCase() === "dialog") {
					return "opens-dialog";
				}

				return behindModal(element, modals) ? "behind-modal" : null;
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

/**
 * A unique selector for each element of the main document that the explorer takes for a dialog
 * opener when given no kind, safe or not, in document order. One with no unique selector is left
 * out. Reads only.
 */
export const dialogOpenersScript = withHelpers(
	[ariaRole, isDialogElement, opensDialog, controlKind, getSelector, uniqueSelector],
	function dialogOpenersScript(): string[] {
		return Array.from(document.querySelectorAll("*")).flatMap((element) => {
			const selector = controlKind(element) === "dialog" ? uniqueSelector(element) : null;

			return selector === null ? [] : [selector];
		});
	},
);
