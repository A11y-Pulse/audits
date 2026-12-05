export type {
	BrowserAdaptor,
	ElementInspection,
	ElementRef,
	UnreachableControlsAdaptor,
} from "./adaptor.js";
export type { UnreachableControlsOptions } from "./audit.js";
export {
	createUnreachableControlsAudit,
	DEFAULT_CANDIDATE_LIMIT,
	DEFAULT_FINDING_LIMIT,
	runUnreachableControlsAudit,
} from "./audit.js";
export type {
	ControlSignals,
	MissingRoleControl,
	MissingRoleReason,
	UnreachableControl,
	UnreachableControlsResult,
	UnreachableReason,
} from "./result.js";
