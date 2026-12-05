export type { BrowserAdaptor, ElementRef } from "@a11y-pulse/browser-adaptor";
export type { PasteBlockingOptions } from "./audit.js";
export { DEFAULT_FIELD_LIMIT, DEFAULT_REPORT_LIMIT, runPasteBlockingAudit } from "./audit.js";
export type {
	AuthFieldKind,
	BlockMechanism,
	InspectedField,
	SuppressedAction,
} from "./browser-scripts.js";
export type { FieldClassification, PasteBlockingSignal, Verdict } from "./classify.js";
export { classifyField } from "./classify.js";
export type { PasteBlockDetection, PasteBlockingField, PasteBlockingResult } from "./result.js";
