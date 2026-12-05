---
"@a11y-pulse/state-explorer": minor
---

The new `discoverDisclosures` function finds every collapsed disclosure on the page that is safe to open, without clicking or focusing anything. It leaves alone controls that are hidden, disabled, submit a form, leave the page, open a dialog, sit in a shadow root, have no unique selector or have a name that suggests an action, such as delete, send or pay. Pass `riskyNamePattern` to replace the English name pattern. Each control left alone is counted by reason, and the first 10 are listed.

Controls built the same way form one group, such as the rows of an FAQ. Each group has a stable signature, such as `dg1-0a3d70b7cc9b52`, built from its structure only. Each candidate names one representative of its group, its group size and its `place`: the landmark it is in and the nearest heading. Pass `previousRepresentatives` to keep last run's representative while it is still in the group.

The new `selectDisclosures` function picks up to `max` groups by the lowest signature hash, so the same page gives the same choice on every run. Pass `keep` for groups to always pick and `skip` for groups never to pick. The package also exports `stableHash`, `signatureHash`, `groupSignature` and `GROUP_SIGNATURE_PREFIX`.
