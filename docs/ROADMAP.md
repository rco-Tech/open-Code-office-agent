# Roadmap

The ordering is deliberate: make the boundary boring and testable before adding
capability. Dates are intentionally omitted; finish the exit criteria instead.

## M0 — Baseline (done)

- Fork upstream v1.2.0 under MIT with attribution.
- Rename the product, manifest, package, starter workbook, and bridge port.
- Keep the Office.js/plan/test plumbing working.

Exit criteria: `npm test` passes; the pane loads against the mock; manifest
validates.

## M1 — Hardened baseline (current)

- [x] Tool-less managed workspace: permissions deny all + `tool.use: *` policy.
- [x] Block MCP, skills, and web search by policy.
- [x] Fail-closed workspace creation.
- [x] v2-only session creation with `location.directory`.
- [x] Read-back and per-prompt verification of the session location.
- [x] Working agent selection via `/api/session/{id}/agent`; fail if rejected.
- [x] Filter the agent dropdown to visible primary/all agents.
- [x] Add sandbox tests and a v1-refusal test.
- [x] Isolate test workspaces with `OPENCODE_OFFICE_WORKSPACE`.
- [x] Document the audit, architecture, security model, and development flow.

Exit criteria: `npm run verify` passes; a manual Excel smoke test confirms no tool
call and a managed session location.

### M1.1 — Remaining hardening

- [x] Redact audit bodies by default; add rotation and “clear audit log.”
- [x] Label normal workbook samples, selections, and sheet metadata as untrusted
      data in the prompt.
- [x] Handle OpenCode v2 SSE events (`session.text.delta`, `session.tool.*`,
      `session.execution.*`); keep polling as fallback.
- [x] Update `office-addin-dev-certs` to 3.0.1 and fix `node-forge`; `npm audit
      --omit=dev` reports no vulnerabilities and the telemetry chain is gone.
- [x] Add a canary prompt-injection/exfiltration test (`test-pane`).
- [x] Add a real-Excel smoke test runner (self-hosted Windows runner). Checks
      registration and launch; pane behavior stays manual.
- [x] Add bridge-side prompt/attachment rate and size limits.

Exit criteria: the open items in `docs/SECURITY-MODEL.md` are closed or explicitly
accepted with a written risk note.

## M2 — Typed plan protocol

The free-form JSON reply is workable but brittle. Replace it with a typed protocol:

- [x] A small runtime validator for every operation (hand-written; no new
      dependency).
- [x] Deterministic error codes and user-facing explanations.
- [x] Golden tests for malformed, adversarial, and oversized plans.
- [ ] A single `plan.apply` API with explicit preconditions and postconditions.
- [ ] Optional “dry run” that resolves ranges and estimates impact without writing.

Status: the schema and golden tests are done (`npm run test:plan-schema`); the two
remaining items stay open.

Exit criteria: no `JSON.parse`-then-hope paths; unknown fields/operations are
rejected; every operation has a property test for range resolution.

## M3 — Workbook coverage and retrieval

- Readback and verification for formulas, tables, charts, and conditional formats.
- Native PivotTable/PivotChart, data validation, named ranges, slicers, and Office
  Scripts support where the host API allows.
- Large-workbook retrieval: index sheet regions, search, and trace without sending
  the whole workbook.
- A deterministic formula evaluator for audit checks; never claim full Excel
  compatibility.
- Better diff/preview for structural edits.

Exit criteria: a 100 MB workbook can be queried without exceeding the context
budget; a structural change can be previewed and reverted or clearly marked
non-reversible.

## M4 — Packaging and distribution

- Tray service or Windows service for the bridge, with auto-start.
- Signed installer, update channel, and versioned manifest.
- Internal catalog deployment guide; AppSource certification assessment.
- Optional telemetry with explicit consent (off by default).
- Crash/error reporting with redaction.

Exit criteria: a non-technical user can install, update, and uninstall without a
terminal; security review signs off on the packaging.

## M5 — Enterprise controls

- SSO, RBAC, tenant policy, DLP integration.
- Central audit export (SIEM), retention, legal hold.
- Customer-managed keys, regional processing, and provider allowlists.
- Admin-managed workspace templates and tool policies.

Exit criteria: a pilot customer can pass a security questionnaire with the product
docs and controls.

## Product principles

1. **The pane is the actuator.** The model proposes; deterministic code applies.
2. **No silent capability.** Any tool allow is a reviewed product decision.
3. **Fail closed.** A missing workspace or location is an error, not a fallback.
4. **Show the blast radius.** Exact sheets, ranges, operation counts, and reversibility.
5. **Be honest about limits.** “Best effort,” “not atomic,” and “not a correctness
   guarantee” stay in the UI and docs.
6. **Local by default, explicit by exception.** No hosted backend; cloud models are
   the user's choice.
