import type { InterceptedRequest } from "@a11y-pulse/browser-adaptor";
import type { DisclosureSkipReason } from "@a11y-pulse/browser-adaptor/dom";

/** The kinds of control the explorer knows. */
export const CONTROL_KINDS = ["disclosure", "tab", "dialog"] as const;

export type ControlKind = (typeof CONTROL_KINDS)[number];

export type IneligibleReason =
	| "not-collapsed"
	| "submits-form"
	| "navigating-link"
	| "disabled"
	| "hidden"
	/** A tab that is already selected. */
	| "already-selected"
	/** A tab that could not be put back: its tablist has no one other usable selected tab. */
	| "no-selected-tab"
	/** A dialog opener with `aria-expanded="true"`, or whose dialog is shown already. */
	| "already-open"
	| "unsafe-keyboard-activation"
	/** A modal dialog is shown and the control is not inside it. */
	| "behind-modal";

export type TriggerInfo = {
	selector: string;
	html: string;
	name: string;
	groupSignature: string;
	/** The kind the control was explored as. */
	kind: ControlKind;
};

export type ReproductionStep = {
	/** `select` for a tab, `open` for the other kinds. */
	action: "open" | "select";
	/** When present, focus the trigger and press this key instead of clicking. */
	key?: "Enter";
	kind: ControlKind;
	selector: string;
	name: string;
	text: string;
	groupSignature: string;
	/** The trigger's explicit role, else its implicit one (`button`, `link`), else null. For a replayer's role-and-name fallback. */
	role: string | null;
	/** The id of the surface when the open state was verified, else null. */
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
	/** The kind's group key: `tabGroupKey` for a tab, `dialogGroupKey` for a dialog, else `groupKey`. */
	groupKey: string;
	role: string | null;
	/** The kind it was asked to locate, else the kind detected. */
	kind: ControlKind;
};

export type Located =
	| { found: "none" }
	| { found: "many"; count: number }
	| { found: "one"; trigger: LocatedTrigger; ineligible: IneligibleReason | null };

export type PageSnapshot = {
	/** The trigger's state attribute: `aria-selected` for a tab, else `aria-expanded`. Null once it is gone. */
	active: string | null;
	/**
	 * Whether the content the trigger reveals is rendered, or for a dialog whether the dialog is
	 * shown. Null when none resolves.
	 */
	surfaceRendered: boolean | null;
	scrollX: number;
	scrollY: number;
	/** `location.href`. */
	url: string;
	/** Popups the in-page guard has stopped so far. */
	popups: number;
};

export type PageState = {
	active: string | null;
	surfaceRendered: boolean | null;
	/**
	 * The surface's id, or null when it has none or there is no surface. A disclosure's or tab's
	 * surface is the first `aria-controls` id that resolves, else for a tab the tab panel whose
	 * `aria-labelledby` names it. A dialog's is the element the opener names while that is shown,
	 * else the last dialog element shown since the snapshot, else the element the opener names.
	 */
	surfaceId: string | null;
	popups: number;
	/** For a dialog, whether an element matches `:popover-open` that did not at the snapshot. */
	popover?: boolean;
};

/**
 * Which stashed element `activateScript` activates, or whose surface `settleSurfaceScript` waits
 * for. A tab's restorer is the tab selected before.
 */
export type ActivationTarget = "trigger" | "restorer";

/** The ways `dismissScript` closes a dialog, after Escape, in the order they are tried. */
export type DismissStep = "native-close" | "expanded-trigger" | "dismiss-control";

/** The restoration checks of every kind, in the order mismatches are reported. Each kind has some. */
export const RESTORE_CHECKS = [
	"expanded",
	"selected",
	"panel",
	"dialog",
	"background",
	/** Another control expanded before is collapsed now. */
	"others",
	"focus",
	"scroll",
	"url",
] as const;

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

/** What is open while `scan` runs, passed to it. */
export type OpenControl = {
	/** The kind it is explored as. */
	kind: ControlKind;
	/** The control's selector, as given. */
	selector: string;
	/** The surface's id when the open state was verified, else null: the step's `panelId`. */
	panelId: string | null;
	/** A selector that matched only the surface just before the scan, else null. */
	surfaceSelector: string | null;
};

export type DialogFocusTarget = {
	kind: "inside" | "trigger" | "background" | "document" | "browser";
	selector: string | null;
};

export type DialogFocusTraversal = "cycle" | "outside" | "incomplete";

export type DialogFocusResult = {
	modality: "native" | "aria" | "non-modal" | "ambiguous";
	initial: DialogFocusTarget;
	/** The first Tab destination when focus started outside the dialog. */
	afterTab: DialogFocusTarget | null;
	entry: "immediate" | "next-tab" | "missed" | "incomplete";
	forward: DialogFocusTraversal;
	backward: DialogFocusTraversal;
	/** Only dismissals by keyboard, before the explorer restores the page. */
	dismissedBy: "escape" | "control" | null;
	returnedTo: DialogFocusTarget | null;
	/** Whether the original opener was still present when focus returned. */
	triggerPresent: boolean | null;
	/** Each attempted key and its intended target. */
	keys: { key: "Enter" | "Tab" | "Shift+Tab" | "Escape"; target: DialogFocusTarget }[];
	interrupted:
		| "time-limit"
		| "step-limit"
		| "dialog-changed"
		| "focus-changed"
		| "navigation"
		| "popup-escaped"
		| "error"
		| null;
};

