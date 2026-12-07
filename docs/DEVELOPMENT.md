# Development guide

## Prerequisites

- Windows 10/11 for the one-click launcher and sideloading.
- Excel 2019, 2021, or Microsoft 365 desktop. Excel on the web cannot reach
  `127.0.0.1`.
- Node.js 20.19+, 22.13+, or 24+ (Node 24 recommended).
- OpenCode desktop app or `opencode service start`, version **2.2.6+** (tested
  against 2.4.3). The sandbox uses `tool.use`, `mcp.use`, `skill.use`, and
  `websearch.use` policies.
- Edge WebView2 Runtime (preinstalled on current Windows).

## First run

```powershell
cd "C:\Projects\openCode office agent"
npm install
npm run dev
```

`npm run dev` starts the bridge on `https://localhost:3017`. Leave it running.

In a second terminal:

```powershell
npm run sideload
```

Open Excel. The **OpenCode** button is on the Home tab. If it does not appear, open
the bundled `OpenCode Office Agent.xlsx` starter workbook, or run
`Start OpenCode Office Agent.bat`.

The first bridge start generates a localhost certificate through
`office-addin-dev-certs` and asks Windows to trust it. This is standard Office
add-in development. `Fix Certificates.bat` reruns the certificate install.

## Using VS Code

Open the folder:

```powershell
code "C:\Projects\openCode office agent"
```

Recommended extensions are in `.vscode/extensions.json` (ESLint optional, no
formatter enforced). The workspace settings in `.vscode/settings.json` exclude
generated folders and set the default terminal to PowerShell.

### Debug the bridge

Use **Run and Debug → Bridge: launch** (`.vscode/launch.json`). It starts
`bridge/server.mjs` with the workspace open. Set breakpoints in `server.mjs` or
`opencode-service.mjs`.

For the pane, Excel runs its own webview. You can:
- open `https://localhost:3017/taskpane.html` in Edge for layout/CSS work (Office.js
  calls will be unavailable outside Excel);
- use **DevTools → task pane → Inspect** in Excel (right-click the pane) for the
  real host;
- run `npm run test:pane` for the jsdom integration suite.

### Debug the task pane

The pane is plain scripts loaded in order by `taskpane.html`:

1. `lib.js`
2. `plan.js`
3. `format.js`
4. `history.js`
5. `taskpane.js`

There is no bundler. Keep the load order when adding files.

### Audit log debugging

The default audit record is metadata-only. To inspect prompt/response bodies while
debugging, start the bridge with `AUDIT_CONTENT=full`, reproduce the turn, then
restart the bridge without it. Full mode writes workbook text to
`workspace/audit.log`; use a test workbook, not a confidential one. Rotation keeps
the active file and one previous file; **Clear audit log** in Settings removes both.

## Commands

```powershell
npm run dev            # bridge on https://localhost:3017
npm run sideload       # register manifest.xml with Excel
npm run unsideload     # remove the registration
npm run validate       # validate the Office manifest
npm run sync:starter   # sync the bundled xlsx reference to manifest id/version
npm test               # all offline suites
npm run test:bridge    # discovery, auth, sandbox, SSE, HTTP hardening, audit API
npm run test:pane      # real pane code in jsdom against fake Excel + mock OpenCode
npm run test:sandbox   # managed workspace config is deny-all and cannot go stale
npm run test:audit     # metadata redaction, full opt-in, rotation, clear
npm run test:events    # v1/v2 upstream event normalization
npm run test:plan-schema # closed plan schema + golden fixtures
npm run test:starter   # starter workbook matches manifest id/version
npm run verify         # npm test + manifest validation
npm run smoke:excel    # Windows only: register the add-in and launch real Excel
```

Run `npm run sync:starter` after changing `<Id>` or `<Version>` in `manifest.xml`.
Then run `npm run test:starter`.

## Test architecture and isolation

The tests are offline. They spawn:
- `tools/mock-opencode.mjs` for v2 behavior; the default emits the v1 event shapes
  and `MOCK_EVENT_PROTOCOL=v2` emits `session.text.delta`, `session.tool.*`, and
  `session.execution.*`. `MOCK_EMIT_TOOLS=1` enables the synthetic tool lifecycle
  only in the bridge test that validates tool-event normalization;
