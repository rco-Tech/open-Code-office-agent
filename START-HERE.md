# Start here

This is the one-click guide for trying **OpenCode Office Agent** on Windows. For
development, use [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) instead.

> **Pre-alpha.** Use a **copy** of a non-sensitive workbook. Read the limits at the
> bottom before trusting a real model.

## What it gives you

An **OpenCode** button on Excel's Home tab. Click it, and a panel opens on the right
where you can ask questions about the workbook and request changes. The model
proposes a JSON plan; you review the exact sheets and ranges; the panel applies only
what you approve through Office.js.

The model has no tools in this build. It cannot read files, run commands, browse the
web, or use MCP servers. See [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## What you need

1. Windows 10/11 and Excel 2019, 2021, or Microsoft 365 **desktop**.
2. OpenCode desktop app (v2.2.6 or newer), installed and signed in.
3. Node.js 20.19+ from [nodejs.org](https://nodejs.org) (LTS).
4. Edge WebView2 Runtime (preinstalled on current Windows).

Excel on the web cannot reach `localhost`; this add-in is desktop-only.

## Install

1. Keep this folder somewhere stable, for example
   `C:\Projects\openCode office agent`. Do not run it from inside a ZIP.
2. Close every Excel window.
3. Double-click `Start OpenCode Office Agent.bat`.
4. The first run installs dependencies, prepares a localhost certificate, starts the
   bridge on `https://localhost:3017`, registers the add-in, and opens Excel.
5. Keep the black bridge window open while you use the add-in.

If Windows SmartScreen appears, it is because the add-in is not code-signed. Only
choose **More info → Run anyway** if you trust this folder and reviewed the code. The
launcher does not need administrator rights.

## Use

1. Open the OpenCode desktop app and leave it running.
2. Open a workbook. The **OpenCode** button is on the Home tab.
3. Select cells, type a question, and press Send.
4. If the reply is a change plan, review the operations. Destructive and structural
   operations start unchecked. Apply only what you want.
5. Use **Undo** for supported cell writes. Use Excel's own Undo or a backup for
   structural changes, charts, tables, comments, and formatting.

## Safety settings

- **Read-only mode** (three-dot menu): disables apply entirely. Use it for analysis.
- **Send workbook samples** (three-dot menu): off means no sheet data is sent, only
  your selection and explicit `@range` reads.
- **Approval gates**: default is “ask before every change.” Do not choose auto-apply
  for destructive work.
- **Model**: a local model is the only way to keep workbook data on this machine. A
  cloud model receives the bounded workbook context.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Pane says “Not connected” | Start OpenCode desktop or `opencode service start`, then wait 20 seconds. |
| 401 error | Run `opencode service get password`, set `OPENCODE_SERVICE_PASSWORD`, restart the bridge. |
| “We can't open this add-in from localhost” | Run `Fix Certificates.bat`, restart Excel. |
| Ribbon button missing | Close all Excel windows, run the launcher again. Use Insert → My Add-ins → Developer Add-ins if needed. |
| Starter workbook error | Do not reopen an old Recent item. Re-run the launcher; it creates a fresh runtime copy. |
| Port 3017 in use | Another bridge is running. Close it or change the port consistently in the manifest and `PORT`. |
| Pane blank | Close Excel, run the launcher again. If it repeats, run `Fix Certificates.bat`. |

## Limits

- Not a correctness guarantee. Review plans and results.
- Workbook content is untrusted; prompt injection can influence the model's answer or
  plan, though it cannot use tools.
- Structural edits and object changes are not add-in-undoable.
- The local audit log is metadata-only by default; prompt and response bodies require
  the explicit `AUDIT_CONTENT=full` opt-in and are not recommended for confidential
  workbooks.
- No AppSource, SSO, RBAC, DLP, or tenant administration.
- No web research, MCP, skills, or subagents in this hardened build.

To remove the add-in, close Excel and double-click
`Remove OpenCode Office Agent.bat`.
