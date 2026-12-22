export type { ContextChangeOnFocusResult } from "@a11y-pulse/context-change-on-focus-audit";
export type { DisclosureOperabilityResult } from "@a11y-pulse/disclosure-operability-audit";
export type { FilenameAltTextResult } from "@a11y-pulse/filename-alt-text-audit";
export type { FocusAppearanceResult } from "@a11y-pulse/focus-appearance-audit";
export type { FocusNotObscuredResult } from "@a11y-pulse/focus-not-obscured-audit";
export type { FocusOrderResult } from "@a11y-pulse/focus-order-audit";
export type { KeyboardTrapResult } from "@a11y-pulse/keyboard-trap-audit";
export type { MovingContentResult } from "@a11y-pulse/moving-content-audit";
export type { OrphanedTabRolesResult } from "@a11y-pulse/orphaned-tab-roles-audit";
export type { PasteBlockingResult } from "@a11y-pulse/paste-blocking-audit";
export type { ReflowResult } from "@a11y-pulse/reflow-audit";
export type { ResizeTextResult } from "@a11y-pulse/resize-text-audit";
export type { SkipLinkResult } from "@a11y-pulse/skip-link-audit";
export type {
	ControlCandidate,
	ControlCoverage,
	ControlKind,
	DialogFocusResult,
	DialogFocusTarget,
	DialogFocusTraversal,
	DisclosureCandidate,
	ExplorationResult,
	ReproductionStep,
} from "@a11y-pulse/state-explorer";
export type { SuspiciousNameResult } from "@a11y-pulse/suspicious-accessible-name-audit";
export type { TextSpacingResult } from "@a11y-pulse/text-spacing-audit";
export type { UnreachableControlsResult } from "@a11y-pulse/unreachable-controls-audit";
export {
	AUDIT_FAILED_TAG,
	AXE_CORE_AUDIT_ID,
	BrowserClosedError,
	failedAuditOutput,
} from "./audit-failure.js";
export { runAxeCore } from "./axe-core.js";
export type { Browser, Engine, Format, ParsedArgs } from "./cli-args.js";
export {
	BROWSERS,
	DEFAULT_MAX_DURATION,
	ENGINES,
	FORMATS,
	parseArgs,
	USAGE,
} from "./cli-args.js";
export { formatSimple } from "./format-simple.js";
export type {
	AuditAdaptors,
	AuditRunnerOptions,
	AuditRunnerResult,
	ProgressCallback,
	StateExplorerControl,
	StateExplorerDiscoverOptions,
	StateExplorerOptions,
	WarningCallback,
} from "./run-audits.js";
export {
	AUDIT_IDS,
	DEFAULT_TAB_PASS_MAX_DURATION,
	RESIZE_TEXT_MIN_VIEWPORT_WIDTH,
	runAllAudits,
} from "./run-audits.js";
export { base64Replacer, toJson } from "./serialise.js";
export type { AuditDescription } from "./to-axe/audit-metadata.js";
export { AUDIT_METADATA } from "./to-axe/audit-metadata.js";
export type {
	AuditEvidence,
	AuditMetadata,
	AuditNode,
	AuditOutput,
	CountedResult,
} from "./to-axe/audit-output.js";
export {
	AUDIT_INCONCLUSIVE_TAG,
	emptyOutput,
	evidenceCheck,
	inconclusiveOutput,
	mergeOutputs,
	toNode,
	toResult,
} from "./to-axe/audit-output.js";
export {
	CONTEXT_CHANGE_ON_FOCUS_AUDIT_ID,
	CONTEXT_CHANGE_ON_FOCUS_EVIDENCE_CHECK_ID,
	contextChangeOnFocusToAxe,
} from "./to-axe/context-change-on-focus.js";
export {
	DIALOG_FOCUS_MANAGEMENT_AUDIT_ID,
	DIALOG_FOCUS_MANAGEMENT_EVIDENCE_CHECK_ID,
	dialogFocusManagementToAxe,
} from "./to-axe/dialog-focus-management.js";
export {
	DISCLOSURE_OPERABILITY_AUDIT_ID,
	DISCLOSURE_OPERABILITY_EVIDENCE_CHECK_ID,
	disclosureOperabilityToAxe,
} from "./to-axe/disclosure-operability.js";
export {
	FILENAME_ALT_TEXT_AUDIT_ID,
	FILENAME_ALT_TEXT_EVIDENCE_CHECK_ID,
	filenameAltTextToAxe,
} from "./to-axe/filename-alt-text.js";
export {
	FOCUS_APPEARANCE_AUDIT_ID,
	FOCUS_APPEARANCE_EVIDENCE_CHECK_ID,
	focusAppearanceToAxe,
} from "./to-axe/focus-appearance.js";
export {
	FOCUS_COLOR_ONLY_AUDIT_ID,
	FOCUS_COLOR_ONLY_EVIDENCE_CHECK_ID,
	focusColorOnlyToAxe,
} from "./to-axe/focus-color-only.js";
export {
	FOCUS_INDICATOR_CONTRAST_AUDIT_ID,
	FOCUS_INDICATOR_CONTRAST_EVIDENCE_CHECK_ID,
	focusIndicatorContrastToAxe,
} from "./to-axe/focus-indicator-contrast.js";
export {
	FOCUS_NOT_OBSCURED_AUDIT_ID,
	FOCUS_NOT_OBSCURED_EVIDENCE_CHECK_ID,
	focusNotObscuredToAxe,
} from "./to-axe/focus-not-obscured.js";
export {
	FOCUS_ORDER_AUDIT_ID,
	FOCUS_ORDER_EVIDENCE_CHECK_ID,
	focusOrderToAxe,
} from "./to-axe/focus-order.js";
export {
	KEYBOARD_TRAP_AUDIT_ID,
	KEYBOARD_TRAP_EVIDENCE_CHECK_ID,
	keyboardTrapToAxe,
} from "./to-axe/keyboard-trap.js";
export {
	MOVING_CONTENT_AUDIT_ID,
	MOVING_CONTENT_EVIDENCE_CHECK_ID,
	movingContentToAxe,
} from "./to-axe/moving-content.js";
export {
	ORPHANED_TAB_ROLES_AUDIT_ID,
	ORPHANED_TAB_ROLES_EVIDENCE_CHECK_ID,
	orphanedTabRolesToAxe,
} from "./to-axe/orphaned-tab-roles.js";
export {
	ACCESSIBLE_AUTHENTICATION_AUDIT_ID,
	PASTE_BLOCKING_EVIDENCE_CHECK_ID,
	pasteBlockingToAxe,
} from "./to-axe/paste-blocking.js";
export { REFLOW_AUDIT_ID, REFLOW_EVIDENCE_CHECK_ID, reflowToAxe } from "./to-axe/reflow.js";
export {
	RESIZE_TEXT_AUDIT_ID,
	RESIZE_TEXT_EVIDENCE_CHECK_ID,
	resizeTextInapplicable,
	resizeTextToAxe,
} from "./to-axe/resize-text.js";
export {
	SKIP_LINK_AUDIT_ID,
	SKIP_LINK_EVIDENCE_CHECK_ID,
	skipLinkToAxe,
} from "./to-axe/skip-link.js";
export type {
	DiscoveryEvidence,
	FailedOpenStateAudit,
	OpenStateMatch,
	ReproducibleNode,
} from "./to-axe/state-explorer.js";
export {
	STATE_EXPLORER_AUDIT_ID,
	STATE_EXPLORER_EVIDENCE_CHECK_ID,
	stateExplorerToAxe,
	withStateFindings,
} from "./to-axe/state-explorer.js";
export {
	SUSPICIOUS_ACCESSIBLE_NAME_AUDIT_ID,
	SUSPICIOUS_ACCESSIBLE_NAME_EVIDENCE_CHECK_ID,
	suspiciousAccessibleNameToAxe,
} from "./to-axe/suspicious-accessible-name.js";
export {
	TEXT_SPACING_AUDIT_ID,
	TEXT_SPACING_EVIDENCE_CHECK_ID,
	textSpacingToAxe,
} from "./to-axe/text-spacing.js";
export {
	CONTROL_WITHOUT_ROLE_AUDIT_ID,
	KEYBOARD_REACHABILITY_AUDIT_ID,
	UNREACHABLE_CONTROLS_EVIDENCE_CHECK_ID,
	unreachableControlsToAxe,
} from "./to-axe/unreachable-controls.js";
