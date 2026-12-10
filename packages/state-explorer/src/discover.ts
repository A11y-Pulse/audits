import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { DEFAULT_RISKY_NAME_PATTERN, truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
import { dialogOpenersScript, discoverScript, riskyDialogNames } from "./page-scripts.js";
import { GROUP_SIGNATURE_PREFIXES, groupSignature, stableHash } from "./signature.js";
import {
	CONTROL_KINDS,
	type ControlCandidate,
	type ControlKind,
	type DiscoverOptions,
	type Discovery,
	type SelectOptions,
} from "./types.js";

export const DEFAULT_DISCOVER_MAX = 5;
export const DISCOVERY_SKIP_LIMIT = 10;
export const PLACE_HEADING_MAX = 80;
export const DEFAULT_MAX_TABS_PER_TABLIST = 8;
export const DEFAULT_MAX_OPENERS_PER_CONTAINER = 3;

/**
 * Names not to open a dialog for, as the source of a case-insensitive pattern: the default risky
 * names, and names for adding to a cart, as an opener such as "Add to cart" adds the item before
 * it shows its drawer. Disclosures and tabs are checked against `DEFAULT_RISKY_NAME_PATTERN`.
 */
export const DEFAULT_RISKY_DIALOG_NAME_PATTERN = `(?:${DEFAULT_RISKY_NAME_PATTERN})|${riskyDialogNames()}`;

/** The risky-name pattern to use, refusing one that would let every name through or cannot compile. */
function riskyNamePattern(pattern: unknown): string {
	if (typeof pattern !== "string" || pattern === "") {
		throw new RangeError("riskyNamePattern must be a non-empty pattern.");
	}

	try {
		new RegExp(pattern, "i");
	} catch (error) {
		throw new RangeError(`riskyNamePattern does not compile: ${(error as Error).message}`);
	}

	return pattern;
}

/** The kinds to find, refusing none, or one the explorer does not know. */
function enabledKinds(kinds: unknown): ControlKind[] {
	if (kinds === undefined) {
		return [...CONTROL_KINDS];
	}

	if (!Array.isArray(kinds) || kinds.length === 0) {
		throw new RangeError("kinds must name at least one kind.");
	}

	for (const kind of kinds) {
		if (!(CONTROL_KINDS as readonly unknown[]).includes(kind)) {
			throw new RangeError(`kinds must each be one of ${CONTROL_KINDS.join(", ")}, not ${kind}.`);
		}
	}

	return [...new Set<ControlKind>(kinds)];
}

/** The cap given as `name`, else `fallback`, refusing anything but a whole number of 1 or more. */
function cap(name: string, max: unknown, fallback: number): number {
	if (max === undefined) {
		return fallback;
	}

	if (!Number.isInteger(max) || (max as number) < 1) {
		throw new RangeError(`${name} must be a whole number of 1 or more, not ${max}.`);
	}

	return max as number;
}

/**
 * `previousRepresentatives` keyed by the signature's hash part, as the page computes it. A
 * signature with no kind's prefix is dropped.
 */
function byHash(previous: Readonly<Record<string, string>> = {}): Record<string, string> {
	const prefixes = Object.values(GROUP_SIGNATURE_PREFIXES);
	const keyed: Record<string, string> = {};

	for (const [signature, name] of Object.entries(previous)) {
		const prefix = prefixes.find((each) => signature.startsWith(each));

		if (prefix !== undefined) {
			keyed[signature.slice(prefix.length)] = name;
		}
	}

	return keyed;
}

/**
 * Find every control of `kinds` that is safe to explore, grouped by kind and structure, keeping
 * each group's previous representative while it is still there. Reads only.
 */
export async function discoverControls(
	adaptor: BrowserAdaptor,
	options: DiscoverOptions = {},
): Promise<Discovery> {
	const own = options.riskyNamePattern !== undefined;
	const pattern = riskyNamePattern(own ? options.riskyNamePattern : DEFAULT_RISKY_NAME_PATTERN);
	const kinds = enabledKinds(options.kinds);
	const maxTabs = cap("maxTabsPerTablist", options.maxTabsPerTablist, DEFAULT_MAX_TABS_PER_TABLIST);
	const maxOpeners = cap(
		"maxOpenersPerContainer",
		options.maxOpenersPerContainer,
		DEFAULT_MAX_OPENERS_PER_CONTAINER,
	);
	// The page checks dialog openers against `DEFAULT_RISKY_DIALOG_NAME_PATTERN` unless it is told
	// the caller's pattern replaces it.
	const page = await adaptor.evaluate(
		discoverScript,
		DISCOVERY_SKIP_LIMIT,
		pattern,
		options.exclude ?? [],
		byHash(options.previousRepresentatives),
		PLACE_HEADING_MAX,
		kinds,
		maxTabs,
		maxOpeners,
		...((own ? [pattern] : []) as [] | [string]),
	);

	return {
		candidates: page.groups.map((group) => ({
			kind: group.kind,
			selector: group.selector,
			html: group.html,
			name: group.name,
			groupKey: group.key,
			groupSignature: groupSignature(group.key, group.kind),
			groupSize: group.size,
			place: group.place,
		})),
		found: page.found,
		eligible: page.eligible,
		skippedCounts: page.skippedCounts,
		skipped: page.skipped.map((skip) => ({ ...skip, html: truncateHtml(skip.html) })),
	};
}

/**
 * A unique selector for every element of the main document that `exploreControls` would explore as
 * a dialog when given no kind, safe or not, in document order. An element with no unique selector
 * is left out. Reads only.
 */
export function dialogOpeners(adaptor: BrowserAdaptor): Promise<string[]> {
	return adaptor.evaluate(dialogOpenersScript);
}

/**
 * The controls or candidates with the dialogs moved to the end, each kind otherwise in the order
 * given. A dialog the explorer cannot close stops every control after it.
 */
export function dialogsLast<T extends { kind?: ControlKind }>(controls: readonly T[]): T[] {
	return [
		...controls.filter((control) => control.kind !== "dialog"),
		...controls.filter((control) => control.kind === "dialog"),
	];
}

/** `discoverControls` finding disclosures only, whatever `kinds` says. */
export function discoverDisclosures(
	adaptor: BrowserAdaptor,
	options: DiscoverOptions = {},
): Promise<Discovery> {
	return discoverControls(adaptor, { ...options, kinds: ["disclosure"] });
}

/**
 * Up to `max` candidates in hash order: every `keep` signature present, then the lowest signature
 * hashes, leaving out `skip`. The same inputs always give the same result.
 */
export function selectControls(
	candidates: readonly ControlCandidate[],
	options: SelectOptions,
): ControlCandidate[] {
	const { max } = options;

	if (!Number.isInteger(max) || max < 0) {
		throw new RangeError(`max must be a whole number of 0 or more, not ${max}.`);
	}

	const keep = new Set(options.keep);

	if (keep.size > max) {
		throw new RangeError(`keep holds ${keep.size} group signatures, more than max (${max}).`);
	}

	const skip = new Set(options.skip);
	const ordered = candidates
		.filter((candidate) => !skip.has(candidate.groupSignature))
		.map((candidate) => ({ candidate, hash: stableHash(candidate.groupSignature) }))
		.sort(
			(a, b) =>
				a.hash - b.hash ||
				compareCodeUnits(a.candidate.groupSignature, b.candidate.groupSignature) ||
				compareCodeUnits(a.candidate.selector, b.candidate.selector),
		)
		.map(({ candidate }) => candidate);
	const kept = ordered.filter((candidate) => keep.has(candidate.groupSignature)).slice(0, max);
	const filled = ordered
		.filter((candidate) => !keep.has(candidate.groupSignature))
		.slice(0, max - kept.length);
	const chosen = new Set([...kept, ...filled]);

	return ordered.filter((candidate) => chosen.has(candidate));
}

/** `selectControls` by its first name. */
export const selectDisclosures = selectControls;

function compareCodeUnits(a: string, b: string): number {
	if (a === b) {
		return 0;
	}

	return a < b ? -1 : 1;
}
