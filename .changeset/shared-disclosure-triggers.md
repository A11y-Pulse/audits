---
"@a11y-pulse/browser-adaptor": minor
"@a11y-pulse/disclosure-operability-audit": patch
---

`@a11y-pulse/browser-adaptor/dom` now exports `findDisclosureTriggers`. It finds disclosure triggers and gives a reason for each trigger it skips. The module also exports `everyElement`, `isShown`, `ariaRole`, `controlledElements`, and the `DISCLOSURE_TRIGGER_HELPERS` list for use with `withHelpers`. Both the DOM module and the disclosure audit export `DEFAULT_RISKY_NAME_PATTERN` and the `DisclosureSkipReason` type. The disclosure audit now uses the shared helpers.
