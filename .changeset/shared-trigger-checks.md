---
"@a11y-pulse/browser-adaptor": patch
"@a11y-pulse/tab-orchestrator": patch
"@a11y-pulse/disclosure-operability-audit": patch
---

`@a11y-pulse/browser-adaptor/dom` now exports `withHelpers` to combine page functions into one self-contained script. It also exports `navigatesAway`, `submitsForm` and `triggerName`. The tab orchestrator and disclosure audit now import the shared functions.
