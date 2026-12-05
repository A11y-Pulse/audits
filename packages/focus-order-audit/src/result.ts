import type { Rect } from "@a11y-pulse/browser-adaptor";
import type { BaseAuditSummary } from "@a11y-pulse/tab-orchestrator";
import type { TransitionDirection, TransitionKind } from "./analyse.js";

export type FocusOrderElement = {
	/** Selector for the element (see getSelector). */
	selector: string;

	/** Truncated opening tag; the internal marker attribute is already stripped. */
	html: string;

	/** 1-based tab stop at which this element was reached. */
	tabIndex: number;

	/** Page-relative rect when the element was focused. */
	rect: Rect;

	/** The element's own `tabindex` when it is positive, a likely cause of the move. */
	positiveTabindex?: number;
};

export type FocusOrderTransition = {
	kind: TransitionKind;
	from: FocusOrderElement;
	to: FocusOrderElement;

	/**
	 * Movement in reading-order pixels: `block` is negative when focus moved back towards the start
	 * of the page (up, on a horizontal page), `inline` when it moved back towards the start of a line.
	 */
	distance: { block: number; inline: number };

	/** Where focus went on screen, by the larger of its horizontal and vertical movement. */
	direction: TransitionDirection;

	/** Tab presses between `from` and `to`: 1 except for `backwards-drift`, which spans a run. */
	steps: number;
};

export type FocusOrderResult = {
	/**
	 * - `disordered`: focus repeatedly moved a long way against the reading order.
	 * - `unremarkable`: nothing in the sequence suggests a problem. Geometry cannot show that an
	 *   order preserves meaning, so this is not a pass.
	 * - `inconclusive`: the page navigated, or could not be read, before the sequence was judged.
	 * - `no-focusable`: nothing on the page took focus.
	 */
	outcome: "disordered" | "unremarkable" | "inconclusive" | "no-focusable";

	/** The offending transitions in tab order. Empty unless `disordered`. */
	transitions: FocusOrderTransition[];

	/**
	 * Some element on the page has a positive `tabindex`, a likely cause of disorder. Each reported
	 * element that has one carries its own `positiveTabindex`.
	 */
	positiveTabindex: boolean;

	summary: BaseAuditSummary;
};
