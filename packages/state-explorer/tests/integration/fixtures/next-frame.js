let nextFrameAction = null;

function onNextFrame(action) {
	nextFrameAction = action;
}

const pageRequestAnimationFrame = window.requestAnimationFrame.bind(window);

window.requestAnimationFrame = (callback) =>
	pageRequestAnimationFrame((time) => {
		const action = nextFrameAction;
		nextFrameAction = null;
		action?.();
		callback(time);
	});
