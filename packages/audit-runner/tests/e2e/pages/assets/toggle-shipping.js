{
	const trigger = document.getElementById("ship-toggle");
	const panel = document.getElementById("ship");

	if (!trigger || !panel) {
		throw new Error("The shipping fixture is missing its disclosure.");
	}

	trigger.addEventListener("click", () => {
		const open = trigger.getAttribute("aria-expanded") !== "true";

		trigger.setAttribute("aria-expanded", String(open));
		panel.hidden = !open;
	});
}
