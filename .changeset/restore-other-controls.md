---
"@a11y-pulse/state-explorer": patch
"@a11y-pulse/audit-runner": patch
---

The explorer now puts back other controls that opening a control collapsed. An accordion that keeps one item open, such as Bootstrap's, closes the open item when another opens, and closing that one does not open the first again. The explorer reported the page as put back, and later controls ran on the changed page.

Before the click, the explorer now records every other element with `aria-expanded="true"` that is rendered. Once the control is put back, it clicks each one that is collapsed now to expand it again, for every kind of control. It only clicks one it could click as a trigger, whose name does not suggest an action such as delete. It waits for what is moving to stop before the click, and for the panel to finish growing after it.

A new mismatch, `others`, reports a recorded element that is still collapsed, such as a link that leaves the page, which the explorer does not click. It stops the controls after it. An element that has left the document or is no longer rendered is not reported. `RestoreMismatch` has the new member, so code that switches over it exhaustively must be updated.

The runner names `others` in its message when a control was not put back.
