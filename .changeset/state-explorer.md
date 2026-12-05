---
"@a11y-pulse/state-explorer": minor
---

The new `exploreDisclosure` function opens one disclosure by selector and runs your scan if the panel remains open after the next paint. After the scan it closes the disclosure and checks its expanded state, panel visibility, focus and scroll position. It looks up the panel by ID on each check so it can follow a replacement element. It attempts restoration only if it clicked the trigger.

The explorer requires request blocking before it interacts with the page. It blocks main-frame navigations and unsafe request methods. Its in-page guard cancels links and form submissions that target another window, including submitter `formtarget` overrides, `form.submit()` and `form.requestSubmit()`. The result records blocked requests and popup attempts in `blocked`. Exploration continues after a successful block. If Puppeteer detects a popup whose first request it could not block, the explorer stops with `popup-escaped` and attempts restoration.

Blocking continues through restoration and for another 100ms to catch delayed requests and popups. The explorer checks focus and scrolling at the end of that wait. A second exploration on the same adaptor or page throws.
