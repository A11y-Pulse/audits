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

The explorer calls your `scan` function once while the control is open and returns its value in `result.scan`. It passes `scan` what is open: `{ kind, selector, panelId, surfaceSelector }` (`OpenControl`). `panelId` is the step's `panelId`. `surfaceSelector` is a selector that matched only the panel or dialog just before the scan, or `null` when there is none or no such selector was found. Use it to narrow your scan to what the control reveals. A `scan` that takes no argument works as before.

`exploreDisclosure` takes the same options. It explores a control as a disclosure unless you pass `kind`, so it explores the same controls as before tabs and dialogs were added.

## Kinds of control

The explorer knows three kinds of control, listed in `CONTROL_KINDS`:

- `disclosure`: a control with `aria-expanded`, such as an accordion header or a menu button
- `tab`: an element whose `role` is `tab`
- `dialog`: a control that opens a dialog, such as a Help button

A dialog element is a `<dialog>`, or an element whose `role` is `dialog` or `alertdialog`. It is shown when it has a box, is not hidden with `visibility`, has an opacity above 0 counting its ancestors', and is not parked off the top or either side of the page. When it or an ancestor is `position: fixed`, its box must also overlap the viewport. So a drawer moved off the edge with a `transform`, or a dialog kept in the page at `opacity: 0`, is not shown. The viewport is the root element's client area, which leaves out the scrollbars, or `body`'s in quirks mode. A drawer parked just past the right edge sits where a scrollbar that takes space is, inside `innerWidth`, so it is not taken for one on show.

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
- not be behind a modal dialog. While a modal dialog is shown, the control must be inside it, or it is `behind-modal`. This keeps the explorer from clicking past a cookie consent dialog shown at load, and from closing it with Escape. Modal dialogs are looked for in the main document and in open shadow roots, where consent tools often render, and a control slotted into a dialog in a shadow root is inside it. A modal dialog is:
  - an element that matches `:modal`, such as a `<dialog>` opened with `showModal()`
  - a shown dialog element with `aria-modal="true"` that blocks the page. It does when the control is `inert` or inside an element with `aria-hidden="true"`, when `html` or `body` has `pointer-events: none`, or when the element at the centre of the viewport is inside the same child of `body` as the dialog, so the dialog or its backdrop covers the middle of the page. A chat box in a corner marked `aria-modal="true"` blocks nothing, and the controls beside it are explored

A disclosure must have `aria-expanded="false"`.

A tab must not have `aria-selected="true"`, and the explorer must be able to put it back. Its tablist is its nearest ancestor whose `role` is `tablist`. Exactly one other tab of that tablist must have `aria-selected="true"`, and that tab must meet the conditions above. The explorer selects it again afterwards. A tab that is also a checkbox, radio button, switch, text field or combobox, or that has `data-disabled` with any value but `"false"`, counts as `disabled`, and so does such a tab selected before.

A dialog opener must not have `aria-expanded="true"`, and the element it names must not be shown. Otherwise its dialog is `already-open`. The element an opener names is the first dialog element its `aria-controls` names, else the element its `commandfor` names, else the first element its `aria-controls` names. So with `aria-controls="toolbar help"`, where `help` is a dialog, the opener names `help`, and a toolbar on show does not make it `already-open`.

The disclosure audit uses the same link and form checks. By default the explorer skips the audit's risky-name check because you select the control explicitly. It applies it to another control that it expands again once yours is put back, as nobody chose that one. [Keyboard checks](#checking-modal-focus) apply additional safety checks to dialog openers.

By default the explorer opens a disclosure or a dialog, and closes a disclosure, with `element.click()`. To select a tab, it sends `pointerdown`, `mousedown`, `pointerup` and `mouseup` for the left button at the tab's centre, then calls `element.click()`. Some libraries select a tab on `mousedown` and have no click handler, such as Radix. The default path presses only Escape to close a dialog and leaves the trigger unfocused. Use the disclosure audit to check keyboard operation of disclosures.

The explorer considers a disclosure open when `aria-expanded` is `"true"` and its panel, if present, is rendered. It considers a tab open when `aria-selected` is `"true"` and its panel, if present, is rendered. On each check it uses the first ID in `aria-controls` that resolves in the live document. This also finds a replacement panel with the same ID. For a tab with no such ID, it uses the element whose `role` is `tabpanel` and whose `aria-labelledby` names the tab.

