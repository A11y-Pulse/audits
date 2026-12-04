---
"@a11y-pulse/audit-runner": patch
---

With `--explore` or `stateExplorer`, the disclosure audit skips the selected control even if the page-load axe-core scan fails. It also honours `disclosureOperability.exclude`. If the audit leaves another control open, the runner skips exploration and marks `state-explorer` inconclusive.

The runner waits up to 30 seconds past `--max-duration` for an active scan and restoration. The CLI rejects `--explore` with `--skip state-explorer`.
