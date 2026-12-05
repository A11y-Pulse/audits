---
"@a11y-pulse/disclosure-operability-audit": minor
---

Use `exclude` to skip triggers by CSS selector. Pass one selector or a list. Each selector must match exactly one element in the main document. The audit ignores invalid selectors and selectors with zero or multiple matches. It lists excluded triggers in `skipped` with reason `excluded` and never focuses, presses, clicks or hovers over them.
