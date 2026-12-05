export type { BrowserAdaptor, ElementRef, Rect } from "@a11y-pulse/browser-adaptor";
export type { FocusAppearanceOptions } from "./audit.js";
export {
	createFocusAppearanceAudit,
	DEFAULT_SCREENSHOT_LIMIT,
	hasLowContrastIndicator,
	runFocusAppearanceAudit,
} from "./audit.js";
export type { StyleSnapshot } from "./detection.js";
export { MIN_LIGHTNESS_CONTRAST, omitIdleStyleSnapshot } from "./detection.js";
export { MIN_INDICATOR_CONTRAST } from "./indicator-contrast.js";
export type {
	ColorOnlyChange,
	DetectionMethod,
	FocusAppearanceResult,
	FocusAppearanceSummary,
	FocusElementResult,
	FocusFailureEvidence,
	IndicatorContrast,
	IndicatorDetection,
	NeedsReviewReason,
} from "./result.js";
