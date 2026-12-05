# @a11y-pulse/state-explorer

## 0.13.0

### Minor Changes

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - The new `discoverDisclosures` function finds every collapsed disclosure on the page that is safe to open, without clicking or focusing anything. It leaves alone controls that are hidden, disabled, submit a form, leave the page, open a dialog, sit in a shadow root, have no unique selector or have a name that suggests an action, such as delete, send or pay. Pass `riskyNamePattern` to replace the English name pattern. Each control left alone is counted by reason, and the first 10 are listed.
  
  Controls built the same way form one group, such as the rows of an FAQ. Each group has a stable signature, such as `dg1-0a3d70b7cc9b52`, built from its structure only. Each candidate names one representative of its group, its group size and its `place`: the landmark it is in and the nearest heading. Pass `previousRepresentatives` to keep last run's representative while it is still in the group.
  
  The new `selectDisclosures` function picks up to `max` groups by the lowest signature hash, so the same page gives the same choice on every run. Pass `keep` for groups to always pick and `skip` for groups never to pick. The package also exports `stableHash`, `signatureHash`, `groupSignature` and `GROUP_SIGNATURE_PREFIX`.

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - The new `exploreDisclosures` function explores a list of controls in order, under one request block and one popup guard. Each control gets a coverage record whose `outcome` is `explored`, `not-opened`, `not-restored`, `popup-escaped`, `not-reached` or `target-changed`. Use it to tell a finding that was fixed from one that was not checked this time. A control that was not put back, or that let a popup escape, stops the loop: later controls are `not-reached` with reason `page-left-changed` or `after-popup-escaped`, and are never found or clicked.
  
  Pass `expect`, or build controls with `controlFromCandidate`, to check that the element at a selector still has the signature and name selection saw. If not, the explorer stops that control with `target-changed` and does not click it. The loop has one time limit, 10 seconds per control and at most 30 seconds by default (`defaultTimeLimit`, `MAX_DEFAULT_TIME_LIMIT_MS`).
  
  A request blocked from a control's click until its restoration ends belongs to that control. Requests blocked outside every control's window are in the result's own `blocked` list. `QUIET_AFTER_CLOSE_MS` is now exported.
  
  Each `step` now has `groupSignature`, the trigger's `role`, the `panelId` that was open, and `requestsBlocked`, which tells a replayer whether the step sent requests that were blocked. `trigger` has `groupSignature`. `exploreDisclosure` sets these too.
  
  `@a11y-pulse/browser-adaptor/dom` exports `triggerRole`, which gives an element's explicit role or its implicit `button` or `link` role.

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - The new `exploreDisclosure` function opens one disclosure by selector and runs your scan if the panel remains open after the next paint. After the scan it closes the disclosure and checks its expanded state, panel visibility, focus and scroll position. It looks up the panel by ID on each check so it can follow a replacement element. It attempts restoration only if it clicked the trigger.
  
  The explorer requires request blocking before it interacts with the page. It blocks main-frame navigations and unsafe request methods. Its in-page guard cancels links and form submissions that target another window, including submitter `formtarget` overrides, `form.submit()` and `form.requestSubmit()`. The result records blocked requests and popup attempts in `blocked`. Exploration continues after a successful block. If Puppeteer detects a popup whose first request it could not block, the explorer stops with `popup-escaped` and attempts restoration.
  
  Blocking continues through restoration and for another 100ms to catch delayed requests and popups. The explorer checks focus and scrolling at the end of that wait. A second exploration on the same adaptor or page throws.

### Patch Changes

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - The disclosure audit now blocks main-frame navigations and requests with methods other than `GET`, `HEAD` and `OPTIONS`. Blocking starts before the audit interacts with the page and ends 100ms after it restores focus and scrolling. This covers requests from focus handlers as well as activation handlers. A blocked page load produces `navigation-blocked` on every engine. The audit continues with the next trigger.
  
  Each trigger records the first network request in `blockedRequest`. Each key attempt records `requestBlocked`. If a blocked request was the trigger's only response, the audit reports `request-blocked` for review. The same verdict applies when a pointer opens the panel but the keys only send blocked requests.
  
  The result records `requestBlocking` as `"held"` or `"unavailable"`. If the adaptor lacks `blockRequests` or Puppeteer detects an existing caller's `request` listener, the audit uses its in-page guards alone. Set `requireRequestBlocking` to skip all activation in that case and return `stopped: "requests-unblockable"`.
  
  If Puppeteer detects a popup whose first request may have reached the server, the audit reports `popup-escaped` for review and stops testing that trigger. With `requireRequestBlocking`, it also skips subsequent triggers and returns `stopped: "popup-escaped"`.
  
  The browser adaptor exports `unsafeRequest` and `SAFE_METHODS`. The disclosure audit and state explorer use the same filter. The runner warns once if the disclosure audit operated triggers without request blocking. It includes `blockedRequest` in the evidence, gives `request-blocked` and `popup-escaped` distinct messages, and marks both early stops as inconclusive.
- Updated dependencies [[`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3)]:
  - @a11y-pulse/browser-adaptor@0.13.0
