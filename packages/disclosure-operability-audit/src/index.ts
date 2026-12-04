export type { BrowserAdaptor, ElementRef } from "@a11y-pulse/browser-adaptor";
export {
	DEFAULT_RISKY_NAME_PATTERN,
	type DisclosureSkipReason,
} from "@a11y-pulse/browser-adaptor/dom";
export type { DisclosureOperabilityOptions } from "./audit";
export {
	DEFAULT_ACTIVATION_TIMEOUT_MS,
	DEFAULT_TRIGGER_LIMIT,
	runDisclosureOperabilityAudit,
} from "./audit";
export type {
	DisclosureAttempt,
	DisclosureClassification,
	DisclosureKey,
	DisclosureObservation,
	DisclosureRestore,
	DisclosureSignal,
	Verdict,
} from "./classify";
export { classifyTrigger } from "./classify";
export type {
	DisclosureOperabilityResult,
	DisclosureSkipped,
	DisclosureTrigger,
} from "./result";
