// Mounts the panel's content the first time it opens, so even a check that reads hidden elements
// finds it new.
{
	const trigger = document.getElementById("ship-toggle");
	const panel = document.getElementById("ship");
	const content = document.getElementById("ship-content");

	if (!trigger || !panel || !(content instanceof HTMLTemplateElement)) {
		throw new Error("The shipping details fixture is missing its disclosure.");
	}

	trigger.addEventListener("click", () => {
		if (panel.childElementCount === 0) {
			panel.append(content.content.cloneNode(true));
		}
	});
}
