# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
semantic versioning once it reaches 1.0.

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

- OpenCode v2 SSE event names are not fully handled; polling recovers the answer.
- Audit log is plaintext and unbounded.
- `office-addin-dev-certs` carries moderate `node-forge`/`uuid` advisories.
- No real-Excel CI; manual smoke test required.
- No code signing or update channel.

## Upstream baseline

The upstream project's history and features are documented at
`analystsandeep/opencode-excel-addon` tag `v1.2.0`. Its MIT license and copyright
notice are preserved in `LICENSE`; attribution is in `NOTICE.md`.
