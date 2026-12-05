export type { BrowserAdaptor, ElementRef, Rect } from "@a11y-pulse/browser-adaptor";
export type { FocusNotObscuredAudit, FocusNotObscuredOptions } from "./audit.js";
export {
	createFocusNotObscuredAudit,
	DEFAULT_SCREENSHOT_LIMIT,
	DEFAULT_SCROLLED_TO_TOP_LIMIT,
	runFocusNotObscuredAudit,
} from "./audit.js";
export type { ObscuredMeasurement, ObscuringBucket } from "./classify.js";
export { classifyObscuring } from "./classify.js";
export type {
	FocusNotObscuredElementResult,
	FocusNotObscuredResult,
} from "./result.js";
