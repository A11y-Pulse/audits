---
"@a11y-pulse/browser-adaptor": minor
---

`@a11y-pulse/browser-adaptor/dom` now exports `isDisabledControl`, `isCheckableControl`, `isTextEntryControl` and `isStateOnContainer`, the checks `findDisclosureTriggers` uses for its `disabled`, `checkable`, `text-entry` and `state-on-container` skip reasons. `isStateOnContainer` says whether an element cannot take focus itself and holds one that can. Each is in `DISCLOSURE_TRIGGER_HELPERS`. `isCheckableControl` and `isTextEntryControl` call `ariaRole`, so compose them with it when you use them on their own. It also exports `excludedElements`, which resolves an `exclude` option the way `findDisclosureTriggers` does. `findDisclosureTriggers` finds and skips the same triggers as before.
