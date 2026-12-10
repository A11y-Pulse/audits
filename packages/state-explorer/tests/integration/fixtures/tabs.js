// Every role="tab" selects itself on click, unless it is disabled: its tablist's other tabs are
// unselected and each tab's aria-controls panel is shown only while it is selected. Selections are
// counted by id on `window.selections`, and every press or click a tab gets on `window.presses`.
window.selections = {};
window.presses = 0;

function tablistOf(tab) {
	return tab.closest("[role=tablist]");
}

function selectTab(tab) {
	for (const other of tablistOf(tab).querySelectorAll("[role=tab]")) {
		const selected = other === tab;
		other.setAttribute("aria-selected", String(selected));
		other.tabIndex = selected ? 0 : -1;
		const panel = document.getElementById(other.getAttribute("aria-controls") || "");

		if (panel) {
			panel.hidden = !selected;
		}
	}

	window.selections[tab.id] = (window.selections[tab.id] || 0) + 1;
}

for (const type of ["pointerdown", "mousedown", "click"]) {
	document.addEventListener(type, (event) => {
		if (event.target.closest("[role=tab]")) {
			window.presses += 1;
		}
	});
}

document.addEventListener("click", (event) => {
	const tab = event.target.closest("[role=tab]");

	if (!tab || !tablistOf(tab) || tab.disabled || tab.getAttribute("aria-disabled") === "true") {
		return;
	}

	selectTab(tab);
});
