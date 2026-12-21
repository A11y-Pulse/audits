import type { DialogFocusResult, ExplorationResult } from "@a11y-pulse/state-explorer";
import {
	type AuditMetadata,
	type AuditOutput,
	emptyOutput,
	evidenceCheck,
	toNode,
	toResult,
} from "./audit-output.js";
import type { ReproducibleNode } from "./state-explorer.js";

export const DIALOG_FOCUS_MANAGEMENT_AUDIT_ID = "dialog-focus-management";

export const DIALOG_FOCUS_MANAGEMENT_EVIDENCE_CHECK_ID = "dialog-focus-management-evidence";

export const METADATA = {
	id: DIALOG_FOCUS_MANAGEMENT_AUDIT_ID,
	help: "Modal dialogs must move focus inside and return it on dismissal",
	description:
		"Checks that keyboard focus reaches a modal dialog and returns to a logical place when it closes (WCAG 2.4.3 Focus Order). Also checks Tab movement and how a keyboard user can dismiss the dialog.",
	helpUrl: "https://www.a11ypulse.com/docs/dialog-focus-management-audit",
	impact: "serious",
	tags: ["wcag2a", "wcag243", "cat.keyboard"],
} satisfies AuditMetadata;

type Assessment = {
	bucket: "violations" | "incomplete" | "passes";
	message: string;
};

function assess(focus: DialogFocusResult): Assessment {
	if (focus.modality === "ambiguous") {
		return {
			bucket: "incomplete",
			message:
				"Check whether this dialog is modal. If it is, check that focus stays inside until dismissal.",
		};
	}

	const failures: string[] = [];

	if (focus.entry === "missed") {
		failures.push(
			"Focus stayed outside the modal dialog when it opened and after the next Tab. Move focus into the dialog when it opens.",
		);
	}

	if (focus.dismissedBy && focus.returnedTo?.kind === "document" && focus.triggerPresent) {
		failures.push(
			"Closing the dialog left focus on the document. Return focus to the opener or a logical next control.",
		);
	}

	if (
		failures.length > 0 &&
		(!focus.interrupted || focus.interrupted === "step-limit" || focus.interrupted === "time-limit")
	) {
		return { bucket: "violations", message: failures.join(" ") };
	}

	if (focus.interrupted || focus.entry === "incomplete") {
		return {
			bucket: "incomplete",
			message:
				"The keyboard check was interrupted. Check focus on entry, in both Tab directions and after closing the dialog.",
		};
	}

	const review: string[] = [];

	if (focus.forward === "outside" || focus.backward === "outside") {
		const key = focus.forward === "outside" ? "Tab" : "Shift+Tab";
		review.push(
			`${key} moved focus outside the open modal dialog. Check whether the background is reachable.`,
		);
	} else if (focus.forward !== "cycle" || focus.backward !== "cycle") {
		review.push("Check that Tab and Shift+Tab stay inside the modal dialog.");
	}

	if (!focus.dismissedBy) {
		review.push(
			"No keyboard exit was verified. Check for a reachable close control or instructions for another way to leave.",
		);
	} else {
		if (focus.dismissedBy === "control") {
			review.push(
				"Escape did not dismiss the dialog. A close control worked from the keyboard. Check whether Escape should also close it.",
			);
		}

		if (focus.returnedTo?.kind !== "trigger" || !focus.triggerPresent) {
			const where = focus.returnedTo?.selector;
			review.push(
				where
					? `Focus went to ${where} on dismissal. Check whether that is a logical place to continue.`
					: "Check that focus returns to a logical place when the dialog closes.",
			);
		}
	}

	if (review.length > 0) {
		return { bucket: "incomplete", message: review.join(" ") };
	}

	return {
		bucket: "passes",
		message: "Focus entered and stayed inside the dialog, then returned to the opener on Escape.",
	};
}

export function dialogFocusManagementToAxe(
	results: readonly ExplorationResult<unknown>[],
): AuditOutput {
	const nodes: Record<Assessment["bucket"], ReproducibleNode[]> = {
		violations: [],
		incomplete: [],
		passes: [],
	};

	for (const { trigger, step, dialogFocus, blocked } of results) {
		if (
			trigger?.kind !== "dialog" ||
			!step ||
			!dialogFocus ||
			dialogFocus.modality === "non-modal"
		) {
			continue;
		}

		const { bucket, message } = assess(dialogFocus);
		const node = toNode({
			selector: trigger.selector,
			html: trigger.html,
			failureSummary: bucket === "passes" ? undefined : message,
			evidence: evidenceCheck(DIALOG_FOCUS_MANAGEMENT_EVIDENCE_CHECK_ID, METADATA.impact, message, {
				...dialogFocus,
				blocked: { requestCount: blocked.requestCount, popups: blocked.popups },
			}),
		});
		nodes[bucket].push({ ...node, reproduce: [step] });
	}

	const output = emptyOutput();

	for (const bucket of ["violations", "incomplete", "passes"] as const) {
		if (nodes[bucket].length > 0) {
			output[bucket].push({ ...METADATA, nodes: nodes[bucket] });
		}
	}

	if (nodes.violations.length + nodes.incomplete.length + nodes.passes.length === 0) {
		output.inapplicable.push(toResult(METADATA, []));
	}

	return output;
}
