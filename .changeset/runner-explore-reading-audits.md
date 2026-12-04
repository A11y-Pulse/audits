---
"@a11y-pulse/audit-runner": minor
---

With `--explore` or `stateExplorer`, the runner repeats `filename-alt-text`, `suspicious-accessible-name` and `orphaned-tab-roles` while the disclosure is open. It repeats only audits that completed at page load. Each new finding includes the same `reproduce` step as axe-core findings. The filename audit skips screenshots during this scan.

If an audit fails while the disclosure is open, the runner warns, marks `state-explorer` as `incomplete` and records the audit ID and error. It keeps the findings from axe-core and the other completed audits.
