---
"@a11y-pulse/browser-adaptor": patch
---

`PlaywrightAdaptor.blockRequests` now closes, when the block is released, each window the page opened while the block was held. A window that had not made its first request by then used to send it once the hooks were removed, so a `POST` could reach the server after the state explorer or the disclosure audit had finished. This happened when a control opened a new window as it was closed, most often on WebKit, where a new window is slow to make its first request. Tabs the caller opened while blocking are left open, and tabs that were already open are unaffected, as before.

For two seconds after the release (`POPUP_GRACE_MS`, exported from `@a11y-pulse/browser-adaptor/playwright`), the adaptor still aborts the requests of, and closes, a window the page opens, without reporting it. Playwright reports a window only once it is ready, so a window the page was opening when the block was released appeared afterwards and sent its request. The page's own requests are let through as soon as the block is released, and a tab the caller opens is left alone.
