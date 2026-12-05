export type {
	ElementRef,
	TextSpacingAuditAdaptor,
	TextSpacingAuditAdaptor as BrowserAdaptor,
} from "./adaptor.js";
export type { TextSpacingOptions } from "./audit.js";
export { classifyTextSpacing, runTextSpacingAudit } from "./audit.js";
export type {
	CandidateSnapshot,
	TextSpacingAxis,
	TextSpacingElementResult,
	TextSpacingFindingKind,
	TextSpacingRect,
	TextSpacingResult,
} from "./result.js";
