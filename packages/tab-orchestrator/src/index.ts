export type {
	AuditSelfDisconnect,
	BaseAuditOptions,
	BaseAuditSummary,
} from "./audit-scaffold.js";
export {
	createAuditSelfDisconnect,
	DEFAULT_ELEMENT_LIMIT,
	DEFAULT_FAILED_ELEMENT_LIMIT,
	DEFAULT_SCREENSHOT_SETTLE_DELAY,
	DEFAULT_TIMEOUT,
} from "./audit-scaffold.js";
export type {
	ActiveElementBase,
	BaselinePayload,
	MeasureObscuringResult,
	PairContextPayload,
} from "./browser-scripts.js";
export {
	activeElementHandleScript,
	baselineScript,
	blurScript,
	clearMarkersScript,
	clearObscurerScript,
	elementRectScript,
	elementStylesScript,
	focusScript,
	hasFocusScript,
	heldFocusScript,
	installTabObserverScript,
	isCenterObscuredScript,
	markActiveElementScript,
	measureObscuringScript,
	needsCentringScript,
	obscurerHandleScript,
	pageDimensionsScript,
	pairContextScript,
	probeActiveElementScript,
	removeTabObserverScript,
	resetFocusStartScript,
	scrollToCenterScript,
	TABBABLE_SELECTOR,
	tabPreventedScript,
} from "./browser-scripts.js";
export { CONTEXT_SCREENSHOT_MARGIN, captureContextScreenshot } from "./capture-screenshot.js";
export { FOCUS_STYLE_PROPERTIES } from "./focus-style.js";
export { toObscuredMeasurement } from "./obscuring.js";
export type { TabOrchestrator, TabSessionOptions } from "./orchestrator.js";
export {
	createTabOrchestrator,
	DEFAULT_MAX_TAB_PRESSES,
	OBSCURER_ATTR,
	OBSCURING_RECHECK_DELAY_MS,
} from "./orchestrator.js";
export type { PairTarget } from "./pair-scripts.js";
export {
	endPairScript,
	hideCaretScript,
	pairRectScript,
	pairTargetHandleScript,
	pairTargetScript,
	transitionsSettledScript,
} from "./pair-scripts.js";
export type {
	ActiveElementInfo,
	Capability,
	ConsumerFailure,
	ContextChangeDetails,
	ContextChangeDrain,
	ContextChangeSignals,
	LateContextChange,
	ObscuredMeasurement,
	PairClipTarget,
	PairContext,
	SessionEndDetail,
	SessionEndReason,
	StyleSnapshot,
	TabConsumer,
	TabSessionHandle,
	TabSessionStats,
	TabStopSnapshot,
	UnattributedContextChange,
	UnfocusedPair,
} from "./types.js";
