---
"@a11y-pulse/audit-runner": minor
---

Pass `--explore-auto <n>` on the CLI, or `stateExplorer.discover` to `runAllAudits`, to find the page's collapsed disclosures, choose up to `n` groups of similar controls the same way on every run, open one control from each and report what each revealed. Controls whose names suggest an action, such as delete, send or pay, and controls that submit, leave the page or open a dialog are never opened. `--explore` still works, alone or with `--explore-auto`: the named control goes first and does not count towards `n`.

From the API, `discover` also takes `skip`, `keep`, `previousRepresentatives` and `riskyNamePattern`. A `keep` list longer than `max` throws a `RangeError` before any audit runs.

The `state-explorer` entry now has one node per control. Each node's evidence adds `coverage`, `group`, `blockedOutsideControls` and, when the runner found the controls itself, `discovery`. A finding two controls reveal is reported once, with the step of the control explored first. The default time limit is 10 seconds per control, at most 30 seconds, within `--max-duration`.
