export type {
	ElementRef,
	ResizeTextAuditAdaptor as BrowserAdaptor,
	ResizeTextAuditAdaptor,
} from "./adaptor.js";
export type { ResizeTextOptions } from "./audit.js";
export { classifyResizedText, runResizeTextAudit } from "./audit.js";
export type {
	ResizeTextAxis,
	ResizeTextElementResult,
	ResizeTextFindingKind,
	ResizeTextRect,
	ResizeTextResult,
	ResizeTextViewport,
	ViewportMeta,
} from "./result.js";
