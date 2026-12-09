import type { InterceptedRequest } from "@a11y-pulse/browser-adaptor";
import type { DisclosureSkipReason } from "@a11y-pulse/browser-adaptor/dom";

/** The kinds of control the explorer knows. Only disclosures are explored so far. */
export const CONTROL_KINDS = ["disclosure", "tab", "dialog"] as const;

export type ControlKind = (typeof CONTROL_KINDS)[number];

export type IneligibleReason =
	| "not-collapsed"
	| "submits-form"
	| "navigating-link"
	| "disabled"
	| "hidden";

export type TriggerInfo = { selector: string; html: string; name: string; groupSignature: string };

export type ReproductionStep = {
	action: "open";
	selector: string;
	name: string;
	text: string;
	groupSignature: string;
	/** The trigger's explicit role, else its implicit one (`button`, `link`), else null. For a replayer's role-and-name fallback. */
	role: string | null;
	/** The first `aria-controls` id that resolved when the open state was verified, else null. */
	panelId: string | null;
	/** Requests blocked in this control's window, popup reports included. Replaying without blocking would send them. */
	requestsBlocked: {
		count: number;
		first: Pick<InterceptedRequest, "method" | "url" | "navigation"> | null;
	};
};

/** The trigger as the page reports it, before the host computes its signature. */
export type LocatedTrigger = {
	selector: string;
	html: string;
	name: string;
	groupKey: string;
	role: string | null;
};

export type Located =
	| { found: "none" }
	| { found: "many"; count: number }
	| { found: "one"; trigger: LocatedTrigger; ineligible: IneligibleReason | null };

export type PageSnapshot = {
	/** The trigger's state attribute, `aria-expanded` for a disclosure. Null once it is gone. */
	active: string | null;
	/** Whether the content the trigger reveals is rendered. Null when none resolves. */
	surfaceRendered: boolean | null;
	scrollX: number;
	scrollY: number;
	/** Popups the in-page guard has stopped so far. */
	popups: number;
};

export type PageState = {
	active: string | null;
	surfaceRendered: boolean | null;
	/** The surface's id or null. A disclosure's is its first `aria-controls` id that resolves. */
	surfaceId: string | null;
	popups: number;
};

/** Which stashed element `activateScript` activates. Nothing is stashed as a restorer yet. */
export type ActivationTarget = "trigger" | "restorer";

export const RESTORE_CHECKS = ["expanded", "panel", "focus", "scroll"] as const;

export type RestoreMismatch = (typeof RESTORE_CHECKS)[number];

export type ExplorationStop =
	| { reason: "not-found" }
	| { reason: "ambiguous"; count: number }
	| { reason: "not-eligible"; detail: IneligibleReason }
	| { reason: "requests-unblockable" }
	| { reason: "did-not-open" }
	/** A window opened that the adaptor saw but could not stop, so a request may have been sent. */
	| { reason: "popup-escaped" }
	| { reason: "time-limit" }
	| { reason: "scan-failed"; message: string }
	/** The element at the selector has another signature or name than the one selected. */
	| { reason: "target-changed" }
	/** The control at `by` was not put back, so this one was not touched. */
	| { reason: "page-left-changed"; by: string }
	/** The control at `by` let a popup escape, so this one was not touched. */
	| { reason: "after-popup-escaped"; by: string };

export type BlockedSideEffects = {
	/** The first `MAX_BLOCKED_REQUESTS` reports in arrival order. Popup reports have `popup: true`. */
	requests: InterceptedRequest[];
	/** Total request reports, including those beyond the list limit. */
	requestCount: number;
	/** Popup attempts the in-page guard blocked. */
	popups: number;
};

export type ExploreDisclosureOptions<T> = {
	selector: string;
	scan: () => Promise<T>;
	/** Deadline in milliseconds for starting work. An active scan can finish after the deadline. */
	timeLimit?: number;
};

export type ExploreControl = {
	selector: string;
	/** What selection saw. An element at `selector` with another signature or name is not touched. */
	expect?: { groupSignature: string; name: string };
};

