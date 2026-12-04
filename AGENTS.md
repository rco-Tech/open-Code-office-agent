# AGENTS.md

Instructions for AI coding agents working in this repository. Read this before
changing code. The security invariants are requirements, not suggestions.

## Project

Local, review-first Excel agent. The model plans; the Office.js task pane applies.
The bridge is the security boundary. The model is tool-less by design.

Read in order:

1. `docs/SECURITY-MODEL.md` — what is enforced and what is not.
2. `docs/PRIVACY.md` — what leaves the machine and what is stored locally.
3. `docs/ARCHITECTURE.md` — components, lifecycle, plan protocol.
4. `docs/DECISIONS.md` — why the baseline is tool-less and v2-only.
5. `docs/DEVELOPMENT.md` — setup, tests, manual smoke test.
6. `docs/ROADMAP.md` — current milestone and next tasks.
7. `docs/NOTES.md` — current working state and open questions.

## Hard invariants

1. **The model gets no tools.** Do not add or widen a `tool.use`, `mcp.use`,
   `skill.use`, `websearch.use`, `read`, `edit`, `shell`, or `external_directory`
   allow without a decision record, a threat-model note, and a test. The default
   workspace policy is deny-all.
2. **The pane is the only actuator.** The model may return text or a JSON plan. It
   must never receive an Excel handle, a file handle, or a shell.
3. **Sessions are v2-only and workspace-scoped.** Create with
   `location: { directory: workspace }`, read the session back, verify the location,
   and re-check before every prompt. Do not add a fallback that creates a session
   without a location.
4. **Fail closed.** If the workspace or session location cannot be verified, return
   an error. Never fall back to `process.cwd()`, `{}`, or a v1 session.
5. **Review before write.** Destructive and structural operations are unchecked by
   default and never auto-applied. Read-only mode disables apply.
6. **Honest UX.** Say “review,” “bounded,” “best effort,” and “not atomic” where
   true. Do not claim formula correctness, full Excel compatibility, or local-only
   data when a cloud model is selected.
7. **No new runtime dependencies** without a security review. The product
   intentionally has one runtime dependency.
8. **No secrets or workbook data in git.** Do not commit certificates, API keys,
   `.env`, `node_modules`, audit logs, or real workbooks.

## Architecture map

| Path | Role |
|---|---|
| `bridge/server.mjs` | HTTPS static server, API proxy, SSE/polling, token/origin checks, session sandbox. |
| `bridge/events.mjs` | Upstream v1/v2 SSE normalization (pure, tested offline). |
| `bridge/opencode-service.mjs` | Service discovery, auth, managed workspace and policy. |
| `bridge/audit.mjs` | Metadata-only audit records, rotation, and clear. |
| `src/taskpane.js` | Chat, context, plan review, settings, audit. |
| `src/plan.js` | Deterministic plan parsing, validation, apply, snapshots, undo. |
| `src/lib.js` | Pure helpers. |
| `src/format.js` | Native formatter (no model call). |
| `src/history.js` | IndexedDB checkpoints. |
| `tools/start.mjs` | One-click launcher. |
| `tools/mock-opencode.mjs` | Offline v2 mock for tests. |
| `tools/test-*.mjs` | Test suites. |

## Commands

```powershell
npm install
npm run dev
npm run sideload
npm test
npm run test:sandbox
npm run test:bridge
npm run test:pane
npm run test:audit
npm run test:events
npm run test:plan-schema
npm run test:starter
npm run sync:starter
npm run verify
npm run smoke:excel
```

`npm run sync:starter` after changing `<Id>` or `<Version>` in `manifest.xml`.

## Change workflow

1. Read the relevant docs and the current tests.
2. Write or update a test that captures the behavior or boundary.
3. Make the smallest change that satisfies it.
4. Run the focused suite, then `npm run verify`.
5. Update `docs/` if the change affects architecture, security, or operation.
6. Add an ADR entry in `docs/DECISIONS.md` for any trust-boundary change.
7. Update `CHANGELOG.md` for user-visible changes.

## Code conventions

- Bridge/tools: ES modules (`.mjs`), Node 20.19+, no bundler.
- Pane: plain scripts loaded in `taskpane.html` order (`lib`, `plan`, `format`,
  `history`, `taskpane`). Do not add a bundler without a decision record.
- Match the existing style (double quotes in bridge, mostly `var`/ES5 style in the
  pane, small functions, explicit error strings).
- Keep `src/plan.js` deterministic and free of DOM/Office.js assumptions where
  possible.
- Prefer exact sheet/range requirements over implicit active-sheet behavior.
- Do not swallow errors silently in the bridge; return a typed JSON error and log
  enough context to debug without secrets.

## Testing rules

- Tests are offline. Use `tools/mock-opencode.mjs`; do not require a real OpenCode.
- Isolate every bridge test with `OPENCODE_OFFICE_WORKSPACE` pointing at a temp
  directory. Never write to `%LOCALAPPDATA%\OpenCodeExcel\workspace` in a test.
- Add a regression test for every security fix.
- Do not weaken a test to make a change pass. Fix the code or update the test with a
  written reason.
- The suite does not run Excel. If a change touches Office.js behavior, add a manual
  smoke-test note in `docs/DEVELOPMENT.md`.

## Definition of done

- [ ] Focused tests pass.
- [ ] `npm run verify` passes.
- [ ] No sandbox, review-gate, or fail-closed behavior was weakened.
- [ ] Docs updated (`README`, `SECURITY-MODEL`, `ARCHITECTURE`, `DECISIONS`,
      `CHANGELOG` as applicable).
- [ ] `npm run sync:starter` run if the manifest id/version changed.
- [ ] No secrets, certificates, logs, or real workbook data staged.

## Do not

- Do not add `agents: [{ name }]` to the prompt as a substitute for switching the
  session agent; use `POST /api/session/{id}/agent`.
- Do not suggest `mode: "subagent"` for an agent the user selects as the session's
  main agent; use `primary` or `all`.
- Do not add a “web research” or MCP feature by prompt instruction alone. It needs a
  policy allow and a data-flow design.
- Do not use the bridge token as a local-process secret; it is a browser-origin
  control.
- Do not commit the workspace `opencode.jsonc` or a generated runtime workbook.
