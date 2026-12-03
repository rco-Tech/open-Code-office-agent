# Notice and attribution

This product is a fork of
[`analystsandeep/opencode-excel-addon`](https://github.com/analystsandeep/opencode-excel-addon),
tag `v1.2.0`, commit `71fb0b1`, licensed under the MIT License.

Upstream copyright:

> Copyright (c) 2026 OpenCode for Excel contributors

The upstream MIT license text is preserved in [LICENSE](LICENSE). New work in this
repository is copyright its contributors under the same MIT terms.

The upstream project provided the initial Office.js task pane, workbook context
pipeline, change-plan executor, native formatter, test harness, and starter workbook.
The security model, managed workspace, session lifecycle, product identity, and
documentation in this fork are new work.

"OpenCode" is the name of the upstream open-source coding agent. This project is not
affiliated with or endorsed by the OpenCode project or Anomaly. The name is a working
title; rename before public distribution if trademark clearance requires it.

Third-party dependencies retain their own licenses. See `package-lock.json` and the
`node_modules` license files for details. The runtime dependency is Microsoft's
`office-addin-dev-certs`; the test-only dependencies are `jsdom` and `fflate`.