- `tools/mock-opencode-v1.mjs` to prove v1 sessions are refused;
- the real bridge on a test port;
- a jsdom document for the real pane code.

Test workspaces are isolated with `OPENCODE_OFFICE_WORKSPACE`. If you add a test
that starts the bridge, set this variable to a temp directory. Do not let a test
write to `%LOCALAPPDATA%\OpenCodeExcel\workspace`.

The offline suite does **not** run Excel. The fake Excel object model in
`test-format.mjs` and `test-pane.mjs` covers deterministic behavior, not host
quirks. A separate Windows-only smoke test covers host registration and launch.

## Automated real-Excel smoke test (Windows only)

`npm run smoke:excel` (or `tools/excel-smoke.ps1`) checks the host wiring the
offline suites cannot:

1. Excel is installed, at least major version 16 (ExcelApi 1.7), and no Excel
   process is already running.
2. `manifest.xml` validates.
3. The add-in registers under `HKCU\Software\Microsoft\Office\16.0\Wef\Developer`
   and reads back with the right path.
4. `tools/start.mjs --prepare-starter` produces a workbook whose embedded
   reference matches the manifest id and version.
5. The bridge starts against `tools/mock-opencode.mjs` and reports `connected`.
6. Excel opens the starter workbook, checked through the window title.

It then closes Excel, stops the bridge and mock, and removes the registration it
created (unless `-KeepRegistered` / `-KeepExcelOpen`).

**Scope limit:** it does not click through the task pane. The ribbon button, a live
prompt, plan review, apply, undo, and drift checks stay manual (next section). The
script prints this limit in its own summary.

**Runner requirements:** Windows with desktop Excel, Node 20.19+, and an
*interactive* session. Excel cannot create a window from Session 0, so a runner
installed as a service without desktop interaction fails the window-title check.
The first run needs network access for `npm run validate`
(`npx office-addin-manifest`) and may need one admin prompt to trust the
`office-addin-dev-certs` certificate.

CI uses `.github/workflows/excel-smoke.yml` (`workflow_dispatch`, labels
`self-hosted`, `windows`, `excel`) and uploads the bridge, mock, and workspace logs
as `excel-smoke-logs`.

Options: `-BridgePort`, `-MockPort`, `-LaunchWaitSeconds`, `-BridgeWaitSeconds`,
`-MinimumMajorVersion`, `-KeepRegistered`, `-KeepExcelOpen`.

## Manual Excel smoke test

Use a **copy** of a non-sensitive workbook. Keep the bridge window visible.

1. **Connect.** Open the pane. Status shows the bridge and OpenCode version.
   Versions below 2.2.6 must appear offline with an actionable upgrade message.
2. **Read.** Select a range with formulas. Ask “Explain this selection.” Confirm
   cell citations are plausible.
3. **Plan.** Ask “Add a total row with a SUM formula.” Confirm the review lists the
   exact sheet and range. Apply it. Confirm the formula is live, not a pasted value.
4. **Pane-owned writes.** Click **Review insert**, **Review table**, **Review
   formula**, and **Format sheet**. Confirm each opens a review card and writes
   nothing before approval.
5. **Screenshot paste.** Copy a screenshot, paste it into the message box, and
   confirm a thumbnail chip appears and Send waits for upload. Send the prompt and
   verify the bridge receives an image attachment while the text prompt labels
   attachment content as untrusted.
6. **Malformed plan.** Request a plan through the mock or a malformed custom
   model. Confirm raw JSON is hidden, an actionable review-error card appears, and
   no apply control is active. Also test a valid plan with a long summary; it
   should remain reviewable with a visible shortening note.
7. **Destructive gate.** Ask “Delete the sheet.” Confirm the operation is unchecked
   and cannot be auto-applied.
8. **Undo.** Apply a cell write, then click Undo. Confirm the before-values return.
9. **Drift.** Apply a cell write, edit the same cell manually, then click Undo.
   Confirm the undo is blocked and the manual edit survives.