export type ExploreDisclosureOptions<T> = {
	selector: string;
	/** Explore it as this kind, whatever its markup says. */
	kind?: ControlKind;
	scan: (open: OpenControl) => Promise<T>;
	/** Activate dialog openers by keyboard and observe focus before restoration. */
	dialogFocus?: boolean;
	/** Deadline in milliseconds for starting work. An active scan can finish after the deadline. */
	timeLimit?: number;
};

export type ExploreControlOptions<T> = ExploreDisclosureOptions<T>;

export type ExploreControl = {
	selector: string;
	/**
	 * Explore it as this kind, whatever its markup says. Without one, `exploreControls` detects it
	 * and `exploreDisclosures` takes a disclosure.
	 */
	kind?: ControlKind;
	/** What selection saw. An element at `selector` with another signature or name is not touched. */
	expect?: { groupSignature: string; name: string };
};

export type ControlOutcome =
	"explored" | "not-opened" | "not-restored" | "popup-escaped" | "not-reached" | "target-changed";

export type ControlCoverage = {
	selector: string;
	/** The expected signature, else the located element's, else null. */
	groupSignature: string | null;
	/** The expected name, else the located element's, else null. */
	name: string | null;
	/** The kind it was explored as, else the kind it was given, else null. */
	kind: ControlKind | null;
	outcome: ControlOutcome;
	stopped: ExplorationStop | null;
};

export type ExploreDisclosuresOptions<T> = {
	controls: readonly ExploreControl[];
	/** Runs once for each control while it is open. */
	scan: (open: OpenControl) => Promise<T>;
	/** Activate dialog openers by keyboard and observe focus before restoration. */
	dialogFocus?: boolean;
	/** Milliseconds for the whole loop before no new work starts. A scan already running is let finish. */
	timeLimit?: number;
};

export type ExploreControlsOptions<T> = ExploreDisclosuresOptions<T>;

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

export type ExploreControlsResult<T> = ExploreDisclosuresResult<T>;

export type ExplorationResult<T> = {
	trigger: TriggerInfo | null;
	/** Set once the trigger is found. */
	step: ReproductionStep | null;
	/** The return value of a completed scan, even if it finished after the deadline. */
	scan: T | null;
	/** Observations from a dialog opened with the keyboard when requested. */
	dialogFocus?: DialogFocusResult;
	/** The first stop reason, or null. An escaped popup takes precedence. */
	stopped: ExplorationStop | null;
	restoration: { restored: boolean; mismatches: RestoreMismatch[] };
	/**
	 * Request reports and popup attempts recorded in this control's window, from its activation
	 * through restoration. From `exploreControl` and `exploreDisclosure`, everything recorded during
	 * the run.
	 */
	blocked: BlockedSideEffects;
};

export type DiscoverySkipReason =
	| DisclosureSkipReason
	| "not-collapsed"
	| "in-shadow-root"
	| "opens-dialog"
	| "no-unique-selector"
	/** A tab that is already selected. */
	| "already-selected"
	/** A tab with no ancestor whose role is `tablist`. */
	| "no-tablist"
	/** A tab whose tablist has no one other usable selected tab to put it back with. */
	| "no-selected-tab"
	/** A tab past the first `maxTabsPerTablist` of its tablist. */
	| "tablist-cap"
	/** A dialog opener past the first `maxOpenersPerContainer` look-alikes among its siblings. */
	| "opener-cap"
	/** A dialog opener with `aria-expanded="true"`, or whose dialog is shown already. */
	| "already-open"
	/** A modal dialog is shown and the control is not inside it. */
	| "behind-modal";

/** Where a control sits, for a person-facing label. Never part of the group key. */
export type Place = { landmark: string | null; heading: string | null };

/**
 * One structural group of controls of one kind, represented by the caller's previous
 * representative while it is still a member, else by the member whose name hashes lowest.
 */
export type ControlCandidate = {
	kind: ControlKind;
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

/** The name candidates had when only disclosures were found. */
export type DisclosureCandidate = ControlCandidate;

export type DiscoverySkip = {
	kind: ControlKind;
	selector: string;
	html: string;
	reason: DiscoverySkipReason;
};

export type Discovery = {
	/** Every eligible group, in document order of its representative. No cut-off. */
	candidates: ControlCandidate[];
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
		kind: ControlKind;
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
	/**
	 * Replaces `DEFAULT_RISKY_NAME_PATTERN`, and for dialog openers
	 * `DEFAULT_RISKY_DIALOG_NAME_PATTERN`. Never null.
	 */
	riskyNamePattern?: string;
	/**
	 * Group signature to the name of the member that represented it last time. That member stays the
	 * representative while it is in the group.
	 */
	previousRepresentatives?: Readonly<Record<string, string>>;
	/** The kinds to find. All of them by default. Empty or unknown throws a `RangeError`. */
	kinds?: readonly ControlKind[];
	/** How many tabs of one tablist may be candidates. A whole number of 1 or more. */
	maxTabsPerTablist?: number;
	/**
	 * How many look-alike dialog openers among the children of one parent may be candidates, as they
	 * may all open one dialog. A whole number of 1 or more.
	 */
	maxOpenersPerContainer?: number;
};

export type SelectOptions = {
	max: number;
	/** Group signatures never to select. Wins over `keep`. */
	skip?: readonly string[];
	/** Group signatures always selected. At most `max` of them, or `selectControls` throws a `RangeError`. */
	keep?: readonly string[];
};
