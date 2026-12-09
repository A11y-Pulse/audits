---
"@a11y-pulse/browser-adaptor": minor
---

`@a11y-pulse/browser-adaptor/dom` now exports `isDisabledControl`, `isCheckableControl` and `isTextEntryControl`, the checks `findDisclosureTriggers` uses for its `disabled`, `checkable` and `text-entry` skip reasons. Each is in `DISCLOSURE_TRIGGER_HELPERS`. The last two call `ariaRole`, so compose them with it when you use them on their own. It also exports `excludedElements`, which resolves an `exclude` option the way `findDisclosureTriggers` does. `findDisclosureTriggers` finds and skips the same triggers as before.