It considers a dialog open when the dialog is shown, whatever the trigger's `aria-expanded` says. On each check, the dialog is the element the opener names, if that is shown. Otherwise it is the last dialog element shown that was not shown just before the click. A dialog that was already shown, such as a chat widget, is never taken for it.

Once a control is open, the explorer waits up to 500ms (`SETTLE_SURFACE_MS`) for its panel or dialog to settle before the scan. A settled panel or dialog has no finite animation or transition running on it or inside it. Nor has the trigger, or for a tab any tab of its tablist, as Bootstrap's tab buttons change colour over 150ms and would read as failing contrast mid-change. The panel's or dialog's opacity, counting its ancestors', must also be above 0 and the same on two frames running. This catches a fade that no animation reports, such as a Bootstrap tab pane, which is displayed at opacity 0 for 155ms before it fades in, or a fade run by script. A tab's panel or a dialog must also have content and not have `aria-busy="true"`. When a tab's `aria-controls` names a panel that is not in the document yet, and no tab panel names the tab, the explorer waits for that panel too. A panel scanned before its content mounts gives no findings, a dialog scanned mid-fade gives false ones, and a disclosure's panel scanned while it grows open, as Bootstrap's collapse does over 350ms, is clipped. A disclosure is waited for on movement and opacity only: one with no panel, or whose panel neither moves nor fades, is scanned a frame after it opens.

## Checking modal focus

Pass `dialogFocus: true` to `exploreControl` or `exploreControls` to operate the selected dialog openers by keyboard. Use this only on pages you have permission to interact with. Disclosures and tabs keep their usual behaviour.

```js
const result = await exploreControl(adaptor, {
  selector: "#preferences",
  dialogFocus: true,
  scan: async (open) => open.surfaceSelector,
});

console.log(result.dialogFocus?.returnedTo);
console.log(result.restoration);
```

The explorer focuses the opener, checks that it still matches the selection and presses Enter. It refuses text fields, checkable controls, form submitters, nested modal openers and names that suggest a consequential action, including Save and Delete. When it cannot safely press Enter, the result is `not-eligible` with detail `unsafe-keyboard-activation`. An eligible control that receives Enter but stays closed returns `did-not-open`. The explorer never retries with a click. While Enter is in flight, the guard blocks clicks on other elements, including scripted clicks delegated to a second button. Your read-only `scan` runs once with the dialog open. Keep focus and the page state intact during that callback.

