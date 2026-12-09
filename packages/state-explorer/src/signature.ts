import { signatureHash } from "./page-scripts.js";
import type { ControlKind } from "./types.js";

// The hash functions run in the page, so they are declared in page-scripts.ts: a bundler renames a
// local that shares a name with an imported function, which would break the serialised script.
export { signatureHash, stableHash } from "./page-scripts.js";

/** Marks the group key rule and hash a signature was made with. Changing either changes the prefix. */
export const GROUP_SIGNATURE_PREFIX = "dg1-";

/** The prefix for each kind, as each kind has its own group key rule. */
export const GROUP_SIGNATURE_PREFIXES: Readonly<Record<ControlKind, string>> = {
	disclosure: GROUP_SIGNATURE_PREFIX,
	tab: "tg1-",
	dialog: "dlg1-",
};

/** The group's stable signature, from its key and the kind of its controls. */
export function groupSignature(groupKey: string, kind: ControlKind = "disclosure"): string {
	return GROUP_SIGNATURE_PREFIXES[kind] + signatureHash(groupKey);
}
