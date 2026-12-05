# @a11y-pulse/disclosure-operability-audit

## 0.13.0

### Minor Changes

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - The disclosure audit now blocks main-frame navigations and requests with methods other than `GET`, `HEAD` and `OPTIONS`. Blocking starts before the audit interacts with the page and ends 100ms after it restores focus and scrolling. This covers requests from focus handlers as well as activation handlers. A blocked page load produces `navigation-blocked` on every engine. The audit continues with the next trigger.
  
  Each trigger records the first network request in `blockedRequest`. Each key attempt records `requestBlocked`. If a blocked request was the trigger's only response, the audit reports `request-blocked` for review. The same verdict applies when a pointer opens the panel but the keys only send blocked requests.
  
  The result records `requestBlocking` as `"held"` or `"unavailable"`. If the adaptor lacks `blockRequests` or Puppeteer detects an existing caller's `request` listener, the audit uses its in-page guards alone. Set `requireRequestBlocking` to skip all activation in that case and return `stopped: "requests-unblockable"`.
  
  If Puppeteer detects a popup whose first request may have reached the server, the audit reports `popup-escaped` for review and stops testing that trigger. With `requireRequestBlocking`, it also skips subsequent triggers and returns `stopped: "popup-escaped"`.
  
  The browser adaptor exports `unsafeRequest` and `SAFE_METHODS`. The disclosure audit and state explorer use the same filter. The runner warns once if the disclosure audit operated triggers without request blocking. It includes `blockedRequest` in the evidence, gives `request-blocked` and `popup-escaped` distinct messages, and marks both early stops as inconclusive.

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - Use `exclude` to skip triggers by CSS selector. Pass one selector or a list. Each selector must match exactly one element in the main document. The audit ignores invalid selectors and selectors with zero or multiple matches. It lists excluded triggers in `skipped` with reason `excluded` and never focuses, presses, clicks or hovers over them.

### Patch Changes

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - `@a11y-pulse/browser-adaptor/dom` now exports `findDisclosureTriggers`. It finds disclosure triggers and gives a reason for each trigger it skips. The module also exports `everyElement`, `isShown`, `ariaRole`, `controlledElements`, and the `DISCLOSURE_TRIGGER_HELPERS` list for use with `withHelpers`. Both the DOM module and the disclosure audit export `DEFAULT_RISKY_NAME_PATTERN` and the `DisclosureSkipReason` type. The disclosure audit now uses the shared helpers.

- [#135](https://github.com/A11y-Pulse/audits/pull/135) [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - `@a11y-pulse/browser-adaptor/dom` now exports `withHelpers` to combine page functions into one self-contained script. It also exports `navigatesAway`, `submitsForm` and `triggerName`. The tab orchestrator and disclosure audit now import the shared functions.
- Updated dependencies [[`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3), [`9d202c5`](https://github.com/A11y-Pulse/audits/commit/9d202c5b18bcba744fb53a46791dfa7a644f3be3)]:
  - @a11y-pulse/browser-adaptor@0.13.0

## 0.12.2

### Patch Changes

- Updated dependencies []:
  - @a11y-pulse/browser-adaptor@0.12.2

## 0.12.1

### Patch Changes

- Updated dependencies []:
  - @a11y-pulse/browser-adaptor@0.12.1

## 0.12.0

### Patch Changes

- Updated dependencies []:
  - @a11y-pulse/browser-adaptor@0.12.0

## 0.1.0

### Minor Changes

- [#113](https://github.com/A11y-Pulse/audits/pull/113) [`5cf6dbf`](https://github.com/A11y-Pulse/audits/commit/5cf6dbf56202ec788db07adc21b9b674d6eb8ae3) Thanks [@wildlyinaccurate](https://github.com/wildlyinaccurate)! - Add `@a11y-pulse/disclosure-operability-audit`, an audit for WCAG 2.1.1 Keyboard and 4.1.2 Name, Role, Value. It finds disclosure triggers (elements with `aria-expanded`), operates each with Enter and Space, and checks that it opens, updates `aria-expanded` and closes again. A trigger that a click or hover operates and the keyboard does not, or that shows content without updating its state, is a failure; unresponsive triggers, a state that changes with no content seen, popups only a click closes and triggers that open on focus are reported for review. Links that leave the page, submit buttons, text fields, checkboxes, radio buttons, composite-widget items and controls named for an action such as "Delete" or "Sign out" are never activated. A key is only pressed while the trigger holds keyboard focus, form submissions and navigations to another page are stopped while the audit runs, at most 20 triggers are operated, and each is put back as it was found along with focus and scrolling.
  
  `@a11y-pulse/browser-adaptor`: `KeyName` now includes `"Space"`, which both built-in adaptors already press.

### Patch Changes

- Updated dependencies [[`5cf6dbf`](https://github.com/A11y-Pulse/audits/commit/5cf6dbf56202ec788db07adc21b9b674d6eb8ae3), [`49fc92c`](https://github.com/A11y-Pulse/audits/commit/49fc92c7b8541247facf8cccfefb25af760f16bb), [`49fc92c`](https://github.com/A11y-Pulse/audits/commit/49fc92c7b8541247facf8cccfefb25af760f16bb)]:
  - @a11y-pulse/browser-adaptor@0.10.0