The optional `dialogFocus` observation on each result describes the keyboard path before [restoration](#restoration).

| Field | What to look for |
| --- | --- |
| `modality` | `native` for a browser modal or `aria` for a dialog marked `aria-modal="true"`. A non-modal native dialog or an explicitly non-modal surface is `non-modal`. A custom dialog with no modal declaration is `ambiguous`. Only confirmed modals get a keyboard walk. |
| `initial`, `afterTab`, `entry` | The explorer allows time for deferred focus. Entry can be immediate or on the next Tab. A miss means both destinations were outside the modal. |
| `forward`, `backward` | Tab and Shift+Tab each stop on a repeated element, a move into the background, a safety boundary or 32 key presses. The browser itself can take a stop between the last and first elements of a native modal. |
| `dismissedBy` | `escape`, `control` for a keyboard-reached Close, Cancel or Dismiss button, or `null` if no keyboard exit was observed. An unverified exit needs manual checking. |
| `returnedTo`, `triggerPresent` | Where the site left focus after keyboard dismissal and whether the original opener still existed. A move to a different control can make sense when the opener disappeared. |
| `keys` | Each key and the focused target. Targets identify elements by kind and selector without recording their field values. |
| `interrupted` | The reason a check was cut short. A time or step limit, changed surface, unexpected focus, navigation, escaped popup or error leaves the observation incomplete. |

The checks share the exploration time limit. If traversal reaches the step limit, the explorer still tries to dismiss the dialog when there is time. The explorer accepts a same-document URL set on opening and a return to the original URL. A different dialog appearing, a change of modality or a change of page stops the keyboard walk. Nested surfaces, frames and focus inside a shadow root can prevent a complete observation.

The explorer can still use a native close or a safe named button for cleanup. It never clicks an expanded opener in this mode. Successful restoration only means the page was put back. For example, a modal that returns focus to the document can have `returnedTo.kind === "document"` and `restoration.restored === true`.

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
- whether the panel is rendered, or the dialog shown
- for a tab, whether the panel of the tab selected before is rendered
- for a dialog, which dialog elements are shown already, and which elements match `:popover-open`
- for a dialog, whether its opener sits in a modal dialog
- for a dialog, what it could lock behind it: the `inert`, `aria-hidden` and `data-aria-hidden` of each element child of `body`, and the computed `overflow-x`, `overflow-y` and `pointer-events` of `html` and `body`
- for every kind, each other element in the main document that has `aria-expanded="true"` and is rendered, held by reference
- the focused element
- the window's scroll position
- the URL

Before it puts a control back, the explorer waits up to 500ms (`SETTLE_SURFACE_MS`) while a finite animation or transition runs on its panel or dialog or on its trigger. A library can ignore a click made mid-transition: Bootstrap's collapse does, so a panel closed while it was still growing open would be left open. A panel that takes longer than that to grow open is scanned before it has finished, then waited for again here.

If the trigger or panel state changed, the explorer puts the control back and waits up to one second for both values to match. It clicks a disclosure again, and a disclosure's values must match exactly. For a tab, it selects the tab that was selected before, the same way it selected the tab. A tab with no `aria-selected` counts as `"false"`, and a panel that is not in the document counts as hidden, so a page that writes `aria-selected="false"` on a tab once another is selected, or makes a panel on first selection and keeps it hidden, is put back. Once the tab is put back, the explorer waits up to one second more for the panel of the tab selected before to be rendered again, as a page that fetches it afresh can be slow to. Then it waits up to 500ms more for that panel to settle, on its movement and opacity, and for the tablist to stop moving. Bootstrap fades the first tab's pane back in over 305ms, and the next control's scan would otherwise see it half faded.

If a tab, or the tab selected before, has left the document because the page rendered its tabs afresh, the explorer uses the tab now at the same position among its tablist's tabs. It only does so while the tablist is still in the document and has as many tabs as before.

A dialog is closed once no dialog is shown that was not shown before activation, no popover is open that was not open before, and its trigger has no `aria-expanded="true"` it did not have before. The default click path tries the following steps in order, waiting up to one second after each action. [Keyboard checks](#checking-modal-focus) use stricter cleanup rules.

1. If a dialog is shown, it presses Escape. This is the only key the explorer sends, and it goes to whatever has focus. It is not pressed when the opener sat in a modal dialog before the click, such as a preferences button in a consent dialog, as the browser gives Escape to the topmost `<dialog>` shown modally, and a page's own Escape handler can close its modal too. The exception is a dialog that is itself a `<dialog>` shown modally, which is then the topmost one and takes the Escape. So a dialog that only Escape closes, opened from inside a consent dialog, is left open and reported as `dialog`, rather than closed along with the consent dialog.
2. If the dialog is a shown, open `<dialog>`, it calls the dialog's `close()`. And for each element that matches `:popover-open` and did not before the click, it calls `hidePopover()`. The explorer does not explore popovers, but a control explored as a dialog that opened one does not leave it open.
3. If the trigger is still on the page with `aria-expanded="true"`, it clicks the trigger, as long as a dialog is shown or none has been seen since the click. So a trigger that says it is expanded though its dialog never appeared is clicked again. A trigger left with `aria-expanded="true"` once its dialog has closed is not clicked, as the click could open the dialog again. It is reported as `expanded`.
4. If the dialog is shown, it clicks the first rendered, enabled control inside the dialog that dismisses it. That is a button or a dismiss hook whose name matches `DEFAULT_DISMISS_NAME_PATTERN`, anywhere in the dialog, or else a dismiss hook with no name, such as an icon-only close button. The pattern takes a name that is only Close, Dismiss or Cancel, optionally followed by dialog, modal, window or popup, as in "Close this dialog", or a lone ×, ✕ or ✖. It does not take "Close account". A dismiss hook is an element with `data-bs-dismiss="modal"`, `data-dismiss="modal"`, `data-a11y-dialog-hide` or `data-micromodal-close`, or a `<button>` with `command="close"` or `command="request-close"`. A hook with any other name, such as a "Delete" button with `data-bs-dismiss="modal"` in a confirmation dialog, is never clicked. A dismiss hook with no name is only clicked when no control in the dialog has a dismiss name, when it is the only dismiss hook rendered in the dialog, named or not, and when the dialog's `role` is not `alertdialog`. An icon-only hook beside another, such as a Cancel or Save hook, may be the confirm button, and the one button of an alert dialog usually confirms. So of an icon-only hook and a hook named Cancel, Cancel is clicked whichever comes first, and of an icon-only hook and a hook named Save, neither. The explorer never clicks a link that leaves the page here, or a button that submits a form whose method is not `dialog`.

Once a dialog is closed, the explorer waits up to one second more for the page behind it to be unlocked: for what the `background` check looks at to be as it was before the click. A library can unlock the page, and move focus, a while after the dialog has gone. Bootstrap 5.3's modal, for one, hides itself about 155ms after Escape, and only unlocks `body` and focuses its opener about 155ms after that, once its backdrop has faded. Focus, scroll and the URL are put back after this wait, so the library's late focus does not undo them. A page that never unlocks is still reported as `background`.

Opening a control can collapse another. An accordion that keeps one item open, such as Bootstrap's, closes the open item, and a menu can close on a click anywhere outside it, such as the click that selects a tab or opens a dialog. So once the control is put back, and before focus is, the explorer looks at each element it recorded with `aria-expanded="true"`. One that is still in the document and rendered but no longer has `aria-expanded="true"` was collapsed. The explorer clicks it once, with `element.click()`, to expand it again. It only does so when the element meets the conditions every kind must meet in [Which controls it opens](#which-controls-it-opens), and when its name does not match `DEFAULT_RISKY_NAME_PATTERN`, as nobody chose it. Before clicking, it waits up to 500ms (`SETTLE_SURFACE_MS`) while a finite animation or transition runs on the control's panel or dialog, which can read as closed while it still moves, or on what the collapsed element's `aria-controls` names. Then it waits one frame more, as a page can learn that a transition ended a frame after it stopped. Bootstrap's collapse ignores a click while its panel moves, and an accordion can ignore one while another of its items moves. Then it waits up to one second for each element it clicked to have `aria-expanded="true"`, and up to 500ms more while that element or what it controls is moving, so the next control's click and scan do not meet a panel still growing. A request one of these clicks sends belongs to the control's window. Nothing here is done for a control left open, and a control that collapsed nothing costs no wait.

A library can move focus later still. Radix's dialog unlocks the page as it closes and focuses its trigger from a `setTimeout(0)` afterwards, and Bootstrap's offcanvas that locks nothing focuses its opener once it has slid out. So after a tab or a dialog, once the quiet period below has passed, the explorer looks at focus again. If it is not where it was put back, the explorer puts focus and scroll back once more, the scroll as a late `focus()` can move it, and waits the quiet period again. It does this once: a page that moves focus again within that time is reported as `focus`. After a disclosure, focus is put back once, as before.

If the page changed the URL without leaving the document, such as a tab that writes `#specs` or `?tab=specs` with `history`, the explorer puts the URL back with `history.replaceState`. It restores focus with `preventScroll`, or blurs the active element if nothing had focus. After a dialog, focus goes back to where it was before the click, which is usually `body`, not to the trigger. After a tab or a dialog, if the element that had focus has left the document, such as a field in a tab panel that unmounted, the explorer blurs the active element and expects focus on `body`. It restores the scroll position even on pages that use smooth scrolling.

After the next paint, the explorer keeps blocking requests for another 100ms to catch delayed work such as a form submission. It then puts the URL back once more, because a page can write it in that time, and checks the recorded values. If any differ, it lists them in `restoration.mismatches` and sets `restoration.restored` to `false`. Treat the findings as partial.

| Mismatch | Kind | What still differs |
| --- | --- | --- |
| `expanded` | disclosure, dialog | The trigger's `aria-expanded`. For a dialog, a missing value counts as `"false"` |
| `selected` | tab | The tab's `aria-selected`, a missing value counting as `"false"`, or the tab selected before is no longer selected, or either has left the document |
| `panel` | disclosure, tab | Whether the panel is rendered. For a tab, a panel that is not in the document counts as hidden, and the panel of the tab selected before must be rendered again if it was |
| `dialog` | dialog | A dialog is still shown: the dialog itself, or any dialog element that was not shown before the click. Or a popover opened since the click is still open. Or a dialog element that was shown before the click, and still just before the first close step, is not shown now, such as a chat widget that the Escape closed too. One that hid by itself before then, such as a greeting on a timer, is not reported |
| `background` | dialog | Something the dialog locked is still locked. An element child of `body` from before the click has another `inert`, `aria-hidden` or `data-aria-hidden`, or `html` or `body` has another computed `overflow-x`, `overflow-y` or `pointer-events`. Elements added since, such as an empty portal root left behind, are not checked. Nor is the child of `body` that holds the dialog, which a library can hide with `aria-hidden` as it closes the dialog |
| `others` | all | An element other than the trigger that had `aria-expanded="true"` and was rendered before the click is in the document and rendered without `aria-expanded="true"`, such as an accordion item the control closed that the explorer could not, or may not, expand again. One that has left the document or is no longer rendered is not reported |
| `focus` | all | The focused element |
| `scroll` | all | The scroll position, by more than 1 pixel |
| `url` | all | The URL |

Mismatches are listed in this order. If the check throws, every check of the control's kind appears as a mismatch. The explorer then releases request blocking and removes the popup guard even if release fails.

If exploration stops before touching the control, the explorer skips restoration and returns `restoration.restored: true`. Moving focus to a dialog opener counts as touching it.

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
  dialogFocus?: DialogFocusResult;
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
      | "others"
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
  /** Focus the opener and press this key when present. */
  key?: "Enter";
  kind: "disclosure" | "tab" | "dialog";
  selector: string;
  name: string;
  /**
   * `Open <name>.`, or `Open <selector>.` when the trigger has no accessible name. For a tab,
   * `Select the <name> tab.`, or `Select <selector>.`. A dialog opened by keyboard has
   * `Focus <name> and press Enter.`.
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
| `not-eligible` | `detail` | The trigger is `not-collapsed`, `hidden`, `disabled`, `submits-form`, a `navigating-link`, or `behind-modal`. A tab can also be `already-selected`, or `no-selected-tab` when its tablist has no one other usable selected tab to put it back with. A dialog opener can also be `already-open` or, for a guarded Enter, `unsafe-keyboard-activation` |
| `requests-unblockable` | | The adaptor has no `blockRequests`, or declined to block |
| `did-not-open` | | The trigger and panel, or the dialog, did not reach the open state within one second, or closed by the next paint or while settling. Check `blocked` for a request the panel needs. In keyboard mode this can also mean the explorer could not safely press Enter on the opener |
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
  dialogsLast,
  discoverControls,
  exploreControls,
  selectControls,
} from "@a11y-pulse/state-explorer";

const discovery = await discoverControls(adaptor);
const selected = selectControls(discovery.candidates, { max: 5 });
const { controls } = await exploreControls(adaptor, {
  controls: dialogsLast(selected).map(controlFromCandidate),
  scan: () => adaptor.evaluate(() => document.querySelectorAll("input:not([aria-label])").length),
});

for (const { coverage } of controls) {
  console.log(coverage.name, coverage.outcome);
}
// Shipping explored
// Specs explored
// Question 3 explored
```

`dialogsLast` moves the dialogs to the end and keeps each kind in the order given. A dialog the explorer cannot close stops every control after it, so explore dialogs last. It takes candidates or controls.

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
- is not a checkbox, radio button, switch, text field or combobox, which are skipped as `checkable` or `text-entry`
- does not have `data-disabled` with any value but `"false"`
- has a selector that matches only it
- does not have a name that suggests an action
- is one of the first 8 candidates of its tablist, in page order (`maxTabsPerTablist`, `DEFAULT_MAX_TABS_PER_TABLIST`)

The tab selected before must be rendered and not disabled, not a checkbox, radio button, switch, text field or combobox, not a link that leaves the page or a submit button, and not behind a modal dialog, or the tab is skipped as `no-selected-tab`.

A dialog opener is a candidate when it passes the checks in [Which controls it opens](#which-controls-it-opens) and also:

- is in the main document, not in a shadow root
- is not a checkbox, radio button, switch, text field or combobox
- does not have a name that suggests an action, including adding to a cart
- is not a wrapper around the control: an element that cannot take focus itself and holds one that can is skipped as `state-on-container`, as with disclosures
- has a selector that matches only it
- is one of the first 3 candidates among the children of its parent that are built the same way, in page order (`maxOpenersPerContainer`, `DEFAULT_MAX_OPENERS_PER_CONTAINER`). A strip of ten thumbnails that all open one lightbox would otherwise be ten groups and crowd out every other control, as discovery cannot tell that they open one dialog. Each opener after those is skipped as `opener-cap`. The openers kept keep their groups and signatures

The name check always applies here, because nobody chose these controls. Dialog openers are checked against `DEFAULT_RISKY_DIALOG_NAME_PATTERN`: the default names, and names for adding to a cart or a list, saving for later, booking or reserving, as such an opener does that before it shows its drawer. It takes "Add to cart", "Add 2 items to your shopping bag", "Quick-add", "Add to registry", "Add to my list", "Save for later", "Book now" and "Reserve", with up to three words between "add" and "to" and between "to" and the cart. It leaves "Add", "Add item", "Add to calendar", "Add a comment", "Save", "Booking details" and "Reserved seating policy" alone. Menu buttons, such as `aria-haspopup="menu"`, are candidates: assistive technology treats them as disclosures.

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
| `opener-cap` | A dialog opener past the first `maxOpenersPerContainer` candidates among the look-alike children of its parent |
| `already-open` | A dialog opener that has `aria-expanded="true"`, or whose dialog is shown already |
| `behind-modal` | A modal dialog is shown, such as a cookie consent dialog, and the control is not inside it. It is checked after the checks on the control itself, so a control that is also hidden, disabled, risky or already open is reported as that. It is checked before `no-selected-tab`, `no-unique-selector`, `tablist-cap` and `opener-cap`, so a control behind a modal dialog is reported as `behind-modal` whatever those would say |
| `in-shadow-root` | It is inside a shadow root |
| `no-unique-selector` | No selector matches only this element |
| `hidden`, `disabled`, `navigating-link`, `submits-form`, `checkable`, `text-entry`, `composite-item`, `state-on-container` | The same checks the disclosure audit uses |

`maxTabsPerTablist` and `maxOpenersPerContainer` must each be a whole number of 1 or more, or `discoverControls` throws a `RangeError` before the page is read.

The default name pattern is English. To add a language, pass `riskyNamePattern`. It replaces the default, so include the default too:

```js
import { DEFAULT_RISKY_NAME_PATTERN } from "@a11y-pulse/browser-adaptor/dom";

await discoverControls(adaptor, {
  riskyNamePattern: `(?:${DEFAULT_RISKY_NAME_PATTERN})|\\b(radera|ta bort|logga ut)\\b`,
});
```

Your pattern replaces `DEFAULT_RISKY_DIALOG_NAME_PATTERN` for dialog openers too. To keep the names for adding to a cart, build yours from `DEFAULT_RISKY_DIALOG_NAME_PATTERN`, exported by this package. They then apply to disclosures and tabs as well.

An empty pattern, `null`, or a pattern that does not compile throws a `RangeError` before the page is read.

`dialogOpeners(adaptor)` gives a unique selector for every element in the main document that `exploreControls` would explore as a dialog when given no kind, safe or not, in page order. An element with no unique selector is left out. It only reads the page. Pass the list as another tool's `exclude`, such as the disclosure audit's, to keep that tool away from the dialogs you explore.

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

So each tab of a tablist is its own group, and each hidden panel of a tablist can be explored. Tablists built from the same component share their groups, though: the same tablist repeated on three cards gives groups of 3, and only one panel of each group is opened. A tab's `aria-controls` is not used, because some libraries put it on the selected tab alone.

Which dialog an opener opens cannot be known without opening it. A Radix dialog trigger, for one, names its dialog only while the dialog is open. So dialog openers are grouped by structure and place. Two are in the same group when these match:

- everything that puts two disclosures in one group
- the ids in `commandfor`
- the opener's position among the children of its parent that match it in all of the above

So look-alike openers side by side in one toolbar are separate groups, and the same opener repeated on several cards, each in a container of its own, is one group. Two openers of one dialog that are built differently, such as a button in the header and a link in the footer, are two groups, and the dialog is opened twice.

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

Each group has a signature, such as `dg1-0a3d70b7cc9b52`. It is built from the group's structure. For a tab it also holds the tab's position among its tablist's tabs, and for a dialog opener its position among the look-alike openers in its container. Nothing else about where a group sits on the page goes into it. The same component gives the same signature on every page of a site and on every run.

`selectControls(candidates, { max, skip, keep })` picks up to `max` groups of any kind:

1. It drops every group whose signature is in `skip`.
2. It always picks the groups whose signatures are in `keep`.
3. It fills the rest with the groups whose signatures have the lowest hash.

It returns the picked groups in hash order. `keep` may hold at most `max` signatures; more throws a `RangeError`. Signatures in `skip` or `keep` that are not on the page are ignored, so you can pass one list to every page of a site. `skip` wins over `keep`. `max: 0` returns nothing.

Why not just take the first 5 on the page? Because adding content above them would change which ones are checked, and findings would appear and disappear between runs. With the lowest hash:

- reordering the page, editing text, or adding rows to an existing group changes nothing
- removing a group that was not picked changes nothing
- adding a group changes the choice only if its hash is lower than a picked one, and then it replaces exactly one

Tabs and dialog openers are the exception. Adding, removing or reordering tabs moves the signatures of the tabs after the change in their tablist, and adding or removing a look-alike dialog opener moves the signatures of the ones after it in the same container. A signature can then pass to another tab or opener. A finding stored under the old signature can then look fixed: the group is `explored`, but the panel or dialog checked under that signature is another one.

You can also skip `selectControls` and apply your own budget. `exploreControls` takes any list.

The signature is its kind's prefix followed by `stableHash(groupKey)` as 14 hex digits. `GROUP_SIGNATURE_PREFIXES` maps each kind to its prefix: `"dg1-"` for a disclosure (also `GROUP_SIGNATURE_PREFIX`), `"tg1-"` for a tab and `"dlg1-"` for a dialog. `groupSignature(groupKey, kind)` builds one. `stableHash` is the 53-bit cyrb53 hash over UTF-16 code units, exported so other code can match it. Use these values to check a port:

| Input | `stableHash` |
| --- | --- |
| `""` | `3338908027751811` |
| `"a"` | `7929297801672961` |
| `"Fråga"` | `6053084108956115` |

If the grouping rule or the hash ever changes, the prefix changes too. Every group then gets a new signature, so old and new results are never mixed up.

### Many controls

`exploreControls(adaptor, { controls, scan, timeLimit, dialogFocus })` explores a list of controls in the order given. `scan` is passed what is open each time, as for `exploreControl`. Each control is a `selector` and, optionally, a `kind` and `expect`. The latter holds the signature and name that selection saw. `controlFromCandidate` builds one from a candidate, kind included.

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
4. If `step.key` is `Enter`, focus the opener and press Enter once. Otherwise click it. If `step.action` is `select`, press the left mouse button down on it and release it before the click.
5. Wait until it has `aria-expanded="true"`, or `aria-selected="true"` if `step.action` is `select`. If `step.panelId` is set, also wait until the element with that id is shown. If `step.kind` is `dialog`, only wait until a dialog is shown: the element with that id if `step.panelId` is set. Then wait one paint.
6. Wait up to 500ms more for the panel or dialog to settle, as the explorer does: until no animation or transition is running on it, on the trigger or, for a tab, on its tablist, and its opacity, counting its ancestors', has held above 0 for two frames. If `step.kind` is `tab` or `dialog`, also wait until it has content and does not have `aria-busy="true"`.
7. Look at the finding's target.

A control the time limit reached before it was found gets `time-limit`, with coverage `not-reached`.

## Limits

- A service worker can send its own requests during exploration, including background sync requests.
- The restoration checks cannot verify the application's in-memory state, or state the page stored, such as the selected tab saved in `localStorage`.
- A tab that pushed a history entry leaves it behind. Only the URL is put back.
- Tablists joined with `aria-owns` are not supported: a tab's tablist must be its ancestor.
- An opener with no hint in its markup is explored as a dialog only when you pass `kind: "dialog"`. `discoverControls` does not find it.
- `discoverControls` does not check a disclosure for a `click` method, as before tabs and dialogs were added. An SVG element with `aria-expanded="false"` is a candidate, and exploring it stops with `disabled`. Tabs and dialog openers without one are skipped as `disabled`.
- Escape goes to whatever has focus. When a dialog does not take focus, that is whatever had focus before the click. A dialog that only listens for Escape on itself is then closed by a later step, or not at all, and Escape can reach something else, such as a search field that clears on Escape.
- The dismiss names are English only. A dismiss hook with a name in another language, such as "Schließen", is not clicked. A dialog that ignores Escape, is not a `<dialog>` and has no expanded trigger is only closed by a control named in English, such as "Close" or "Cancel", or by a dismiss hook with no name.
- A dialog the explorer cannot close costs a few seconds of the time limit, as it waits up to one second after Escape and after each step that did something. A dialog it closes but whose page stays locked costs one second more. Either stops the loop, as any control that is not put back does. Put dialogs last in `exploreControls`, with `dialogsLast`.
- A dialog that ignores Escape and whose only way out is one of two icon-only buttons, an icon-only button beside a dismiss hook with another name, or the one icon-only button of an alert dialog, is not closed.
- A dialog opened from inside a modal dialog that was already shown, such as a preferences dialog inside a consent dialog, is not sent Escape unless it is itself a `<dialog>` shown modally. One that only Escape closes is left open and reported as `dialog`, which stops the loop.
- Whether a dialog marked `aria-modal="true"` blocks the page is judged from `inert`, `aria-hidden`, `pointer-events` and what is at the centre of the viewport. A modal that blocks the page in another way, such as a full-screen backdrop in a child of `body` of its own while the dialog sits elsewhere, can have the controls behind it explored. A widget marked modal by mistake that covers the centre of the page makes every control outside it `behind-modal`.
- Modal dialogs in closed shadow roots are not seen.
- A popover with a dialog role can be checked as a dialog. A plain popover opened by a selected dialog trigger stops with `did-not-open`. Cleanup closes it with `hidePopover()`. One that will not close is reported as `dialog`.
- Only the first 3 look-alike dialog openers among the children of one parent are candidates. When each opens a dialog of its own, the dialogs of the rest are not opened.
- A page that moves focus again after the explorer has put it back a second time, within the quiet period, is reported as `focus`. One that moves it later than that is not seen.
- A tab that left the document is found again only by its position, so a page that renders its tabs afresh in another order can have the explorer check the wrong tab.
- The `background` check only looks at the `inert`, `aria-hidden` and `data-aria-hidden` of the element children of `body`, and the computed `overflow-x`, `overflow-y` and `pointer-events` of `html` and `body`. A lock set deeper in the page, or in another way, is not seen.
- The scan covers the whole page. A carousel or late-loading widget can produce findings while the panel is open.
- The explorer leaves nested disclosures alone.
- An element the page has rendered afresh since the snapshot, as an accordion that redraws its items does, has left the document and is not followed. If its replacement is collapsed, that is not reported. Nor is a control in a shadow root that the exploration collapsed, as only the main document is recorded.
- A control the exploration collapsed that the explorer may not click, such as a link that leaves the page, a submit button, a disabled control or one named for an action, is left collapsed and reported as `others`, which stops the loop.
- The name check on a control the exploration collapsed uses the default English pattern, `DEFAULT_RISKY_NAME_PATTERN`. A `riskyNamePattern` passed to `discoverControls` does not apply to it.
- A control nested in a panel that the exploration collapsed is not clicked. If it is collapsed once that panel is open again, it is reported as `others`.
- The explorer cannot tell a control the exploration collapsed from one the page collapsed by itself in that time, such as an accordion that moves on by a timer. It expands that one again too, or reports it as `others`.
- A second exploration on the same adaptor or page throws before clicking.
- Only one member of each group is opened. A problem that is only in another member's panel is missed.
- A tab's signature holds its position in its tablist. Adding, removing or reordering tabs moves the signatures of the tabs after the change, and a signature can pass to another tab. A finding stored under the old signature can then look fixed.
- A dialog opener's signature holds its position among the look-alike openers in its container. Adding or removing a same-looking opener before it in the same container shifts the signatures of the ones after it, and a signature can pass to an opener of another dialog. A finding stored under the old signature can then look fixed.
- Look-alike dialog openers in containers of their own, such as a Details button on each product card, are one group even when each opens a dialog of its own: only one of those dialogs is opened. Two openers of one dialog that are built differently are two groups, and the dialog is opened twice.
- The representative changes when it is removed or renamed. Without `previousRepresentatives`, it also changes when a member whose name hashes lower is added.
- The build-hash rule can miss a hash with no digits, such as `sc-bdVaJa`, which gives the group a new signature on each deploy. It can also drop a hand-written class such as `primary2x`.
- The page's own background requests during a control's window are attributed to that control.
- Work a page starts more than 100ms after the last control closes can still send requests.
- Something a panel loaded and left in the page carries over into the next control's scan.

## License

[MIT](./LICENSE.md)
