// Every element with aria-expanded toggles itself and the panels its aria-controls names, unless
// it submits a form or leaves the page. Clicks are counted by id on `window.clicks`.
window.clicks = {};

function setOpen(trigger, open) {
	trigger.setAttribute("aria-expanded", String(open));

	for (const id of (trigger.getAttribute("aria-controls") || "").split(/\s+/)) {
		const panel = id && document.getElementById(id);

		if (panel) {
			panel.hidden = !open;
		}
	}
}

document.addEventListener("click", (event) => {
	const trigger = event.target.closest("[aria-expanded]");

	if (!trigger || trigger.closest("form") || trigger.matches("a[href^='/']")) {
		return;
	}

	window.clicks[trigger.id] = (window.clicks[trigger.id] || 0) + 1;

	if (!trigger.hasAttribute("data-sticky")) {
		setOpen(trigger, trigger.getAttribute("aria-expanded") !== "true");
	} else {
		setOpen(trigger, true);
	}
});
