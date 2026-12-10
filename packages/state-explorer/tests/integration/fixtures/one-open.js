// Follows Bootstrap 5.3.3's collapse and accordion (collapse.js, _transitions.scss), without
// Bootstrap. A toggle has `data-toggle="collapse"` and names its panel with `aria-controls`.
// Showing sets the toggle's aria-expanded="true" at once, swaps the panel's `collapse` for
// `collapsing` at height 0 and grows it to its full height over a 350ms height transition with
// overflow hidden; once the transition ends, or a fallback timer of the duration and 5ms fires, the
// panel gets `collapse show`. Hiding runs the same in reverse. The toggle has `collapsed` while its
// panel is hidden.
//
// A panel with `data-parent`, as `data-bs-parent`, is an accordion item: showing it first hides the
// shown panels with the same parent, so one item is open at a time. A click on a toggle while its
// own panel is transitioning does nothing, as show() and hide() return early. So does a click on an
// item while a sibling under the same parent is transitioning. Bootstrap's show() means to return
// then too, but its selector for such a sibling (`.collapse.collapsing`) never matches one, as the
// panel loses `collapse` while it moves; this is the stricter case.
//
// Each toggle's clicks are counted by id on `window.clicks`. A link toggle does not follow its
// link, as Bootstrap's does not. A panel fires `hidden` once it has collapsed. With `?track`, each
// panel shown sends `POST /opened?<panel id>`. With `?vanish`, a panel is hidden at once when it
// starts to collapse, while its height still moves, as some accordions hide their content first.
window.clicks = {};

const collapseOptions = new URLSearchParams(location.search);
const PADDING_MS = 5;
const movingPanels = new Set();

if (collapseOptions.has("vanish")) {
	document.documentElement.classList.add("vanish");
}

function afterTransition(panel, done) {
	const duration = Number.parseFloat(getComputedStyle(panel).transitionDuration) * 1000;
	let called = false;
	const finish = (event) => {
		if (called || (event && event.target !== panel)) {
			return;
		}

		called = true;
		panel.removeEventListener("transitionend", finish);
		done();
	};
	panel.addEventListener("transitionend", finish);
	setTimeout(() => finish(), duration + PADDING_MS);
}

function setToggle(panel, open) {
	const toggle = document.querySelector(`[data-toggle=collapse][aria-controls="${panel.id}"]`);
	toggle.setAttribute("aria-expanded", String(open));
	toggle.classList.toggle("collapsed", !open);
}

function showPanel(panel) {
	movingPanels.add(panel);
	panel.classList.remove("collapse");
	panel.classList.add("collapsing");
	panel.style.height = "0px";
	setToggle(panel, true);

	if (collapseOptions.has("track")) {
		fetch(`/opened?${panel.id}`, { method: "POST" }).catch(() => {});
	}

	afterTransition(panel, () => {
		movingPanels.delete(panel);
		panel.classList.remove("collapsing");
		panel.classList.add("collapse", "show");
		panel.style.height = "";
	});
	panel.style.height = `${panel.scrollHeight}px`;
}

function hidePanel(panel) {
	movingPanels.add(panel);
	panel.style.height = `${panel.getBoundingClientRect().height}px`;
	panel.offsetHeight;
	panel.classList.add("collapsing", "hiding");
	panel.classList.remove("collapse", "show");
	setToggle(panel, false);
	panel.style.height = "";
	afterTransition(panel, () => {
		movingPanels.delete(panel);
		panel.classList.remove("collapsing", "hiding");
		panel.classList.add("collapse");
		panel.dispatchEvent(new Event("hidden"));
	});
}

/** Show or hide the panel, as a click on its toggle does. */
function togglePanel(panel) {
	if (movingPanels.has(panel)) {
		return;
	}

	if (panel.classList.contains("show")) {
		hidePanel(panel);

		return;
	}

	const parent = panel.dataset.parent;
	const siblings = parent
		? Array.from(document.querySelectorAll(`[data-parent="${parent}"]`)).filter(
				(other) => other !== panel,
			)
		: [];

	if (siblings.some((other) => movingPanels.has(other))) {
		return;
	}

	for (const other of siblings) {
		if (other.classList.contains("show")) {
			hidePanel(other);
		}
	}

	showPanel(panel);
}

document.addEventListener("click", (event) => {
	const toggle = event.target.closest("[data-toggle=collapse]");

	if (!toggle) {
		return;
	}

	window.clicks[toggle.id] = (window.clicks[toggle.id] ?? 0) + 1;

	if (toggle.localName === "a") {
		event.preventDefault();
	}

	togglePanel(document.getElementById(toggle.getAttribute("aria-controls")));
});
