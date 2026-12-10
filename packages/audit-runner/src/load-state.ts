import { randomUUID } from "node:crypto";
import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import * as dom from "@a11y-pulse/browser-adaptor/dom";
import type { NodeResult } from "axe-core";
import {
	FINDING_BUCKETS,
	type OpenStateMatch,
	type StateFindings,
} from "./to-axe/state-explorer.js";

// Use local names so the test runner preserves helper references in the serialized script.
const { ariaRole, getSelector, withHelpers } = dom;

/**
 * How the `window` property starts under which a run holds what it read at load until exploring
 * ends: the elements of the load-time findings and each tablist's selected tabs, by reference, so
 * nothing is written into the page's own markup.
 */
export const LOAD_STATE_KEY_PREFIX = "__a11yPulseRunnerLoadState:";

/**
 * A key for one run's load state. Each run has its own, so a run the runner stopped waiting for
 * cannot release or add to the state of a later run on the same page.
 */
export function loadStateKey(): string {
	return `${LOAD_STATE_KEY_PREFIX}${randomUUID()}`;
}

/** A finding's node as the page is asked about it. `rule` names the audit and its rule. */
type NodeQuery = { rule: string; selector: string | null };

type LoadState = {
	/** The elements each rule reported, at load or while a control explored earlier was open. */
	elements: Map<string, Set<Element>>;
	/**
	 * What each rule reported at each selector, keyed by rule and selector: the element, or null for
	 * one the selector no longer resolved to when it was held.
	 */
	reported: Map<string, (Element | null)[]>;
	/** Each tablist at load in document order, with its tabs and the ones selected then. */
	tablists: { tablist: Element; tabs: Element[]; selected: Element[] }[];
};

/** The tabs whose nearest tablist is `tablist`, in document order. Calls `ariaRole`. */
function tabsOfTablist(tablist: Element): Element[] {
	return Array.from(tablist.querySelectorAll("[role]")).filter((element) => {
		if (ariaRole(element) !== "tab") {
			return false;
		}

		for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
			if (ariaRole(ancestor) === "tablist") {
				return ancestor === tablist;
			}
		}

		return false;
	});
}

/** The document's tablists, in document order. Calls `ariaRole`. */
function tablistsNow(): Element[] {
	return Array.from(document.querySelectorAll("[role]")).filter(
		(element) => ariaRole(element) === "tablist",
	);
}

/**
 * Hold, in a property of `window` no loop over it finds, the element each node's selector resolves
 * to, and each tablist's tabs and those selected.
 */
const holdLoadStateScript = withHelpers(
	[ariaRole, tabsOfTablist, tablistsNow],
	function holdLoadStateScript(key: string, nodes: NodeQuery[]): void {
		const state: LoadState = { elements: new Map(), reported: new Map(), tablists: [] };

		for (const { rule, selector } of nodes) {
			if (selector === null) {
				continue;
			}

			let element: Element | null = null;

			try {
				element = document.querySelector(selector);
			} catch {}

			if (element) {
				state.elements.set(rule, (state.elements.get(rule) ?? new Set()).add(element));
			}

			const at = `${rule}\n${selector}`;
			state.reported.set(at, [...(state.reported.get(at) ?? []), element]);
		}

		for (const tablist of tablistsNow()) {
			const tabs = tabsOfTablist(tablist);
			const selected = tabs.filter((tab) => tab.getAttribute("aria-selected") === "true");

			state.tablists.push({ tablist, tabs, selected });
		}

		Object.defineProperty(window, key, { value: state, configurable: true });
	},
);

/**
 * What the page says of each node while a control is open, `surfaceSelector` naming what it opened.
 * An element a rule already reported is `seen`. With `narrow`, one outside the surface is
 * `outside`. One inside the surface is `new`: the control revealed it. Elsewhere, or with no
 * surface, one at the selector of an element the rule reported that has left the document is that
 * element rendered again, `seen`. A surface selector that no longer resolves names no surface.
 */
function matchOpenStateScript(
	key: string | null,
	nodes: NodeQuery[],
	surfaceSelector: string | null,
	narrow: boolean,
): OpenStateMatch[] {
	const state =
		key === null ? undefined : (window as unknown as Record<string, LoadState | undefined>)[key];
	let surface: Element | null = null;

	try {
		surface = surfaceSelector === null ? null : document.querySelector(surfaceSelector);
	} catch {}

	return nodes.map(({ rule, selector }) => {
		if (selector === null) {
			return "unknown";
		}

		let element: Element | null = null;

		try {
			element = document.querySelector(selector);
		} catch {}

		if (!element) {
			return "unknown";
		}

		const elements = state?.elements.get(rule) ?? new Set<Element>();

		if (elements.has(element)) {
			return "seen";
		}

		if (narrow && surface && !surface.contains(element)) {
			return "outside";
		}

		if (!state) {
			return "unknown";
		}

		const at = `${rule}\n${selector}`;
		const reported = state.reported.get(at) ?? [];

		// One the selector no longer resolved to when it was held may have left the document already.
		if (!surface?.contains(element) && reported.some((each) => !each?.isConnected)) {
			return "seen";
		}

		// A control explored later that reveals it again is told it was seen, so the finding keeps
		// the step of the first.
		state.elements.set(rule, elements.add(element));
		state.reported.set(at, [...reported, element]);

		return "new";
	});
}

