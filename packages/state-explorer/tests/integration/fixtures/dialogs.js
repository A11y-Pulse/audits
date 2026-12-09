// Records the id of every element clicked, in order, on `window.clicked`, and mounts the
// role="dialog" elements the fixtures open.
window.clicked = [];

document.addEventListener(
	"click",
	(event) => {
		window.clicked.push(event.target.closest("[id]")?.id ?? "");
	},
	true,
);

/**
 * Append a role="dialog" element to `parent` holding `html`, and call `onEscape` with it on the
 * first Escape pressed anywhere while it is in the document, when `onEscape` is given.
 */
function mountDialog(id, html, onEscape, parent = document.body) {
	const dialog = document.createElement("div");
	dialog.id = id;
	dialog.setAttribute("role", "dialog");
	dialog.setAttribute("aria-modal", "true");
	dialog.setAttribute("aria-label", id);
	dialog.innerHTML = html;
	parent.append(dialog);

	if (onEscape) {
		const onKey = (event) => {
			if (event.key === "Escape" && dialog.isConnected) {
				document.removeEventListener("keydown", onKey);
				onEscape(dialog);
			}
		};
		document.addEventListener("keydown", onKey);
	}

	return dialog;
}

/** Open a `<dialog>` modally on each click of `opener`. */
function opensModal(opener, dialog) {
	opener.addEventListener("click", () => dialog.showModal());
}

/** Open the dialog a `commandfor` button names on click, in an engine without invoker commands. */
function invokeCommandsOnClick() {
	if ("commandForElement" in HTMLButtonElement.prototype) {
		return;
	}

	for (const button of document.querySelectorAll("button[commandfor]")) {
		const dialog = document.getElementById(button.getAttribute("commandfor"));

		if (button.getAttribute("command") === "show-modal") {
			button.addEventListener("click", () => dialog.showModal());
		}
	}
}
