# Privacy notes

This is a technical description of data flows, not a legal privacy policy or a
GDPR/CCPA compliance statement.

## What leaves the machine

The add-in has no hosted backend and no telemetry of its own. The only outbound
traffic is:

1. **OpenCode provider calls.** The task pane sends a prompt to the local OpenCode
   service; OpenCode sends it to the model provider you selected. That prompt may
   include:
   - your question and standing instructions;
   - the selected cells;
   - bounded samples from every non-empty sheet (unless **Send workbook samples** is
     off);
   - explicit `@range`, `@search`, `@trace`, or `@comments` results you requested;
   - attachment text and file references;
   - recent change summaries.

   A cloud model provider receives this content. Its retention, training, and
   residency terms apply. Use a local model for confidential data.

2. **Setup downloads.** `npm install` contacts the npm registry. The launcher may
   open `nodejs.org` if Node is missing. These are setup-time, not workbook data.

3. **Microsoft certificate helper.** `office-addin-dev-certs` installs a localhost
   development certificate. It is Microsoft tooling with its own dependency tree.

## What stays local

- The bridge, task pane, plan executor, and Office.js writes.
- Chat transcripts in browser storage (per workbook, up to 20 tabs).
- Change checkpoints in IndexedDB (with an in-memory fallback).
- `workspace/audit.log` and `audit.log.1` — metadata-only by default. Prompt and
  response bodies are stored only when the operator explicitly sets
  `AUDIT_CONTENT=full`.
- Attachments, including clipboard screenshots, in `workspace/.attachments` (up
 to 25 MB each). A pasted image is not read continuously from the clipboard; it
 becomes an explicit attachment copy and is sent only with a subsequent prompt.
- The managed workspace config.

## Controls

| Control | Effect |
|---|---|
| **Send workbook samples** off | No sheet samples are read or sent; selection and explicit reads still apply. |
| **Selection checkbox** off | The selected cells are not included. |
| **Read-only mode** | No workbook writes; analysis only. |
| **Local model** | Keeps model inference on the machine (assuming the provider is local). |
| **Metadata-only audit (default)** | The audit log stores event types, hashed IDs, model IDs, counts, and outcomes, not prompt/response text, cell values, formulas, sheet names, ranges, or attachment names. |
| **Clear audit log** | Settings → Clear audit log (or `DELETE /api/audit`) removes both `audit.log` and `audit.log.1` after confirmation. |
| `@range` / `@search` / `@trace` / `@comments` | Explicit, bounded reads; inspect before sending. |
| Clear browser storage / clear the audit log | Removes local transcripts/checkpoints/audit records. |
| Delete `workspace/.attachments` | Removes uploaded attachment copies. |

## Known gaps

- `AUDIT_CONTENT=full` stores prompt and response bodies in plaintext. Storage is
  bounded by rotation, but the content is sensitive. Use it only with a test
  workbook.
- Audit retention is bounded by size (about 10 MB total), not by time. There is no
  automatic time-based expiry or central export yet.
- Attachments remain until removed or the workspace is cleared.
- The pane does not have a one-click “delete all local data” action yet.
- The model provider's handling is outside this project's control.

See [SECURITY-MODEL.md](SECURITY-MODEL.md) for the enforced boundaries and
[DEVELOPMENT.md](DEVELOPMENT.md) for workspace paths.
