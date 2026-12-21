import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { nextPaintScript } from "@a11y-pulse/browser-adaptor/dom";
import { DEFAULT_RISKY_DIALOG_NAME_PATTERN } from "./discover.js";
import {
	type DialogPosition,
	dialogPositionScript,
	finishDialogEnterScript,
	guardDialogEnterScript,
} from "./page-scripts.js";
import { pollState, QUIET_AFTER_CLOSE_MS, SETTLE_SURFACE_MS, sleep } from "./timing.js";
import type { DialogFocusResult, DialogFocusTraversal, LocatedTrigger } from "./types.js";

// Require a complete dismissal name. A longer label such as "Close account" can be consequential.
export const DEFAULT_DISMISS_NAME_PATTERN =
	"^(close|dismiss|cancel)( (this )?(dialog|modal|window|popup))?$|^[×✕✖]$";

const MAX_TABS_PER_WALK = 32;
const RISKY_ACTIVATION = `${DEFAULT_RISKY_DIALOG_NAME_PATTERN}|\\b(save|submit|confirm|checkout)\\b`;

type DialogSession = {
	adaptor: BrowserAdaptor;
	stashKey: string;
	url: string;
	deadline: number;
	escaped: () => boolean;
};

type Tab = "Tab" | "Shift+Tab";

async function enter(
	{ adaptor, stashKey, url, deadline, escaped }: DialogSession,
	action: Parameters<typeof guardDialogEnterScript>[2],
): Promise<boolean> {
	if (!(await adaptor.evaluate(guardDialogEnterScript, stashKey, url, action))) {
		return false;
	}

	let accepted = false;

	try {
		if (!escaped() && performance.now() < deadline) {
			await adaptor.pressKey("Enter");
		}
	} finally {
		accepted = await adaptor.evaluate(finishDialogEnterScript, stashKey);
	}

	return accepted;
}

export async function openDialog(session: DialogSession, opener: LocatedTrigger): Promise<boolean> {
	await session.adaptor.ensureFocusReporting();

	return enter(session, { opener, riskyNamePattern: RISKY_ACTIVATION });
}

export function dialogPosition({ adaptor, stashKey, url }: DialogSession, pin = false) {
	return adaptor.evaluate(dialogPositionScript, stashKey, url, DEFAULT_DISMISS_NAME_PATTERN, pin);
}

