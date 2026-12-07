# Decisions

Short architecture decision records. Add one for any change that affects the trust
boundary, the session lifecycle, or the write path.

## ADR-001 — Tool-less model by default

**Status:** accepted (2026-12-03)

**Context:** The upstream workspace denied only `shell` and `edit`. OpenCode still
allowed `read`, `webfetch`, `websearch`, MCP tools, skills, subagents, and Code Mode.
Workbook cells are untrusted input, so prompt injection could exfiltrate local files
without a shell.

**Decision:** The managed workspace denies every tool with a hard `tool.use: *`
policy, plus `mcp.use`, `skill.use`, and `websearch.use` denials. The model receives
bounded workbook context and returns text/JSON only. The pane applies writes.

**Consequences:** Web research, MCP, skills, and subagents are off by default. Any
future tool allow is a product/security decision with a narrow policy rule, a threat
note, and a test. This is the main product boundary.

## ADR-002 — Require OpenCode v2 for sandboxed sessions

**Status:** accepted (2026-12-03)

**Context:** The upstream code fell back to `POST /session` without a location when
v2 session creation failed. On v1, the workspace policy is not applied, so the
session runs in the service's working directory with the user's global config. That
is fail-open.

**Decision:** Create sessions only through `POST /api/session` with
`location: { directory: workspace }`. Read the session back and refuse it on a
mismatch. Refuse v1 sessions with a clear error.

**Consequences:** OpenCode v2.2.6+ is required. The product loses v1 compatibility;
that is acceptable because v1 cannot enforce the sandbox.

## ADR-003 — Managed workspace is rewritten every launch

**Status:** accepted (2026-12-03)

**Context:** The upstream code wrote `opencode.jsonc` only if it did not exist. A
stale or edited config could outlive a security upgrade.

**Decision:** `ensureWorkspace()` writes the managed config on every bridge start.
Customisation belongs in code or a separate reviewed layer.

**Consequences:** Users cannot persistently edit the managed config. That is
intentional for the baseline. A future “advanced policy” feature must preserve the
hard deny or be a separate, clearly labelled mode.

## ADR-004 — Bridge is the security boundary; pane is the actuator

**Status:** accepted (2026-12-03)

**Context:** Office.js runs in the pane, so the pane needs workbook access. The model
must not. A local bridge is needed for CORS, auth, service discovery, and SSE
resilience.

**Decision:** The bridge owns service discovery, credentials, session creation,
location verification, token/origin checks, and SSE/polling. The pane owns workbook
reads, plan review, Office.js writes, snapshots, and audit events.

**Consequences:** The bridge is trusted local code and must stay small and reviewed.
The model never gets an Excel handle. A compromised bridge is equivalent to a
compromised local user account.

## ADR-005 — Review-first JSON plans

**Status:** accepted (2026-12-03)

**Context:** Letting a model write cells directly is unsafe and hard to audit. A
chat-only assistant cannot deliver agentic workbook changes.

**Decision:** The model returns a structured plan. `src/plan.js` validates exact
sheets/ranges, caps affected cells, pre-checks only safe cell-local operations, and
requires explicit approval for destructive/structural changes. Supported writes get
snapshots and drift checks.

**Consequences:** The model must follow a protocol; malformed plans fail closed. The
UX has an extra review step, intentionally. A future typed schema replaces the
free-form JSON without changing the review model.

## ADR-006 — Product rename and port 3017

**Status:** accepted (2026-12-03)

**Context:** Running the upstream and the fork side by side would collide on the
manifest identity, starter workbook, and port 3000.

**Decision:** Use a new manifest GUID, product name, package name, starter workbook
name, and default port 3017. Keep the internal `opencode-excel-*` token names for now
to minimize churn; rename them in a later compatibility pass.

**Consequences:** The fork can be sideloaded alongside the upstream add-in. Changing
the manifest ID or version requires `npm run sync:starter`.

## ADR-007 — No web research in the hardened baseline

**Status:** accepted (2026-12-03)

**Context:** The upstream UI offered a “Web research” quick action, but the hardened
workspace denies `webfetch`/`websearch`. Leaving the button would produce a broken or
hallucinated experience.

