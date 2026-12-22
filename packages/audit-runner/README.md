# @a11y-pulse/audit-runner

[![npm version](https://img.shields.io/npm/v/@a11y-pulse/audit-runner)](https://www.npmjs.com/package/@a11y-pulse/audit-runner)
[![CI](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml/badge.svg)](https://github.com/A11y-Pulse/audits/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE.md)

A simple command line interface that runs axe-core and all A11y Pulse audits against a single page. Results are reported in the axe-core format.

This package also exists as a reference for your own audit pipeline. If you would like to explore the code, a good starting point is [`src/run-audits.ts`](./src/run-audits.ts).

## Install

```bash
npm install @a11y-pulse/audit-runner
```

By default this package runs audits using Puppeteer. If you would like to use Playwright, you will need to install it with `npm install playwright-core && npx playwright-core install`.

## CLI

```bash
npx @a11y-pulse/audit-runner https://who.likesdogs.nz/
```

Launches headless Chromium at a 1280x800 viewport, loads the URL, runs every audit, and writes the combined axe-core report to stdout as JSON. Pipe it wherever you like:

```bash
npx @a11y-pulse/audit-runner https://who.likesdogs.nz/ | jq '.violations[].id'
```

For a readable summary of the failed audits and the ones that need review, use `--format simple`:

```bash
npx @a11y-pulse/audit-runner https://who.likesdogs.nz/ --format simple
```

Each failed audit is listed with its impact, a description, a link to more help, and up to five failing elements: selector, HTML, and the first line of why it failed. Below them, under "needs review", come the `incomplete` results, with up to three elements each. These are findings a person has to judge (a keyboard trap and an unusual focus order are only ever reported this way), audits that could not reach a conclusion, and audits that could not run, so a page that was not fully checked never reads as a clean one. Colours are used when stdout is a terminal.

Write either format to a file with `--output`. Missing parent directories are created:

```bash
npx @a11y-pulse/audit-runner https://who.likesdogs.nz/ --output reports/likesdogs.json
```

While it runs, a spinner on stderr shows the current step (loading the page, waiting for network idle, running axe-core, and so on). The spinner only appears when stderr is a terminal, so CI logs and redirected output stay clean.

`--engine playwright` drives the page with Playwright rather than Puppeteer, and `--browser` then picks the engine to launch:

```bash
npx @a11y-pulse/audit-runner https://who.likesdogs.nz/ --engine playwright --browser webkit
```

| Option | Values | Default |
| --- | --- | --- |
| `-o`, `--output` | A file path | stdout |
| `--format` | `json`, `simple` | `json` |
| `--engine` | `puppeteer`, `playwright` | `puppeteer` |
| `--browser` | `chromium`, `firefox`, `webkit` | `chromium` |
| `--timeout` | Milliseconds to wait for the page to load | `30000` |
| `--max-duration` | Milliseconds the audits may take in total, `0` for no limit | `600000` |
| `--ignore-http-errors` | Audit the page even when it responds with an HTTP error or is not HTML | off |
| `--skip` | Comma-separated ids of audits to leave out. May be given more than once | none |
| `--explore` | A selector for the one control to open and check: a collapsed disclosure, a tab or a dialog opener. See [Exploring a control](#exploring-a-control) | none |
| `--explore-kind` | `disclosure`, `tab` or `dialog`: what to explore the `--explore` control as, whatever its markup says | from its markup |
| `--explore-auto` | How many groups of controls to find, open and check, `1` or more. See [Exploring controls automatically](#exploring-controls-automatically) | none |
| `--explore-kinds` | Comma-separated kinds of control for `--explore-auto` to find: `disclosure`, `tab`, `dialog` | `disclosure` |
| `--explore-dialog-focus` | Open selected dialogs with Enter and [check keyboard focus](#checking-modal-focus) | off |
| `--list-audits` | Print the id of every audit and exit | |

`--browser` requires `--engine playwright`. Firefox and WebKit tab in their own order and apply their own `:focus-visible` heuristics, so results will not match Chromium's element for element.

### Skipping audits

State exploration and modal focus checks are opt-in. The other audits run by default. `--skip` leaves out the ones you name, by the ids in the [results table](#results) (`--list-audits` prints them, and `axe-core` stands for all of axe-core's rules). A skipped audit does no work and is absent from the report. An id that is not an audit is an error, so a typo never silently runs everything.

```bash
npx @a11y-pulse/audit-runner https://who.likesdogs.nz/ --skip moving-content,disclosure-operability
```

Two audits are the usual candidates. `moving-content` watches the page for five seconds, which is most of the run on a small page (see [Order and run time](#order-and-run-time)). `disclosure-operability` presses Enter and Space on the page's own menu buttons and accordions, and closes what it opened. It leaves alone links, submit buttons, checkboxes and controls named for an action such as "Delete" or "Sign out", and stops form submissions and page loads while it runs, but it cannot know what else a handler does; skip it for a page where activating a control with `aria-expanded` has an effect you do not want.

### Exploring a control

axe-core skips hidden content, such as the fields inside a collapsed accordion, the panel of a tab that is not selected, or a dialog that is not open. Pass `--explore` a selector that matches exactly one control that reveals it. After the other audits finish, the runner opens the control and runs axe-core again. It then repeats the read-only audits that completed at page load: [`filename-alt-text`](../filename-alt-text-audit), [`suspicious-accessible-name`](../suspicious-accessible-name-audit) and [`orphaned-tab-roles`](../orphaned-tab-roles-audit).

```bash
npx @a11y-pulse/audit-runner https://shop.example/checkout --explore '#shipping-toggle' --format simple
```

```text
label · critical
  Form elements must have labels
  › selector   #postcode
    reproduce  Open Shipping.
    html       <input id="postcode" name="postcode">
    why        Fix any of the following: Element does not have an implicit (wrapped) <label>
```

Each rule or audit lists its new findings with a `reproduce` step. When the output has steps for several controls with the same name, such as a "Details" button on every card, each of those steps gives its control's selector too: `reproduce  Select the Profile tab (#pills-profile-tab).` The step's `text` in the JSON output stays as it is. The runner omits elements the same rule or audit already reported at page load, whatever selector they have once the control is open. See [Findings in an opened state](#findings-in-an-opened-state). The filename audit skips screenshots because scrolling to an image could close the control. If a read-only audit fails, the runner warns, marks [`state-explorer`](#findings-in-an-opened-state) as `incomplete` and names the failed audit. It keeps the other findings.

The runner tells the kind of control from its markup. An element whose `role` is `tab` is a tab. A control that says it opens a dialog, such as one with `aria-haspopup="dialog"`, is a dialog opener. Anything else is a disclosure. To explore a control as another kind, such as a button that opens a dialog without saying so, pass `--explore-kind`. See [Kinds of control](../state-explorer#kinds-of-control).

By default the runner uses a scripted click to open the selected control. The control must be rendered and enabled, and must neither submit a form nor link to another page. While a modal dialog is shown, such as a cookie consent dialog opened with `showModal()` or a dialog element with `aria-modal="true"`, the control must be inside it, or it is not opened (`behind-modal`). A disclosure must have `aria-expanded="false"`. A tab must not be selected, and exactly one other tab in its tablist must be, so that the runner can select that one again afterwards. A dialog opener's dialog must not be open already. To close a dialog, the runner presses Escape. If the dialog is still shown, it tries in turn a `<dialog>` element's own `close()`, the opener if it has `aria-expanded="true"`, and a button in the dialog that dismisses it, such as one named Close. See [Restoration](../state-explorer#restoration). During exploration and restoration, the explorer blocks main-frame navigations and request methods other than `GET`, `HEAD` and `OPTIONS`. It also intercepts `window.open`. A successful block appears in the evidence and exploration continues.

The explorer starts no new work after 10 seconds per control (at most 30 seconds), or sooner if `--max-duration` expires first. Once the scan starts, the runner waits up to 30 seconds past `--max-duration` for the scan and restoration. If that wait expires, it reports exploration as unfinished and warns that the control may still be open with requests blocked.

The CLI rejects `--explore` with `--skip axe-core` or `--skip state-explorer`. The explorer needs the page-load axe-core results for comparison. It rejects `--explore-kind` without `--explore`, when given twice, and with a kind other than `disclosure`, `tab` or `dialog`. The disclosure audit lists the selected trigger as `excluded` even if that scan fails. It also applies each selector in `disclosureOperability.exclude` independently. If the disclosure audit cannot put back a control it operated, or another that operating it collapsed, or fails to finish, the runner skips exploration and marks it inconclusive, naming what was left changed. Otherwise it could attribute another control's findings to the selected one.

### Exploring controls automatically

With `--explore-auto <n>`, you do not name a control. The runner finds the page's collapsed disclosures itself, picks up to `n` groups, opens one control from each, and reports what each one revealed, as `--explore` does.

```bash
npx @a11y-pulse/audit-runner https://shop.example/help --explore-auto 5 --format simple
```

```text
label · critical
  Form elements must have labels
  › selector   #question-3-email
    reproduce  Open Question 3.
    html       <input id="question-3-email" type="email">
```

**What it opens.** By default, only controls that say they are collapsed (`aria-expanded="false"`), such as accordion headers, "show more" buttons and menu buttons.

**Tabs and dialogs.** These are opt-in. Pass `--explore-kinds` the kinds to find, such as `--explore-kinds disclosure,tab,dialog`. With `tab`, the runner also finds tabs that are not selected, and selects each one it picks, then the tab that was selected before. Up to 8 tabs of each tablist can be picked. With `dialog`, it also finds controls that say they open a dialog, and closes each dialog it opens as `--explore` does. Leave out `disclosure` to find only the other kinds.

With `dialog`, the disclosure audit, which runs before the explorer, is kept off every control the explorer would take for a dialog opener, picked or not, and lists each one as `excluded`. To check keyboard focus in the selected dialogs, add [`--explore-dialog-focus`](#checking-modal-focus). The disclosure audit operates every control with `aria-expanded`, and a dialog trigger such as Radix's `DialogTrigger` has one. A modal dialog it opens and cannot close, such as one that keeps focus and ignores Escape, would leave the page changed and make exploring inconclusive. If the openers cannot be listed, `onWarning` says so and the disclosure audit operates them as it would without `dialog`.

Where focusing a tab selects it and every tab is a tab stop, the keyboard audits that run before the explorer leave another tab selected than at page load, and a page can change the selection itself, as a carousel of tabs does. That tab's panel was not checked at load, and the explorer does not select a tab that is already selected. So whenever it explores, whether it found its controls or was given one with `--explore`, the runner warns, naming each tab selected now in place of the one selected at load. A tablist the page has rendered afresh since is compared as the tablist now in its place, when that has as many tabs. Where another audit changed the selection, running with the other audits skipped lets the explorer check that panel.

**What it never opens.** Links that leave the page, buttons that submit or reset a form, controls with `aria-haspopup="dialog"` unless `--explore-kinds` includes `dialog`, controls inside a shadow root, and controls whose names suggest an action, such as delete, send or pay. These are counted in the evidence, not reported as findings, so a "Delete" button does not make every run need review. While it explores, it blocks the same requests, page loads and popups as `--explore`. Without `dialog`, a control that opens a dialog but says so in another way, such as with an `aria-controls` that names one, is opened as a disclosure if it has `aria-expanded="false"`.

**Groups.** Controls built the same way, such as the rows of an FAQ, count as one group. The runner opens one of them and reports how many there are. So `--explore-auto 5` opens at most 5 controls, however long the FAQ.

**The same controls every run.** The runner picks groups by a hash of their structure, not by where they are on the page. Adding content above them, reordering them or editing their text does not change the choice. This keeps findings from appearing and disappearing between runs.

**Dialogs last.** The runner opens the controls it picked in the order it picked them, except that dialogs go after every other kind. A dialog it cannot close leaves the page changed, so no control after it is opened. Those controls are reported as `not-reached`.

**With `--explore`.** You can pass both. The named control is explored first, whatever its kind, and does not count towards `n`.

**Cost.** Each control adds a full open-state scan: axe-core plus the read-only audits. By default the runner allows 10 seconds per control, and 30 seconds at most, within `--max-duration`. After that it starts no new control. Controls it did not reach are reported as `not-reached`.

The CLI rejects `--explore-auto` with a value that is not a whole number of 1 or more, when given twice, and with `--skip axe-core` or `--skip state-explorer`. It rejects `--explore-kinds` without `--explore-auto`, when given twice, and with an empty or unknown kind in the list.

From `runAllAudits`, pass `stateExplorer: { discover: { ... } }`, with or without `allow`. These options are API only:

| Option | Description | Default |
| --- | --- | --- |
| `max` | How many groups to explore | `5` |
| `skip` | Group signatures never to explore | none |
| `keep` | Group signatures always to explore. At most `max` of them; more throws a `RangeError` | none |
| `previousRepresentatives` | Group signature to the name of the control that represented it last run. That control is tested again while it is still in the group | none |
| `riskyNamePattern` | Replaces the default risky-name pattern. Include the default to add a language | the default |
| `kinds` | The kinds of control to find: any of `"disclosure"`, `"tab"` and `"dialog"`. An empty list or an unknown kind throws a `RangeError` before any audit runs | `["disclosure"]` |
| `maxTabsPerTablist` | How many tabs of one tablist can be picked. A whole number of 1 or more, or it throws a `RangeError` before any audit runs | `8` |

Signatures and names come from the `state-explorer` evidence of an earlier run. Signatures that are not on the page are ignored, so you can pass one list to every page of a site. See [Exploring many controls](../state-explorer#exploring-many-controls) for how groups and selection work.

```js
const results = await runAllAudits(adaptors, {
	stateExplorer: {
		discover: {
			max: 5,
			keep: ["dg1-0a3d70b7cc9b52"],
			previousRepresentatives: { "dg1-0a3d70b7cc9b52": "Question 3" },
		},
	},
});
```

**In the results.** The `state-explorer` entry has one node per control. Its evidence adds:

- `coverage`: whether the control was `explored`, `not-opened`, `not-restored`, `popup-escaped`, `not-reached` or `target-changed`. Only `explored` means its panel or dialog was fully checked. Its `kind` is the kind the control was explored as, `disclosure`, `tab` or `dialog`, else the kind it was given. It is `null` only for a named control given no kind that was never found. See [Coverage](../state-explorer#coverage).
- `blocked`: the requests blocked from this control's activation until it was put back. Requests blocked outside every control's window belong to no control and are in `blockedOutsideControls`.
- `group`: `{ signature, size }` for a found control, `null` for a named one.
- `discovery`: how many controls were found, how many were safe, how many groups there were, how many were picked, and how many were left alone and why, with the first 10 listed, each with its `kind`. Tabs and dialogs add reasons of their own, such as `tablist-cap` for a tab past the first 8 of its tablist and `opener-cap` for a dialog opener past the first 3 look-alikes in one container. A control of any kind is left alone as `behind-modal` while a modal dialog it is not inside is shown, such as a cookie consent dialog. See [Discovering controls](../state-explorer#discovering-controls).

A clean control goes in `passes`, even when requests were blocked. Every other outcome goes in `incomplete`, saying why. If two controls reveal the same element, its finding is reported once, with the step of the control explored first. No controls to explore gives an `inapplicable` entry.

### Checking modal focus

Use `--explore-dialog-focus` only on pages you have permission to interact with. Name an opener with `--explore` and `--explore-kind dialog`, or include `dialog` in `--explore-kinds` with `--explore-auto`. The flag leaves the selection unchanged.

```bash
npx @a11y-pulse/audit-runner https://shop.example/help --explore '#help-opener' --explore-kind dialog --explore-dialog-focus
```

```js
const results = await runAllAudits(adaptors, {
	stateExplorer: {
		allow: { selector: "#help-opener", kind: "dialog" },
		dialogFocus: true,
	},
});
```

The explorer focuses each eligible opener and presses Enter under the usual request and popup guards. The open dialog gets one scan. The explorer checks where focus lands, including the next Tab if necessary, then tries Tab and Shift+Tab inside a confirmed modal. It tries Escape and, if needed, a safe dismissal control reached by keyboard. It records where the site returns focus before restoring the page. See [the keyboard checks and their limits](../state-explorer#checking-modal-focus).

The `dialog-focus-management` result targets the opener. A modal that misses focus both on opening and on the next Tab, or loses focus to the document on dismissal while the opener remains, fails WCAG 2.4.3. A time or step limit leaves unfinished checks for review and preserves any confirmed failure. A different destination, focus leaking to the background, cancelled Escape with a working close button, unclear modality or an unverified exit also needs review. It cannot establish a keyboard trap under WCAG 2.1.2. Non-modal and unopened dialogs receive no focus verdict. The separate `state-explorer` result describes coverage and restoration.

The node's `reproduce` step describes the opening action. Its `requestsBlocked.first` can include the first blocked request's method, URL and navigation flag. The focus evidence records the keys and targets plus blocked request and popup counts. Check blocked requests before replaying a step without guards.

Skipping `dialog-focus-management` leaves the selected controls on the usual click path. Skipping `state-explorer` in the API also disables the focus check. The CLI rejects exploration with `--skip state-explorer`.

### Pages that do not load cleanly

- **HTTP errors and non-HTML responses.** A URL that answers with a 4xx or 5xx status, or with something other than HTML (JSON, plain text, a PDF), is not audited: an error page or the browser's own JSON viewer would pass most audits and say nothing about the site. The run exits `1` with the status or content type on stderr. Pass `--ignore-http-errors` to audit it anyway, for example to check a custom 404 page.
- **Slow pages.** The page has `--timeout` milliseconds to fire its `load` event, after which the run exits `1`.
- **Pages that never go idle.** After `load` the runner waits for the network to go quiet, for up to `--timeout` or 10 seconds, whichever is shorter. A page that polls or holds a connection open is then audited as it stands, with a warning on stderr.
- **Dialogs.** `alert`, `confirm`, `prompt` and `beforeunload` dialogs are dismissed as they appear, while loading and while auditing.
- **Navigation on focus.** If tabbing through the page navigates it somewhere else, the original URL is loaded again before the audits that follow, with a warning on stderr. If it cannot be reloaded, those audits are reported as [not completed](#audits-that-could-not-run).

Warnings are written to stderr as `Warning: …` lines once the run has finished.

### Exit codes

The exit code reports whether the run itself succeeded, not whether the page passed: a page with violations still exits `0`.

| Code | Meaning |
| --- | --- |
| `0` | The audits ran and the report was written. Individual audits may still be reported as [not completed](#audits-that-could-not-run). |
| `1` | The run failed: bad arguments, the page did not load or loaded as an error page, or the browser or the page closed or crashed part of the way through. The message is on stderr and no report is written. |
| `130` | Interrupted with Ctrl+C (`SIGINT`). The browser is closed first, and no report is written to stdout or to `--output`. |
| `143` | Terminated (`SIGTERM`). The browser is closed first, and no report is written to stdout or to `--output`. |

At `--max-duration`, the runner reports unfinished audits even if a page script has stopped responding. It kills a browser that takes more than five seconds to close. With `--explore`, it allows up to 30 extra seconds for an active scan and restoration.

## Browser support

| Adaptor | Browser | Supported |
| --- | --- | --- |
| Puppeteer | Chrome | Yes |
| Playwright | Chromium | Yes |
| Playwright | WebKit | **No.** The keyboard-driven audits it runs are unsupported on WebKit, which does not move focus to links when Tab is pressed. |
| Playwright | Firefox | **Partial.** Reflow, text spacing, skip link and context change match Chromium; focus appearance and focus not obscured differ in the cases noted in their own READMEs. |

## `runAllAudits`

```js
import { runAllAudits } from "@a11y-pulse/audit-runner";
import { PuppeteerAdaptor } from "@a11y-pulse/browser-adaptor/puppeteer";
import { PuppeteerAdaptor as ReflowAdaptor } from "@a11y-pulse/reflow-audit/puppeteer";
import { PuppeteerAdaptor as TextSpacingAdaptor } from "@a11y-pulse/text-spacing-audit/puppeteer";
import { PuppeteerAdaptor as UnreachableControlsAdaptor } from "@a11y-pulse/unreachable-controls-audit/puppeteer";
import puppeteer from "puppeteer";

const browser = await puppeteer.launch();
const page = await browser.newPage();
await page.goto("https://who.likesdogs.nz/");

// One adaptor serves as both: it is the browser adaptor with one more method.
const browserAdaptor = new UnreachableControlsAdaptor(page);

const results = await runAllAudits({
	browser: browserAdaptor,
	unreachableControls: browserAdaptor,
	reflow: new ReflowAdaptor(page),
	textSpacing: new TextSpacingAdaptor(page),
});

console.log(results.violations.map((audit) => audit.id));
// ['color-contrast', 'focus-appearance', 'reflow']

await browser.close();
```

`runAllAudits(adaptors, options?)` takes one adaptor per audit interface, all wrapping the same already-loaded page. Swap in the `PlaywrightAdaptor` from each of those subpaths to run the same audits under Playwright; nothing else changes.

`browser`, `reflow` and `textSpacing` are required. Two more are optional. `unreachableControls` lets the unreachable controls audit ask the browser which elements have listeners added with `addEventListener` (Chromium only); without it the audit uses `browser` and sees only `onclick` handlers, widget roles and the pointer cursor. `resizeText` drives the resize text audit; without it the `reflow` adaptor is used, which has everything that audit needs. If you build the `browser` adaptor yourself, pass `dismissDialogs: "always"` (as `puppeteerAdaptors` and `playwrightAdaptors` do): by default an adaptor only dismisses dialogs while a tab session runs, and a dialog raised during one of the other audits would block the page.

The adaptors may also carry `navigate(url)`, which loads a URL in the page and resolves once it has loaded. The runner uses it to return to the original page if tabbing navigated away; without it, it navigates from inside the page.

They may carry `isClosed()` too, which says whether the page or its browser has closed or lost its connection. When the page goes away mid-run, `runAllAudits` rejects with the exported `BrowserClosedError` instead of reporting every remaining audit as not completed, since nothing it could return would describe the page. Without `isClosed` it goes by the wording of the errors the adaptors throw. The adaptors built by this package's `puppeteerAdaptors(page)` and `playwrightAdaptors(page)` carry both.

`options` takes each audit's own options object under its key, all optional. `axe` is passed straight to `axe.run()`, and `onProgress` is called with a short description of each step as it starts:

```js
const results = await runAllAudits(adaptors, {
	axe: { runOnly: ["wcag2a", "wcag2aa"] },
	focusAppearance: { elementLimit: 50, skipStyleCheck: true },
	reflow: { screenshotLimit: 3 },
});
```

| Option | Description | Default |
| --- | --- | --- |
| `skip` | Ids of audits to leave out, from the exported `AUDIT_IDS`. A skipped audit does no work and is not reported. An unknown id throws. | none |
| `maxDuration` | Milliseconds the whole run may take. The audit running when it expires, and every audit after it, are reported as not completed, and nothing more is asked of the page. When it would expire during the shared tab pass, the pass is ended early enough (a quarter of the time left, between 2 and 20 seconds) for the keyboard-driven audits to report on the stops it reached. State exploration waits for an in-progress scan and restoration to finish, by up to 30 seconds past the limit. | `0` (no limit) |
| `tabSession.maxDuration` | Milliseconds the shared tab pass may take before it ends with the stops it has seen. `onWarning` is told when the pass ends at a limit. | `180000` |
| `url` | The URL being audited, reported as the result's `url` when the page is too busy to say where it is. | the page's `location.href` |
| `tabSession.maxTabPresses` | Tab presses the shared tab pass may make. | `4096` |
| `stateExplorer` | Pass `{ allow, timeLimit? }` to explore the control matching the `allow` selector. `allow` is a selector, or `{ selector, kind }` to explore it as a `"disclosure"`, `"tab"` or `"dialog"`, as `--explore-kind` does. An unknown `kind` throws a `RangeError` before any audit runs. Set `timeLimit` in milliseconds. The runner uses the smaller of this limit and the time left under `maxDuration`. It allows up to 30 extra seconds for an active scan and restoration. See [Exploring a control](#exploring-a-control) for exclusions and page-load requirements. | none |
| `stateExplorer.discover` | Find and explore controls automatically, as `--explore-auto` does. Takes `max`, `skip`, `keep`, `previousRepresentatives`, `riskyNamePattern`, `kinds` and `maxTabsPerTablist`. With `discover`, `allow` is optional. See [Exploring controls automatically](#exploring-controls-automatically). | none |
| `stateExplorer.dialogFocus` | Use the keyboard for selected dialogs and [check modal focus](#checking-modal-focus). | `false` |
| `onWarning` | Called with a message when something qualifies the results without stopping the run, such as the page navigating away mid-run. | none |

## Results

The return value is in the shape of [axe-core's results object](https://github.com/dequelabs/axe-core/blob/develop/doc/API.md#results-object). The A11y Pulse audit results included with the following audit IDs:

| Audit | `id` |
| --- | --- |
| Filename or placeholder alt text (WCAG 1.1.1) | `filename-alt-text` |
| Orphaned tab roles (WCAG 1.3.1 and 4.1.2) | `orphaned-tab-roles` |
| Code or placeholder accessible names (WCAG 1.1.1, 2.4.4 and 2.4.6) | `suspicious-accessible-name` |
| Focus appearance (WCAG 2.4.7) | `focus-appearance` |
| Focus shown by colour alone (WCAG 1.4.1) | `focus-color-only` |
| Focus indicator contrast (WCAG 1.4.11) | `focus-indicator-contrast` |
| Focus not obscured (WCAG 2.4.11) | `focus-not-obscured` |
| Context change on focus (WCAG 3.2.1) | `context-change-on-focus` |
| Keyboard trap (WCAG 2.1.2) | `keyboard-trap` |
| Focus order (WCAG 2.4.3) | `focus-order` |
| Controls Tab never reaches (WCAG 2.1.1) | `keyboard-reachability` |
| Focusable controls with no role (WCAG 4.1.2) | `control-without-role` |
| Skip link activation (WCAG 2.4.1) | `skip-link-activation` |
| Reflow (WCAG 1.4.10) | `reflow` |
| Text spacing (WCAG 1.4.12) | `text-spacing` |
| Resize text (WCAG 1.4.4) | `resize-text` |
| Moving content (WCAG 2.2.2) | `moving-content` |
| Paste blocked on sign-in fields (WCAG 3.3.8) | `accessible-authentication` |
| Disclosure operability (WCAG 2.1.1 and 4.1.2) | `disclosure-operability` |
| Content a control reveals, only with `stateExplorer`, `--explore` or `--explore-auto` | `state-explorer` |
| Modal focus management (WCAG 2.4.3), only with `stateExplorer.dialogFocus` or `--explore-dialog-focus` | `dialog-focus-management` |

### Converting results yourself

Each audit's converter is exported, so a pipeline that runs the audits itself can report them the way this package does. Every converter takes the audit's own result and returns the four axe-core buckets:

```ts
import { AUDIT_METADATA, focusAppearanceToAxe } from "@a11y-pulse/audit-runner";

const { violations, incomplete, passes, inapplicable } = focusAppearanceToAxe(focusAppearance.result);
const { help, description, helpUrl } = AUDIT_METADATA["focus-appearance"];
```

`AUDIT_METADATA` holds each audit's name (`help`), description and help page, keyed by the IDs above, for showing an audit without converting a result.

Pass the individual exploration results to `dialogFocusManagementToAxe(explored.controls.map(({ result }) => result))` to convert the keyboard observations from `exploreControls`.

axe-core is injected into the page and every same-origin iframe inside it, so its rules cover framed content. A cross-origin iframe cannot be reached and is reported by axe-core's own `frame-tested` rule as needing review. The A11y Pulse audits examine the top document only.

### Order and run time

The audits run one after another on the one page, in an order chosen so that none of them sees what a later one does to it:

1. **axe-core, then the audits that only read the page**: image alt text, tab roles and accessible names.
2. **Moving content.** It watches the page for five seconds, and has to do so before anything presses a key or moves focus: a carousel that pauses on focus, or content another audit has scrolled or resized, no longer moves the way a visitor finds it. Nothing else can use the page while it watches, so the wait cannot be shared with another audit.
3. **Accessible authentication.** It dispatches paste events at sign-in fields and puts their values back.
4. **The shared tab pass.** One trip through the page with Tab serves focus appearance, focus shown by colour alone, focus indicator contrast, focus not obscured, context change on focus, focus order, keyboard trap detection and the unreachable controls audit. Focus indicator contrast is read from the measurements focus appearance already took, and the scan for controls Tab never reached runs straight after the pass, before anything else touches the page.
5. **Skip link activation**, which presses Enter on the page's skip links.
6. **Text spacing, resize text, reflow.** Each changes the page's styles or viewport and puts them back before the next starts. Resize text is not run from a viewport narrower than 640 CSS px, where it is reported as `inapplicable`: it halves the viewport, and half of a phone-sized one is narrower than any zoom level produces.
7. **Keyboard trap exits.** When the tab pass found a focus cycle, the standard exit keys are tried. They can dismiss an overlay, which is why everything that measures the page as loaded has already run.
8. **Disclosure operability**, because it operates the page's own controls.
9. **State explorer** runs last when requested. It checks modal focus during the same opening when enabled. If restoration fails, later audits cannot pick up findings from what it left open.

Before each step from 5 onwards the runner checks that the page is still the document it started on, and reloads it if not.

The moving content audit sets the floor on a run: five seconds, however small the page. Measured on three of this package's end-to-end pages with Puppeteer, browser launch included:

| Page | The six newest checks skipped | All audits | All but `moving-content` |
| --- | --- | --- | --- |
| A storefront listing, 40 tab stops | 4.6s | 10.4s | 5.4s |
| A sign-in form | 1.7s | 7.6s | 2.5s |
| A page of dialogs | 1.9s | 7.7s | 2.7s |

### Audits that found nothing

Every audit that ran is accounted for. One with nothing to check on the page is in `inapplicable`; one that checked and found nothing is in `passes`, with a node for each element it checked where it checks elements one by one. Three results are the exception and are simply absent when there is nothing to say: `focus-order`, which never reports a pass because geometry cannot show that an order preserves meaning; `focus-color-only`, which only applies to elements whose focus indicator is a change of one colour; and `focus-indicator-contrast`, which only applies to indicators whose colours it could attempt to measure. Because audits that could not finish are always reported (below), an absent `focus-order` means it ran and saw nothing unusual in the part of the page the keyboard pass reached. That is the whole page unless the pass ended at a limit, which the runner warns about.

### Audits that could not reach a conclusion

An audit that ran but cannot say anything about the page is reported in `incomplete` under its own id, with no nodes, the tag `a11y-pulse.audit-inconclusive` beside its usual tags, and the reason at the end of `description`. This happens when the keyboard pass ended before the whole page had been tabbed through (`keyboard-trap`, `keyboard-reachability`, `control-without-role`), when the page navigated away or the pass failed part of the way through (`focus-order` as well), or when a focus cycle changed or could not be found again while it was being tested (`keyboard-trap`). A pass that only stopped at its time or tab-press limit does not make `focus-order` inconclusive: it judges the stops that were reached.

```js
const inconclusive = results.incomplete.filter((audit) =>
	audit.tags.includes("a11y-pulse.audit-inconclusive"),
);
```

### Audits that could not run

One audit failing does not lose the others. An audit that throws, runs out of time, or is skipped because the page could not be restored is reported in `incomplete` under its own id, with no nodes, the tag `a11y-pulse.audit-failed`, and the reason in `description`. It is never reported as a pass. If axe-core itself fails, it is reported the same way under the id `axe-core`.

```js
const notCompleted = results.incomplete.filter((audit) =>
	audit.tags.includes("a11y-pulse.audit-failed"),
);
```

### Findings in an opened state

With `stateExplorer`, `--explore` or `--explore-auto`, the runner compares findings by rule or audit ID and by element. axe-core gives each element the shortest selector that is unique at that moment, so once a control is open an element can have another `target` than at load, and a new element can have the `target` an old one had. A dialog added to the page lengthens the selector of an element that was already there, and the input in the panel of a tab can have the same selector as the input in a panel that has left the page.

So when the page-load scans finish, the runner keeps in the page a reference to the element of each node in `violations` and `incomplete`, and each tablist's selected tab. It writes nothing into the page's markup: it keeps them in a property of `window` that has a name of its own for each run and that nothing listing the window's properties finds. It removes them when exploring ends, unless the explorer was skipped because the run ran out of time or the page stopped responding, when nothing more is asked of the page. While each control is open, the explorer tells the runner which element it opened, the surface: a disclosure's or tab's panel, or a dialog. The runner then looks up the element of each node found, and in this order:

- It leaves the node out if the same rule or audit has already reported that element, at load or while a control explored earlier was open. So an element two controls reveal is reported once, with the step of the control explored first.
- For a dialog, it leaves the node out if its element is not inside the dialog. With a modal dialog open, axe-core can report the page behind it, such as `aria-hidden-focus` on content that a library hid with `aria-hidden` but that can still take focus. Such a node is not reported for any control, so a problem the dialog causes outside itself is not in the results. Nothing is left out this way for a tab or a disclosure, or for a dialog the explorer could not name.
- It adds the node if its element is inside the surface. That is what the control revealed, whatever was at its `target` before, so the input in each panel of tabs that keep only the active panel in the page is reported for its own tab, though every panel's input has the same markup and selector.
- Otherwise, outside the surface or for a control whose surface the explorer could not name, it leaves the node out if the same rule or audit reported an element at the same `target` that has left the page since. The page has drawn it again: a form rendered afresh when a disclosure opens, a countdown redrawn every second, a header mounted again at a breakpoint, or tabs rendered afresh, with another `aria-selected`, when one is selected.
- Otherwise it adds the node. A node that passed at load can therefore appear as a new violation.

`html` plays no part in this. axe-core's `html` for an element is only its opening tag once its markup is longer than 300 characters, and an element drawn again can have other markup, such as another generated id or a state attribute.

Only a `target` that is one selector in the main document is looked up. A node in a frame or a shadow root, or one whose element the page cannot find, is compared by `target` instead, including frames and shadow roots, and is not left out for being outside a dialog: it is added only if no node of that rule or audit had that target at load or for a control explored earlier.

Each new node has a `reproduce` array. Its structured steps can drive a browser, and `text` gives the instruction to display. When a step includes `"key": "Enter"`, focus the opener and press Enter once. This applies to both the focus check and any content revealed by that opening. Steps without a key still use a click.

The runner adds nodes to the matching entry or creates one. It combines the tags, uses the higher impact and increases `nodeCount` by the number of added nodes. An audit's `reportLimit` limits which nodes the runner can compare and count. The runner omits open-state `passes` and `inapplicable` entries.

```json
{
  "target": ["#postcode"],
  "html": "<input id=\"postcode\" name=\"postcode\">",
  "reproduce": [
    { "action": "open", "selector": "#shipping-toggle", "name": "Shipping", "text": "Open Shipping." }
  ]
}
```

This release only ever writes one step. The `ReproducibleNode` type describes such a node. Each step also has a `kind`, `disclosure`, `tab` or `dialog`. A step that selects a tab has the `action` `select` and text such as `Select the Specs tab.` A step that opens a disclosure or a dialog has the `action` `open`. See [Replaying a step](../state-explorer#replaying-a-step).

The `state-explorer` entry identifies the control. Its `state-explorer-evidence` check contains `step`, `stopped`, `restoration`, `blocked`, `coverage`, `group` and `blockedOutsideControls`, and `discovery` when the runner found controls itself. If a read-only audit fails while the control is open, the check also includes `failedAudits`. See the [result fields](../state-explorer#result-shape).

| Outcome | Bucket | Why |
| --- | --- | --- |
| Opened, scanned, closed and put back, even if a request, page load or popup was blocked | `passes` | What was blocked is in the evidence's `blocked`. |
| Not collapsed, submits a form, links away, disabled, not rendered, or behind a modal dialog that is shown. A tab that is already selected, or that could not be put back. A dialog that is already open | `incomplete` | It was not opened. For a disclosure that already has `aria-expanded="true"`, the entry says it was already expanded, and that what it reveals was checked with the rest of the page. |
| Did not open, ran out of time, or axe-core failed while it was open | `incomplete` | What was found before it stopped is still reported. When it did not open and a request was blocked, the method and URL of the first and how many were blocked, as that may be why. |
| Opened a window the adaptor saw but could not stop (`popup-escaped`, Puppeteer) | `incomplete` | A request the window made may have been sent. Exploring stopped there, and the control was still closed again. |
| Not put back as it was (see the mismatches below) | `incomplete` | Its findings are a partial run, and `onWarning` says the page was left changed. Later controls are `not-reached`. |
| An audit that only reads the page completed at load but failed while it was open | `incomplete` | The audit's id and error. What axe-core and the other audits found while it was open is still reported, and `onWarning` says which audit failed. |
| Nothing or more than one element matches, the adaptor cannot block requests, or axe-core did not complete at page load | `incomplete`, [inconclusive](#audits-that-could-not-reach-a-conclusion) | |
| The selector is not valid CSS | `incomplete`, [could not run](#audits-that-could-not-run) | The browser's error. |

`restoration.mismatches` lists what still differed after the control was put back: `expanded` (the trigger's `aria-expanded`), `selected` (a tab, or the tab selected before it, is not back as it was), `panel` (whether the panel is shown), `dialog` (a dialog is still shown), `background` (something the dialog locked behind it, such as `inert`, `aria-hidden` or `overflow: hidden`, is still locked), `others` (another control that was expanded, such as an accordion item that opening this one closed, is still collapsed), `focus`, `scroll` and `url` (the page changed its URL without leaving it, as a tab that writes `#specs` does, and it could not be put back). See [Restoration](../state-explorer#restoration).

Blocking covers page requests. A service worker can still send its own requests. If Puppeteer finds an existing caller's `request` listener, the explorer leaves the control closed and reports `requests-unblockable`.

The application may retain changes in memory that restoration cannot check. The scan covers the whole page, so new findings may come from a carousel or a change an earlier audit left elsewhere. For a dialog, only what is inside the dialog is kept. The explorer opens only the selected control, even if it contains another one.

For a control whose surface the explorer cannot name, such as a disclosure with no `aria-controls` or a tab whose panel it cannot find, new content at the `target` of an element reported before that has left the page is taken for that element drawn again, and is not reported. So where such a tab's panels are kept out of the page while hidden, an element in one panel at the selector of one reported in another panel is left out, though it is another element.

## Known false positives

Each audit documents the cases where it reports a problem that is not one, and which bucket they land in:

- [Filename or placeholder alt text](../filename-alt-text-audit#known-false-positives)
- [Orphaned tab roles](../orphaned-tab-roles-audit#known-false-positives)
- [Code or placeholder accessible names](../suspicious-accessible-name-audit#known-false-positives)
- [Focus appearance](../focus-appearance-audit#known-false-positives)
- [Focus not obscured](../focus-not-obscured-audit#known-false-positives)
- [Context change on focus](../context-change-on-focus-audit#known-false-positives)
- [Keyboard trap](../keyboard-trap-audit#known-false-positives)
- [Focus order](../focus-order-audit#known-false-positives)
- [Skip link activation](../skip-link-audit#known-false-positives)
- [Reflow](../reflow-audit#known-false-positives)
- [Text spacing](../text-spacing-audit#known-false-positives)
- [Focus indicator contrast](../focus-appearance-audit#focus-indicator-contrast)
- [Unreachable controls](../unreachable-controls-audit#known-false-positives)
- [Resize text](../resize-text-audit#known-false-positives)
- [Moving content](../moving-content-audit#known-false-positives)
- [Paste blocking](../paste-blocking-audit#known-false-positives)
- [Disclosure operability](../disclosure-operability-audit#known-false-positives)
- [Modal focus management](../state-explorer#checking-modal-focus)

## JSON output

Audit evidence is attached to the node it belongs to, as a single axe-core check under `any`. Its `data` carries what the audit measured, under the field names the audit's own result uses, so a report can be acted on without re-running the audit. Screenshots are optional fields of `data` (they are capped per audit), carried as raw `Uint8Array`s. `toJson` is a thin `JSON.stringify` wrapper that encodes those as base64.

An audit that stops listing items at its report limit, but counts all of them, also sets `nodeCount` on its result to the full count. It is left out when `nodes` lists everything.

```json
{
  "url": "https://who.likesdogs.nz/",
  "violations": [
    {
      "id": "reflow",
      "help": "Content must reflow without two-dimensional scrolling",
      "impact": "serious",
      "tags": ["wcag21aa", "wcag1410", "cat.structure"],
      "nodes": [
        {
          "target": ["#wide"],
          "html": "<div id=\"wide\">",
          "failureSummary": "Element is overflowing the viewport by 580px…",
          "any": [
            {
              "id": "reflow-evidence",
              "impact": "serious",
              "message": "Element overflows the 320px reflow viewport",
              "data": {
                "reason": "element-overflow",
                "overflowPx": 580,
                "rect": { "x": 0, "y": 412, "width": 900, "height": 40 },
                "viewport": { "width": 320, "height": 800 },
                "documentOverflowPx": 580,
                "screenshot": "iVBORw0KGgoAAAANSUhEUg…"
              }
            }
          ],
          "all": [],
          "none": []
        }
      ]
    }
  ]
}
```

### Evidence `data` by audit

Fields an audit did not record are left out. Three names mean the same thing wherever they appear: `reason` is the audit's own code for why the element was flagged, `rect` is a box in CSS pixels relative to the document, and `tabIndex` is the element's position in the tab sequence, counting from 1. Each audit's README documents the rest.

| Check `id` | `data` |
| --- | --- |
| `reflow-evidence` | `reason`, `overflowPx`, `rect`, `overflowing` (what is too wide inside a `scrolling-container`), `viewport`, `documentOverflowPx`, `screenshot` |
| `text-spacing-evidence` | `kind`, `axis`, `metrics` (overflow and overlap before and after), `rect`, `clippedBy`, `clippedByHtml`, `affectedCount`, `overlapsWith`, `overlapsWithHtml`, `overlapRect`, `screenshot` |
| `focus-appearance-evidence` | `tabIndex`, `detectionMethod`, `needsReview`, `changedProperties`, `indicatorOn`, `measuredOn`; on a failure also `focusedScreenshot`, `unfocusedScreenshot`, `focusedStyles`, `unfocusedStyles` |
| `focus-color-only-evidence` | `tabIndex`, `property`, `unfocusedColor`, `focusedColor`, `contrastRatio`, `backgroundColor`, `focusedScreenshot`, `unfocusedScreenshot` |
| `focus-not-obscured-evidence` | `tabIndex`, `foundBy`, `coveredFraction`, `fullyObscured`, `offscreen`, `opacity`, `obscuredBy` (`selector`, `html`, `rect`, `position`), `rect`, `measured`, `notPainted`, `screenshot` |
| `context-change-on-focus-evidence` | `tabIndex`, `findings` (every change focusing the element set off: `kind`, `bucket`, and `url`, `from`, `to`, `form`, `redirectedTo`, `delayed` where they apply), `screenshot`. A change the page made during the pass that no focused element could be shown to have caused (a timed redirect, a background script) is one `incomplete` node on `html`, with `findings` and `unattributed: true` |
| `keyboard-trap-evidence` | `outcome`, `inconclusiveReason`, `ring`, `ringSize`, `sampledRing`, `excludedCount`, `escapedVia`, `roundsAttempted`, `keysTried`, `attempts` (each key pressed, from where, and where focus landed), `dialog` |
| `focus-order-evidence` | `kind`, `direction`, `distance`, `steps`, `from` and `to` (`selector`, `tabIndex`, `rect`, `positiveTabindex`), `totalTransitions` |
| `skip-link-activation-evidence` | `fragment`, `linkText`, `tabIndex`, `reason`, `target`, `focusAfterEnter`, `focusAfterTab`, `screenshot` |
| `orphaned-tab-roles-evidence` | `role`, `reason`, `tablist`, `controls` (each `aria-controls` id and what it names), `href` |
| `filename-alt-text-evidence` | `altText`, `altTextSource`, `reason`, `matchedSource`, `screenshot` |
| `suspicious-accessible-name-evidence` | `name`, `nameSource`, `role`, `reason`, `matched`, `labelSelector`, `criterion` |
| `focus-indicator-contrast-evidence` | `tabIndex`, `ratio` (against the color next to the indicator), `stateChangeRatio` (against the unfocused state, for information), `method`, `property`, `indicatorColor`, `adjacentColor`, `comparedAgainst`, `reason` (why the ratio is null), `focusedScreenshot`, `unfocusedScreenshot` |
| `unreachable-controls-evidence` | `reason`, `verdict`, `text`, `listeners`, and the audit's other signals for why the element was taken to be a control; for `control-without-role` also the role the browser exposes |
| `resize-text-evidence` | `kind`, `axis`, `metrics`, `rect`, `clippedBy`, `clippedByHtml`, `clippedByRect`, `affectedCount`, `noBaseline`, `overlapsWith`, `overlapsWithHtml`, `overlapRect`, `viewportMeta`, `screenshot` |
| `moving-content-evidence` | `motion`, `detectedBy`, `reason`, `observedMs`, `rect`, `animations`, `pauseControl`, `pausesOn`, `reducedMotion`, `screenshot`, `laterScreenshot` |
| `paste-blocking-evidence` | `kind`, `signals`, `blocked`, `detectedBy`, `autocomplete`, `boxes`, `partialProbe`, `suppressed` |
| `disclosure-operability-evidence` | `signals`, `expanded`, `controls`, `keysTried`, `attempts` (what each key press changed, and whether it had a request stopped), `pointer`, `openedOnFocus`, `restored`, `leftCollapsed` (other controls operating it collapsed that could not be expanded again, only when there are any), `blockedRequest` |
| `state-explorer-evidence` | `step` (the step that opens or selects the control, with its `kind`), `stopped` (why exploring stopped short, or `null`), `restoration` (`restored` and the `mismatches`), `blocked` (the `requests` stopped, up to 20, their `requestCount`, and the `popups` the page tried to open), `failedAudits` (the ids of the audits that only read the page and failed while it was open, present only when any did), `coverage` (the control's outcome and the `kind` it was explored as), `group` (`{ signature, size }` for a discovered control, else `null`), `blockedOutsideControls` (requests blocked outside every control's window), `discovery` (counts and skips, only with `--explore-auto` or `stateExplorer.discover`) |
| `dialog-focus-management-evidence` | `modality`, `initial`, `afterTab`, `entry`, `forward`, `backward`, `dismissedBy`, `returnedTo`, `triggerPresent`, `keys`, `interrupted` and `blocked` (request and popup counts) |

## Releasing

Releases are managed in the [A11y-Pulse/audits](https://github.com/A11y-Pulse/audits) monorepo with [Changesets](https://github.com/changesets/changesets). Publishing uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) (OIDC). There is no long-lived `NPM_TOKEN`.

### Ship a change

Every package in the monorepo is released together on the same version, and each depends on the exact versions of the others, so an install always gets a set that was tested together.

1. Open a PR against `main` that includes a changeset (`npx changeset`) naming `@a11y-pulse/audit-runner`.
2. After merge, the Release workflow opens a Version PR. Merging that PR publishes this package to npm and tags `@a11y-pulse/audit-runner@<version>`.

Trusted Publisher on npm must stay configured for:

| Field | Value |
| --- | --- |
| Organization or user | `A11y-Pulse` |
| Repository | `audits` |
| Workflow filename | `release.yml` |

## License

[MIT](./LICENSE.md). Use it however you like, including in commercial and competing products.

The audit packages in this repository are licensed separately, under the
[PolyForm Shield License 1.0.0](../../LICENSE.md).
