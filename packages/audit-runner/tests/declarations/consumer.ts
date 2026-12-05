import { runAllAudits } from "@a11y-pulse/audit-runner";
import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { runFocusAppearanceAudit } from "@a11y-pulse/focus-appearance-audit";

// @ts-expect-error runAllAudits is a function, so it cannot be assigned to a symbol.
export const invalidRunAllAudits: symbol = runAllAudits;

// @ts-expect-error runFocusAppearanceAudit is a function, so it cannot be assigned to a symbol.
export const invalidRunFocusAppearanceAudit: symbol = runFocusAppearanceAudit;

// @ts-expect-error a number does not implement BrowserAdaptor.
export const invalidBrowserAdaptor: BrowserAdaptor = 123;

export async function failingFocusElements(adaptor: BrowserAdaptor) {
	const result = await runFocusAppearanceAudit(adaptor);
	return result.elements.filter((element) => !element.passed);
}
