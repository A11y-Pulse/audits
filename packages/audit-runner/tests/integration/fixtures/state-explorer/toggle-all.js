// Every button with aria-expanded toggles itself and the panel its aria-controls names, unless it
// has data-sticky, which only opens.
document.addEventListener("click", (event) => {
	const trigger =
		event.target instanceof Element ? event.target.closest("button[aria-expanded]") : null;

	if (!trigger) {
		return;
	}

	const open = trigger.hasAttribute("data-sticky") || trigger.getAttribute("aria-expanded") !== "true";
	trigger.setAttribute("aria-expanded", String(open));
	const panel = document.getElementById(trigger.getAttribute("aria-controls") || "");

	if (panel) {
		panel.hidden = !open;
	}
});
