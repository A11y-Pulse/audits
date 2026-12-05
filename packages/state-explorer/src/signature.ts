import { signatureHash } from "./page-scripts.js";

// The hash functions run in the page, so they are declared in page-scripts.ts: a bundler renames a
// local that shares a name with an imported function, which would break the serialised script.
export { signatureHash, stableHash } from "./page-scripts.js";

/** Marks the group key rule and hash a signature was made with. Changing either changes the prefix. */
export const GROUP_SIGNATURE_PREFIX = "dg1-";

/** The group's stable signature, from its key alone. */
export function groupSignature(groupKey: string): string {
	return GROUP_SIGNATURE_PREFIX + signatureHash(groupKey);
}
