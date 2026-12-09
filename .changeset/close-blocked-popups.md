---
"@a11y-pulse/browser-adaptor": patch
---

`PlaywrightAdaptor.blockRequests` now closes, when the block is released, each window the page opened while the block was held. A window that had not made its first request by then used to send it once the hooks were removed, so a `POST` could reach the server after the state explorer or the disclosure audit had finished. This happened when a control opened a new window as it was closed, most often on WebKit, where a new window is slow to make its first request. Tabs the caller opened while blocking are left open, and tabs that were already open are unaffected, as before.
