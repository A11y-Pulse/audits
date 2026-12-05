export type { BrowserAdaptor, ElementRef } from "@a11y-pulse/browser-adaptor";
export type { SuspiciousNameOptions } from "./audit.js";
export { DEFAULT_ELEMENT_LIMIT, DEFAULT_REPORT_LIMIT, runSuspiciousNameAudit } from "./audit.js";
export type { Identifier, NameSource } from "./browser-scripts.js";
export type { NameMatch, NameSignal, NameToClassify } from "./classify.js";
export { classifyName } from "./classify.js";
export type { WcagCriterion } from "./criterion.js";
export { wcagCriterion } from "./criterion.js";
export type { SuspiciousNameElement, SuspiciousNameResult } from "./result.js";
export { ROLE_WORDS, roleWordsFor } from "./role-words.js";
export type { RoleWords, Vocabulary, VocabularyOverride } from "./vocabulary.js";
export {
	DEFAULT_ARTEFACTS,
	DEFAULT_REVIEW_WORDS,
	DEFAULT_VOCABULARY,
	PLACEHOLDER_STEMS,
	resolveVocabulary,
} from "./vocabulary.js";
