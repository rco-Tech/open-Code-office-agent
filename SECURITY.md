# Security policy

## Supported versions

This is a pre-alpha product. Security fixes land on `main`; there are no maintained
release branches yet. Do not deploy it to untrusted users or confidential workbooks
without completing the open items in
[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md#open-items).

## Reporting a vulnerability

Do not open a public issue for a suspected vulnerability.

Use the hosting repository's private vulnerability reporting / security advisory
feature. If the repository is not hosted yet, contact the maintainer directly through
the channel used to receive this project.

Include:

- affected version or commit;
- reproduction steps and a minimal workbook if relevant;
- impact (data exposure, sandbox escape, destructive write, credential leak, etc.);
- relevant logs with secrets and workbook contents removed;
- whether you want public credit.

Please allow time for triage before publishing details.

## Scope

In scope:

- the local bridge (`bridge/`);
- the task pane and plan executor (`src/`);
- the managed workspace policy and session lifecycle;
- the launcher and sideloading flow (`tools/start.mjs`, `.bat` files);
- supply-chain issues in direct dependencies.

Out of scope:

- vulnerabilities in Excel, Office.js, OpenCode, or a model provider that are not
  caused by this project's integration;
- prompt-injection content that produces a bad answer or plan but does not bypass a
  documented control (report it as a robustness issue, not a security issue);
- issues requiring a compromised Windows user account or administrator access;
- the fact that a cloud model receives workbook data when the user selects one (this
  is documented behavior).

## Security model

The enforced controls and explicit non-guarantees are in
[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md). Read it before reporting; it may
answer whether a behavior is a known limitation.

## Disclosure

We aim to acknowledge reports within a few business days and to agree on a disclosure
timeline after triage. This is a volunteer pre-alpha project; timelines are best
effort.
