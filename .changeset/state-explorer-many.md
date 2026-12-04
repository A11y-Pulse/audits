---
"@a11y-pulse/state-explorer": minor
"@a11y-pulse/browser-adaptor": minor
---

The new `exploreDisclosures` function explores a list of controls in order, under one request block and one popup guard. Each control gets a coverage record whose `outcome` is `explored`, `not-opened`, `not-restored`, `popup-escaped`, `not-reached` or `target-changed`. Use it to tell a finding that was fixed from one that was not checked this time. A control that was not put back, or that let a popup escape, stops the loop: later controls are `not-reached` with reason `page-left-changed` or `after-popup-escaped`, and are never found or clicked.

Pass `expect`, or build controls with `controlFromCandidate`, to check that the element at a selector still has the signature and name selection saw. If not, the explorer stops that control with `target-changed` and does not click it. The loop has one time limit, 10 seconds per control and at most 30 seconds by default (`defaultTimeLimit`, `MAX_DEFAULT_TIME_LIMIT_MS`).

A request blocked from a control's click until its restoration ends belongs to that control. Requests blocked outside every control's window are in the result's own `blocked` list. `QUIET_AFTER_CLOSE_MS` is now exported.

Each `step` now has `groupSignature`, the trigger's `role`, the `panelId` that was open, and `requestsBlocked`, which tells a replayer whether the step sent requests that were blocked. `trigger` has `groupSignature`. `exploreDisclosure` sets these too.

`@a11y-pulse/browser-adaptor/dom` exports `triggerRole`, which gives an element's explicit role or its implicit `button` or `link` role.
