# Working notes

**Setup date:** 2026-12-03
**Folder:** `C:\Projects\openCode office agent`
**Baseline:** `analystsandeep/opencode-excel-addon` v1.2.0, commit `71fb0b1` (MIT)
**Fork version:** 0.1.8

## What changed from upstream

### Product identity

- Package `opencode-office-agent`, version `0.1.8`.
- Manifest display name/provider `OpenCode Office Agent`, new GUID
  `6fb8aa46-7a24-41b4-9012-779b8e219461`, manifest version `1.0.0.0` (Office's
  validator requires >= 1.0.0.0; product semver is `0.1.8`).
- Bridge port `3017` (upstream used `3000`).
- Starter workbook renamed to `OpenCode Office Agent.xlsx`; its embedded reference
  was synced to the new manifest.
- Launcher/remove/certificate `.bat` files renamed and reworded.
- Added `npm run sync:starter` to keep the bundled workbook in sync after manifest
  changes.

### Security

- Managed workspace config now has:
  - `permissions: [{ action: "*", resource: "*", effect: "deny" }]`
  - `policies`: hard deny for `tool.use`, `mcp.use`, `skill.use`, `websearch.use`.
- The config is rewritten every launch; stale allow configs cannot survive.
- Workspace creation fails closed (no `process.cwd()` fallback).
- Session creation only uses v2 `location.directory`; no `{}`/v1 fallback.
- The bridge reads the session back and refuses a location mismatch.
- The bridge re-checks the session location before every prompt.
- Agent selection now calls `POST /api/session/{id}/agent`; a rejected agent fails
  the prompt instead of silently running a broader agent.
- `/api/agents` filters to visible `primary`/`all` agents.
- Removed the “Web research” quick action because web tools are denied.
- Test workspaces are isolated with `OPENCODE_OFFICE_WORKSPACE`.
- Added `test-sandbox` and sandbox-escape tests; v1 is now expected to be refused.
- Audit records are metadata-only by default (event type, timestamp, hashed
  session/request IDs, model IDs, counts, outcome, byte/char counts). Prompt and
  response bodies require `AUDIT_CONTENT=full`.
- `audit.log` rotates at about 5 MB to `audit.log.1`; at most two files are kept.
- Added `DELETE /api/audit` and a **Clear audit log** action with confirmation.

### Documentation

- Rewrote `README.md`.
- Added `docs/AUDIT.md`, `ARCHITECTURE.md`, `SECURITY-MODEL.md`, `DEVELOPMENT.md`,
  `ROADMAP.md`, `DECISIONS.md`, and this file.
- Added `AGENTS.md`, `CHANGELOG.md`, `NOTICE.md`, `.env.example`, `.editorconfig`,
  and VS Code workspace files.

## Current state

- `npm run test:sandbox`: 9/9.
- `npm run test:audit`: 55/55.
- `npm run test:events`: 42/42.
- `npm run test:plan-schema`: 97/97.
- `npm run test:bridge`: 133/133.
- `npm run test:starter`: 7/7.
- `npm run test:pane`: all pane tests passed.
- Full `npm test`: passed. Key counts: `test-bridge` 133/133, `test-audit` 55/55,
  `test-events` 42/42, `test-plan-schema` 97/97, `test-sandbox` 9/9,
  `test-starter` 7/7, `test-pane` all passed, `test-regress` 16/16, `test-ux`
  23/23, plus the unit and formatter suites.
- `npm run verify`: passed (tests + manifest validation).
- `npm run smoke:excel`: 15/15 on Windows 11 with Excel 16.0.20625 (x64). Covers
  registration and launch only.
- `office-addin-dev-certs` 3.0.1: `npm audit` reports 0 vulnerabilities and the
  `applicationinsights` telemetry client is gone from the runtime tree.
- Current branch: `main`.
- The add-in registers and launches with a real Excel 16 host; task-pane
  interaction is still verified manually (`docs/DEVELOPMENT.md`).

The baseline commit uses a local placeholder Git identity (`Robert
<robert@localhost>`) because this machine has no global `user.name`/`user.email`.
Set your real identity and amend before publishing:

```powershell
git config user.name "Your Name"
git config user.email "you@example.com"
git commit --amend --reset-author
```

The repo has an `upstream` remote to the original project for reference. Add your own
`origin` when you create the hosting repository.

## First five tasks for the IDE

1. **Run the app against your OpenCode + Excel.**
   `npm run dev`, `npm run sideload`, open the starter workbook. Confirm the ribbon
   button, session location, and a simple read-only question.
2. **Run the manual smoke test** in `docs/DEVELOPMENT.md`. Record failures in
   `docs/NOTES.md` or a GitHub issue.
3. ~~**Redact audit bodies by default.**~~ Done: metadata-only v2 records,
   `AUDIT_CONTENT=full` opt-in, ~5 MB rotation to `audit.log.1`, and a confirmed
   **Clear audit log** action. See ADR-011.
