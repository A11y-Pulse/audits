import type { InterceptedRequest } from "@a11y-pulse/browser-adaptor";
import { truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
import type {
	BlockedSideEffects,
	ControlCandidate,
	ControlKind,
	DiscoverySkip,
	DiscoverySkipReason,
	ExplorationResult,
	ExplorationStop,
	ExploreControlsResult,
	ExploredControl,
	IneligibleReason,
	ReproductionStep,
	RestoreMismatch,
} from "@a11y-pulse/state-explorer";
import type { ImpactValue, NodeResult } from "axe-core";
import {
	type AuditMetadata,
	type AuditNode,
	type AuditOutput,
	type CountedResult,
	emptyOutput,
	evidenceCheck,
	flatTarget,
	inconclusiveOutput,
	toResult,
} from "./audit-output.js";

export const STATE_EXPLORER_AUDIT_ID = "state-explorer";

export const STATE_EXPLORER_EVIDENCE_CHECK_ID = "state-explorer-evidence";

export const METADATA: AuditMetadata = {
	id: STATE_EXPLORER_AUDIT_ID,
	help: "Content a control reveals is checked like the rest of the page",
	description:
		"Opens a named disclosure, tab or dialog, or ones it finds on the page itself, and checks what each reveals with axe-core and the audits that only read the page, blocking unsafe requests and popups, then checks the page was put back as it was.",
	helpUrl: "https://www.a11ypulse.com/docs/state-explorer",
	impact: "moderate",
	tags: ["cat.keyboard"],
};

/** A node found only once a control was opened, with the steps that reach that state. */
export type ReproducibleNode = NodeResult & { reproduce: ReproductionStep[] };

type FindingBucket = "violations" | "incomplete";

/** The buckets of an open-state scan that can hold new findings: axe-core's, or an audit's. */
export type StateFindings = Pick<AuditOutput, FindingBucket>;

const FINDING_BUCKETS: readonly FindingBucket[] = ["violations", "incomplete"];

const IMPACT_ORDER: readonly ImpactValue[] = ["minor", "moderate", "serious", "critical"];

function nodeKey(ruleId: string, node: NodeResult): string {
	return `${ruleId}\n${flatTarget(node)}`;
}

function severer(
	first: CountedResult["impact"],
	second: CountedResult["impact"],
): CountedResult["impact"] {
	const rank = (impact: CountedResult["impact"]) => (impact ? IMPACT_ORDER.indexOf(impact) : -1);

	return rank(second) > rank(first) ? second : first;
}

/**
 * Merge open-state findings by rule and target. A target that passed at load can fail when open.
 * Combine tags and keep the higher impact. Only listed nodes can be compared with the baseline,
 * so new entries count only those nodes.
 */
export function withStateFindings(
	load: AuditOutput,
	state: StateFindings,
	step: ReproductionStep,
): AuditOutput {
	const seen = new Set(
		FINDING_BUCKETS.flatMap((bucket) =>
			load[bucket].flatMap((rule) => rule.nodes.map((node) => nodeKey(rule.id, node))),
		),
	);

	const merge = (bucket: FindingBucket): CountedResult[] => {
		const merged = [...load[bucket]];

		for (const { nodeCount: _stateCount, ...rule } of state[bucket]) {
			const found: ReproducibleNode[] = rule.nodes
				.filter((node) => !seen.has(nodeKey(rule.id, node)))
				.map((node) => ({ ...node, reproduce: [step] }));

			if (found.length === 0) {
				continue;
			}

			const index = merged.findIndex((entry) => entry.id === rule.id);
			const existing = merged[index];

			if (existing) {
				merged[index] = {
					...existing,
					impact: severer(existing.impact, rule.impact),
					tags: [...new Set([...existing.tags, ...rule.tags])],
					nodes: [...existing.nodes, ...found],
				};

				if (existing.nodeCount !== undefined) {
					merged[index].nodeCount = existing.nodeCount + found.length;
				}
			} else {
				merged.push({ ...rule, nodes: found });
			}
		}

		return merged;
	};

	return {
		violations: merge("violations"),
		incomplete: merge("incomplete"),
		passes: [...load.passes],
		inapplicable: [...load.inapplicable],
	};
}

const INELIGIBLE: Record<IneligibleReason, string> = {
	"not-collapsed": 'The explorer requires aria-expanded="false" before clicking.',
	"submits-form": "This control would submit a form, so it was not opened.",
	"navigating-link": "This control is a link to another page, so it was not opened.",
	disabled: "This control is disabled, so it was not opened.",
	hidden: "This control is not rendered, so it was not opened.",
	"already-selected":
		"This tab is already selected, so its panel was checked with the rest of the page and the tab was not selected again.",
	"no-selected-tab":
		'This tab was not selected, because it could not have been put back: that needs a tablist around it with exactly one other tab that has aria-selected="true" and could be selected again.',
	"already-open":
		'This control has aria-expanded="true" or its dialog is already shown, so it was not opened.',
};

/** Why a control did not open, by kind, before any blocked request that may explain it. */
const DID_NOT_OPEN: Record<ControlKind, string> = {
	disclosure:
		"The control did not open or stay open after the click. Check aria-expanded and the visibility of the panel named by aria-controls.",
	tab: "The tab did not become selected, or did not stay selected, after it was clicked. Check aria-selected and the visibility of its tab panel.",
	dialog:
		"No dialog was shown after the click, or it did not stay shown. Check that the control shows a <dialog>, or an element whose role is dialog or alertdialog.",
};

const MISMATCHES: Record<RestoreMismatch, string> = {
	expanded: "aria-expanded",
	selected: "which tab is selected",
	panel: "panel visibility",
	dialog: "whether a dialog is shown",
	background: "the page behind the dialog (inert, aria-hidden, overflow or pointer-events)",
	focus: "focus",
	scroll: "the scroll position",
	url: "the URL",
};

/** What a blocked request tried to do, as a phrase. */
function attempted(request: InterceptedRequest): string {
	return request.navigation
		? `load ${request.url}`
		: `send a ${request.method} request to ${request.url}`;
}

/** Why the panel may not have opened, when requests were blocked while it was operated. */
function blockedReason({ requests, requestCount }: BlockedSideEffects): string {
	const [first] = requests;

	if (!first) {
		return "";
	}

	const [count, which] =
		requestCount === 1
			? ["1 request it sent was", "it"]
			: [`${requestCount} requests it sent were`, "the first"];

	return ` ${count} blocked (${which} tried to ${attempted(first)}), which may be why.`;
}

/** Why exploration never got as far as the trigger, as a phrase. */
function unlocatedReason(stop: ExplorationStop | null): string {
	if (stop?.reason === "ambiguous") {
		return `${stop.count} elements match the selector it was given, which must match exactly one`;
	}

	if (stop?.reason === "requests-unblockable") {
		return "the browser adaptor cannot block requests, so nothing was opened";
	}

	return "nothing on the page matches the selector it was given";
}

/** Why exploration of a control stopped short. */
function stopMessage(stop: ExplorationStop, result: ExplorationResult<unknown>): string {
	switch (stop.reason) {
		case "not-found":
		case "ambiguous":
		case "requests-unblockable": {
			const reason = unlocatedReason(stop);

			return `${reason[0]!.toUpperCase()}${reason.slice(1)}.`;
		}
		case "not-eligible":
			return INELIGIBLE[stop.detail];
		case "did-not-open":
			return `${DID_NOT_OPEN[result.trigger?.kind ?? "disclosure"]}${blockedReason(result.blocked)}`;
		case "popup-escaped":
			return "The explorer stopped because this control opened a popup. Its first request may have reached the server.";
		case "time-limit":
			return result.trigger === null
				? "The time limit was reached before this control, so it was not opened."
				: "Exploring this control reached its time limit.";
		case "scan-failed":
			return `axe-core failed while this control was open: ${stop.message}`;
		case "target-changed":
			return "The page changed before this control was opened: the element at its selector is no longer the one that was selected, so it was not clicked.";
		case "page-left-changed":
			return `${stop.by} was not put back, so this control was not opened.`;
		case "after-popup-escaped":
			return `${stop.by} opened a popup that may have sent a request, so this control was not opened.`;
	}
}

/** An audit that only reads the page and threw while the control was open. */
export type FailedOpenStateAudit = { id: string; message: string };

/** What the evidence says about discovery and selection. */
export type DiscoveryEvidence = {
	found: number;
	eligible: number;
	candidates: number;
	selected: number;
	skipped: Partial<Record<DiscoverySkipReason, number>>;
	skippedList: DiscoverySkip[];
};

/** What an open-state scan must carry for its control's node: the reading audits that threw. */
type ScanWithFailures = { failed: readonly FailedOpenStateAudit[] };

/** Every sentence explaining why a control cannot pass, or none for a clean one. */
function problems(
	result: ExplorationResult<unknown>,
	failedAudits: readonly FailedOpenStateAudit[],
): string[] {
	const { stopped, restoration, scan } = result;
	const sentences: string[] = [];

	if (stopped) {
		sentences.push(stopMessage(stopped, result));
	}

	for (const { id, message } of failedAudits) {
		sentences.push(`${id} failed while the control was open: ${message}`);
	}

	if (!restoration.restored) {
		const differ = restoration.mismatches.map((mismatch) => MISMATCHES[mismatch]).join(", ");
		sentences.push(`After restoration, these values still differed: ${differ}.`);
	}

	if (sentences.length > 0) {
		sentences.push(
			scan
				? "The report includes findings from the partial scan."
				: "The content it reveals was not checked.",
		);
	}

	return sentences;
}

/**
 * One `state-explorer` node per control, with its coverage, the requests blocked outside every
 * control's window, and discovery's evidence when it ran. Clean controls pass; every other control
 * needs review. `candidates` maps a discovered control's group signature to its candidate. Each
 * control's failed reading audits come from its own `result.scan.failed`.
 */
export function stateExplorerToAxe(
	explored: ExploreControlsResult<ScanWithFailures>,
	discovery: DiscoveryEvidence | null,
	candidates: ReadonlyMap<string, ControlCandidate>,
): AuditOutput {
	const { controls } = explored;

	if (controls.length === 0) {
		return { ...emptyOutput(), inapplicable: [toResult(METADATA, [])] };
	}

	const [first] = controls;
	const lone = controls.length === 1 && !first!.control.expect && !first!.result.trigger;

	if (lone || controls.every(({ result }) => result.stopped?.reason === "requests-unblockable")) {
		return inconclusiveOutput(METADATA, unlocatedReason(first!.result.stopped));
	}

	const passed: AuditNode[] = [];
	const review: AuditNode[] = [];

	for (const entry of controls) {
		const node = controlNode(entry, explored.blocked, discovery, candidates);
		(node.failureSummary === undefined ? passed : review).push(node);
	}

	return {
		...emptyOutput(),
		passes: passed.length > 0 ? [toResult(METADATA, passed)] : [],
		incomplete: review.length > 0 ? [toResult(METADATA, review)] : [],
	};
}

function controlNode(
	{ control, result, coverage }: ExploredControl<ScanWithFailures>,
	blockedOutsideControls: BlockedSideEffects,
	discovery: DiscoveryEvidence | null,
	candidates: ReadonlyMap<string, ControlCandidate>,
): AuditNode {
	const { trigger, step, stopped, restoration, blocked } = result;
	const failedAudits = result.scan?.failed ?? [];
	const candidate = control.expect ? candidates.get(control.expect.groupSignature) : undefined;
	const sentences = problems(result, failedAudits);
	const node: AuditNode = {
		selector: trigger?.selector ?? control.selector,
		html: trigger?.html ?? (candidate ? truncateHtml(candidate.html) : ""),
		evidence: evidenceCheck(
			STATE_EXPLORER_EVIDENCE_CHECK_ID,
			"moderate",
			"What opening this control did",
			{
				step,
				stopped,
				restoration,
				blocked,
				coverage,
				group: candidate
					? { signature: candidate.groupSignature, size: candidate.groupSize }
					: null,
				blockedOutsideControls,
				...(discovery && { discovery }),
				failedAudits: failedAudits.length > 0 ? failedAudits.map(({ id }) => id) : undefined,
			},
		),
	};

	if (sentences.length > 0) {
		node.failureSummary = sentences.join(" ");
	}

	return node;
}
