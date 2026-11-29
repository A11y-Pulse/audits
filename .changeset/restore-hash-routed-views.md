---
"@a11y-pulse/audit-runner": patch
---

A hash-routed app that an audit moves to another view, such as from `#/catalogue` to `#/cart`, is returned to the view the run started on before the next audit, instead of being measured on the other view under the original URL. The fragment is set back without reloading the page.
