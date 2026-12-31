---
"@a11y-pulse/audit-runner": patch
"@a11y-pulse/browser-adaptor": minor
"@a11y-pulse/reflow-audit": minor
"@a11y-pulse/resize-text-audit": minor
"@a11y-pulse/text-spacing-audit": minor
"@a11y-pulse/unreachable-controls-audit": minor
---

Stop waiting for a page that has frozen. The bundled Puppeteer and Playwright adaptors reject a call with a `PageUnresponsiveError` once the page has not answered it for 50 seconds, and the calls that follow share a short allowance instead of each waiting for the automation library's own timeout. Set the new `callTimeout` option to change the limit, or to `0` to remove it.
