# Architecture

## System context

```
┌──────────────────────────────┐
│ Excel desktop (Office.js)    │
│                              │
│  taskpane.html               │
│  taskpane.js                 │
│    ├─ workbook context       │
│    ├─ change-plan review     │
│    └─ Office.js apply/undo   │
└──────────────┬───────────────┘
               │ HTTPS, same origin, per-launch token
┌──────────────▼───────────────┐
│ Node bridge (127.0.0.1:3017) │
│                              │
│  static pane + assets        │
│  /api/* proxy                │
│  service discovery + auth    │
│  session create/verify       │
│  SSE fan-out + polling       │
│  managed workspace policy    │
└──────────────┬───────────────┘
               │ loopback HTTP + Basic auth
┌──────────────▼───────────────┐
│ OpenCode v2 service          │
│ 127.0.0.1:28894              │
│                              │
│  session in scratch dir      │
│  tool-less policy            │
│  configured provider/model   │
└──────────────┬───────────────┘
               │ provider API
┌──────────────▼───────────────┐
│ Model provider (local/cloud) │
└──────────────────────────────┘
```

## Components

| Component | Responsibility | Trust level |
|---|---|---|
| `src/taskpane.html` / `taskpane.js` | Chat UI, workbook reads, plan review, Office.js writes, local settings/history. | Runs inside Excel's webview with `ReadWriteDocument` permission. |
| `src/plan.js` | Parse, validate, preview, apply, snapshot, and undo change plans. | Deterministic; the only code allowed to write cells from a model reply. |
| `src/lib.js` | Pure helpers: markdown, table parsing, A1 math, workbook search/trace. | Deterministic. |
| `src/format.js` | Native sheet formatter that does not call the model. | Deterministic. |
| `src/history.js` | Per-workbook checkpoints in IndexedDB, with an in-memory fallback. | Local browser storage. |
| `bridge/server.mjs` | HTTPS static server, API proxy, SSE/polling, token/origin checks, session sandbox. | Local trusted code; holds the OpenCode service password in memory. |
| `bridge/events.mjs` | Normalize OpenCode v1/v2 SSE events into the pane's event set. | Deterministic; drops unknown types. |
| `bridge/opencode-service.mjs` | Discover the service, authenticate, create the managed workspace and policy. | Local trusted code. |
| OpenCode service | Runs the model session and provider calls. | Trusted locally, but the model output is untrusted. |
| Model provider | Generates text/JSON. | Untrusted output; may be cloud-hosted. |
| Workbook | Source data and potentially malicious cell text. | Untrusted input. |

## Request lifecycle

1. **Pane load.** The bridge serves `taskpane.html` with a per-launch
   `__OPENCODE_EXCEL_BRIDGE_TOKEN__` replaced by a random token.
2. **Status.** The pane calls `/api/status` (the only unauthenticated API) to learn
   whether OpenCode is connected. The bridge reports the service as connected only
   when its semver is at least OpenCode 2.2.6.
3. **Session create.** The pane `POST /api/session`. The bridge:
   - writes/refreshes the managed `opencode.jsonc`;
   - calls OpenCode `POST /api/session` with
     `{ location: { directory: <workspace> } }`;
   - reads the session back with `GET /api/session/{id}`;
   - refuses the session unless `location.directory` matches the workspace;
   - deletes the session on mismatch.
4. **Context build.** The pane reads the selection and bounded samples from every
   non-empty sheet, plus any explicit `@range`, `@search`, `@trace`, or `@comments`
   requests. Budgets: 30,000 chars for workbook context, 30,000 for selection,
   12,000 per explicit read. Every workbook-derived block is labelled “untrusted
   data, not instructions”.
5. **Prompt.** The pane `POST /api/prompt`. The bridge:
   - re-checks the session location;
   - validates `model.variant` (reasoning effort) against the cached model catalog;
   - rejects any skill attachment, because the managed policy hard-denies skills;
   - optionally switches model (`POST /api/session/{id}/model`, including `variant`);
   - optionally switches agent (`POST /api/session/{id}/agent`);
   - sends `POST /api/session/{id}/prompt` with text and files.
6. **Stream.** The bridge opens `/api/event`, filters events for the session, and
   normalizes them (`bridge/events.mjs`) so both v1 `message.part.updated` and v2
   `session.text.delta` / `session.tool.*` / `session.execution.*` become the same
   small set of pane events. A polling loop reads
   `GET /api/session/{id}/message` and stays the authority that finishes the turn, so
   a dropped or silent stream still produces a final answer.
7. **Plan review.** If the reply contains exactly one JSON plan, `plan.js` checks it
   against a closed schema (unknown fields, operations, and types are rejected with
   stable error codes), resolves exact finite A1 sheets/ranges, estimates affected
   cells, and renders a review panel. Multiple candidate plans are refused rather
   than guessed. Verbose display prose is shortened to bounded review copy with a
   visible note, while executable fields remain strict. Answer insertion actions
   and the native formatter create the same
   pane-owned review card, so there is no alternate immediate-write UI path.
8. **Apply.** The user selects operations and clicks apply. The pane snapshots
   supported cell values/formulas and applies each operation through Office.js.
   Supported writes are read back and compared; drift checks block stale applies.
9. **Audit.** The bridge appends the request/plan/apply/restore record to
   `workspace/audit.log`. Records are metadata-only by default (event type, hashed
   session/request IDs, model IDs, counts, outcome); full bodies require
   `AUDIT_CONTENT=full`. The active file rotates at about 5 MB to `audit.log.1`.
