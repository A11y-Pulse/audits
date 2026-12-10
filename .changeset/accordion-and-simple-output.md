---
"@a11y-pulse/disclosure-operability-audit": patch
"@a11y-pulse/audit-runner": patch
---

The disclosure audit now puts back an accordion that keeps one item open. Opening one item of such an accordion, such as Bootstrap's with `data-bs-parent`, collapses the item that was open, and closing it again opens nothing. Once the operated trigger is back, the audit expands the other one again, the way it puts any trigger back, after the panels have stopped moving. It only does this for a trigger it would operate itself, and never for one it skipped. Before, it reported the operated item as `not-restored` and left the page changed, so the runner explored nothing on the page.

When the other trigger cannot be expanded again, the operated trigger keeps the verdict it would have had without it, `restored` is false, and the new `leftCollapsed` field names each trigger left collapsed. It is no longer reported as left open. The runner names that trigger when it marks `state-explorer` inconclusive, and adds `leftCollapsed` to the evidence. Pages where operating a trigger collapses nothing get the same results as before.

The simple output now tells apart controls that share a name. When steps with the same text open different controls, as six tabs called "Profile" in six tablists do, each such `reproduce` step prints the control's selector too, as in `Select the Profile tab (#pills-profile-tab).` Steps whose text is unique print as before, and the JSON output does not change.
