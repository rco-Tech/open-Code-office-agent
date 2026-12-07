# OpenCode Office Agent

A local, review-first Excel agent. The model plans; the task pane applies.

> **Status: v0.1.8 — hardened baseline, pre-alpha.** This is a product fork of
> [`analystsandeep/opencode-excel-addon`](https://github.com/analystsandeep/opencode-excel-addon)
> v1.2.0 (MIT). The Office.js plumbing, workbook context, change-plan executor, and
> test harness come from that project. The security model, session handling, and
> product direction are ours. See [NOTICE.md](NOTICE.md) and [docs/AUDIT.md](docs/AUDIT.md).

## What it is

An Excel task pane that talks to your local OpenCode service. It sends a bounded
sample of the workbook to the model, receives either an answer or a structured
JSON change plan, shows the exact sheets and ranges involved, and applies only the
operations you approve through Office.js.

The model never gets direct access to Excel or the filesystem. In this build it is
deliberately **tool-less**: it cannot read files, run shell commands, browse the
web, launch subagents, use MCP tools, or execute code. The task pane is the only
actuator.

```
Excel task pane (Office.js)              Node bridge                    OpenCode v2
https://localhost:3017/taskpane.html  -> https://localhost:3017  ->  127.0.0.1:28894
reads/writes cells via Excel.run        discovers the service,        your configured
streams answers over SSE                holds the password,           provider/model
                                        enforces the sandbox
```

## Security model at a glance

- **Loopback only.** The bridge binds `127.0.0.1` and checks the `Host` and browser
  `Origin` headers.
- **Per-launch token.** Every API call except `/api/status` needs a random token
  injected into the pane HTML.
- **Managed scratch workspace.** Sessions are created in
  `%LOCALAPPDATA%\OpenCodeExcel\workspace` with a generated `opencode.jsonc`.
- **Version-gated policy.** The bridge refuses OpenCode versions below **2.2.6**,
  so an older service cannot silently ignore the hard policy actions.
- **Hard tool deny.** The workspace config installs a `tool.use: *` policy plus
  `mcp.use`, `skill.use`, and `websearch.use` denials. Policies run after agent
  rules, so a custom agent cannot re-enable a tool.
- **Fail closed.** If the workspace cannot be created, or OpenCode does not honour
  `location.directory`, the bridge refuses to create a session. It also re-checks
  the session location before every prompt.
- **Review before write.** Destructive and structural operations are unchecked by
  default. Model plans, answer insertion actions, and the native **Format sheet**
  action all converge on the same explicit review card. Read-only mode disables
  apply entirely.
- **Private-by-default audit.** Requests, plans, applies, and restores are appended
  to `workspace/audit.log` as metadata-only JSONL: event type, hashed session/request
  IDs, model IDs, counts, outcome, and byte/character counts. Prompt and response
  bodies require explicit `AUDIT_CONTENT=full`. The log rotates at about 5 MB and
  can be cleared from Settings.

The full threat model and non-goals are in [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## What works in v0.1

- Chat with the models configured in OpenCode, with a model selector and safe
  free-model fallback.
- Bounded workbook context (all sheets, selected range, `@Sheet`, `@range`,
  `@search`, `@trace`, `@comments`).
- Paste screenshots or attach files directly in the composer. Image attachments
  remain explicit chips until the user sends or removes them.
- Reviewable JSON plans for values, formulas, fills, formatting, tables, charts,
  rows/columns, sheets, sorting, freeze panes, conditional formatting, comments,
  and view settings.
- A Copilot-style context manifest, live agent progress, inline plan review, and
  persistent apply/undo feedback. Malformed plans are shown as actionable review
  errors rather than raw JSON.
- Cell-level snapshots and undo for supported writes; drift checks before apply
  and undo.
- Native **Format sheet** action that does not call the model and still requires
  review before it can rewrite or reshape a worksheet.
- Per-workbook chat tabs, slash commands, local audit log, read-only mode.

## Intentionally off in the hardened baseline

These are documented product decisions, not bugs:

- Shell, file edit, file read, glob, grep, web fetch, web search, MCP tools,
  skills, subagents, image generation, and Code Mode execution.
- Any provider-side tool use. The model can only return text or a JSON plan.
- Excel on the web (it cannot reach `127.0.0.1`) and non-desktop hosts.
- AppSource distribution, SSO, RBAC, DLP, and tenant administration.

To enable a tool later, add a narrow `tool.use` allow after the deny in
`bridge/opencode-service.mjs` and add a matching threat-model note. Do not widen the
default.

## Requirements

| Requirement | Notes |
|---|---|
| Windows 10/11 | The one-click launcher is Windows-only. The bridge and pane are portable. |
| Excel 2019, 2021, or Microsoft 365 desktop | Excel on the web cannot reach localhost. |
| Node.js 20.19+, 22.13+, or 24+ | Required by the test toolchain; Node 24 recommended. |
| OpenCode v2.2.6+ | `tool.use`, `mcp.use`, `skill.use`, and `websearch.use` policies. Tested against v2.4.3. |
| Edge WebView2 Runtime | Preinstalled on current Windows. |

## Quick start (development)

```powershell
cd "C:\Projects\openCode office agent"
npm install
npm run dev
```

Leave the bridge window open. In a second terminal:

```powershell
npm run sideload
```

Open Excel. The **OpenCode** button appears on the Home tab. Use the bundled
`OpenCode Office Agent.xlsx` starter workbook if the button does not appear, or
run `Start OpenCode Office Agent.bat` for the one-click launcher.

The first run generates and trusts a localhost development certificate through
Microsoft's `office-addin-dev-certs`. Accept the prompt if Windows asks.

The repo has an `upstream` remote pointing at the original project for reference.
There is no `origin`; add one when you create the hosting repository.

## Project layout

```
bridge/server.mjs             HTTPS static server, API proxy, SSE, session sandbox
bridge/opencode-service.mjs   service discovery, auth, managed workspace + policy
bridge/audit.mjs              metadata-only audit storage, rotation, clear
src/taskpane.html             task-pane shell
src/taskpane.js               chat, context, plans, review, audit, settings
src/lib.js                    pure helpers (markdown, tables, A1, search/trace)
src/plan.js                   plan parsing, validation, preview, apply, snapshots
src/format.js                 native Excel.js sheet formatter
src/history.js                per-workbook checkpoints in IndexedDB
tools/start.mjs               one-click launcher behind the .bat files
tools/mock-opencode.mjs       offline v2 mock used by the tests
tools/test-*.mjs              unit, bridge, pane, formatter, sandbox tests
docs/                         architecture, security, audit, roadmap, decisions
samples/audit-sample/         upstream demo audit output (fixture data)
```

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start the bridge on `https://localhost:3017`. |
| `npm run sideload` | Register `manifest.xml` with Excel. |
| `npm run unsideload` | Remove the add-in registration. |
| `npm run validate` | Validate the Office manifest. |
| `npm test` | Run all offline test suites. |
| `npm run test:bridge` | Discovery, auth, sandbox, SSE, HTTP hardening, audit API. |
| `npm run test:pane` | Real pane code in jsdom against a fake Excel + mock OpenCode. |
| `npm run test:sandbox` | Managed workspace config is created and cannot go stale. |
| `npm run test:audit` | Metadata redaction, full opt-in, rotation, and clear. |
| `npm run verify` | `npm test` + manifest validation. |

The suite runs offline with mock services. It does not prove behavior against a
real Excel host; see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for the manual
smoke test and known gaps.

## Documentation

- [AGENTS.md](AGENTS.md) — instructions and invariants for AI coding sessions.
- [docs/AUDIT.md](docs/AUDIT.md) — what we found in the upstream project.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, data flow, plan protocol.
- [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md) — trust boundaries and guarantees.
- [docs/PRIVACY.md](docs/PRIVACY.md) — what leaves the machine and what stays local.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — IDE setup, debugging, Excel sideloading.
- [docs/ROADMAP.md](docs/ROADMAP.md) — milestones from baseline to product.
- [docs/DECISIONS.md](docs/DECISIONS.md) — why the baseline is tool-less and v2-only.
- [docs/NOTES.md](docs/NOTES.md) — working notes and open questions.

## License and attribution

MIT. The upstream project is MIT-licensed; its copyright notice is preserved in
[LICENSE](LICENSE) and the attribution is in [NOTICE.md](NOTICE.md).

"OpenCode" is the name of the upstream open-source coding agent. This project is
not affiliated with or endorsed by the OpenCode project or Anomaly. The name is a
working title; rename before public distribution if trademark clearance requires it.
