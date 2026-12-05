export type { BrowserAdaptor, ElementRef } from "@a11y-pulse/browser-adaptor";
export type { OrphanedTabRolesOptions } from "./audit.js";
export { DEFAULT_REPORT_LIMIT, runOrphanedTabRolesAudit } from "./audit.js";
export type { CollectedTabRole, ControlsTarget, TabRole } from "./browser-scripts.js";
export type { TabRoleClassification, TabRoleFinding, TabRoleVerdict } from "./classify.js";
export { classifyTabRoles } from "./classify.js";
export type { OrphanedTabRolesElement, OrphanedTabRolesResult } from "./result.js";
