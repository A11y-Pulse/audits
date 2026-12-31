import type { ElementRef } from "../adaptor.js";
import { limitCall, PageUnresponsiveError } from "../call-limit.js";

type HandlePage = {
	evaluateHandle(fn: () => Element | null): Promise<{ dispose(): Promise<void> }>;
};

export async function evaluateHandle(
	page: HandlePage,
	timeoutMs: number,
	fn: () => Element | null,
): Promise<ElementRef> {
	const pending = page.evaluateHandle(fn);

	try {
		return await limitCall(page, timeoutMs, () => pending);
	} catch (error) {
		if (error instanceof PageUnresponsiveError) {
			void pending.then((handle) => handle.dispose()).catch(() => {});
		}

		throw error;
	}
}

type FocusSession = {
	send(
		method: "Emulation.setFocusEmulationEnabled",
		params: { enabled: boolean },
	): Promise<unknown>;
};

const focusEmulatedPages = new WeakSet<object>();

export async function ensureFocusReporting<Page extends object>(
	page: Page,
	timeoutMs: number,
	sessionFor: (page: Page) => Promise<FocusSession | null>,
	warnIfUnavailable = true,
): Promise<void> {
	try {
		// A cached session can be returned without the page answering.
		const session = await limitCall(page, timeoutMs, () => sessionFor(page), {
			provesResponsive: false,
		});

		if (!session) {
			if (warnIfUnavailable) {
				console.warn("Could not open a CDP session for the browser adaptor");
			}

			return;
		}

		const setEnabled = (enabled: boolean) =>
			limitCall(page, timeoutMs, () =>
				session.send("Emulation.setFocusEmulationEnabled", { enabled }),
			);

		if (focusEmulatedPages.has(page)) {
			// Chromium ignores a redundant enable, so re-asserting has to toggle.
			await setEnabled(false);
		}

		await setEnabled(true);
		focusEmulatedPages.add(page);
	} catch (error) {
		console.warn("Could not enable focus emulation for the browser adaptor", { error });
	}
}