export type ControlOutcome =
	| "explored"
	| "not-opened"
	| "not-restored"
	| "popup-escaped"
	| "not-reached"
	| "target-changed";

export type ControlCoverage = {
	selector: string;
	/** The expected signature, else the located element's, else null. */
	groupSignature: string | null;
	/** The expected name, else the located element's, else null. */
	name: string | null;
	outcome: ControlOutcome;
	stopped: ExplorationStop | null;
};

export type ExploreDisclosuresOptions<T> = {
	controls: readonly ExploreControl[];
	scan: () => Promise<T>;
	/** Milliseconds for the whole loop before no new work starts. A scan already running is let finish. */
	timeLimit?: number;
};

export type ExploredControl<T> = {
	control: ExploreControl;
	result: ExplorationResult<T>;
	coverage: ControlCoverage;
};

export type ExploreDisclosuresResult<T> = {
	/** One entry per control, in the order given. */
	controls: ExploredControl<T>[];
	/** Requests and popups blocked outside every control's window. They belong to no control. */
	blocked: BlockedSideEffects;
};

export type ExplorationResult<T> = {
	trigger: TriggerInfo | null;
	/** Set once the trigger is found. */
	step: ReproductionStep | null;
	/** The return value of a completed scan, even if it finished after the deadline. */
	scan: T | null;
	/** The first stop reason, or null. An escaped popup takes precedence. */
	stopped: ExplorationStop | null;
	restoration: { restored: boolean; mismatches: RestoreMismatch[] };
	/**
	 * Request reports and popup attempts recorded in this control's window, from its click through
	 * restoration. From `exploreDisclosure`, everything recorded during the run.
	 */
	blocked: BlockedSideEffects;
};

export type DiscoverySkipReason =
	| DisclosureSkipReason
	| "not-collapsed"
	| "in-shadow-root"
	| "opens-dialog"
	| "no-unique-selector";

/** Where a control sits, for a person-facing label. Never part of the group key. */
export type Place = { landmark: string | null; heading: string | null };

/**
 * One structural group of collapsed disclosures, represented by the caller's previous
 * representative while it is still a member, else by the member whose name hashes lowest.
 */
export type DisclosureCandidate = {
	selector: string;
	/** The representative's untruncated opening tag. */
	html: string;
	name: string;
	groupKey: string;
	groupSignature: string;
	/** How many candidates share the group, the representative included. */
	groupSize: number;
	/** Where the representative sits. */
	place: Place;
};

export type DiscoverySkip = { selector: string; html: string; reason: DiscoverySkipReason };

export type Discovery = {
	/** Every eligible group, in document order of its representative. No cut-off. */
	candidates: DisclosureCandidate[];
	/** Triggers found, eligible or not. */
	found: number;
	/** Eligible triggers, before grouping. */
	eligible: number;
	/** Every trigger left alone, counted by reason. */
	skippedCounts: Partial<Record<DiscoverySkipReason, number>>;
	/** The first `DISCOVERY_SKIP_LIMIT` left alone, in document order, html truncated. */
	skipped: DiscoverySkip[];
};

/** What the discovery script returns: groups by key, before the host adds signatures. */
export type DiscoveredPage = Omit<Discovery, "candidates"> & {
	groups: {
		key: string;
		size: number;
		selector: string;
		html: string;
		name: string;
		place: Place;
	}[];
};

export type DiscoverOptions = {
	/** Selectors for controls the caller explores itself, left out as `excluded`. */
	exclude?: string | readonly string[];
	/** Replaces `DEFAULT_RISKY_NAME_PATTERN`. Never null. */
	riskyNamePattern?: string;
	/**
	 * Group signature to the name of the member that represented it last time. That member stays the
	 * representative while it is in the group.
	 */
	previousRepresentatives?: Readonly<Record<string, string>>;
};

export type SelectOptions = {
	max: number;
	/** Group signatures never to select. Wins over `keep`. */
	skip?: readonly string[];
	/** Group signatures always selected. At most `max` of them, or `selectDisclosures` throws a `RangeError`. */
	keep?: readonly string[];
};
