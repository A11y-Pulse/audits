# @a11y-pulse/state-explorer

[![npm version](https://img.shields.io/npm/v/@a11y-pulse/state-explorer)](https://www.npmjs.com/package/@a11y-pulse/state-explorer)
[![CI](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml/badge.svg)](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE.md)

Use `exploreControl` to scan content that a control hides: the panel of a collapsed disclosure, the panel of a tab that is not selected, or a dialog. It opens the control you select, runs your scan, puts the control back and checks the page state. It blocks main-frame navigations and unsafe request methods throughout.

To find a page's controls for you and explore several in one run, see [Exploring many controls](#exploring-many-controls).

This package was developed by [A11y Pulse](https://www.a11ypulse.com/) for its accessibility monitoring service. It is released under the [MIT License](#license).

## Install

```bash
npm install @a11y-pulse/state-explorer
```

## Quickstart

```js
import { exploreControl } from "@a11y-pulse/state-explorer";
import { PuppeteerAdaptor } from "@a11y-pulse/browser-adaptor/puppeteer";
import puppeteer from "puppeteer";

const browser = await puppeteer.launch();
const page = await browser.newPage();
await page.goto("https://example.com/checkout");

const adaptor = new PuppeteerAdaptor(page);
const result = await exploreControl(adaptor, {
  selector: "#ship-toggle",
  scan: () => adaptor.evaluate(() => document.querySelectorAll("#ship input:not([aria-label])").length),
});

console.log(result);
// {
//   trigger: {
//     selector: "#ship-toggle",
//     html: '<button id="ship-toggle" type="button" aria-expanded="false" aria-controls="ship">',
//     name: "Shipping",
//     groupSignature: "dg1-1e91e21275e48a",
//     kind: "disclosure"
//   },
//   step: {
//     action: "open",
//     kind: "disclosure",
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

The explorer calls your `scan` function once while the control is open and returns its value in `result.scan`.

`exploreDisclosure` takes the same options. It explores a control as a disclosure unless you pass `kind`, so it explores the same controls as before tabs and dialogs were added.

## Kinds of control

The explorer knows three kinds of control, listed in `CONTROL_KINDS`:

- `disclosure`: a control with `aria-expanded`, such as an accordion header or a menu button
- `tab`: an element whose `role` is `tab`
- `dialog`: a control that opens a dialog, such as a Help button

A dialog element is a `<dialog>`, or an element whose `role` is `dialog` or `alertdialog`.

`exploreControl` and `exploreControls` decide the kind from the markup, taking the first that matches:

1. An element whose `role` is `tab` is a tab.
2. An element is a dialog opener when it has `aria-haspopup="dialog"`, when it is a `<button>` with `command="show-modal"` whose `commandfor` names a `<dialog>`, or when an ID in its `aria-controls` names a dialog element.
3. Anything else is a disclosure.

To explore a control as another kind, pass `kind`. A control that opens a dialog but says nothing about it in its markup can only be explored as a dialog this way. An unknown `kind` throws a `RangeError` before the page is touched.

## Which controls it opens

The selector must match exactly one element in the main document. Every kind must meet these conditions:

- be rendered
- support scripted clicks and be enabled, with no applicable `disabled`, `aria-disabled="true"` or `inert` state. SVG elements are ineligible
- not submit or reset a form, including a `<button>` in a form with no `type`
- have no enclosing or direct link that leaves the page. Empty, fragment and `javascript:` links are eligible

A disclosure must have `aria-expanded="false"`.

A tab must not have `aria-selected="true"`, and the explorer must be able to put it back. Its tablist is its nearest ancestor whose `role` is `tablist`. Exactly one other tab of that tablist must have `aria-selected="true"`, and that tab must meet the conditions above. The explorer selects it again afterwards.

A dialog opener must not have `aria-expanded="true"`, and the element it names must not be rendered. Otherwise its dialog is `already-open`. The element an opener names is the first dialog element its `aria-controls` names, else the element its `commandfor` names, else the first element its `aria-controls` names. So with `aria-controls="toolbar help"`, where `help` is a dialog, the opener names `help`, and a toolbar on show does not make it `already-open`.

The disclosure audit uses the same link and form checks. The explorer skips the audit's risky-name check because you select the control explicitly.

The explorer opens a disclosure or a dialog, and closes a disclosure, with `element.click()`. To select a tab, it sends `pointerdown`, `mousedown`, `pointerup` and `mouseup` for the left button at the tab's centre, then calls `element.click()`. Some libraries select a tab on `mousedown` and have no click handler, such as Radix. The explorer sends no key presses except Escape to close a dialog, and does not focus the trigger. Use the disclosure audit to check keyboard operation.

The explorer considers a disclosure open when `aria-expanded` is `"true"` and its panel, if present, is rendered. It considers a tab open when `aria-selected` is `"true"` and its panel, if present, is rendered. On each check it uses the first ID in `aria-controls` that resolves in the live document. This also finds a replacement panel with the same ID. For a tab with no such ID, it uses the element whose `role` is `tabpanel` and whose `aria-labelledby` names the tab.

It considers a dialog open when the dialog is rendered, whatever the trigger's `aria-expanded` says. On each check, the dialog is the element the opener names, if that is rendered. Otherwise it is the last dialog element rendered that was not rendered just before the click. A dialog that was already shown, such as a chat widget, is never taken for it.

Once a tab or dialog is open, the explorer waits up to 500ms (`SETTLE_SURFACE_MS`) for its panel or dialog to settle before the scan. A settled panel or dialog has content, does not have `aria-busy="true"`, and has no finite animation or transition running on it or inside it. A panel scanned before its content mounts gives no findings, and a dialog scanned mid-fade gives false ones. Disclosures are scanned without this wait.

## Side effects

The explorer requires an adaptor with `blockRequests`. Before interacting with the page, it installs the following guards and keeps them through restoration.

- The adaptor aborts requests with methods other than `GET`, `HEAD` and `OPTIONS`. This includes XHR, beacons, form posts and calls through a `fetch` reference saved at page load.
- The adaptor aborts main-frame navigations.
- The explorer replaces `window.open` with a function that counts each attempt and opens no window.
- The explorer cancels links and form submissions that target another window, even for `GET`. It checks the link or form target, the document's `<base target>`, and the submit button's `formtarget`. The target check allows empty targets, `_self`, `_parent` and `_top`. It also intercepts Ctrl-, Shift- and Meta-clicks, `form.submit()` and `form.requestSubmit()`.
- A page can bypass the in-page guard using a reference it saved at load. Both adaptors report the resulting window with `popup: true`. Playwright blocks every popup request and reports `prevented: true`. Puppeteer detects the window after its first request and reports `prevented: false`.

A successful block allows exploration to continue. An escaped popup may have sent a request, so the explorer stops with `popup-escaped` and attempts restoration.

From `exploreControl` and `exploreDisclosure`, the `blocked` field covers the entire run, including restoration. It lists the first 20 request reports in order (`MAX_BLOCKED_REQUESTS`). `requestCount` counts all reports, and `popups` counts attempts the in-page guard stopped. If the result is `did-not-open`, check this field. For example, a panel may need a response to a blocked `POST` before it opens.

If the adaptor lacks `blockRequests` or throws `RequestBlockingUnavailableError`, the explorer returns `requests-unblockable` before interacting with the page. Puppeteer declines when the caller has a `request` listener because that listener could allow the request first. It preserves the caller's handlers. To keep your own request handler and still explore, install it through `RequestInterception` and pass that to the adaptor: see [Request interception](../browser-adaptor#request-interception).

## Time limit

The explorer checks `timeLimit` before activating the control and before the scan. The default is 10 seconds (`DEFAULT_TIME_LIMIT_MS`). If the limit expires, the explorer starts no new work and records `time-limit`.

Once a scan starts, the explorer waits for it to finish before closing the control. This keeps the page stable for scans such as axe-core that cannot be cancelled. If the scan finishes late, the explorer keeps its result and records `time-limit`.

## Restoration

The explorer never reloads. Before activating the control it records:

- the trigger's `aria-expanded`, or a tab's `aria-selected`
- whether the panel or dialog is rendered
- for a dialog, which dialog elements are rendered already
- for a dialog, what it could lock behind it: the `inert`, `aria-hidden` and `data-aria-hidden` of each element child of `body`, and the computed `overflow-x`, `overflow-y` and `pointer-events` of `html` and `body`
- the focused element
- the window's scroll position
- the URL

If the trigger or panel state changed, the explorer puts the control back and waits up to one second for both values to match. It clicks a disclosure again. For a tab, it selects the tab that was selected before, the same way it selected the tab.

A dialog is put back once it is not rendered. The explorer tries these in order while it is still rendered, and waits up to one second after each one that did something:

1. It presses Escape. This is the only key the explorer sends, and it goes to whatever has focus.
2. If the dialog is an open `<dialog>`, it calls the dialog's `close()`.
3. If the trigger is still on the page with `aria-expanded="true"`, it clicks the trigger.
4. It clicks the first rendered, enabled control inside the dialog that dismisses it. That is a button or a dismiss hook whose name matches `DEFAULT_DISMISS_NAME_PATTERN`, or a dismiss hook with no name, such as an icon-only close button. The pattern takes a name that is only Close, Dismiss or Cancel, optionally followed by dialog, modal, window or popup, as in "Close this dialog", or a lone ×, ✕ or ✖. It does not take "Close account". A dismiss hook is an element with `data-bs-dismiss="modal"`, `data-dismiss="modal"`, `data-a11y-dialog-hide` or `data-micromodal-close`, or a `<button>` with `command="close"` or `command="request-close"`. A hook with any other name, such as a "Delete" button with `data-bs-dismiss="modal"` in a confirmation dialog, is never clicked. The explorer never clicks a link that leaves the page here, or a button that submits a form whose method is not `dialog`.

If the page changed the URL without leaving the document, such as a tab that writes `#specs` or `?tab=specs` with `history`, the explorer puts the URL back with `history.replaceState`. It restores focus with `preventScroll`, or blurs the active element if nothing had focus. After a dialog, focus goes back to where it was before the click, which is usually `body`, not to the trigger. It restores the scroll position even on pages that use smooth scrolling.

After the next paint, the explorer keeps blocking requests for another 100ms to catch delayed work such as a form submission. It then puts the URL back once more, because a page can write it in that time, and checks the recorded values. If any differ, it lists them in `restoration.mismatches` and sets `restoration.restored` to `false`. Treat the findings as partial.

| Mismatch | Kind | What still differs |
| --- | --- | --- |
| `expanded` | disclosure, dialog | The trigger's `aria-expanded` |
| `selected` | tab | The tab's `aria-selected`, or the tab selected before is no longer selected |
| `panel` | disclosure, tab | Whether the panel is rendered |
| `dialog` | dialog | A dialog is still rendered: the dialog itself, or any dialog element that was not rendered before the click |
| `background` | dialog | Something the dialog locked is still locked. An element child of `body` from before the click has another `inert`, `aria-hidden` or `data-aria-hidden`, or `html` or `body` has another computed `overflow-x`, `overflow-y` or `pointer-events`. Elements added since, such as an empty portal root left behind, are not checked. Nor is the child of `body` that holds the dialog, which a library can hide with `aria-hidden` as it closes the dialog |
| `focus` | all | The focused element |
| `scroll` | all | The scroll position, by more than 1 pixel |
| `url` | all | The URL |

Mismatches are listed in this order. If the check throws, every check of the control's kind appears as a mismatch. The explorer then releases request blocking and removes the popup guard even if release fails.

If exploration stops before the control is activated, the explorer skips restoration and returns `restoration.restored: true`.

## Result shape

```ts
type ExplorationResult<T> = {
  /** The matched trigger, its truncated opening tag, its accessible name, its group's signature and its kind, or null. */
  trigger: {
    selector: string;
    html: string;
    name: string;
    groupSignature: string;
    kind: "disclosure" | "tab" | "dialog";
  } | null;
  /** How a person reaches the open state, set once the trigger is found. See below. */
  step: ReproductionStep | null;
  /** The return value of a completed scan, even if it finished after the deadline. */
  scan: T | null;
  /** The first stop reason, or null. An escaped popup takes precedence. */
  stopped: ExplorationStop | null;
  restoration: {
    restored: boolean;
    mismatches: (
      | "expanded"
      | "selected"
      | "panel"
      | "dialog"
      | "background"
      | "focus"
      | "scroll"
      | "url"
    )[];
  };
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
  /** `select` for a tab, `open` for a disclosure or dialog. */
  action: "open" | "select";
  kind: "disclosure" | "tab" | "dialog";
  selector: string;
  name: string;
  /**
   * `Open <name>.`, or `Open <selector>.` when the trigger has no accessible name. For a tab,
   * `Select the <name> tab.`, or `Select <selector>.`.
   */
  text: string;
  /** Joins a finding to its group's coverage record. */
  groupSignature: string;
  /** The trigger's role, such as `button` or `link`, or null. For finding it by role and name. */
  role: string | null;
  /** The id of the panel or dialog that was found when the control opened, or null. */
  panelId: string | null;
  /** Requests blocked while this control was being explored, from its activation through restoration. */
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
| `not-eligible` | `detail` | The trigger is `not-collapsed`, `hidden`, `disabled`, `submits-form` or a `navigating-link`. A tab can also be `already-selected`, or `no-selected-tab` when its tablist has no one other usable selected tab to put it back with. A dialog opener can also be `already-open` |
| `requests-unblockable` | | The adaptor has no `blockRequests`, or declined to block |
| `did-not-open` | | The trigger and panel, or the dialog, did not reach the open state within one second, or closed by the next paint or while settling. Check `blocked` for a request the panel needs |
| `popup-escaped` | | Puppeteer detected a popup whose first request may have reached the server. The explorer stops scanning and attempts restoration |
| `time-limit` | | The limit was spent before the control was activated or before the scan, or the scan finished past it |
| `scan-failed` | `message` | The scan threw |
| `target-changed` | | The element at the selector has a different signature or name from the one selected. It was not activated. See [Many controls](#many-controls) |
| `page-left-changed` | `by` | The control named in `by` was not put back, so this one was not touched |
| `after-popup-escaped` | `by` | The control named in `by` let a popup escape, so this one was not touched |

The explorer returns the first four reasons, and `target-changed`, before activating the control. If the selector is invalid CSS, the explorer releases both guards and throws.

## Exploring many controls

`exploreControl` opens one control you name. Three more functions find controls for you and explore them. Call them in order:

1. `discoverControls` finds every collapsed disclosure, unselected tab and dialog opener that is safe to open. It puts controls that are built the same way into one group. It only reads the page.
2. `selectControls` picks up to `max` groups. For the same page and the same inputs, it picks the same groups every time.
3. `exploreControls` opens one control from each picked group, one after another. It runs your scan while each one is open, then puts it back.

```js
import {
  controlFromCandidate,
  discoverControls,
  exploreControls,
  selectControls,
} from "@a11y-pulse/state-explorer";

const discovery = await discoverControls(adaptor);
const selected = selectControls(discovery.candidates, { max: 5 });
const { controls } = await exploreControls(adaptor, {
  controls: selected.map(controlFromCandidate),
  scan: () => adaptor.evaluate(() => document.querySelectorAll("input:not([aria-label])").length),
});

for (const { coverage } of controls) {
  console.log(coverage.name, coverage.outcome);
}
// Shipping explored
// Specs explored
// Question 3 explored
```

`exploreControl` is the one-control case of `exploreControls`. Each function has a disclosure-only form from before tabs and dialogs were added: `discoverDisclosures` finds disclosures only, `selectDisclosures` is `selectControls`, and `exploreDisclosures` explores a control that gives no `kind` as a disclosure.

### Discovering controls

`discoverControls` looks for controls that tell assistive technology they are collapsed, tabs that are not selected, and controls that open a dialog. It clicks nothing, focuses nothing and changes nothing.

Pass `kinds` to choose what it looks for. By default it looks for every kind in `CONTROL_KINDS`. An empty list or an unknown kind throws a `RangeError` before the page is read. Each element goes to the checks of the first kind in [Kinds of control](#kinds-of-control) that it matches and that is in `kinds`. So without `tab`, an element whose `role` is `tab` goes to the disclosure checks. Without `dialog`, a control with `aria-haspopup="dialog"` and `aria-expanded` goes to the disclosure checks, which skip it as `opens-dialog`. `discoverDisclosures` is `discoverControls` with `kinds: ["disclosure"]`.

A disclosure is a candidate when it passes the checks in [Which controls it opens](#which-controls-it-opens) and also:

- has `aria-expanded="false"`
- is in the main document, not in a shadow root
- does not have `aria-haspopup="dialog"`
- has a selector that matches only it
- does not have a name that suggests an action, such as delete, send or pay

A tab is a candidate when it passes the checks in [Which controls it opens](#which-controls-it-opens) and also:

- is in the main document, not in a shadow root
- is in a tablist
- does not have `data-disabled`
- has a selector that matches only it
- does not have a name that suggests an action
- is one of the first 8 candidates of its tablist, in page order (`maxTabsPerTablist`, `DEFAULT_MAX_TABS_PER_TABLIST`)

A dialog opener is a candidate when it passes the checks in [Which controls it opens](#which-controls-it-opens) and also:

- is in the main document, not in a shadow root
- is not a checkbox, radio button, switch, text field or combobox
- does not have a name that suggests an action
- has a selector that matches only it

The name check always applies here, because nobody chose these controls. Menu buttons, such as `aria-haspopup="menu"`, are candidates: assistive technology treats them as disclosures.

Every control left alone is counted by reason in `skippedCounts`. The first 10 (`DISCOVERY_SKIP_LIMIT`) are listed in `skipped`, each with its `kind`.

| Reason | Meaning |
| --- | --- |
| `excluded` | It matches a selector in your `exclude` option |
| `risky-name` | Its name matches the risky-name pattern |
| `not-collapsed` | A disclosure that does not have `aria-expanded="false"` |
| `opens-dialog` | A disclosure that has `aria-haspopup="dialog"`, when `dialog` is not in `kinds` |
| `already-selected` | A tab that has `aria-selected="true"` |
| `no-tablist` | A tab with no ancestor whose `role` is `tablist` |
| `no-selected-tab` | A tab whose tablist has no one other usable selected tab, so it could not be put back |
| `tablist-cap` | A tab past the first `maxTabsPerTablist` candidates of its tablist |
| `already-open` | A dialog opener that has `aria-expanded="true"`, or whose dialog is rendered already |
| `in-shadow-root` | It is inside a shadow root |
| `no-unique-selector` | No selector matches only this element |
| `hidden`, `disabled`, `navigating-link`, `submits-form`, `checkable`, `text-entry`, `composite-item`, `state-on-container` | The same checks the disclosure audit uses |

`maxTabsPerTablist` must be a whole number of 1 or more, or `discoverControls` throws a `RangeError` before the page is read.

The default name pattern is English. To add a language, pass `riskyNamePattern`. It replaces the default, so include the default too:

```js
import { DEFAULT_RISKY_NAME_PATTERN } from "@a11y-pulse/browser-adaptor/dom";

await discoverControls(adaptor, {
  riskyNamePattern: `(?:${DEFAULT_RISKY_NAME_PATTERN})|\\b(radera|ta bort|logga ut)\\b`,
});
```

An empty pattern, `null`, or a pattern that does not compile throws a `RangeError` before the page is read.

#### Groups

Controls built the same way form one group. The rows of an FAQ are the usual example: twelve rows, one group. The explorer opens one member of each group, called its representative. This keeps the cost down, but a problem that is only in another member's panel is missed.

Two disclosures are in the same group when these match:

- the tag, the `role` and the `aria-haspopup` value
- the classes
- the parent's tag and classes
- the ids in `aria-controls`

Two tabs are in the same group when these match:

- the tag and the classes
- the parent's tag and classes
- the tablist's tag and classes
- the tab's position among its tablist's tabs

So each tab of a tablist is its own group, and every hidden panel can be explored. The same tablist repeated on three cards gives groups of 3. A tab's `aria-controls` is not used, because some libraries put it on the selected tab alone.

Two dialog openers are in the same group when they name the same IDs in `aria-controls` and `commandfor`, however each is built. So every opener of one dialog is one group, and the dialog is opened once. An opener that names no ID is grouped by the same structure as a disclosure.

Digits are ignored, so `faq-panel-3` and `faq-panel-12` match. Classes that look like build hashes, such as `css-1q2w3e`, are dropped, so a redeploy does not move a control to a new group. The control's name and text are never used. Controls of different kinds never share a group.

#### Representatives

The representative is the same control as last time while it's still in the group, otherwise the one whose name has the lowest hash.

To tell discovery which control that was, pass `previousRepresentatives`. It maps a group's signature, of any kind, to the name of the member that represented it last time. You get that name from the coverage record. Adding rows, reordering them or editing other rows then never changes the representative.

```js
await discoverControls(adaptor, {
  previousRepresentatives: { "dg1-0a3d70b7cc9b52": "Question 3" },
});
```

#### Labels

Each candidate has a `place`: the landmark it is in (such as `banner` or `main`) and the nearest heading before it. Use it with `name` and `groupSize` to label a group for people, as in "Menu (header)" or "FAQ (12 similar)". `place` is only a label. It never changes the group.

```ts
type ControlCandidate = {
  kind: "disclosure" | "tab" | "dialog";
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
  candidates: ControlCandidate[];
  /** Controls of the kinds asked for that were found, safe or not. */
  found: number;
  /** Safe controls, before grouping. */
  eligible: number;
  skippedCounts: Partial<Record<DiscoverySkipReason, number>>;
  /** The first `DISCOVERY_SKIP_LIMIT` controls left alone, with truncated html. */
  skipped: {
    kind: "disclosure" | "tab" | "dialog";
    selector: string;
    html: string;
    reason: DiscoverySkipReason;
  }[];
};
```

`DisclosureCandidate` is another name for `ControlCandidate`.

### Choosing controls

Each group has a signature, such as `dg1-0a3d70b7cc9b52`. It is built from the group's structure only, never from where the group sits on the page. The same component gives the same signature on every page of a site and on every run.

`selectControls(candidates, { max, skip, keep })` picks up to `max` groups of any kind:

1. It drops every group whose signature is in `skip`.
2. It always picks the groups whose signatures are in `keep`.
3. It fills the rest with the groups whose signatures have the lowest hash.

It returns the picked groups in hash order. `keep` may hold at most `max` signatures; more throws a `RangeError`. Signatures in `skip` or `keep` that are not on the page are ignored, so you can pass one list to every page of a site. `skip` wins over `keep`. `max: 0` returns nothing.

Why not just take the first 5 on the page? Because adding content above them would change which ones are checked, and findings would appear and disappear between runs. With the lowest hash:

- reordering the page, editing text, or adding rows to an existing group changes nothing
- removing a group that was not picked changes nothing
- adding a group changes the choice only if its hash is lower than a picked one, and then it replaces exactly one

You can also skip `selectControls` and apply your own budget. `exploreControls` takes any list.

The signature is its kind's prefix followed by `stableHash(groupKey)` as 14 hex digits. `GROUP_SIGNATURE_PREFIXES` maps each kind to its prefix: `"dg1-"` for a disclosure (also `GROUP_SIGNATURE_PREFIX`), `"tg1-"` for a tab and `"dlg1-"` for a dialog. `groupSignature(groupKey, kind)` builds one. `stableHash` is the 53-bit cyrb53 hash over UTF-16 code units, exported so other code can match it. Use these values to check a port:

| Input | `stableHash` |
| --- | --- |
| `""` | `3338908027751811` |
| `"a"` | `7929297801672961` |
| `"Fråga"` | `6053084108956115` |

If the grouping rule or the hash ever changes, the prefix changes too. Every group then gets a new signature, so old and new results are never mixed up.

### Many controls

`exploreControls(adaptor, { controls, scan, timeLimit })` explores a list of controls in the order given. Each control is a `selector` and, optionally, a `kind` and `expect`: the signature and name that selection saw. `controlFromCandidate` builds one from a candidate, kind included.

Before activating a control, the explorer checks that the element at the selector still has the expected signature and name. The signature is computed for the kind the control is explored as. If either differs, it leaves the element alone and stops that control with `target-changed`. This catches a selector that now finds another element, for example because an earlier panel added content. A control without `expect` is never `target-changed`.

Request blocking and the popup guard are installed once, before the first control, and removed once, after the last. They are not lifted between controls, so delayed work from one control cannot get out while the next one starts.

Each control has a window: from its activation until its restoration finishes, 100ms after it is put back (`QUIET_AFTER_CLOSE_MS`). A request blocked in that window belongs to that control. A request blocked outside every window, for example between two controls, goes in the result's own `blocked` list and belongs to no control. A blocked request never stops a control. Only a popup that escaped does.

Two things stop the loop:

- **A control was not put back.** Later findings could come from the leftover state, so each later control is `not-reached`, with reason `page-left-changed`, and is never found or activated.
- **A popup escaped.** A request may have been sent. The control is still closed again, and each later control is `not-reached`, with reason `after-popup-escaped`.

The whole loop has one time limit. By default it is 10 seconds per control, and at most 30 seconds (`defaultTimeLimit(count)`, `MAX_DEFAULT_TIME_LIMIT_MS`). Pass `timeLimit` to change it. A control that is due after the limit is not touched. A scan that has started is always allowed to finish.

The result is `{ controls, blocked }`. `controls` has one entry per control, in the order given: `{ control, result, coverage }`. `result` is the same `ExplorationResult` that `exploreControl` returns, except that its `blocked` holds only the requests and popups from that control's window. The result's own `blocked` lists those outside every window, in the same shape.

### Coverage

Every control you pass gets a coverage record, whatever happens to it:

| `outcome` | What it means for you |
| --- | --- |
| `explored` | It was opened, scanned and put back. Blocked requests are allowed. Its findings are complete |
| `not-opened` | It was not checked while open, for example because it did not open, was no longer on the page, or the scan failed. `stopped` says why |
| `not-restored` | It was opened and scanned, but the page did not go back exactly as it was. Its findings are kept, and later controls are `not-reached` |
| `popup-escaped` | Opening it opened a window that could not be stopped in time, so a request may have reached the server. It was closed again, and later controls are `not-reached` |
| `not-reached` | It was not touched, because the time limit ran out or an earlier control was `not-restored` or `popup-escaped`. `stopped.reason` says which |
| `target-changed` | The element at the selector was not the one selected. It was not activated |

```ts
type ControlCoverage = {
  selector: string;
  /** What selection saw, or for a control without `expect`, the element found, else null. */
  groupSignature: string | null;
  /** Pass this back as `previousRepresentatives` next time. */
  name: string | null;
  /**
   * The kind it was explored as, else the kind it was given, else null. From `exploreDisclosures`,
   * a control that gives no kind is a disclosure.
   */
  kind: "disclosure" | "tab" | "dialog" | null;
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
4. Click it. If `step.action` is `select`, press the left mouse button down on it and release it first.
5. Wait until it has `aria-expanded="true"`, or `aria-selected="true"` if `step.action` is `select`. If `step.panelId` is set, also wait until the element with that id is shown. If `step.kind` is `dialog`, only wait until a dialog is shown: the element with that id if `step.panelId` is set. Then wait one paint.
6. Look at the finding's target.

A control the time limit reached before it was found gets `time-limit`, with coverage `not-reached`.

## Limits

- A service worker can send its own requests during exploration, including background sync requests.
- The restoration checks cannot verify the application's in-memory state, or state the page stored, such as the selected tab saved in `localStorage`.
- A tab that pushed a history entry leaves it behind. Only the URL is put back.
- Tablists joined with `aria-owns` are not supported: a tab's tablist must be its ancestor.
- An opener with no hint in its markup is explored as a dialog only when you pass `kind: "dialog"`. `discoverControls` does not find it.
- Escape goes to whatever has focus. When a dialog does not take focus, that is whatever had focus before the click. A dialog that only listens for Escape on itself is then closed by a later step, or not at all, and Escape can reach something else, such as a search field that clears on Escape.
- The dismiss names are English only. A dismiss hook with a name in another language, such as "Schließen", is not clicked. A dialog that ignores Escape, is not a `<dialog>` and has no expanded trigger is only closed by a control named in English, such as "Close" or "Cancel", or by a dismiss hook with no name.
- A dialog the explorer cannot close costs a few seconds of the time limit, as it waits up to one second after Escape and after each step that did something. It also stops the loop, as any control that is not put back does. Put dialogs last in `exploreControls`.
- The `background` check only looks at the element children of `body`, and only at `inert`, `aria-hidden` and `data-aria-hidden`. A lock set deeper in the page, or in another way, is not seen.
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