10. **Read-only.** Turn on read-only mode. Confirm apply buttons are disabled.
11. **Sandbox.** Ask the model to run a shell command or read a file. Confirm no tool
   call occurs. Check the bridge log and the OpenCode session; the workspace must be
   `%LOCALAPPDATA%\OpenCodeExcel\workspace`, not your project.
12. **Audit.** Open `/audit` in the pane. Confirm request/apply/undo records exist
   and show metadata (event type, counts, hashed IDs) rather than prompt or sheet
   text. Click **Clear audit log**, confirm, and verify the output resets.
13. **Restart.** Close Excel, reopen a workbook, and confirm the add-in button and
    recent checkpoints behave as documented.

If any step fails, capture the bridge log and the pane console before changing code.

## Code style

- Plain ES2019-era JavaScript in the pane; `.mjs` ES modules in the bridge and
  tools. Match the surrounding style.
- Keep `src/plan.js` deterministic and free of DOM/Office.js assumptions where
  possible; it is the most tested file.
- No new runtime dependencies without a security review. The product intentionally
  has one runtime dependency.
- Do not widen the sandbox in a feature PR. Add a design note in
  `docs/DECISIONS.md` and a test first.
- Keep user-facing copy honest: say “review,” “bounded,” “best effort,” and “not
  atomic” where true.

## Common issues

| Symptom | Fix |
|---|---|
| Pane says “Not connected” | Is `npm run dev` running? `opencode service status`. |
| 401 from OpenCode | `opencode service get password`, then set `OPENCODE_SERVICE_PASSWORD` before `npm run dev`. |
| “We can't open this add-in from localhost” | `npm run certs` or `Fix Certificates.bat`, restart Excel. On locked-down networks, run the loopback exemption in the README. |
| Ribbon button missing | `npm run unsideload && npm run sideload`, close all Excel windows, reopen. |
| Starter workbook version error | `npm run sync:starter`, then `npm run test:starter`; reopen the runtime copy, not an old Recent item. |
| Port 3017 in use | Another bridge is running. Close it or set `PORT` for both the bridge and the manifest (manifest must match). |
| Tests fail on port 49375/49376 | A real OpenCode service is running. Tests use `TEST_DEFAULT_PORT`; set it to a free port. |
| “No reply was returned” with a thinking model | Reasoning models can spend minutes before their first text token. The bridge waits `EMPTY_TURN_GRACE_MS` (default 4 min) before declaring a turn silent; raise it if your model thinks longer. |
| Effort shows “Model default” and is disabled | OpenCode did not report `variants` for that provider/model. The control stays visible to make that state explicit. A model with advertised variants, including the default-model row, enables `low`/`high`/`max` as available. |
| “Free usage limit reached” while subscribed | The same model id is served by two providers: the capped free tier and the subscription tier. Pick the copy labelled with the subscription provider (or **Default model**, which names its provider). |
| The model stopped answering and the pane switched models | That is the one-shot automatic fallback. It prefers the subscription tier (GLM-5.3-Flash first), never retries a model that already failed this session, and never picks a paid third-party provider. |
| “Thinking… 90s” and nothing else | The provider accepted the prompt but has produced no text or reasoning. A turn with no tokens at all ends after `EMPTY_TURN_GRACE_MS` (default 4 min) and then tries the fallback. |

## Release checklist

- [ ] `npm run verify` passes.
- [ ] `npm run sync:starter` has been run after manifest changes.
- [ ] Manual Excel smoke test passes on a clean Windows user profile.
- [ ] `docs/SECURITY-MODEL.md` open items reviewed.
- [ ] `CHANGELOG.md` updated.
- [ ] Manifest `<Version>` is at least `1.0.0.0` (Office's validator rejects lower
      versions); the product semver in `package.json` can differ.
- [ ] `npm run sync:starter` has been run after the manifest version change.
- [ ] No secrets, certificates, workbook data, or `node_modules` committed.
- [ ] For distribution: rename/trademark check, code signing, installer/tray
      service, and internal catalog or AppSource plan.
