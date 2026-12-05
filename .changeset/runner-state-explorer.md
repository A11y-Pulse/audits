---
"@a11y-pulse/audit-runner": minor
---

Pass `--explore <selector>` on the CLI or `stateExplorer` to `runAllAudits` to open one collapsed disclosure after the other audits. The runner blocks unsafe requests and guards against popups while it repeats the axe-core scan. Each new node includes a `reproduce` step such as "Open Shipping." The simple format prints this step.

The `state-explorer` result passes if the control opens, the scan completes and restoration succeeds. Its evidence lists blocked requests, including those that may explain why a panel failed to open. An escaped popup produces `popup-escaped` for review because the window may have sent a request.
