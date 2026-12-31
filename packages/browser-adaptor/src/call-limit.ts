/** How long a page may take to answer one call when the caller names no limit. */
export const DEFAULT_CALL_TIMEOUT_MS = 50_000;

// What the calls made after an overdue one share between them, so an audit's clean-up can still
// reach a page that was only slow.
const CLEAN_UP_MS = 5_000;

// The least any call gets. It is long enough for a page that has recovered to answer, so one overdue
// call never locks the page out for good.
const LATE_CALL_MS = 500;

/** The page did not answer a call in time. Its scripts are most likely stuck in a loop. */
export class PageUnresponsiveError extends Error {
	constructor(silentMs: number) {
		super(`The page stopped responding (no answer for ${Math.round(silentMs)}ms)`);
		this.name = "PageUnresponsiveError";
	}
}

type PendingCall = { startedAt: number };

// Calls each page has not answered yet, oldest first, shared by every adaptor wrapping that page.
const pendingCalls = new WeakMap<object, Set<PendingCall>>();

function pendingCallsOf(page: object): Set<PendingCall> {
	let pending = pendingCalls.get(page);

	if (pending === undefined) {
		pending = new Set();
		pendingCalls.set(page, pending);
	}

	return pending;
}

function timeAllowed(oldest: PendingCall | undefined, now: number, timeoutMs: number): number {
	if (oldest === undefined) {
		return timeoutMs;
	}

	const cleanUpMs = Math.min(CLEAN_UP_MS, timeoutMs);
	const left = oldest.startedAt + timeoutMs + cleanUpMs - now;

	return Math.max(left, Math.min(LATE_CALL_MS, timeoutMs));
}

export type CallLimitOptions = {
	/** Whether the call can only succeed if the page answered it. Defaults to true. */
	provesResponsive?: boolean;
};

/**
 * Run a call to `page`, rejecting with a `PageUnresponsiveError` once it has gone unanswered for
 * `timeoutMs` (0 = no limit). A stuck page answers nothing, so the calls made while an earlier one is
 * unanswered are measured from when that one started instead of each waiting `timeoutMs` again.
 */
export async function limitCall<T>(
	page: object,
	timeoutMs: number,
	call: () => Promise<T>,
	{ provesResponsive = true }: CallLimitOptions = {},
): Promise<T> {
	if (timeoutMs <= 0) {
		return call();
	}

	const pending = pendingCallsOf(page);
	const entry: PendingCall = { startedAt: performance.now() };
	const [oldest] = pending;
	const silentSince = (oldest ?? entry).startedAt;
	const allowedMs = timeAllowed(oldest, entry.startedAt, timeoutMs);

	pending.add(entry);

	const answer = (async () => call())();

	answer.then(
		() => {
			// An older call can go unanswered on a page that is fine, such as one waiting for an animation
			// frame that never comes. It must not count against the calls that follow. If a later answer
			// has already cleared this call, only newer ones are left, and those still count.
			if (provesResponsive && pending.has(entry)) {
				for (const earlier of pending) {
					if (earlier === entry) {
						break;
					}

					pending.delete(earlier);
				}
			}

			pending.delete(entry);
		},
		() => pending.delete(entry),
	);

	let timer: ReturnType<typeof setTimeout> | undefined;

	try {
		return await Promise.race([
			answer,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new PageUnresponsiveError(performance.now() - silentSince)),
					allowedMs,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}