**Decision:** Remove the quick action from v0.1. A future research feature must use a
narrow `tool.use` allow (specific domains or a dedicated search tool), a clear data
flow, and a test.

**Consequences:** Users who need web research must use a separate browser or wait for
a reviewed feature.

## ADR-008 — Preserve upstream attribution

**Status:** accepted (2026-12-03)

**Context:** The fork is derived from an MIT project.

**Decision:** Keep the MIT license text and add `NOTICE.md` naming the upstream
repository, version, commit, and license. New work is copyright its contributors.

**Consequences:** Redistribution must include the license and notice. The upstream
name is not a trademark grant; rename before public distribution if needed.

## ADR-009 — `OPENCODE_OFFICE_WORKSPACE` override

**Status:** accepted (2026-12-03)

**Context:** Tests and portable installs need a workspace path that does not touch
the user's real `%LOCALAPPDATA%`.

**Decision:** `workspaceDir()` honours `OPENCODE_OFFICE_WORKSPACE` and resolves it to
an absolute path. Tests set it to a temp directory.

**Consequences:** The override is a trust boundary input. Do not let an untrusted
workbook or model control environment variables. Document it as an operator setting.

## ADR-010 — Agent selection uses the session agent endpoint

**Status:** accepted (2026-12-03)

**Context:** The upstream prompt body sent `agents: [{ name }]`, which OpenCode treats
as an @-mention, not a session agent switch. The README's `mode: "subagent"` example
also cannot be a session's primary agent.

**Decision:** The bridge calls `POST /api/session/{id}/agent` before prompting and
fails the prompt if the switch fails. The agent list is filtered to visible
`primary`/`all` agents. The docs use `mode: "primary"` or `"all"`.

**Consequences:** Agent selection is real. A rejected agent is an error, not a silent
fallback to a broader agent. The workspace policy still denies all tools even if the
selected agent has allow rules.

## ADR-011 — Metadata-only audit log with bounded rotation

**Status:** accepted (2026-12-04)

**Context:** v0.1.0 wrote full prompts, model responses, plans, cell values, sheet
names, ranges, and attachment names to `workspace/audit.log` in plaintext and never
rotated it. That made the local audit trail a second copy of confidential workbook
content and an unbounded disk consumer.

**Decision:** The bridge stores metadata-only v2 records by default: event type,
timestamp, SHA-256-derived session/request IDs, provider/model IDs, operation/result
counts, success/failure, and character/byte counts. Bodies are written only when the
operator sets `AUDIT_CONTENT=full`. The active file rotates to `audit.log.1` at 5 MB
(`AUDIT_MAX_BYTES`), only two files are kept, and a single record is capped at
256 KB. `DELETE /api/audit` and the pane's **Clear audit log** action remove both
files after confirmation. Pre-v2 records remain readable and are not rewritten.

**Consequences:** Debugging a failed turn no longer shows the prompt or response
unless full mode is explicitly enabled. That is the intended tradeoff. Full mode is
documented as unsafe for confidential workbooks. Rotation is size-based, not
time-based; time-based retention and central audit export remain future work.

## ADR-012 — Every pane write uses the review path

**Status:** accepted (2026-12-07)

**Context:** Valid model plans used the review panel, but pane-owned answer
actions could insert text, tables, or formulas immediately, and the deterministic
**Format sheet** action could reshape a worksheet without a review step. The
different paths made “the pane reviews before it writes” true only for model JSON,
not for every user-visible write affordance.

**Decision:** All workbook writes exposed in the pane converge on an inline review
card before `Office.js` execution. Model answer actions become
**Review insert/table/formula** actions; the native formatter becomes one explicitly
unchecked destructive action with its scope and non-atomic nature stated. The
review records the worksheet name, and every formatter batch re-resolves that
worksheet instead of following later active-sheet changes. Ordinary plan ranges
must be finite, worksheet-bounded A1 rectangles. Named and whole-axis
ranges remain available only when a structural operation explicitly normalizes
them to whole rows or columns.

**Consequences:** The UI has one approval vocabulary and no immediate-write
bypass. Direct answer inserts are initially unchecked, mixed plans remain
conservative about undo, and native formatting invalidates older snapshots before
it runs. This is a write-path security fix and has pane regression coverage.
