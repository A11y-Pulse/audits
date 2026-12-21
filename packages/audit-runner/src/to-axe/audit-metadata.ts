import type { AuditMetadata } from "./audit-output.js";
import { METADATA as contextChangeOnFocus } from "./context-change-on-focus.js";
import { METADATA as dialogFocusManagement } from "./dialog-focus-management.js";
import { METADATA as disclosureOperability } from "./disclosure-operability.js";
import { METADATA as filenameAltText } from "./filename-alt-text.js";
import { METADATA as focusAppearance } from "./focus-appearance.js";
import { METADATA as focusColorOnly } from "./focus-color-only.js";
import { METADATA as focusIndicatorContrast } from "./focus-indicator-contrast.js";
import { METADATA as focusNotObscured } from "./focus-not-obscured.js";
import { METADATA as focusOrder } from "./focus-order.js";
import { METADATA as keyboardTrap } from "./keyboard-trap.js";
import { METADATA as movingContent } from "./moving-content.js";
import { METADATA as orphanedTabRoles } from "./orphaned-tab-roles.js";
import { METADATA as pasteBlocking } from "./paste-blocking.js";
import { METADATA as reflow } from "./reflow.js";
import { METADATA as resizeText } from "./resize-text.js";
import { METADATA as skipLink } from "./skip-link.js";
import { METADATA as stateExplorer } from "./state-explorer.js";
import { METADATA as suspiciousAccessibleName } from "./suspicious-accessible-name.js";
import { METADATA as textSpacing } from "./text-spacing.js";
import {
	ROLE as controlWithoutRole,
	REACHABILITY as keyboardReachability,
} from "./unreachable-controls.js";

/** What an audit says about itself whatever it finds: its name, description and help page. */
export type AuditDescription = Pick<AuditMetadata, "id" | "help" | "description" | "helpUrl">;

/** Each converted audit's description, keyed by audit ID. */
export const AUDIT_METADATA: Readonly<Record<string, AuditDescription>> = Object.fromEntries(
	[
		contextChangeOnFocus,
		dialogFocusManagement,
		disclosureOperability,
		stateExplorer,
		filenameAltText,
		focusAppearance,
		focusColorOnly,
		focusIndicatorContrast,
		focusNotObscured,
		focusOrder,
		keyboardTrap,
		movingContent,
		orphanedTabRoles,
		pasteBlocking,
		reflow,
		resizeText,
		skipLink,
		suspiciousAccessibleName,
		textSpacing,
		keyboardReachability,
		controlWithoutRole,
	].map(({ id, help, description, helpUrl }) => [id, { id, help, description, helpUrl }]),
);
