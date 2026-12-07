# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
semantic versioning once it reaches 1.0.

## [Unreleased]

### Added

- Clipboard screenshots and images can be pasted directly into the composer. They
  appear as explicit thumbnail attachment chips, block Send until upload finishes,
  and are passed to the selected provider only with the next prompt.
- A Copilot-style task-pane interaction model: explicit context chips, visible
  agent progress, semantic chat tabs, inline change-review cards, and persistent
  apply/undo receipts.
- Actionable plan-error cards. Malformed or unbounded model plans no longer render
  raw JSON or expose insert/apply actions.
- Reasoning effort control. The composer shows an effort selector for any model
  that declares variants (`low`, `high`, `max`, …). The choice is stored per model
  and sent as `model.variant`; the bridge validates it against the OpenCode model
  catalog and rejects unknown values instead of letting them be silently ignored.
- Model entries that exist under more than one provider are labelled with their
  provider, and the default entry names its provider. OpenCode serves the same
  model id on a capped free tier and on the subscription tier; the two rows were
  previously identical in the dropdown.
- Automatic fallback now prefers the subscription tier (`opencode-go`), with
  GLM-5.3-Flash first, and only falls back to the capped free tier as a last
  resort. A model that already failed in the session is never retried, so a
  broken model cannot be picked twice.
- Usage-cap errors name the cause and point at the subscription provider instead of
  only repeating the provider message.

### Fixed

- Verbose display prose no longer invalidates an otherwise valid plan. Summaries,
  assumptions, and operation descriptions are bounded for review with an
  explicit note; executable schemas, ranges, values, and operations stay strict.
- The reasoning-effort control remains visible beside the model selector. It now
  resolves the default model's variants (the model dropdown's displayed default has
  an empty value), persists that choice per provider/model, and shows an explicit
  disabled **Model default** state when OpenCode reports no supported variants.
- The bridge now enforces the documented OpenCode 2.2.6+ minimum during discovery
  and every health refresh. Older or unversioned services, including a downgrade
  on the same endpoint, remain offline instead of relying on the user to avoid a
  policy-incompatible build.
- Plan range validation now rejects named ranges, whole-row/whole-column
  references, and out-of-bounds coordinates for ordinary cell operations while
  retaining explicit structural row/column edits.
- **Review insert**, **Review table**, **Review formula**, and **Format sheet** all
  open the same review card and cannot write before approval. This closes the
  immediate-write bypass used by pane-owned answer actions and the native formatter.
  Format sheet remains bound to the reviewed worksheet and now explains its
  non-atomic failure mode before and after apply.
- Plan-intent turns retain that intent through malformed responses and model
  read/continue rounds, so invalid JSON shapes cannot fall through into normal
  insert/table/formula actions.
- Skill attachments are rejected by the bridge and the skill selector is visibly
  disabled, matching the hard `skill.use: *` deny policy.
- A turn with no text yet now reports elapsed thinking time in both the transcript
  and the activity line. A provider that accepts a prompt and then emits nothing
  used to look identical to a busy model until the silence timer expired.
- Turns from thinking models were aborted mid-reasoning. The reconciler treated
  "no answer text yet" as "produced nothing" after 60 seconds and ended the turn,
  which killed the provider step (`Step interrupted`) before the model ever emitted
  a text part. Observed on `deepseek-v4.1-flash`, which produced 38,019 characters
  of reasoning and no answer. Reasoning is now counted as activity, and a silent
  turn is only declared after `EMPTY_TURN_GRACE_MS` (default 4 minutes).

## [0.1.8] — 2026-12-04

### Added

- Metadata-only audit records by default: event type, timestamp, SHA-256-derived
  session/request identifiers, model provider/id, operation and result counts,
  success/failure, and character/byte counts.
- `AUDIT_CONTENT=full` opt-in that stores the original audit payload. This is a
  privacy tradeoff and is not recommended for confidential workbooks.
- Audit rotation at about 5 MB (`AUDIT_MAX_BYTES`) from `audit.log` to
  `audit.log.1`; at most two files are kept and a single record is capped at
  256 KB.
- `DELETE /api/audit` and a **Clear audit log** action in pane settings with a
  confirmation prompt.
- `npm run test:audit` plus bridge and pane coverage for redaction, rotation,
  clear, and opt-in full content.
- OpenCode v2 SSE handling: `session.text.delta`, `session.text.ended`,
  `session.tool.*`, and `session.execution.*` are normalized alongside the v1
  `message.part.updated` shape, so streamed text arrives incrementally instead of
  only through polling. Unknown upstream event types are dropped, and polling still
  finishes the turn.
- `npm run test:events` and a mock `MOCK_EVENT_PROTOCOL=v2` mode that emits the v2
  event names.
