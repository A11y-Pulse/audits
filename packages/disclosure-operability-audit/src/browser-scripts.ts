import * as dom from "@a11y-pulse/browser-adaptor/dom";

// Use local names so the test runner preserves helper references in the serialized script.
const { ariaRole, controlledElements, everyElement, findDisclosureTriggers, getSelector, isShown } =
	dom;

/** A trigger as it was found, before anything was pressed. */
export type CollectedTrigger = {
	/** `outerHTML`, cut to a sane length. Truncate to the opening tag on the host. */
	html: string;
	/** The explicit `role`, or null. */
	role: string | null;
	/**
	 * `aria-expanded` as written. Null only for a trigger that has `aria-controls` alone, which is
	 * found when `includeControlsOnly` is set.
	 */
	expanded: string | null;
	/** Whether an `aria-controls` id resolved to an element. */
	hasControlled: boolean;
	/** Whether it can be reached with Tab (`tabIndex >= 0`). */
	inTabOrder: boolean;
	/** Whether it sits in a widget that moves focus with arrow keys (menu, toolbar, …). */
	inComposite: boolean;
	/** Whether Space must operate it: a `<button>` or `role="button"`. */
	spaceExpected: boolean;
	/** Whether it is a native link, which Space does not activate. */
	link: boolean;
};

export type CollectedSkip = { html: string; reason: dom.DisclosureSkipReason };

export type DisclosureCollection = {
	/** Triggers to exercise, in document order. `window[stashKey][i]` is the element. */
	triggers: CollectedTrigger[];
	/** Triggers left alone, up to `skipLimit`. Their elements follow the triggers in the stash. */
	skipped: CollectedSkip[];
	/** Every trigger left alone, including those past `skipLimit`. */
	skippedTotal: number;
	/** Triggers that could have been exercised, including those past `triggerLimit`. */
	eligible: number;
};

/** What a trigger and the page around it look like at one moment. */
export type DisclosureReading = {
	/** False once the trigger has left the document. */
	connected: boolean;
	/** `aria-expanded` now. */
	expanded: string | null;
	/** Whether any `aria-controls` target is rendered, or null when none resolves. */
	controlled: boolean | null;
	/**
	 * Elements outside the trigger that are rendered now and were not when the trigger was begun,
	 * and the reverse. Null on a page too large to scan.
	 */
	appeared: number | null;
	disappeared: number | null;
	/** Whether the trigger has keyboard focus. */
	focused: boolean;
	/**
	 * Whether the trigger's content is still on the move: a transition or finite animation is
	 * running on it, or its `aria-controls` target changed size since the last reading.
	 */
	settling: boolean;
	/** Clicks the browser itself delivered to the trigger since it was begun, as a key press does. */
	clicks: number;
	/**
	 * Other triggers that were expanded and on show when the trigger being operated was begun, and
	 * are collapsed now.
	 */
	collapsed: number;
	/**
	 * Form submissions, navigations to another document and other requests stopped since the
	 * trigger was begun. The page only counts what it stops itself; the host adds what the network
	 * layer stopped.
	 */
	blocked: { submits: number; navigations: number; requests: number };
};

/** What the audit is about to do to a trigger. */
export type DisclosureAction = "key" | "click";

/**
 * Another trigger that was expanded and on show when the one being operated was begun, and is
 * collapsed now.
 */
export type CollapsedTrigger = {
	/**
	 * Its place among every trigger found: the triggers to operate, then the rest of those that
	 * could be, then those skipped. For one the audit may operate, the index the API takes.
	 */
	index: number;
	/** False for a trigger the audit skipped, which it must not operate. */
	operable: boolean;
	/** Whether any `aria-controls` target was rendered then, or null when none resolves. */
	controlled: boolean | null;
	/** Its selector, for a trigger past those to operate, whose selectors the host does not have. */
	selector: string | null;
};

export type DisclosureInstallOptions = dom.DisclosureTriggerOptions;

export type DisclosureApi = {
	begin(index: number): DisclosureReading;
	focus(index: number): boolean;
	read(index: number): DisclosureReading;
	/**
	 * Whether it is safe to act on the trigger now. A key needs the trigger to hold keyboard focus;
	 * a click needs focus not to have moved elsewhere. Neither is safe behind a modal dialog.
	 */
	ready(index: number, action: DisclosureAction): boolean;
	/** The other triggers that were expanded when the current one was begun and are collapsed now. */
	collapsed(): CollapsedTrigger[];
	blur(index: number): void;
	click(index: number): void;
	hover(index: number, on: boolean): void;
	end(index: number): void;
	finish(): void;
};

