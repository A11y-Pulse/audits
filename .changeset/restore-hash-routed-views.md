---
"@a11y-pulse/audit-runner": patch
---

If an audit changes the view in a hash-routed app, the runner restores the original fragment before the next audit. For example, if the page moves from `#/catalogue` to `#/cart`, the next audit starts at `#/catalogue` without a reload.
