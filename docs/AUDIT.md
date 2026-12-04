# Upstream audit — `analystsandeep/opencode-excel-addon` v1.2.0

**Audit date:** 2026-12-03
**Upstream tag:** `v1.2.0` (annotated tag; commit `71fb0b1`)
**License:** MIT
**Scope:** launcher, bridge, task-pane code, manifest, CI, tests, starter workbook,
release metadata, and dependencies.

## Verdict

No evidence of malicious code was found. The project is source-only, local-first,
and more defensively written than most new repositories. It is **not** ready to be
trusted with confidential workbooks because it is a brand-new solo project, its
security documentation overstates what the code enforces, and several fail-open
paths existed.

This fork keeps the useful Office.js plumbing and replaces the weak parts: the
workspace is now hard-denied every tool, session creation fails closed, the session
location is verified before every prompt, and agent selection actually switches the
session agent.

## What checked out

| Area | Observation |
|---|---|
| Release artifacts | No binaries. GitHub's auto-generated source archives only. |
| Starter workbook | `.xlsx` contains workbook, sheet, and webextension metadata; no macros, no external links. |
| Runtime network | The add-in's own code talks only to the local OpenCode service and `localhost`. No telemetry or third-party API calls. The launcher contacts npm/nodejs.org during setup only. |
| Bridge exposure | Binds `127.0.0.1`; checks `Host` and browser `Origin`; requires a per-launch token for all API routes except `/api/status`. |
| Pane isolation | CSP: `default-src 'self'`, `connect-src 'self'`, scripts limited to self plus `appsforoffice.microsoft.com`. |
| Write path | Reviewable JSON plans, per-operation selection, destructive operations unchecked by default, read-only mode, bounded snapshots. |
| Tests | 62/65 checks passed on the audit machine. The 3 failures were the suite colliding with a real OpenCode service on a default test port, not a functional failure. |
| Dependencies | One runtime dependency, Microsoft's `office-addin-dev-certs` v3. `npm audit --omit=dev`: no vulnerabilities. v3 no longer pulls the `applicationinsights` telemetry client. |

## Findings

### F1 — The documented read-only agent was not applied (high impact, correctness)

The task pane created sessions with an empty body and sent the selected agent only
as `agents: [{ name }]` in the prompt body. OpenCode's own schema describes that
field as an **@-mention**: *"Only the @name in text reaches the model; this records
which agent it names and doesn't change the session's own agent."* The README also
suggested `mode: "subagent"`, which cannot be a session's primary agent.

Result: the extra read-only agent described in the setup guide was never active.
Only the workspace project config applied.

**Fix in this fork:** the bridge calls `POST /api/session/{id}/agent` before a prompt
and fails the prompt if the switch fails. The agent list is filtered to visible
`primary`/`all` agents.

### F2 — The sandbox denied only shell and edit (high impact, security)

The managed workspace config was:

```jsonc
"permissions": [
  { "action": "shell", "resource": "*", "effect": "deny" },
  { "action": "edit",  "resource": "*", "effect": "deny" }
]
```

`read`, `glob`, `grep`, `webfetch`, `websearch`, MCP tools, `skill`, `subagent`, and
`execute` remained allowed. `external_directory` defaulted to allow. Workbook cells
are untrusted input, so a prompt-injection cell could ask the model to read a local
file and exfiltrate it through a web tool without using a shell.

**Fix in this fork:** a hard `tool.use: *` deny policy plus `mcp.use`, `skill.use`,
and `websearch.use` denials. Policies run after agent rules, so a custom agent cannot
re-enable a tool. Permissions also deny all as defense in depth.

### F3 — Fail-open workspace and session creation (high impact, security)

Three paths bypassed the managed workspace:

1. `ensureWorkspace()` caught creation errors and returned `process.cwd()`.
2. Session creation tried `location.directory`, then retried with `{}` (the server's
   default directory).
3. The v1 fallback created sessions with no location at all.

In those cases the workspace `opencode.jsonc` was not loaded, so even the shell/edit
deny was absent.

**Fix in this fork:** workspace creation throws; session creation only accepts v2
`location.directory`; the bridge reads the session back and refuses it if the
location does not match. The location is checked again before every prompt. v1
sessions are refused.

### F4 — New, unproven, and unsigned (medium impact, trust)

- Repository created 2026-10-28; 12 commits; one author; 0 stars/forks.
- Commits and the release tag are unsigned.
- No independent security review.
- The 92/100 audit in the README is a self-generated demo of a demo workbook, not
  evidence about the add-in.
- Not an official OpenCode/Anomaly project.

This is not evidence of bad intent. It is a reason to treat the project as a
prototype and to verify the security claims yourself.

### F5 — Local data handling needs a policy (medium impact, privacy)

- `workspace/audit.log` stores prompts and model responses in plaintext JSONL.
  **Fixed in this fork:** records are metadata-only by default, rotate at about
  5 MB, and can be cleared from Settings; see
  [SECURITY-MODEL.md](SECURITY-MODEL.md).
- Workbook samples are sent to whichever model provider is selected in OpenCode.
  "Local" means no hosted add-in backend, not "no cloud model".
- The bridge token is injected into the task-pane HTML, which any local process can
  fetch. It is a browser-origin boundary, not a local-process secret. A local process
  can also read the OpenCode service password from disk.

**Follow-up for the product:** redact audit bodies by default, rotate logs, and
document provider data handling. **Done in this fork:** metadata-only default,
`AUDIT_CONTENT=full` opt-in, rotation, and a clear action. Do not treat the bridge
token as a secret against local processes.

### F6 — v2 streaming compatibility (closed)

The bridge's SSE handler originally expected only v1-style `message.part.updated`
events, so OpenCode v2 text arrived through polling instead of streaming.
`bridge/events.mjs` now normalizes both protocols (`session.text.delta`,
`session.text.ended`, `session.tool.*`, `session.execution.*`, plus the v1 shapes)
into a small set of pane-safe events; unknown upstream types are dropped. The mock
can emit the v2 protocol with `MOCK_EVENT_PROTOCOL=v2`, and `npm run test:events`
plus the bridge v2 scenario cover the mapping. Polling remains the completion
authority, so a dropped or silent stream still finishes the turn.

## Recommendation

Use the upstream project as a reference, not as a dependency. This fork starts from
its Office.js/plan code but treats the security model as ours:

- tool-less by default;
- v2-only sessions in a managed workspace;
- fail closed;
- verify the location on every turn;
- keep the pane as the only actuator;
- review every write.

Before using real workbooks, complete the items in
[docs/SECURITY-MODEL.md](SECURITY-MODEL.md#open-items) and run the manual Excel
smoke test in [docs/DEVELOPMENT.md](DEVELOPMENT.md#manual-excel-smoke-test).