- Typed plan schema: unknown document fields, unknown operation fields, unknown
  operations, and wrong value types are rejected with stable `E_*` codes before the
  review panel appears. Multiple candidate plans in one answer are refused.
- Golden plan fixtures and `npm run test:plan-schema` covering every operation plus
  malformed, adversarial, oversized, and ambiguous documents.
- `npm run smoke:excel` (`tools/excel-smoke.ps1`): a Windows-only host test that
  validates the manifest, registers the add-in, starts the bridge against the
  offline mock, and confirms desktop Excel opens the starter workbook. Registration
  and launch only; pane behavior remains manual.
- `.github/workflows/excel-smoke.yml` for a self-hosted Windows runner labelled
  `self-hosted`, `windows`, `excel`.
- Workbook samples, selections, and sheet metadata are labelled "untrusted data,
  not instructions" in the prompt, matching explicit reads and comments.
- Canary injection test: a cell that tells the model to call a local URL produces no
  request, and the prompt label appears before the cell text.
- Bridge-side prompt budgets: 200,000 characters, 20 attachments and 50 MB per
  prompt, plus 60 prompts per minute per session (429 with `Retry-After`).

### Changed

- `office-addin-dev-certs` 1.13.5 → 3.0.1. The certificate API the bridge uses is
  unchanged. The upgrade drops `uuid` and the `applicationinsights` telemetry
  client that the old `office-addin-usage-data` chain pulled in.

### Security

- `npm audit --omit=dev` now reports 0 vulnerabilities (was 4 moderate: `node-forge`
  and `uuid`).

### Changed

- Audit record format is v2. Pre-v2 records remain readable and are not rewritten.
- The pane now sends a per-turn request identifier; the bridge stores only its
  SHA-256-derived hash.

### Security

- Closed the `docs/SECURITY-MODEL.md` open item: audit bodies are no longer stored
  by default.
- Closed the v2 streaming open item: only whitelisted, normalized event types reach
  the pane; raw upstream event names are never forwarded.

## [0.1.0] — 2026-12-03

Product baseline forked from
[`analystsandeep/opencode-excel-addon`](https://github.com/analystsandeep/opencode-excel-addon)
v1.2.0 (commit `71fb0b1`, MIT). See `NOTICE.md`.

### Added

- Product identity: `opencode-office-agent`, manifest GUID
  `6fb8aa46-7a24-41b4-9012-779b8e219461`, manifest version `1.0.0.0` (Office
  technical version; product semver is `0.1.0`), starter workbook
  `OpenCode Office Agent.xlsx`, bridge port `3017`.
- Managed workspace policy: permissions deny all plus hard `tool.use: *`,
  `mcp.use: *`, `skill.use: *`, and `websearch.use: *` policies.
- Fail-closed workspace creation.
- v2-only session creation with `location.directory` and read-back verification.
- Per-prompt session-location verification.
- Working session agent selection via `POST /api/session/{id}/agent`; rejected
  agent switches fail the prompt.
- Agent list filtered to visible `primary`/`all` agents.
- `OPENCODE_OFFICE_WORKSPACE` override for tests and portable installs.
- `tools/test-sandbox.mjs` and sandbox-escape bridge tests.
- `tools/sync-starter.mjs` and `npm run sync:starter`.
- Documentation: audit, architecture, security model, development guide, roadmap,
  decisions, working notes, and `AGENTS.md`.
- VS Code workspace settings and launch configuration.

### Changed

- Rewrote `README.md` for the product and hardened security posture.
- Starter workbook embedded reference synced to the new manifest id/version.
- Test suite isolated from the real user workspace and a live OpenCode default port.
- v1 sessions are now refused; the bridge requires OpenCode v2.2.6+.
- Removed the “Web research” quick action because web tools are denied by policy.

### Security

- Fixed the upstream agent-selection bug where the selected agent was only an
  @-mention, not the session agent.
- Closed the fail-open paths that could run sessions outside the managed workspace.
- Closed the sandbox gap that allowed read/webfetch/websearch/MCP/skills/subagents.

### Known limitations

- OpenCode v2 SSE event names are not fully handled; polling recovers the answer
  (fixed in Unreleased).
- Audit log is plaintext and unbounded (fixed in Unreleased).
- `office-addin-dev-certs` carries moderate `node-forge`/`uuid` advisories
  (fixed in Unreleased).
- No real-Excel CI; manual smoke test required.
- No code signing or update channel.

## Upstream baseline

The upstream project's history and features are documented at
`analystsandeep/opencode-excel-addon` tag `v1.2.0`. Its MIT license and copyright
notice are preserved in `LICENSE`; attribution is in `NOTICE.md`.