/** The document the audit started on has gone: the page navigated. */
export type DisclosureGone = { gone: true };

/**
 * Find the page's disclosure triggers, stash them on `window[stashKey]` (their first controlled
 * elements on `window[stashKey + "Controls"]`) and leave the functions the audit drives them with
 * on `window[stashKey + "Api"]`.
 *
 * The triggers are those `findDisclosureTriggers` finds eligible, and those it skips are listed.
 *
 * Until `finish` is called, form submissions and navigations to another document are stopped, so
 * that nothing a trigger does can send data or leave the page.
 */
function installDisclosureScript(
	stashKey: string,
	triggerLimit: number,
	skipLimit: number,
	scanLimit: number,
	options: DisclosureInstallOptions = {},
): DisclosureCollection {
	const HTML_LIMIT = 2000;
	const COMPOSITE = "[role=menu],[role=menubar],[role=toolbar],[role=tablist],[role=listbox]";

	function html(element: Element): string {
		return element.outerHTML.slice(0, HTML_LIMIT);
	}

	const { eligible, skipped: left } = findDisclosureTriggers(options);
	const listed = left.slice(0, skipLimit);
	const skippedElements = listed.map(({ element }) => element);
	const skipped: CollectedSkip[] = listed.map(({ element, reason }) => ({
		html: html(element),
		reason,
	}));
	const skippedTotal = left.length;

	// Past the limit, take an even sample so a long page is covered from top to bottom.
	const sampled =
		eligible.length <= triggerLimit
			? eligible
			: Array.from(
					{ length: triggerLimit },
					(_, i) => eligible[Math.floor((i * eligible.length) / triggerLimit)]!,
				);

	// Operating one trigger can collapse another, as an accordion that keeps one panel open does.
	// The API takes an index into `operable`, so one past the sample can be expanded again too.
	const inSample = new Set(sampled);
	const operable = [...sampled, ...eligible.filter((trigger) => !inSample.has(trigger))];
	const found = [...operable, ...left.map(({ element }) => element)];

	const store = window as unknown as Record<string, unknown>;

	store[stashKey] = [...sampled, ...skippedElements];
	store[`${stashKey}Controls`] = sampled.map((trigger) => controlledElements(trigger)[0] ?? null);

	function deepActiveElement(): Element | null {
		let active = document.activeElement;

		while (active?.shadowRoot?.activeElement) {
			active = active.shadowRoot.activeElement;
		}

		return active;
	}

	const originalFocus = deepActiveElement();
	const originalScroll = { x: window.scrollX, y: window.scrollY };

	let baseline: Set<Element> | null = null;
	let scroll = originalScroll;
	let current: Element | null = null;
	let focusAtBegin: Element | null = null;
	let expandedAtBegin: { index: number; controlled: boolean | null }[] = [];
	let clicks = 0;
	let geometry = "";
	let measured: Element | null = null;
	const blocked = { submits: 0, navigations: 0, requests: 0 };

	// Nothing a trigger does may send a form or leave the page while the audit is running.
	const onSubmit = (event: Event): void => {
		event.preventDefault();
		event.stopImmediatePropagation();
		blocked.submits++;
	};

	// A click the browser delivers, as it does when Enter or Space activates a button.
	const onClick = (event: Event): void => {
		if (event.isTrusted && current !== null && event.composedPath().includes(current)) {
			clicks++;
		}
	};

	type NavigateEventLike = Event & {
		hashChange?: boolean;
		destination?: { sameDocument?: boolean };
	};

	const onNavigate = (event: NavigateEventLike): void => {
		// Fragment and history-state changes stay in the document, so they are let through.
		if (event.hashChange || event.destination?.sameDocument || !event.cancelable) {
			return;
		}

		event.preventDefault();
		blocked.navigations++;
	};

	const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
	const formPrototype = typeof HTMLFormElement === "function" ? HTMLFormElement.prototype : null;
	const originalSubmit = formPrototype?.submit;
	const originalRequestSubmit = formPrototype?.requestSubmit;

	window.addEventListener("submit", onSubmit, true);
	window.addEventListener("click", onClick, true);
	navigation?.addEventListener("navigate", onNavigate);

	if (formPrototype) {
		formPrototype.submit = function submit(): void {
			blocked.submits++;
		};

		if (originalRequestSubmit) {
			formPrototype.requestSubmit = function requestSubmit(): void {
				blocked.submits++;
			};
		}
	}

	function unblock(): void {
		window.removeEventListener("submit", onSubmit, true);
		window.removeEventListener("click", onClick, true);
		navigation?.removeEventListener("navigate", onNavigate);

		if (formPrototype && originalSubmit) {
			formPrototype.submit = originalSubmit;
		}

		if (formPrototype && originalRequestSubmit) {
			formPrototype.requestSubmit = originalRequestSubmit;
		}
	}

	/** The boxes of the trigger's `aria-controls` targets, to tell when one is still changing size. */
	function geometryOf(targets: readonly Element[]): string {
		return targets
			.map((target) => {
				const rect = target.getBoundingClientRect();

				return `${Math.round(rect.width)}x${Math.round(rect.height)}`;
			})
			.join(",");
	}

	/** Whether a transition or an animation that will end is running on the trigger's content. */
	function inMotion(trigger: Element, targets: readonly Element[]): boolean {
		if (typeof document.getAnimations !== "function") {
			return false;
		}

		for (const animation of document.getAnimations()) {
			const effect = animation.effect as KeyframeEffect | null;
			const timing = effect?.getComputedTiming?.();

			// An endless animation, such as a spinner, never settles and is not waited for.
			if (
				animation.playState !== "running" ||
				!timing ||
				timing.iterations === Number.POSITIVE_INFINITY
			) {
				continue;
			}

			const target = effect?.target ?? null;

			if (
				target === null ||
				targets.length === 0 ||
				trigger.contains(target) ||
				targets.some((controlled) => controlled.contains(target) || target.contains(controlled))
			) {
				return true;
			}
		}

		return false;
	}

	/** A shown modal dialog that the trigger is not part of: whatever is pressed would land in it. */
	function behindModal(trigger: Element): boolean {
		for (const modal of document.querySelectorAll("dialog[open], [aria-modal=true]")) {
			if (modal.contains(trigger)) {
				continue;
			}

			if (modal.localName !== "dialog") {
				if (isShown(modal)) {
					return true;
				}

				continue;
			}

			try {
				if (modal.matches(":modal")) {
					return true;
				}
			} catch {
				// An engine without :modal: an open dialog is taken to be modeless.
			}
		}

		return false;
	}

	function shownOutside(trigger: Element): Element[] | null {
		const elements = everyElement(document.body ?? document, []);

		if (elements.length > scanLimit) {
			return null;
		}

		// Across the whole page only being rendered counts, not where. A carousel or ticker moves
		// its slides in and out of the document for ever, and counting those as content that
		// appeared would put down to a key press what the page did by itself. Content that is moved
		// into view is still seen where `aria-controls` names it.
		return elements.filter((element) => !trigger.contains(element) && isShown(element, true));
	}

	function controlledShown(targets: readonly Element[]): boolean | null {
		return targets.length > 0 ? targets.some((target) => isShown(target)) : null;
	}

	function collapsedSinceBegin(): typeof expandedAtBegin {
		return expandedAtBegin.filter(({ index }) => {
			const other = found[index]!;

			return other.isConnected && other.getAttribute("aria-expanded") === "false";
		});
	}

	function read(index: number): DisclosureReading {
		const trigger = operable[index]!;
		const targets = controlledElements(trigger);
		let appeared: number | null = null;
		let disappeared: number | null = null;

		if (baseline !== null) {
			const now = shownOutside(trigger);

			if (now !== null) {
				const seen = new Set(now);

				appeared = now.filter((element) => !baseline!.has(element)).length;
				disappeared = [...baseline].filter((element) => !seen.has(element)).length;
			}
		}

		const nowGeometry = geometryOf(targets);
		// Only a box measured last time for the same trigger can be said to have changed size.
		const resized = measured === trigger && nowGeometry !== geometry;

		geometry = nowGeometry;
		measured = trigger;

		return {
			connected: trigger.isConnected,
			expanded: trigger.getAttribute("aria-expanded"),
			controlled: controlledShown(targets),
			appeared,
			disappeared,
			focused: deepActiveElement() === trigger,
			settling: resized || inMotion(trigger, targets),
			clicks,
			collapsed: collapsedSinceBegin().length,
			blocked: { ...blocked },
		};
	}

	function pointer(target: Element, types: readonly string[], bubbles: boolean): void {
		for (const type of types) {
			const init = { bubbles, cancelable: true, composed: true };

			target.dispatchEvent(
				type.startsWith("pointer") && typeof PointerEvent === "function"
					? new PointerEvent(type, init)
					: new MouseEvent(type, init),
			);
		}
	}

	const api: DisclosureApi = {
		begin(index) {
			const trigger = operable[index]!;
			const shown = shownOutside(trigger);

			scroll = { x: window.scrollX, y: window.scrollY };
			baseline = shown === null ? null : new Set(shown);
			current = trigger;
			focusAtBegin = deepActiveElement();
			clicks = 0;
			blocked.submits = 0;
			blocked.navigations = 0;
			blocked.requests = 0;
			geometry = geometryOf(controlledElements(trigger));
			measured = trigger;
			expandedAtBegin = found.flatMap((other, i) =>
				other !== trigger && other.getAttribute("aria-expanded") === "true" && isShown(other)
					? [{ index: i, controlled: controlledShown(controlledElements(other)) }]
					: [],
			);

			return read(index);
		},

		focus(index) {
			const trigger = operable[index]!;

			if (trigger instanceof HTMLElement || trigger instanceof SVGElement) {
				trigger.focus({ preventScroll: true });
			}

			return deepActiveElement() === trigger;
		},

		read,

		ready(index, action) {
			const trigger = operable[index]!;

			if (!trigger.isConnected || trigger.closest("[inert]") !== null || behindModal(trigger)) {
				return false;
			}

			const active = deepActiveElement();

			if (action === "key") {
				return active === trigger;
			}

			// A click is safe while focus is where the audit left it: on the trigger, on the one being
			// operated, or wherever it was before a trigger that cannot take focus was begun.
			return (
				active === trigger ||
				active === current ||
				active === null ||
				active === document.body ||
				active === focusAtBegin
			);
		},

		collapsed() {
			return collapsedSinceBegin().map(({ index, controlled }) => ({
				index,
				operable: index < operable.length,
				controlled,
				selector: index < sampled.length ? null : getSelector(found[index]!),
			}));
		},

		blur(index) {
			const trigger = operable[index]!;

			if (trigger instanceof HTMLElement || trigger instanceof SVGElement) {
				trigger.blur();
			}
		},

		click(index) {
			const trigger = operable[index]!;

			if (trigger instanceof HTMLElement) {
				trigger.click();
			} else {
				pointer(trigger, ["click"], true);
			}
		},

		hover(index, on) {
			const trigger = operable[index]!;

			pointer(trigger, on ? ["pointerover", "mouseover"] : ["pointerout", "mouseout"], true);

			// Enter and leave events do not bubble: the browser fires one on each ancestor the pointer
			// crosses into, and a menu usually listens on the item around its trigger.
			for (let target: Element | null = trigger; target; target = target.parentElement) {
				pointer(
					target,
					on ? ["pointerenter", "mouseenter"] : ["pointerleave", "mouseleave"],
					false,
				);
			}
		},

		end() {
			baseline = null;
			current = null;
			window.scrollTo(scroll.x, scroll.y);
		},

		finish() {
			const active = deepActiveElement();

			if (
				originalFocus?.isConnected &&
				originalFocus !== document.body &&
				(originalFocus instanceof HTMLElement || originalFocus instanceof SVGElement)
			) {
				originalFocus.focus({ preventScroll: true });
			} else if (active instanceof HTMLElement && active !== document.body) {
				active.blur();
			}

			window.scrollTo(originalScroll.x, originalScroll.y);

			unblock();

			delete store[`${stashKey}Api`];
		},
	};

	store[`${stashKey}Api`] = api;

	return {
		triggers: sampled.map((trigger) => ({
			html: html(trigger),
			role: ariaRole(trigger),
			expanded: trigger.getAttribute("aria-expanded"),
			hasControlled: controlledElements(trigger).length > 0,
			inTabOrder: trigger instanceof HTMLElement && trigger.tabIndex >= 0,
			inComposite: trigger.closest(COMPOSITE) !== null,
			spaceExpected: trigger.localName === "button" || ariaRole(trigger) === "button",
			link: trigger.localName === "a" && trigger.hasAttribute("href"),
		})),
		skipped,
		skippedTotal,
		eligible: eligible.length,
	};
}

const composedInstallScript = dom.withHelpers(
	[...dom.DISCLOSURE_TRIGGER_HELPERS, getSelector],
	installDisclosureScript,
);

export { composedInstallScript as installDisclosureScript };

/**
 * Call one of the functions installDisclosureScript left on the page. Answers `{ gone: true }` when
 * they are no longer there, which means the document was replaced.
 */
export function callDisclosureScript(
	stashKey: string,
	method: keyof DisclosureApi,
	...args: unknown[]
): unknown {
	const api = (window as unknown as Record<string, unknown>)[`${stashKey}Api`] as
		| Record<string, (...args: unknown[]) => unknown>
		| undefined;

	if (!api) {
		return { gone: true } satisfies DisclosureGone;
	}

	return api[method]!(...args) ?? null;
}

/** Whether the functions installDisclosureScript left on the page are still there. */
export function isDisclosureInstalledScript(stashKey: string): boolean {
	return `${stashKey}Api` in window;
}
