---
"@a11y-pulse/browser-adaptor": minor
---

Both adaptors now implement the optional `blockRequests` method. It reports each request the filter selects, then aborts it. Blocking a main-frame navigation keeps the current document open. Call the returned function to release the block.

Both adaptors report new popup windows with `popup: true` regardless of the filter. Playwright intercepts every popup request, including the first, and reports `prevented: true`. It ignores tabs that were already open. Puppeteer can detect a popup only after its first request, so it reports `prevented: false`. Use `popupEscaped` to check for this case. `FROM_POPUP` and `FROM_DETECTED_POPUP` contain the respective report fields.

Puppeteer rejects with `RequestBlockingUnavailableError` if the caller already has a `request` listener. It leaves existing handlers in place and installs none. Playwright routes take precedence over earlier routes.