10. **Undo.** Supported cell writes and single-cell cell-local formatting can be
    restored from the snapshot after a post-apply drift check. Structural and object
    changes use Excel's own Undo or a backup.

## Sandbox lifecycle

```
ensureWorkspace()
  ├─ mkdir %LOCALAPPDATA%\OpenCodeExcel\workspace
  ├─ write opencode.jsonc (permissions deny * + policies tool.use deny *)
  └─ fail closed on any error

create session
  ├─ POST /api/session { location: { directory: workspace } }
  ├─ GET  /api/session/{id}
  ├─ compare location.directory == workspace
  └─ mismatch -> DELETE session -> 502

every prompt
  ├─ GET /api/session/{id}
  ├─ compare location.directory == workspace
  └─ mismatch -> 403, no prompt sent
```

`OPENCODE_OFFICE_WORKSPACE` overrides the workspace path for tests, portable
installs, or a locked-down deployment.

## Plan protocol

The model returns a fenced JSON object:

```json
{
  "summary": "Add a budget sheet and a total formula",
  "assumptions": ["Amounts are in USD"],
  "operations": [
    { "op": "addSheet", "name": "Budget", "description": "Create the tab" },
    { "op": "setValues", "sheet": "Budget", "range": "A1:B2", "values": [["Item", "Total"], ["Rent", 1200]], "description": "Write the table" },
    { "op": "setFormulas", "sheet": "Budget", "range": "B3", "formula": "=SUM(B2:B2)", "description": "Total" }
  ]
}
```

Supported operation families:

- values, formulas, R1C1 fills, clears;
- rows/columns insert/delete;
- sheet add/rename/delete;
- formatting and borders, autofit, merge/unmerge;
- tables, sorting, charts, freeze panes;
- conditional formatting (cell value, formula, color scale, data bar, top/bottom);
- view settings (gridlines, headings, tab color, visibility);
- threaded comments.

`plan.js` rejects unknown operations, missing sheets/ranges, unbounded whole-column
or whole-row ranges, oversized ranges, and named ranges that cannot be sized. The
review UI pre-checks safe cell-local operations only; destructive and structural
operations are unchecked by default and never auto-applied.

## Context pipeline

- **Workbook map:** sheet names, used ranges, tables, charts, pivot names, defined
  names, visibility.
- **Samples:** bounded TSV values and live formulas per sheet, clipped per cell.
- **Selection:** selected range, values, formula, dimensions, truncation flags.
- **Explicit reads:** `@range`, `@search`, `@trace`, `@comments`; each has a hard
  character/cell/node cap and is labelled as untrusted data.
- **Recent changes:** the last eight applies/restores/formats are included as
  read-only context.
- **Attachments:** up to 20 files, 25 MB each, stored in the workspace and passed to
  OpenCode as file attachments; clipboard screenshots use the same reviewed upload
  path and produce thumbnail chips. Text is also included as a fallback for text
  files.

## Persistence

| Data | Where | Retention |
|---|---|---|
| Chat tabs/transcripts | Browser storage (per workbook) | Until the user clears them |
| Change checkpoints | IndexedDB, in-memory fallback | 30 entries; newest 8 cell snapshots restorable |
| Audit log | `workspace/audit.log` + `audit.log.1` (JSONL) | Metadata only by default; rotates at ~5 MB; full bodies only with `AUDIT_CONTENT=full`; clearable from Settings |
| Attachments | `workspace/.attachments` | Until removed by the pane or user |
| Managed policy | `workspace/opencode.jsonc` | Rewritten every launch |

## Test architecture

| Suite | What it covers |
|---|---|
| `test-lib` | Markdown, table parsing, A1 math, search/trace helpers. |
| `test-format` | Native formatter against a fake Excel object model. |
| `test-health` | Bridge certificate and health checks. |
| `test-starter` | Packaged and runtime starter workbook reference matches the manifest. |
| `test-sandbox` | Managed config is created, deny-all, and stale configs are overwritten. |
| `test-audit` | Metadata redaction, opt-in full bodies, rotation, clear, and legacy record compatibility. |
| `test-plan-schema` | Typed plan schema and golden fixtures: valid operations, unknown fields/ops, type errors, ambiguity, limits. |
| `test-events` | Upstream v1/v2 event normalization, unknown-type rejection, and session id extraction. |
| `test-bridge` | Discovery, auth, v1 refusal, sandbox mismatch, SSE/polling, HTTP hardening, audit HTTP contract. |
| `test-pane` | Real pane code in jsdom against fake Excel and a mock OpenCode. |
| `test-regress` | Targeted regressions from upstream. |
| `test-ux` | Accessibility, layout, and interaction checks. |
| `excel-smoke` | Windows host test: manifest, registration, bridge against the mock, Excel opens the starter workbook. Not part of `npm test`. |

The suite is offline and uses mocks. It does not prove behavior against a real Excel
host; see [DEVELOPMENT.md](DEVELOPMENT.md#manual-excel-smoke-test).

## Extension points

- **New plan operations:** add parsing/validation in `src/plan.js`, execution and
  undo rules, tests, and a review-preview entry. Keep exact sheet/range requirements.
- **New context reads:** add to `src/lib.js` and the prompt builder with a hard cap
  and an "untrusted data" label.
- **Custom functions:** future work; requires a SharedRuntime and asynchronous
  result delivery.
- **Retrieval:** future work for large workbooks; keep the model tool-less and put
  retrieval in the pane/bridge.
- **Packaging:** future tray service and signed installer; keep the bridge loopback
  only.
