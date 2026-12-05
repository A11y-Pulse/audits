import type { BrowserAdaptor } from "@a11y-pulse/browser-adaptor";
import { DEFAULT_RISKY_NAME_PATTERN, truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
import { discoverScript } from "./page-scripts.js";
import { GROUP_SIGNATURE_PREFIX, groupSignature, stableHash } from "./signature.js";
import type { DisclosureCandidate, DiscoverOptions, Discovery, SelectOptions } from "./types.js";

export const DEFAULT_DISCOVER_MAX = 5;
export const DISCOVERY_SKIP_LIMIT = 10;
export const PLACE_HEADING_MAX = 80;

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

/** `previousRepresentatives` keyed by the signature's hash part, as the page computes it. */
function byHash(previous: Readonly<Record<string, string>> = {}): Record<string, string> {
	const keyed: Record<string, string> = {};

	for (const [signature, name] of Object.entries(previous)) {
		if (signature.startsWith(GROUP_SIGNATURE_PREFIX)) {
			keyed[signature.slice(GROUP_SIGNATURE_PREFIX.length)] = name;
		}
	}

	return keyed;
}

/**
 * Find every collapsed disclosure that is safe to open, grouped by structure, keeping each group's
 * previous representative while it is still there. Reads only.
 */
export async function discoverDisclosures(
	adaptor: BrowserAdaptor,
	options: DiscoverOptions = {},
): Promise<Discovery> {
	const pattern = riskyNamePattern(
		options.riskyNamePattern === undefined ? DEFAULT_RISKY_NAME_PATTERN : options.riskyNamePattern,
	);
	const page = await adaptor.evaluate(
		discoverScript,
		DISCOVERY_SKIP_LIMIT,
		pattern,
		options.exclude ?? [],
		byHash(options.previousRepresentatives),
		PLACE_HEADING_MAX,
	);

	return {
		candidates: page.groups.map((group) => ({
			selector: group.selector,
			html: group.html,
			name: group.name,
			groupKey: group.key,
			groupSignature: groupSignature(group.key),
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
 * Up to `max` candidates in hash order: every `keep` signature present, then the lowest signature
 * hashes, leaving out `skip`. The same inputs always give the same result.
 */
export function selectDisclosures(
	candidates: readonly DisclosureCandidate[],
	options: SelectOptions,
): DisclosureCandidate[] {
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

function compareCodeUnits(a: string, b: string): number {
	if (a === b) {
		return 0;
	}

	return a < b ? -1 : 1;
}
