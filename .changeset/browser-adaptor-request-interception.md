---
"@a11y-pulse/browser-adaptor": minor
---

Add `RequestInterception` to the Puppeteer entry. If you intercept requests yourself, install your handler with `RequestInterception.for(page).use(handler)` and pass the coordinator to `new PuppeteerAdaptor(page, { interception })`. `blockRequests` then works alongside your handler: blocked requests never reach it, and every other request does. If your handler throws, the request is continued unchanged. Any other `request` listener still makes blocking refuse.
