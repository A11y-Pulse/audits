export type { BrowserAdaptor, ElementRef } from "@a11y-pulse/browser-adaptor";
export type { FilenameAltTextOptions } from "./audit.js";
export { DEFAULT_IMAGE_LIMIT, DEFAULT_REPORT_LIMIT, runFilenameAltTextAudit } from "./audit.js";
export type { AltTextSource } from "./browser-scripts.js";
export type { AltTextMatch, AltTextSignal } from "./classify.js";
export { classifyAltText } from "./classify.js";
export { PLACEHOLDER_WORDS, placeholderWordsFor } from "./placeholder-words.js";
export type { FilenameAltTextImage, FilenameAltTextResult } from "./result.js";
export { filenameOf, parseSrcset } from "./sources.js";
