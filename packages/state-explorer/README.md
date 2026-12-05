# @a11y-pulse/state-explorer

[![npm version](https://img.shields.io/npm/v/@a11y-pulse/state-explorer)](https://www.npmjs.com/package/@a11y-pulse/state-explorer)
[![CI](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml/badge.svg)](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE.md)

Use `exploreDisclosure` to scan content inside a collapsed disclosure. It opens the control you select, runs your scan, closes the control and checks the page state. It blocks main-frame navigations and unsafe request methods throughout.

To find a page's collapsed disclosures for you and explore several in one run, see [Exploring many controls](#exploring-many-controls).

This package was developed by [A11y Pulse](https://www.a11ypulse.com/) for its accessibility monitoring service. It is released under the [MIT License](#license).

## Install

```bash
npm install @a11y-pulse/state-explorer
```

## Quickstart

```js
import { exploreDisclosure } from "@a11y-pulse/state-explorer";
import { PuppeteerAdaptor } from "@a11y-pulse/browser-adaptor/puppeteer";
import puppeteer from "puppeteer";

const browser = await puppeteer.launch();
const page = await browser.newPage();
await page.goto("https://example.com/checkout");

const adaptor = new PuppeteerAdaptor(page);
const result = await exploreDisclosure(adaptor, {
  selector: "#ship-toggle",
  scan: () => adaptor.evaluate(() => document.querySelectorAll("#ship input:not([aria-label])").length),
});

console.log(result);
// {
//   trigger: {
//     selector: "#ship-toggle",
//     html: '<button id="ship-toggle" type="button" aria-expanded="false" aria-controls="ship">',
//     name: "Shipping",
//     groupSignature: "dg1-1e91e21275e48a"
//   },
//   step: {
//     action: "open",
//     selector: "#ship-toggle",
//     name: "Shipping",
//     text: "Open Shipping.",
//     groupSignature: "dg1-1e91e21275e48a",
//     role: "button",
//     panelId: "ship",
//     requestsBlocked: { count: 0, first: null }
//   },
//   scan: 1,
//   stopped: null,
//   restoration: { restored: true, mismatches: [] },
//   blocked: { requests: [], requestCount: 0, popups: 0 }
// }

await browser.close();
```

The explorer calls your `scan` function once while the disclosure is open and returns its value in `result.scan`.

## Which controls it opens

The selector must match exactly one element in the main document. The element must meet these conditions:

- have `aria-expanded="false"`
- be rendered
- support scripted clicks and be enabled, with no applicable `disabled`, `aria-disabled="true"` or `inert` state. SVG elements are ineligible
- not submit or reset a form, including a `<button>` in a form with no `type`
- have no enclosing or direct link that leaves the page. Empty, fragment and `javascript:` links are eligible

The disclosure audit uses the same link and form checks. The explorer skips the audit's risky-name check because you select the control explicitly.

The explorer opens and closes the control with `element.click()`. It sends no key presses and does not focus the trigger. Use the disclosure audit to check keyboard operation.

The explorer considers the control open when `aria-expanded` is `"true"` and its panel, if present, is rendered. On each check it uses the first ID in `aria-controls` that resolves in the live document. This also finds a replacement panel with the same ID.

## Side effects

The explorer requires an adaptor with `blockRequests`. Before interacting with the page, it installs the following guards and keeps them through restoration.

- The adaptor aborts requests with methods other than `GET`, `HEAD` and `OPTIONS`. This includes XHR, beacons, form posts and calls through a `fetch` reference saved at page load.
- The adaptor aborts main-frame navigations.
- The explorer replaces `window.open` with a function that counts each attempt and opens no window.
- The explorer cancels links and form submissions that target another window, even for `GET`. It checks the link or form target, the document's `<base target>`, and the submit button's `formtarget`. The target check allows empty targets, `_self`, `_parent` and `_top`. It also intercepts Ctrl-, Shift- and Meta-clicks, `form.submit()` and `form.requestSubmit()`.
- A page can bypass the in-page guard using a reference it saved at load. Both adaptors report the resulting window with `popup: true`. Playwright blocks every popup request and reports `prevented: true`. Puppeteer detects the window after its first request and reports `prevented: false`.

A successful block allows exploration to continue. An escaped popup may have sent a request, so the explorer stops with `popup-escaped` and attempts restoration.

From `exploreDisclosure`, the `blocked` field covers the entire run, including restoration. It lists the first 20 request reports in order (`MAX_BLOCKED_REQUESTS`). `requestCount` counts all reports, and `popups` counts attempts the in-page guard stopped. If the result is `did-not-open`, check this field. For example, a panel may need a response to a blocked `POST` before it opens.

If the adaptor lacks `blockRequests` or throws `RequestBlockingUnavailableError`, the explorer returns `requests-unblockable` before interacting with the page. Puppeteer declines when the caller has a `request` listener because that listener could allow the request first. It preserves the caller's handlers. To keep your own request handler and still explore, install it through `RequestInterception` and pass that to the adaptor: see [Request interception](../browser-adaptor#request-interception).

## Time limit

The explorer checks `timeLimit` before the click and before the scan. The default is 10 seconds (`DEFAULT_TIME_LIMIT_MS`). If the limit expires, the explorer starts no new work and records `time-limit`.

Once a scan starts, the explorer waits for it to finish before closing the control. This keeps the page stable for scans such as axe-core that cannot be cancelled. If the scan finishes late, the explorer keeps its result and records `time-limit`.

## Restoration

The explorer never reloads. Before the click it records:

- the trigger's `aria-expanded`
- whether the panel named by `aria-controls` is rendered
- the focused element
- the window's scroll position

If the trigger or panel state changed, the explorer clicks to close and waits up to one second for both values to match. It restores focus with `preventScroll`, or blurs the active element if nothing had focus. It restores the scroll position even on pages that use smooth scrolling.

After the next paint, the explorer keeps blocking requests for another 100ms to catch delayed work such as a form submission. It then checks all four recorded values. If any differ, it lists them in `restoration.mismatches` and sets `restoration.restored` to `false`. Treat the findings as partial. If the check throws, all four values appear as mismatches. The explorer then releases request blocking and removes the popup guard even if release fails.

If exploration stops before the first click, the explorer skips restoration and returns `restoration.restored: true`.

## Result shape

```ts
type ExplorationResult<T> = {
  /** The matched trigger, its truncated opening tag, its accessible name and its group's signature, or null. */
  trigger: { selector: string; html: string; name: string; groupSignature: string } | null;
  /** How a person reaches the open state, set once the trigger is found. See below. */
  step: ReproductionStep | null;
  /** The return value of a completed scan, even if it finished after the deadline. */
  scan: T | null;
  /** The first stop reason, or null. An escaped popup takes precedence. */
  stopped: ExplorationStop | null;
  restoration: { restored: boolean; mismatches: ("expanded" | "panel" | "focus" | "scroll")[] };
  /** Request reports and popup attempts recorded through restoration. */
  blocked: {
    /** `{ method, url, navigation, popup?, prevented? }`, in order, up to `MAX_BLOCKED_REQUESTS`. */
    requests: InterceptedRequest[];
    /** Total request reports, including those beyond the list limit. */
    requestCount: number;
    /** Popup attempts the in-page guard blocked. */
    popups: number;
  };
};
```

```ts
type ReproductionStep = {
  action: "open";
  selector: string;
  name: string;
  /** `Open <name>.`, or `Open <selector>.` when the trigger has no accessible name. */
  text: string;
  /** Joins a finding to its group's coverage record. */
  groupSignature: string;
  /** The trigger's role, such as `button` or `link`, or null. For finding it by role and name. */
  role: string | null;
  /** The first id in `aria-controls` that was found when the control opened, or null. */
  panelId: string | null;
  /** Requests blocked while this control was being explored, from its click through restoration. */
  requestsBlocked: {
    count: number;
    first: { method: string; url: string; navigation: boolean } | null;
  };
};
```

### Why it stopped

| `stopped.reason` | Extra fields | When |
| --- | --- | --- |
| `not-found` | | Nothing matches the selector |
| `ambiguous` | `count` | More than one element matches |
| `not-eligible` | `detail` | The trigger is `not-collapsed`, `hidden`, `disabled`, `submits-form` or a `navigating-link` |
| `requests-unblockable` | | The adaptor has no `blockRequests`, or declined to block |
| `did-not-open` | | The trigger and panel did not reach the open state within one second, or the panel closed by the next paint. Check `blocked` for a request the panel needs |
| `popup-escaped` | | Puppeteer detected a popup whose first request may have reached the server. The explorer stops scanning and attempts restoration |
| `time-limit` | | The limit was spent before the click or the scan, or the scan finished past it |
| `scan-failed` | `message` | The scan threw |
| `target-changed` | | The element at the selector has a different signature or name from the one selected. It was not clicked. See [Many controls](#many-controls) |
| `page-left-changed` | `by` | The control named in `by` was not put back, so this one was not touched |
| `after-popup-escaped` | `by` | The control named in `by` let a popup escape, so this one was not touched |

The explorer returns the first four reasons, and `target-changed`, before clicking. If the selector is invalid CSS, the explorer releases both guards and throws.

## Exploring many controls

`exploreDisclosure` opens one control you name. Three more functions find controls for you and explore them. Call them in order:

1. `discoverDisclosures` finds every collapsed disclosure that is safe to open. It puts controls that are built the same way into one group. It only reads the page.
2. `selectDisclosures` picks up to `max` groups. For the same page and the same inputs, it picks the same groups every time.
3. `exploreDisclosures` opens one control from each picked group, one after another. It runs your scan while each one is open, then closes it.

```js
import {
  controlFromCandidate,
  discoverDisclosures,
  exploreDisclosures,
  selectDisclosures,
} from "@a11y-pulse/state-explorer";

const discovery = await discoverDisclosures(adaptor);
const selected = selectDisclosures(discovery.candidates, { max: 5 });
const { controls } = await exploreDisclosures(adaptor, {
  controls: selected.map(controlFromCandidate),
  scan: () => adaptor.evaluate(() => document.querySelectorAll("input:not([aria-label])").length),
});

for (const { coverage } of controls) {
  console.log(coverage.name, coverage.outcome);
}
// Shipping explored
// Question 3 explored
```

`exploreDisclosure` is the one-control case of `exploreDisclosures`.

### Discovering controls

`discoverDisclosures` looks for controls that tell assistive technology they are collapsed. It clicks nothing, focuses nothing and changes nothing.

A control is a candidate when it passes the checks in [Which controls it opens](#which-controls-it-opens) and also:

- has `aria-expanded="false"`
- is in the main document, not in a shadow root
- does not have `aria-haspopup="dialog"`
- has a selector that matches only it
- does not have a name that suggests an action, such as delete, send or pay

The name check always applies here, because nobody chose these controls. Menu buttons, such as `aria-haspopup="menu"`, are candidates: assistive technology treats them as disclosures.

Every control left alone is counted by reason in `skippedCounts`. The first 10 (`DISCOVERY_SKIP_LIMIT`) are listed in `skipped`.

| Reason | Meaning |
| --- | --- |
| `excluded` | It matches a selector in your `exclude` option |
| `risky-name` | Its name matches the risky-name pattern |
| `not-collapsed` | It does not have `aria-expanded="false"` |
| `opens-dialog` | It has `aria-haspopup="dialog"` |
| `in-shadow-root` | It is inside a shadow root |
| `no-unique-selector` | No selector matches only this element |
| `hidden`, `disabled`, `navigating-link`, `submits-form`, `checkable`, `text-entry`, `composite-item`, `state-on-container` | The same checks the disclosure audit uses |

The default name pattern is English. To add a language, pass `riskyNamePattern`. It replaces the default, so include the default too:

```js
import { DEFAULT_RISKY_NAME_PATTERN } from "@a11y-pulse/browser-adaptor/dom";

await discoverDisclosures(adaptor, {
  riskyNamePattern: `(?:${DEFAULT_RISKY_NAME_PATTERN})|\\b(radera|ta bort|logga ut)\\b`,
});
```

An empty pattern, `null`, or a pattern that does not compile throws a `RangeError` before the page is read.

#### Groups

Controls built the same way form one group. The rows of an FAQ are the usual example: twelve rows, one group. The explorer opens one member of each group, called its representative. This keeps the cost down, but a problem that is only in another member's panel is missed.

Two controls are in the same group when these match:

- the tag, the `role` and the `aria-haspopup` value
- the classes
- the parent's tag and classes
- the ids in `aria-controls`

Digits are ignored, so `faq-panel-3` and `faq-panel-12` match. Classes that look like build hashes, such as `css-1q2w3e`, are dropped, so a redeploy does not move a control to a new group. The control's name and text are never used.

#### Representatives

The representative is the same control as last time while it's still in the group, otherwise the one whose name has the lowest hash.

To tell discovery which control that was, pass `previousRepresentatives`. It maps a group's signature to the name of the member that represented it last time. You get that name from the coverage record. Adding rows, reordering them or editing other rows then never changes the representative.

```js
await discoverDisclosures(adaptor, {
  previousRepresentatives: { "dg1-0a3d70b7cc9b52": "Question 3" },
});
```

#### Labels

Each candidate has a `place`: the landmark it is in (such as `banner` or `main`) and the nearest heading before it. Use it with `name` and `groupSize` to label a group for people, as in "Menu (header)" or "FAQ (12 similar)". `place` is only a label. It never changes the group.

```ts
type DisclosureCandidate = {
  selector: string;
  /** The representative's opening tag, untruncated. */
  html: string;
  name: string;
  groupKey: string;
  groupSignature: string;
  /** How many controls share the group, the representative included. */
  groupSize: number;
  /** The heading text is cut to 80 characters (`PLACE_HEADING_MAX`). */
  place: { landmark: string | null; heading: string | null };
};

type Discovery = {
  /** Every group, with no cut-off, in page order of the representatives. */
  candidates: DisclosureCandidate[];
  /** Controls with `aria-expanded` that were found, safe or not. */
  found: number;
  /** Safe controls, before grouping. */
  eligible: number;
  skippedCounts: Partial<Record<DiscoverySkipReason, number>>;
  /** The first `DISCOVERY_SKIP_LIMIT` controls left alone, with truncated html. */
  skipped: { selector: string; html: string; reason: DiscoverySkipReason }[];
};
```

### Choosing controls

Each group has a signature, such as `dg1-0a3d70b7cc9b52`. It is built from the group's structure only, never from where the group sits on the page. The same component gives the same signature on every page of a site and on every run.

`selectDisclosures(candidates, { max, skip, keep })` picks up to `max` groups:

1. It drops every group whose signature is in `skip`.
2. It always picks the groups whose signatures are in `keep`.
3. It fills the rest with the groups whose signatures have the lowest hash.

It returns the picked groups in hash order. `keep` may hold at most `max` signatures; more throws a `RangeError`. Signatures in `skip` or `keep` that are not on the page are ignored, so you can pass one list to every page of a site. `skip` wins over `keep`. `max: 0` returns nothing.

Why not just take the first 5 on the page? Because adding content above them would change which ones are checked, and findings would appear and disappear between runs. With the lowest hash:

- reordering the page, editing text, or adding rows to an existing group changes nothing
- removing a group that was not picked changes nothing
- adding a group changes the choice only if its hash is lower than a picked one, and then it replaces exactly one

You can also skip `selectDisclosures` and apply your own budget. `exploreDisclosures` takes any list.

The signature is `GROUP_SIGNATURE_PREFIX` (`"dg1-"`) followed by `stableHash(groupKey)` as 14 hex digits. `stableHash` is the 53-bit cyrb53 hash over UTF-16 code units, exported so other code can match it. Use these values to check a port:

| Input | `stableHash` |
| --- | --- |
| `""` | `3338908027751811` |
| `"a"` | `7929297801672961` |
| `"Fråga"` | `6053084108956115` |

If the grouping rule or the hash ever changes, the prefix changes too. Every group then gets a new signature, so old and new results are never mixed up.

### Many controls

`exploreDisclosures(adaptor, { controls, scan, timeLimit })` explores a list of controls in the order given. Each control is a `selector` and, optionally, `expect`: the signature and name that selection saw. `controlFromCandidate` builds one from a candidate.

Before clicking, the explorer checks that the element at the selector still has the expected signature and name. If not, it leaves it alone and stops that control with `target-changed`. This catches a selector that now finds another element, for example because an earlier panel added content. A control without `expect` is never `target-changed`.

Request blocking and the popup guard are installed once, before the first control, and removed once, after the last. They are not lifted between controls, so delayed work from one control cannot get out while the next one starts.

Each control has a window: from its click until its restoration finishes, 100ms after it is closed (`QUIET_AFTER_CLOSE_MS`). A request blocked in that window belongs to that control. A request blocked outside every window, for example between two controls, goes in the result's own `blocked` list and belongs to no control. A blocked request never stops a control. Only a popup that escaped does.

Two things stop the loop:

- **A control was not put back.** Later findings could come from the leftover state, so each later control is `not-reached`, with reason `page-left-changed`, and is never found or clicked.
- **A popup escaped.** A request may have been sent. The control is still closed again, and each later control is `not-reached`, with reason `after-popup-escaped`.

The whole loop has one time limit. By default it is 10 seconds per control, and at most 30 seconds (`defaultTimeLimit(count)`, `MAX_DEFAULT_TIME_LIMIT_MS`). Pass `timeLimit` to change it. A control that is due after the limit is not touched. A scan that has started is always allowed to finish.

The result is `{ controls, blocked }`. `controls` has one entry per control, in the order given: `{ control, result, coverage }`. `result` is the same `ExplorationResult` that `exploreDisclosure` returns, except that its `blocked` holds only the requests and popups from that control's window. The result's own `blocked` lists those outside every window, in the same shape.

### Coverage

Every control you pass gets a coverage record, whatever happens to it:

| `outcome` | What it means for you |
| --- | --- |
| `explored` | It was opened, scanned and put back. Blocked requests are allowed. Its findings are complete |
| `not-opened` | It was not checked while open, for example because it did not open, was no longer on the page, or the scan failed. `stopped` says why |
| `not-restored` | It was opened and scanned, but the page did not go back exactly as it was. Its findings are kept, and later controls are `not-reached` |
| `popup-escaped` | Opening it opened a window that could not be stopped in time, so a request may have reached the server. It was closed again, and later controls are `not-reached` |
| `not-reached` | It was not touched, because the time limit ran out or an earlier control was `not-restored` or `popup-escaped`. `stopped.reason` says which |
| `target-changed` | The element at the selector was not the one selected. It was not clicked |

```ts
type ControlCoverage = {
  selector: string;
  /** What selection saw, or for a control without `expect`, the element found, else null. */
  groupSignature: string | null;
  /** Pass this back as `previousRepresentatives` next time. */
  name: string | null;
  outcome: "explored" | "not-opened" | "not-restored" | "popup-escaped" | "not-reached" | "target-changed";
  stopped: ExplorationStop | null;
};
```

Use coverage to tell "fixed" from "not checked". A finding from a group's panel has gone because it was fixed only if this run's coverage for that group is `explored`. With any other outcome, or if the group was not picked, the panel was not checked this time. Keep the old finding.

### Replaying a step

Each finding from an open state carries a `step`. To see it yourself, or to let an agent replay it:

1. Load the URL with the same viewport, browser profile (user agent, locale, colour scheme, reduced motion) and setup script the scan used. These are not in the step. They are in the run's own settings.
2. Find the element at `step.selector`. If it matches nothing, more than one element, or an element whose accessible name is not `step.name`, find the element with that accessible name and `step.role` instead. If `role` is `null`, do not guess: the step cannot be replayed.
3. If `step.requestsBlocked.count` is above 0, block requests other than `GET`, `HEAD` and `OPTIONS` while you replay, or do not replay on a live site. Without blocking, the page would send them for real.
4. Click it.
5. Wait until it has `aria-expanded="true"`. If `step.panelId` is set, also wait until the element with that id is shown. Then wait one paint.
6. Look at the finding's target.

A control the time limit reached before it was found gets `time-limit`, with coverage `not-reached`.

## Limits

- A service worker can send its own requests during exploration, including background sync requests.
- The four restoration checks cannot verify the application's in-memory state.
- The scan covers the whole page. A carousel or late-loading widget can produce findings while the panel is open.
- The explorer leaves nested disclosures alone.
- A second exploration on the same adaptor or page throws before clicking.
- Only one member of each group is opened. A problem that is only in another member's panel is missed.
- The representative changes when it is removed or renamed. Without `previousRepresentatives`, it also changes when a member whose name hashes lower is added.
- The build-hash rule can miss a hash with no digits, such as `sc-bdVaJa`, which gives the group a new signature on each deploy. It can also drop a hand-written class such as `primary2x`.
- The page's own background requests during a control's window are attributed to that control.
- Work a page starts more than 100ms after the last control closes can still send requests.
- Something a panel loaded and left in the page carries over into the next control's scan.

## License

[MIT](./LICENSE.md)
