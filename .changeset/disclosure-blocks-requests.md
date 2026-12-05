---
"@a11y-pulse/browser-adaptor": minor
"@a11y-pulse/disclosure-operability-audit": minor
"@a11y-pulse/state-explorer": patch
"@a11y-pulse/audit-runner": patch
---

The disclosure audit now blocks main-frame navigations and requests with methods other than `GET`, `HEAD` and `OPTIONS`. Blocking starts before the audit interacts with the page and ends 100ms after it restores focus and scrolling. This covers requests from focus handlers as well as activation handlers. A blocked page load produces `navigation-blocked` on every engine. The audit continues with the next trigger.

Each trigger records the first network request in `blockedRequest`. Each key attempt records `requestBlocked`. If a blocked request was the trigger's only response, the audit reports `request-blocked` for review. The same verdict applies when a pointer opens the panel but the keys only send blocked requests.

The result records `requestBlocking` as `"held"` or `"unavailable"`. If the adaptor lacks `blockRequests` or Puppeteer detects an existing caller's `request` listener, the audit uses its in-page guards alone. Set `requireRequestBlocking` to skip all activation in that case and return `stopped: "requests-unblockable"`.

If Puppeteer detects a popup whose first request may have reached the server, the audit reports `popup-escaped` for review and stops testing that trigger. With `requireRequestBlocking`, it also skips subsequent triggers and returns `stopped: "popup-escaped"`.

The browser adaptor exports `unsafeRequest` and `SAFE_METHODS`. The disclosure audit and state explorer use the same filter. The runner warns once if the disclosure audit operated triggers without request blocking. It includes `blockedRequest` in the evidence, gives `request-blocked` and `popup-escaped` distinct messages, and marks both early stops as inconclusive.
