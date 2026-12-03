# Contributing

This is a pre-alpha product fork. Contributions that improve Excel compatibility,
workbook safety, the plan executor, the sandbox, or test coverage are welcome.

Read [AGENTS.md](AGENTS.md) and [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md)
before changing code. The security invariants are requirements.

## Development setup

1. Fork/clone the repository.
2. Install Node.js 20.19+ and Excel desktop on Windows.
3. Run `npm install`.
4. Run `npm test` before making changes.
5. Run `npm run dev` and `npm run sideload` to test the pane in Excel.

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for IDE setup, debugging, and the
manual Excel smoke test.

## Pull requests

- Keep changes focused on one problem.
- Explain the user-facing behavior and any compatibility tradeoffs.
- Add or update automated tests for behavior changes.
- Run `npm run verify`.
- Update docs for any architecture, security, or operation change.
- Add an ADR entry in `docs/DECISIONS.md` for a trust-boundary change.
- Do not commit API keys, OpenCode service passwords, certificates, workbook data,
  audit logs, or `node_modules`.
- Do not weaken the sandbox, the review gate, or a fail-closed path to make a feature
  easier.

## Security changes

Any change that adds a tool, relaxes a permission, changes the workspace path, or
removes a review gate needs:

1. a threat-model note in `docs/DECISIONS.md`;
2. a test that proves the new boundary;
3. an update to `docs/SECURITY-MODEL.md`, `README.md`, and `CHANGELOG.md`;
4. a version bump.

## Code style

- Match the surrounding style.
- Bridge/tools use ES modules (`.mjs`), Node 20.19+.
- The pane is plain scripts with no bundler; keep the load order in
  `src/taskpane.html`.
- Keep `src/plan.js` deterministic and DOM-free where possible.
- Prefer exact sheet/range requirements; no implicit active-sheet writes.

## Tests

- Tests are offline; use the mock OpenCode service.
- Isolate bridge tests with `OPENCODE_OFFICE_WORKSPACE`.
- Add a regression test for every bug fix.
- Do not weaken a test to make a change pass.
