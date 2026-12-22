export const POLL_INTERVAL_MS = 25;
// Keep blocking requests from delayed click handlers during restoration.
export const QUIET_AFTER_CLOSE_MS = 100;
// Allow time for a panel's or dialog's transition to finish.
export const SETTLE_SURFACE_MS = 500;

const OPEN_TIMEOUT_MS = 1_000;

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pollState<S>(
	read: () => Promise<S>,
	settled: (state: S) => boolean,
	deadline = Number.POSITIVE_INFINITY,
): Promise<S> {
	const until = Math.min(performance.now() + OPEN_TIMEOUT_MS, deadline);
	let state = await read();

	while (!settled(state) && performance.now() < until) {
		await sleep(POLL_INTERVAL_MS);
		state = await read();
	}

	return state;
}
