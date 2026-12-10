// A modal dialog that does its work in the order @radix-ui/react-dialog 1.3.4 does, without the
// animation. `#help-opener` is a DialogTrigger: type="button", aria-haspopup="dialog", aria-expanded
// and data-state, aria-controls only while open, and a click toggles the dialog. Opening portals an
// overlay and the content from `#help-content` (role="dialog", no aria-modal) to the end of body.
// Then, deepest component first as React runs effects: body gets pointer-events: none
// (DismissableLayer); focus moves to the first tabbable element in the content and is kept there
// (FocusScope); a focus guard is put at each end of body (useFocusGuards); and every other child of
// body, but scripts and live regions, gets aria-hidden="true" and data-aria-hidden="true"
// (hideOthers). Scrolling is locked on body (RemoveScroll). Escape closes it unless this script has
// data-escape="ignore", as with onEscapeKeyDown={(event) => event.preventDefault()}, and so does a
// button with data-dialog-close. Closing unmounts the dialog, undoes the rest, and focuses the
// trigger afterwards from a 0ms timer, as Radix's FocusScope does.
{
	const ignoreEscape = document.currentScript?.dataset.escape === "ignore";
	const trigger = document.getElementById("help-opener");
	const template = document.getElementById("help-content");

	if (!(trigger instanceof HTMLButtonElement) || !(template instanceof HTMLTemplateElement)) {
		throw new Error("The Radix dialog fixture is missing its trigger or content.");
	}

	// `__helpKeys` counts Enter or Space pressed while the trigger had focus, as the disclosure audit
	// presses them.
	const counts = /** @type {{ __helpOpened: number, __helpKeys: number }} */ (
		/** @type {unknown} */ (window)
	);
	counts.__helpOpened = 0;
	counts.__helpKeys = 0;
	/** @type {(() => void) | null} */
	let close = null;

	/**
	 * Hide every child of body that neither is nor holds a kept element, as hideOthers does, and
	 * return what undoes it.
	 *
	 * @param {Element} content
	 * @returns {() => void}
	 */
	function hideOthers(content) {
		/** @type {Set<Node>} */
		const kept = new Set();
		const stops = new Set([
			content,
			...Array.from(document.body.querySelectorAll("[aria-live], script")),
		]);

		for (const target of stops) {
			/** @type {Node | null} */
			let node = target;

			while (node && !kept.has(node)) {
				kept.add(node);
				node = node.parentNode;
			}
		}

		/** @type {{ child: Element, controlled: boolean }[]} */
		const hidden = [];

		/** @param {Element} parent */
		const deep = (parent) => {
			if (stops.has(parent)) {
				return;
			}

			for (const child of Array.from(parent.children)) {
				if (kept.has(child)) {
					deep(child);

					continue;
				}

				const already = child.getAttribute("aria-hidden");
				const controlled = already === null || already === "false";
				child.setAttribute("data-aria-hidden", "true");

				if (controlled) {
					child.setAttribute("aria-hidden", "true");
				}

				hidden.push({ child, controlled });
			}
		};

		deep(document.body);

		return () => {
			for (const { child, controlled } of hidden) {
				if (controlled) {
					child.removeAttribute("aria-hidden");
				}

				child.removeAttribute("data-aria-hidden");
			}
		};
	}

	/**
	 * @param {HTMLButtonElement} trigger
	 * @param {HTMLTemplateElement} template
	 */
	function open(trigger, template) {
		counts.__helpOpened += 1;
		const overlay = document.createElement("div");
		overlay.setAttribute("data-state", "open");
		overlay.style.cssText =
			"position: fixed; inset: 0; background: rgb(0 0 0 / 50%); pointer-events: auto";
		const content = document.createElement("div");
		content.id = "radix-r1";
		content.setAttribute("role", "dialog");
		content.setAttribute("aria-labelledby", "radix-r2");
		content.setAttribute("data-state", "open");
		content.tabIndex = -1;
		content.style.cssText =
			"position: fixed; top: 20%; left: 20%; padding: 1em; background: white; pointer-events: auto";
		content.append(template.content.cloneNode(true));
		document.body.append(overlay, content);
		trigger.setAttribute("aria-expanded", "true");
		trigger.setAttribute("aria-controls", content.id);
		trigger.setAttribute("data-state", "open");

		const pointerEvents = document.body.style.pointerEvents;
		document.body.style.pointerEvents = "none";

		const tabbable = content.querySelector("input, select, textarea, button, [tabindex='0']");
		/** @type {HTMLElement} */
		let lastFocused = tabbable instanceof HTMLElement ? tabbable : content;
		lastFocused.focus();

		/** @param {FocusEvent} event */
		const onFocusIn = (event) => {
			if (event.target instanceof HTMLElement && content.contains(event.target)) {
				lastFocused = event.target;
			} else {
				lastFocused.focus();
			}
		};

		/** @param {FocusEvent} event */
		const onFocusOut = (event) => {
			const to = event.relatedTarget;

			if (to !== null && !(to instanceof Node && content.contains(to))) {
				lastFocused.focus();
			}
		};
		document.addEventListener("focusin", onFocusIn);
		document.addEventListener("focusout", onFocusOut);

		const guards = /** @type {const} */ (["afterbegin", "beforeend"]).map((where) => {
			const guard = document.createElement("span");
			guard.setAttribute("data-radix-focus-guard", "");
			guard.tabIndex = 0;
			guard.style.cssText = "outline: none; opacity: 0; position: fixed; pointer-events: none";
			document.body.insertAdjacentElement(where, guard);

			return guard;
		});

		const unhide = hideOthers(content);
		const scrollLock = document.createElement("style");
		scrollLock.textContent = "body { overflow: hidden !important; }";
		document.head.append(scrollLock);

		/** @param {KeyboardEvent} event */
		const onKey = (event) => {
			if (event.key === "Escape" && !ignoreEscape) {
				close?.();
			}
		};
		document.addEventListener("keydown", onKey, { capture: true });

		for (const button of Array.from(content.querySelectorAll("[data-dialog-close]"))) {
			button.addEventListener("click", () => close?.());
		}

		close = () => {
			close = null;
			overlay.remove();
			content.remove();
			trigger.setAttribute("aria-expanded", "false");
			trigger.removeAttribute("aria-controls");
			trigger.setAttribute("data-state", "closed");
			document.removeEventListener("keydown", onKey, { capture: true });
			scrollLock.remove();
			unhide();

			for (const guard of guards) {
				guard.remove();
			}

			document.removeEventListener("focusin", onFocusIn);
			document.removeEventListener("focusout", onFocusOut);
			document.body.style.pointerEvents = pointerEvents;
			setTimeout(() => trigger.focus(), 0);
		};
	}

	trigger.addEventListener("click", () => (close ? close() : open(trigger, template)));
	trigger.addEventListener("keydown", (event) => {
		if (event.key === "Enter" || event.key === " ") {
			counts.__helpKeys += 1;
		}
	});
}