export async function observeDialogFocus(
	session: DialogSession,
	selector: string,
	opened: DialogPosition,
): Promise<DialogFocusResult> {
	const result: DialogFocusResult = {
		modality: opened.modality,
		initial: opened.target,
		afterTab: null,
		entry: "incomplete",
		forward: "incomplete",
		backward: "incomplete",
		dismissedBy: null,
		returnedTo: null,
		triggerPresent: null,
		keys: [{ key: "Enter", target: { kind: "trigger", selector } }],
		interrupted: null,
	};

	if (opened.modality === "non-modal" || opened.modality === "ambiguous") {
		return result;
	}

	const { adaptor, escaped } = session;
	const deadline = session.deadline - QUIET_AFTER_CLOSE_MS;
	const settleBy = () => Math.min(deadline, performance.now() + SETTLE_SURFACE_MS);
	const read = () => dialogPosition(session);
	let current = opened;
	let dismissDirection: Tab | undefined;
	const inside = () => current.target.kind === "inside";

	function available(): boolean {
		if (escaped()) {
			result.interrupted = "popup-escaped";
		} else if (performance.now() >= deadline) {
			result.interrupted = "time-limit";
		}

		return result.interrupted === null || result.interrupted === "step-limit";
	}

	function stillOpen(): boolean {
		if (current.status !== "open") {
			result.interrupted = current.status === "closed" ? "dialog-changed" : current.status;
		} else if (current.modality !== opened.modality) {
			result.interrupted = "dialog-changed";
		}

		return available();
	}

	async function tab(key: Tab): Promise<boolean> {
		if (!stillOpen()) {
			return false;
		}

		result.keys.push({ key, target: current.target });
		await adaptor.pressKey(key);
		await adaptor.evaluate(nextPaintScript);
		current = await pollState(
			read,
			(state) =>
				state.status !== "open" ||
				state.target.kind === "inside" ||
				state.target.kind === "browser" ||
				(state.modality === "native" && state.target.kind === "document") ||
				escaped(),
			settleBy(),
		);

		return stillOpen();
	}

	async function walk(key: Tab, seekDismiss = false): Promise<DialogFocusTraversal> {
		const visited = new Set([current.token]);
		let throughBrowser = false;

		for (let step = 0; step < MAX_TABS_PER_WALK; step++) {
			if (!(await tab(key))) {
				return "incomplete";
			}

			// Firefox reports body with document focus between stops in native modals.
			if (
				current.target.kind === "browser" ||
				(current.modality === "native" && current.target.kind === "document")
			) {
				if (throughBrowser) {
					result.interrupted = "focus-changed";

					return "incomplete";
				}

				throughBrowser = true;

				continue;
			}

			throughBrowser = false;

			if (current.target.kind !== "inside") {
				return "outside";
			}

			if (current.dismiss) {
				dismissDirection ??= key;
			}

			if (visited.has(current.token) || (seekDismiss && current.dismiss)) {
				return "cycle";
			}

			visited.add(current.token);
		}

		result.interrupted = "step-limit";

		return "incomplete";
	}

	async function dismiss(key: "Escape" | "Enter"): Promise<void> {
		if (!stillOpen() || current.target.kind === "browser") {
			return;
		}

		result.keys.push({ key, target: current.target });

		if (key === "Escape") {
			await adaptor.pressKey(key);
		} else if (
			!(await enter(session, {
				token: current.token,
				dismissPattern: DEFAULT_DISMISS_NAME_PATTERN,
			}))
		) {
			result.interrupted = "focus-changed";

			return;
		}

		// Some dialogs drop aria-modal during their exit animation.
		current = await pollState(
			read,
			(state) => (state.status !== "open" && state.status !== "dialog-changed") || escaped(),
			deadline,
		);

		if (current.status !== "closed") {
			stillOpen();

			return;
		}

		if (!available()) {
			return;
		}

		result.dismissedBy = key === "Escape" ? "escape" : "control";
		// Backdrop animations can delay the site's own focus return until after the dialog hides.
		await sleep(QUIET_AFTER_CLOSE_MS);
		const settled = await pollState(
			read,
			(state) => state.status !== "closed" || state.target.kind === "trigger" || escaped(),
			settleBy(),
		);

		if (!available()) {
			return;
		}

		if (settled.status !== "closed") {
			result.interrupted = "dialog-changed";

			return;
		}

		result.returnedTo = settled.target;
		result.triggerPresent = settled.triggerPresent;
	}

	try {
		if (!stillOpen()) {
			return result;
		}

		current = await pollState(
			read,
			(state) => state.status !== "open" || state.target.kind === "inside" || escaped(),
			settleBy(),
		);

		if (!stillOpen()) {
			return result;
		}

		if (opened.target.kind === "inside" && !inside()) {
			result.interrupted = "focus-changed";

			return result;
		}

		result.initial = current.target;

		if (inside()) {
			result.entry = "immediate";
		} else if (await tab("Tab")) {
			result.afterTab = current.target;

			if (current.target.kind !== "browser") {
				result.entry = inside() ? "next-tab" : "missed";
			}
		}

		if (inside()) {
			result.forward = await walk("Tab");

			if (result.forward === "cycle") {
				result.backward = await walk("Shift+Tab");
			}

			if (result.forward === "outside" || result.backward === "outside") {
				const reverse = result.forward === "outside" ? "Shift+Tab" : "Tab";

				if ((await tab(reverse)) && current.target.kind === "browser") {
					await tab(reverse);
				}
			}
		}

		await dismiss("Escape");

		if (!result.dismissedBy && stillOpen() && inside()) {
			if (!current.dismiss) {
				await walk(dismissDirection ?? "Tab", true);
			}

			if (current.dismiss) {
				await dismiss("Enter");
			}
		}
	} catch {
		result.interrupted = "error";
	}

	return result;
}