4. ~~**Add v2 SSE handling.**~~ Done: `bridge/events.mjs` normalizes
   `session.text.delta`, `session.text.ended`, `session.tool.*`,
   `session.execution.*`, and the v1 shapes into pane-safe events; polling remains
   the completion authority. `MOCK_EVENT_PROTOCOL=v2` exercises the new path.
5. ~~**Write the typed plan schema.**~~ Done: `parsePlan` validates a closed schema
   with stable `E_*` codes, and `tools/fixtures/plans` plus
   `npm run test:plan-schema` cover every operation and the malformed, adversarial,
   oversized, and ambiguous cases. Remaining M2 work is the single `plan.apply` API
   and a live dry run.

## Open questions

- **Product name/trademark.** “OpenCode Office Agent” is a working title. Confirm
  whether you can use the OpenCode name for internal or public distribution; rename
  if not.
- **Target user.** Analyst? Finance team? Excel power user? The answer changes the
  allowed tool set, audit policy, and packaging.
- **Model policy.** Should the product allow cloud models by default, warn, or
  require an explicit opt-in? Current code allows whatever OpenCode exposes.
- **Distribution.** Internal sideload, internal catalog, or AppSource? AppSource
  certification is a large project.
- **Audit retention.** Storage is now size-bounded (about 10 MB across two files) and
  metadata-only by default. Should retention also be time-based, and is a central
  audit export needed?
- **Tool policy.** Is “no web research at all” acceptable for v1, or is a narrow
  allowlist (e.g., SEC/EDGAR or a company knowledge base) needed?
- **Formula correctness.** Do you need a deterministic evaluator, or is
  review + Excel recalculation enough for the first release?

## Known issues

- Pane interaction is not automated; the host smoke test stops at workbook launch.
- `plan.apply` is still split across `applyOps` and `snapshotCells`; the single
  precondition/postcondition API in M2 is not built yet.
- Dry-run impact estimation is review-only; ranges are not resolved against the
  live workbook before apply.
- `AUDIT_CONTENT=full` stores prompt and response bodies in plaintext by explicit
  operator opt-in; the default audit log stores metadata only.
- Audit retention is size-based, not time-based.
- `office-addin-dev-certs` is now v3: no `uuid`, no `applicationinsights` telemetry
  client, and `npm audit` is clean.
- Real-Excel automation covers host registration and launch only; pane interaction
  is still manual.
- The pane is a 139 KB single file; refactor before adding many features.
- The pane is now a 160 KB single file; refactor before adding many features.
- No code signing or update channel.
- The bridge token is not a local-process secret; same-user processes can read the
  pane HTML and the workspace.

## Useful commands

```powershell
cd "C:\Projects\openCode office agent"
npm install
npm run dev
npm run sideload
npm test
npm run test:sandbox
npm run test:bridge
npm run test:pane
npm run sync:starter
npm run verify
```

## How to resume with an AI coding agent

Tell it to read, in order:

1. `AGENTS.md`
2. `docs/SECURITY-MODEL.md`
3. `docs/ARCHITECTURE.md`
4. `docs/ROADMAP.md`
5. `docs/NOTES.md` (this file)

The invariants in `AGENTS.md` are not suggestions. Any change that relaxes the
sandbox or the review gate needs a decision record, a test, and a docs update.

## Folder map

```
C:\Projects\openCode office agent\
├─ AGENTS.md                  instructions for AI coding sessions
├─ README.md                  product overview and quick start
├─ CHANGELOG.md
├─ NOTICE.md                  upstream attribution
├─ manifest.xml               Office add-in manifest
├─ package.json
├─ Start OpenCode Office Agent.bat
├─ Remove OpenCode Office Agent.bat
├─ Fix Certificates.bat
├─ OpenCode Office Agent.xlsx  starter workbook
├─ bridge/
│  ├─ server.mjs
│  ├─ audit.mjs
│  └─ opencode-service.mjs
├─ src/
│  ├─ taskpane.html
│  ├─ taskpane.js
│  ├─ lib.js
│  ├─ plan.js
│  ├─ format.js
│  └─ history.js
├─ tools/
│  ├─ start.mjs
│  ├─ sync-starter.mjs
│  ├─ mock-opencode.mjs
│  ├─ mock-opencode-v1.mjs
│  └─ test-*.mjs
├─ docs/
│  ├─ AUDIT.md
│  ├─ ARCHITECTURE.md
│  ├─ SECURITY-MODEL.md
│  ├─ PRIVACY.md
│  ├─ DEVELOPMENT.md
│  ├─ ROADMAP.md
│  ├─ DECISIONS.md
│  └─ NOTES.md
├─ samples/audit-sample/       upstream demo fixture
└─ .vscode/                    recommended extensions, launch, settings
```
