function setShipping(open) {
	document.getElementById("ship-toggle").setAttribute("aria-expanded", String(open));
	document.getElementById("ship").hidden = !open;
}

function shippingOpen() {
	return document.getElementById("ship-toggle").getAttribute("aria-expanded") === "true";
}

function onShippingClick(handler) {
	document.getElementById("ship-toggle").addEventListener("click", handler);
}
