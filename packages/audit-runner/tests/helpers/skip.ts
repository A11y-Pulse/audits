import { AXE_CORE_AUDIT_ID } from "../../src/audit-failure";
import { AUDIT_IDS } from "../../src/run-audits";
import { STATE_EXPLORER_AUDIT_ID } from "../../src/to-axe/state-explorer";

/** Every audit but axe-core, to skip. */
export const AXE_ONLY = AUDIT_IDS.filter((id) => id !== AXE_CORE_AUDIT_ID);

/** Every audit but axe-core and the state explorer, to skip. */
export const EXPLORER_ONLY = AXE_ONLY.filter((id) => id !== STATE_EXPLORER_AUDIT_ID);
