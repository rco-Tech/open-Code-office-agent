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
- `workspace/audit.log` (prompts, responses, plans, applies) in plaintext.
- Attachments in `workspace/.attachments` (up to 25 MB each).
- The managed workspace config.

## Controls

| Control | Effect |
|---|---|
| **Send workbook samples** off | No sheet samples are read or sent; selection and explicit reads still apply. |
| **Selection checkbox** off | The selected cells are not included. |
| **Read-only mode** | No workbook writes; analysis only. |
| **Local model** | Keeps model inference on the machine (assuming the provider is local). |
| `@range` / `@search` / `@trace` / `@comments` | Explicit, bounded reads; inspect before sending. |
| Clear browser storage / delete `workspace/audit.log` | Removes local transcripts/checkpoints/audit records. |
| Delete `workspace/.attachments` | Removes uploaded attachment copies. |

## Known gaps

- Audit log bodies are plaintext and unbounded. Redaction/rotation is an open item.
- Attachments remain until removed or the workspace is cleared.
- The pane does not have a one-click “delete all local data” action yet.
- The model provider's handling is outside this project's control.

See [SECURITY-MODEL.md](SECURITY-MODEL.md) for the enforced boundaries and
[DEVELOPMENT.md](DEVELOPMENT.md) for workspace paths.