/**
 * A selector for each tab selected now that was not selected at load. A tablist that has left the
 * document is compared as the tablist now at its place among the document's tablists, when that
 * one is not held itself and has as many tabs: the page rendered it again.
 */
const selectedSinceLoadScript = withHelpers(
	[ariaRole, tabsOfTablist, tablistsNow, getSelector],
	function selectedSinceLoadScript(key: string): string[] {
		const state = (window as unknown as Record<string, LoadState | undefined>)[key];
		const held = new Set(state?.tablists.map(({ tablist }) => tablist));
		const current = tablistsNow();
		const selectors: string[] = [];

		for (const [index, { tablist, tabs, selected }] of (state?.tablists ?? []).entries()) {
			const placed = current[index];
			const replaced =
				!tablist.isConnected && placed && !held.has(placed) ? tabsOfTablist(placed) : [];
			const now = tablist.isConnected
				? tabsOfTablist(tablist)
				: replaced.length === tabs.length
					? replaced
					: [];

			for (const [position, tab] of now.entries()) {
				if (tab.getAttribute("aria-selected") !== "true" || selected.includes(tab)) {
					continue;
				}

				// A tab the page put in place of one that was selected at load is that tab.
				const was = tabs[position];

				if (was && !was.isConnected && selected.includes(was)) {
					continue;
				}

				selectors.push(getSelector(tab));
			}
		}

		return selectors;
	},
);

function releaseLoadStateScript(key: string): void {
	delete (window as unknown as Record<string, unknown>)[key];
}

/** The selector of a target that is one selector in the main document, else null. */
function simpleSelector(node: NodeResult): string | null {
	const [first, ...rest] = node.target;

	return rest.length === 0 && typeof first === "string" ? first : null;
}

/** Each node of each source's findings, with what the page is asked about it. */
function queries(
	findings: ReadonlyMap<string, StateFindings>,
): { node: NodeResult; query: NodeQuery }[] {
	return [...findings].flatMap(([source, output]) =>
		FINDING_BUCKETS.flatMap((bucket) =>
			output[bucket].flatMap((rule) =>
				rule.nodes.map((node) => ({
					node,
					query: { rule: `${source}\n${rule.id}`, selector: simpleSelector(node) },
				})),
			),
		),
	);
}

/**
 * Hold in the page, under `key`, the element each load-time finding is about, keyed by its source
 * (axe-core or an audit's id) and rule, and each tablist's selected tabs. Only a target that is one
 * selector in the main document is resolved.
 */
export async function holdLoadState(
	browser: BrowserAdaptor,
	key: string,
	findings: ReadonlyMap<string, StateFindings>,
): Promise<void> {
	const nodes = queries(findings).map(({ query }) => query);

	await browser.evaluate(holdLoadStateScript, key, nodes);
}

/**
 * Ask the page, while a control is open, about each open-state finding. `surface` is a selector for
 * what the control opened, and `narrow` leaves out what is not inside it, for a dialog. With
 * `loadState`, the state held under `key` is used, and each `new` node is held from then on.
 * Without it, the page is asked only what is outside a dialog.
 */
export async function matchOpenState(
	browser: BrowserAdaptor,
	key: string,
	findings: ReadonlyMap<string, StateFindings>,
	{ loadState, surface, narrow }: { loadState: boolean; surface: string | null; narrow: boolean },
): Promise<Map<NodeResult, OpenStateMatch>> {
	const asked = queries(findings);

	if (asked.length === 0 || (!loadState && !(narrow && surface !== null))) {
		return new Map();
	}

	const answers: OpenStateMatch[] | undefined = await browser.evaluate(
		matchOpenStateScript,
		loadState ? key : null,
		asked.map(({ query }) => query),
		surface,
		narrow,
	);

	return new Map(asked.map(({ node }, index) => [node, answers?.[index] ?? "unknown"]));
}

/**
 * A selector for each tab selected now in a tablist held at load under `key`, where another tab was
 * selected then: one an audit, or the page itself, selected since.
 */
export async function tabsSelectedSinceLoad(
	browser: BrowserAdaptor,
	key: string,
): Promise<string[]> {
	return (await browser.evaluate(selectedSinceLoadScript, key)) ?? [];
}

/** Remove what `holdLoadState` left in the page under `key`. */
export async function releaseLoadState(browser: BrowserAdaptor, key: string): Promise<void> {
	await browser.evaluate(releaseLoadStateScript, key);
}
