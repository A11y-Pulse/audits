# @a11y-pulse/browser-adaptor

[![npm version](https://img.shields.io/npm/v/@a11y-pulse/browser-adaptor)](https://www.npmjs.com/package/@a11y-pulse/browser-adaptor)
[![CI](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml/badge.svg)](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE.md)

Shared browser adaptor primitives and DOM helpers used by [A11y Pulse](https://www.a11ypulse.com/) accessibility audits. Audit packages drive a page through a `BrowserAdaptor` without depending on a specific automation library. This package also exports `getSelector` and `truncateHtml` for building result metadata.

Released under the [MIT License](#license).

## Install

```bash
npm install @a11y-pulse/browser-adaptor
```

`puppeteer` and `playwright-core` are optional peer dependencies. Each is only required if you use the matching bundled adaptor ([Puppeteer](#puppeteer-adaptor), [Playwright](#playwright-adaptor)).

## Exports

| Entry | Contents |
| --- | --- |
| `@a11y-pulse/browser-adaptor` | `BrowserAdaptor`, `ElementRef`, `Rect`, `PageUnresponsiveError`, `DEFAULT_CALL_TIMEOUT_MS`, `bufferedClip`, `captureElementScreenshot`, `contrastRatio`, `parseOpaqueRgb`, `relativeLuminance`, `stashedElementHandle`, `stashedElementSelectors`, `releaseStashedElements`, and the page scripts `captureElementScreenshot` is built on |
| `@a11y-pulse/browser-adaptor/puppeteer` | `PuppeteerAdaptor` |
| `@a11y-pulse/browser-adaptor/playwright` | `PlaywrightAdaptor` |
| `@a11y-pulse/browser-adaptor/dom` | `getSelector`, `resolveSelector`, `truncateHtml`, `withHelpers`, `nextPaintScript`, the trigger checks `navigatesAway`, `submitsForm`, `triggerName` and `triggerRole`, and the disclosure trigger helpers `findDisclosureTriggers`, `everyElement`, `isShown`, `ariaRole`, `controlledElements`, `isDisabledControl`, `isCheckableControl`, `isTextEntryControl`, `isStateOnContainer`, `excludedElements`, `DISCLOSURE_TRIGGER_HELPERS` and `DEFAULT_RISKY_NAME_PATTERN` |

## Quickstart

```js
import { PuppeteerAdaptor } from "@a11y-pulse/browser-adaptor/puppeteer";
import puppeteer from "puppeteer";

const browser = await puppeteer.launch();
const page = await browser.newPage();
await page.goto("https://example.com/");

const adaptor = new PuppeteerAdaptor(page);
await adaptor.ensureFocusReporting();
await adaptor.pressTab();

await browser.close();
```

## BrowserAdaptor

Implement this interface against your automation library's page or session object:

```ts
interface BrowserAdaptor {
  evaluate<T>(fn: (...args: any[]) => T | Promise<T>, ...args: unknown[]): Promise<T>;
  evaluateWithin?<T>(timeoutMs: number, fn: (...args: any[]) => T | Promise<T>, ...args: unknown[]): Promise<T>; // optional
  evaluateHandle(fn: () => Element | null): Promise<ElementRef>;
  disposeRef(ref: ElementRef): Promise<void>;
  pressTab(): Promise<void>;
  pressEnter(): Promise<void>;
  screenshotClip(clip: Rect, scale?: number): Promise<Uint8Array>;
  readonly screenshotClipScale?: number;
  ensureFocusReporting(): Promise<void>; // must not throw
  takeDismissedDialogs?(): number; // optional
  startDismissingDialogs?(): () => void; // optional
  blockRequests?(shouldBlock: RequestFilter, onBlocked: (request: InterceptedRequest) => void): Promise<() => Promise<void>>; // optional
}
```

Consumers may ignore methods they do not need. `ensureFocusReporting` is best-effort and must not throw.

**Native dialogs.** An `alert`, `confirm`, `prompt` or `beforeunload` dialog blocks the page's scripts until something answers it, so a page that raises one from a focus handler would hang every later call. An adaptor should dismiss the dialogs an audit raises, and can report how many it has dismissed since the last call through the optional `takeDismissedDialogs`.

**Blocking requests.** `blockRequests` reports each request that matches the filter, then aborts it. Call the returned function to release the block. Both adaptors report new popup windows with `popup: true` regardless of the filter.

Playwright intercepts popup requests across the browser context, including the first request, and reports `prevented: true`. It ignores other tabs that were already open. When the block is released, it first closes each window the page opened while the block was held, so a window that had not made its first request yet never sends it. For two seconds after that (`POPUP_GRACE_MS`, exported from `@a11y-pulse/browser-adaptor/playwright`) it still aborts the requests of, and closes, any window the page opens, without reporting it. Playwright reports a window only once it is ready, so a window the page was opening when the block was released appears later, and cannot be told from one the page opens just after. The page's own requests are let through as soon as the block is released. It leaves alone any tab the caller opens. Puppeteer detects a new window after its first request and reports `prevented: false`. Use an in-page popup guard as `@a11y-pulse/state-explorer` does. If `popupEscaped(request)` returns true, the popup may have sent a request.

Both bundled adaptors take a `dismissDialogs` option:

| Value | When dialogs are dismissed |
| --- | --- |
| `true` (default) | Only while something holds `startDismissingDialogs()`, which returns the function that stops it. A tab session holds it for as long as it runs. The rest of the time the adaptor answers nothing, so your own handler works as it would without the adaptor. A dialog that was already open when dismissing starts is closed too, so one raised earlier cannot hang a session: the Puppeteer adaptor keeps a `dialog` listener that only remembers the last dialog for this, and Playwright dismisses a dialog nothing listens for by itself. |
| `"always"` | From construction, for the page's lifetime. Use it when you hand the whole page over and run audits that do not tab through it (the audit runner does). |
| `false` | Never. You handle `dialog` events yourself. |

While it is dismissing, the adaptor answers a dialog only after every other `dialog` listener has been called, so a listener of yours that accepts or dismisses the dialog as it is raised still gets to. One that answers later, after an `await`, will find the dialog already dismissed.

**Pages that stop responding.** A page whose script is stuck in a loop never answers a call. Both bundled adaptors reject a call with a `PageUnresponsiveError` once the page has not answered it for `callTimeout` milliseconds. The calls made after that, such as an audit's clean-up, share up to five more seconds and then get half a second each, so a stuck page does not cost the full limit once per call. They get their full time again as soon as the page answers. The limit is shared by every adaptor that wraps the same page. Use the adaptor's `limitCall` to run a call of your own to the page under it, and `evaluateWithin` for a script that can keep a large page busy for longer.

## Puppeteer adaptor

`PuppeteerAdaptor` wraps a Puppeteer `Page`. Its CDP session is cached per page, so reusing a page across audit runs does not open extra sessions.

Clipped screenshots go over that CDP session with `captureBeyondViewport` off, so only what is inside the current viewport is captured. Chromium honours `captureBeyondViewport` by shrinking the emulated viewport to 1x1 and resizing it for the clip before restoring it, and the page sees each of those as a real resize: `resize` fires and media queries flip to their narrowest breakpoint, which can collapse a responsive layout and blur the focused element mid-capture. The tab-driven audits scroll each element into view before capturing. Pass `captureBeyondViewport: true` only for evidence of regions you cannot scroll to, where the page's state does not matter:

```js
new PuppeteerAdaptor(page, { captureBeyondViewport: true });
```

### Request interception

**Why you need it.** On Puppeteer, `blockRequests` refuses with `RequestBlockingUnavailableError` if the page already has a `request` listener of yours. Your listener could let a request through before the block sees it. That is safe, but it means you cannot block requests if you also intercept them, for example to add a header to every request.

`RequestInterception` fixes this. You hand your handler to it instead of adding a listener yourself, and pass it to the adaptor. It is then the page's only listener, so it can check the block before your handler sees a request.

```js
import { PuppeteerAdaptor, RequestInterception } from "@a11y-pulse/browser-adaptor/puppeteer";

const interception = RequestInterception.for(page);
const stopHandling = await interception.use((request) =>
	request.continue({ headers: { ...request.headers(), "x-preview-token": token } }),
);

const adaptor = new PuppeteerAdaptor(page, { interception });
```

- `RequestInterception.for(page)` returns the page's one coordinator.
- `use(handler)` installs your handler and turns interception on. It returns a function that removes it. Only one handler at a time: a second `use` throws a `TypeError`.
- Your handler must continue, respond to or abort each request it gets, as any Puppeteer request handler must.
- Pass the coordinator to the adaptor that wraps the same page. One for another page throws a `TypeError`.

**While a block is held:**

- A request the block selects is aborted and reported to `onBlocked`. Your handler never sees it.
- Every other request goes to your handler as usual, so your headers are still added.
- If your handler throws, the request is continued unchanged. Blocked requests never reach your handler, so this cannot let one through.
- A handler that counts or logs requests misses the blocked ones.

When the block is released, your handler keeps working and interception stays on until you remove it.

**It still fails closed.** `blockRequests` refuses if the page has any other `request` listener besides Puppeteer's own and the coordinator's. It also refuses if you created a coordinator but did not pass it to the adaptor, and if a block is already held.

**Playwright needs none of this.** It takes no `interception` option. Routes run newest first, and the block's route is added when blocking starts, so it runs before every route you added earlier. Add your routes before blocking starts. A route you add while a block is held runs before the block and could let a request through.

## Playwright adaptor

`PlaywrightAdaptor` wraps a Playwright `Page`, and works with either `playwright` or `playwright-core`.

```js
import { PlaywrightAdaptor } from "@a11y-pulse/browser-adaptor/playwright";
import { chromium } from "playwright";

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 2 });
await page.goto("https://example.com/");

const adaptor = new PlaywrightAdaptor(page);
await adaptor.ensureFocusReporting();
await adaptor.pressTab();

await browser.close();
```

Two differences from the Puppeteer adaptor are worth knowing about.

**`evaluate` and Content-Security-Policy.** Playwright's `evaluate` takes a single argument, so the adaptor packs the page function's source and its arguments into one tuple and rebuilds the function in the page with `new Function`. Where a page's Content-Security-Policy or Trusted Types policy refuses that, the adaptor falls back to having Playwright build the function through the protocol and calling it by handle, at the cost of two more round trips per call. Only if that is refused as well does it throw, with a message naming CSP as the cause rather than letting it read as a page failure. Puppeteer is unaffected, because CDP serialises the function itself.

**Screenshot scale depends on the engine.** On Chromium the adaptor screenshots over CDP, which honours `screenshotClipScale` per capture, so evidence images match Puppeteer's; it takes the same `captureBeyondViewport` option, off by default for the same reason. Firefox and WebKit expose no CDP, so the adaptor falls back to a full-page capture at the context's own `deviceScaleFactor`, which those engines take without resizing the viewport. There, create the context with a `deviceScaleFactor` matching `screenshotClipScale` (2 by default), or pass the scale you want:

```js
new PlaywrightAdaptor(page, { screenshotClipScale: 1 });
```

## DOM helpers

```js
import { getSelector, truncateHtml } from "@a11y-pulse/browser-adaptor/dom";
```

`getSelector` builds a compact selector for an element (intended to run in page context). For an element inside an open shadow root it lists each host first, joined by ` >>> `, as in `site-footer >>> a.link`. That is deliberately not valid CSS: `document.querySelector` throws on it rather than resolving the inner part to a look-alike in the light DOM. `resolveSelector` (also a page-context function) turns any `getSelector` result back into its element, or `null`.

`truncateHtml` shortens an element's markup to its opening tag for display in results. It finds the end of the tag even when an attribute value contains a `>`, shortens long attribute values without cutting through a character reference or a surrogate pair, cuts `data:` URIs back to their media type, and replaces the `value` of a text-entry `<input>` with `[redacted]`, since that can hold whatever the page was pre-filled with for the person using it. Values that are labels or fixed choices (`submit`, `button`, `radio`, `checkbox` and the like) are kept.

A page script that collects many elements in one evaluate can leave them on `window` under a key of its own, then fetch selectors (or, with `stashedElementHandle`, a handle) for only the ones it reports:

```js
import { releaseStashedElements, stashedElementSelectors } from "@a11y-pulse/browser-adaptor";

const records = await adaptor.evaluate(collectScript, "__myAuditElements");

try {
	const selectors = await stashedElementSelectors(adaptor, "__myAuditElements", [0, 4]);
} finally {
	await releaseStashedElements(adaptor, "__myAuditElements");
}
```

## Element screenshots

`captureElementScreenshot(adaptor, handle, { clipBuffer, settleDelay })` screenshots an element clipped to its box plus `clipBuffer` padding. It first centres the element in the viewport if the clip would not fit there or something covers the element's centre, then waits `settleDelay` ms. The caller owns `handle`, and restores the scroll position if that matters.

## License

[MIT](./LICENSE.md). Use it however you like, including in commercial and competing products.

The audit packages in this repository are licensed separately, under the
[PolyForm Shield License 1.0.0](../../LICENSE.md).
