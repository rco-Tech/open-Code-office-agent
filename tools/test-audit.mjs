/**
 * Audit storage tests. These run offline against bridge/audit.mjs.
 *
 *   node tools/test-audit.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendAuditRecord,
  clearAuditLog,
  configureAudit,
  normalizeContentMode,
  readAuditLog,
  sanitizeAuditRecord,
} from "../bridge/audit.mjs";

let failures = 0;
let checks = 0;
const ok = (name, condition, detail = "") => {
  checks++;
  console.log(`  ${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : "  -> " + detail}`);
  if (!condition) failures++;
};
const check = (name, actual, expected) => {
  checks++;
  const pass = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `  -> expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
  if (!pass) failures++;
};

const tempDirs = [];
function temp(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `opencode-audit-${name}-`));
  tempDirs.push(dir);
  return dir;
}

function readRaw(dir, file = "audit.log") {
  const target = path.join(dir, file);
  return fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
}

/* -------------------------------------------------------------------------- */

console.log("== metadata-only default ==");
{
  const dir = temp("metadata");
  configureAudit({ workspace: dir });
  const prompt = "CONFIDENTIAL payroll variance for Ada Lovelace";
  appendAuditRecord({
    sessionID: "ses_plain_secret",
    requestID: "req_plain_secret",
    type: "request",
    at: "2026-12-04T10:11:12.000Z",
    payload: {
      prompt,
      selection: "Payroll!A1:D20",
      sheets: ["Payroll", "Rates"],
      model: { providerID: "mock", id: "mock-smart" },
      attachments: [
        { name: "salaries-secret.csv", size: 2048, type: "text/csv" },
        { name: "notes-secret.txt", size: 100, type: "text/plain" },
      ],
    },
  });

  const raw = readRaw(dir);
  for (const secret of [prompt, "Payroll!A1:D20", "Payroll", "Rates", "salaries-secret.csv", "ses_plain_secret", "req_plain_secret"]) {
    ok("stored record omits " + JSON.stringify(secret.slice(0, 24)), !raw.includes(secret), raw);
  }

  const entries = readAuditLog(10);
  check("one record written", entries.length, 1);
  const entry = entries[0];
  check("record version", entry.v, 2);
  check("event type", entry.type, "request");
  check("timestamp is normalized", entry.at, "2026-12-04T10:11:12.000Z");
  ok("session id is hashed", /^sha256:[0-9a-f]{16}$/.test(entry.session || ""), entry.session);
  ok("request id is hashed", /^sha256:[0-9a-f]{16}$/.test(entry.request || ""), entry.request);
  check("model identifiers retained", entry.model, { provider: "mock", id: "mock-smart" });
  check("prompt character count", entry.counts.promptChars, prompt.length);
  check("selection presence only", entry.counts.selection, 1);
  check("sheet count only", entry.counts.sheets, 2);
  check("attachment count", entry.counts.attachments, 2);
  check("attachment bytes", entry.counts.attachmentBytes, 2148);
  ok("payload length recorded", entry.payloadChars > 0 && entry.payloadBytes > 0, JSON.stringify(entry));
  ok("no payload object", !Object.prototype.hasOwnProperty.call(entry, "payload"));
  ok("no full-content marker", entry.content === undefined);
}

console.log("\n== whitelist sanitizer ==");
{
  const entry = sanitizeAuditRecord({
    type: "request<script>",
    payload: {
      prompt: "SANITIZER_SECRET",
      arbitrary: "ARBITRARY_SECRET",
      model: { providerID: "bad provider!", id: "ok-model" },
    },
  });
  check("invalid event type becomes unknown", entry.type, "unknown");
  check("invalid provider token is dropped", entry.model, { id: "ok-model" });
  ok("no secret text copied", !JSON.stringify(entry).includes("SECRET"), JSON.stringify(entry));
}

console.log("\n== apply and undo metadata ==");
{
  const dir = temp("ops");
  configureAudit({ workspace: dir });
  appendAuditRecord({
    type: "apply",
    sessionID: "ses_ops",
    payload: {
      summary: "CONFIDENTIAL summary",
      operations: [{ op: "setValues" }, { op: "setValues" }, { op: "addSheet" }, { op: "bad op" }],
      results: [{ ok: true }, { ok: false }, { ok: true }, { ok: true }],
      verification: [{ status: "verified", errors: [] }, { status: "mismatch", errors: [] }],
    },
  });
  appendAuditRecord({
    type: "undo",
    sessionID: "ses_ops",
    payload: { summary: "CONFIDENTIAL summary", operations: [{ op: "setValues" }] },
  });

  const [apply, undo] = readAuditLog(10);
  check("apply marked failed when a result failed", apply.ok, false);
  check("operation count", apply.counts.operations, 4);
  check("operation types are sanitized", apply.counts.operationTypes, { setValues: 2, addSheet: 1, unknown: 1 });
  check("result counts", [apply.counts.results, apply.counts.resultsOk], [4, 3]);
  check("verification warnings", apply.counts.verificationWarnings, 1);
  check("undo operation count", undo.counts.operations, 1);
  ok("apply summary not stored", !JSON.stringify(apply).includes("CONFIDENTIAL"));
  ok("undo summary not stored", !JSON.stringify(undo).includes("CONFIDENTIAL"));
}

console.log("\n== full-content opt-in ==");
{
  const dir = temp("full");
  configureAudit({ workspace: dir, contentMode: "full" });
  const prompt = "FULL_MODE_SECRET";
  appendAuditRecord({ type: "request", sessionID: "ses_full", payload: { prompt } });
  const [entry] = readAuditLog(10);
  check("full marker", entry.content, "full");
  check("body retained only in full mode", entry.payload.prompt, prompt);
  ok("raw file contains the body in full mode", readRaw(dir).includes(prompt));
}

console.log("\n== oversized record cap ==");
{
  const dir = temp("cap");
  configureAudit({ workspace: dir, contentMode: "full", maxBytes: 16384, maxRecordBytes: 1024 });
  appendAuditRecord({ type: "response", sessionID: "ses_cap", payload: { text: "x".repeat(4000), error: null } });
  const [entry] = readAuditLog(10);
  check("oversized full record falls back to metadata", entry.truncated, true);
  ok("no payload on a truncated record", !Object.prototype.hasOwnProperty.call(entry, "payload"));
  ok("stored line stays under the record cap", readRaw(dir).split("\n")[0].length <= 1024, String(readRaw(dir).length));
}

console.log("\n== rotation ==");
{
  const dir = temp("rotate");
  configureAudit({ workspace: dir, contentMode: "metadata", maxBytes: 4096 });
  for (let i = 0; i < 40; i++) {
    appendAuditRecord({
      type: "request",
      sessionID: "ses_rotate",
      payload: { prompt: "p".repeat(120), sheets: ["SheetA"] },
    });
  }
  const active = path.join(dir, "audit.log");
  const rotated = path.join(dir, "audit.log.1");
  ok("rotated file exists", fs.existsSync(rotated));
  ok("active file is bounded", fs.statSync(active).size <= 4096, String(fs.statSync(active).size));
  ok("rotated file is bounded", fs.statSync(rotated).size <= 4096, String(fs.statSync(rotated).size));
  const entries = readAuditLog(1000);
  ok("records are readable across both files", entries.length > 0, String(entries.length));
  ok("rotated metadata still omits prompt text", !readRaw(dir).includes("pppppppppppppppp"), readRaw(dir).slice(0, 200));
}

console.log("\n== clear ==");
{
  const dir = temp("clear");
  configureAudit({ workspace: dir, contentMode: "metadata" });
  fs.writeFileSync(path.join(dir, "audit.log"), "{}\n");
  fs.writeFileSync(path.join(dir, "audit.log.1"), "{}\n");
  const result = clearAuditLog();
  check("both files removed", result.removed.map((item) => item.file).sort(), ["audit.log", "audit.log.1"]);
  ok("active file is gone", !fs.existsSync(path.join(dir, "audit.log")));
  ok("rotated file is gone", !fs.existsSync(path.join(dir, "audit.log.1")));
  check("reader returns nothing", readAuditLog(10), []);
  check("clear is idempotent", clearAuditLog().removed, []);
}

console.log("\n== legacy records ==");
{
  const dir = temp("legacy");
  configureAudit({ workspace: dir });
  const legacy = {
    sessionID: "ses_legacy",
    type: "request",
    at: "2026-12-03T00:00:00.000Z",
    payload: { prompt: "legacy plaintext" },
  };
  fs.writeFileSync(path.join(dir, "audit.log"), JSON.stringify(legacy) + "\n");
  const [entry] = readAuditLog(10);
  check("legacy record is returned unchanged", entry.payload.prompt, "legacy plaintext");
  ok("legacy record has no v2 marker", entry.v === undefined);
  appendAuditRecord({ type: "request", sessionID: "ses_new", payload: { prompt: "new" } });
  const entries = readAuditLog(10);
  check("new records use v2", entries[1].v, 2);
}

console.log("\n== content-mode parsing ==");
{
  check("unset defaults to metadata", normalizeContentMode(undefined), "metadata");
  check("full is opt-in", [normalizeContentMode("full"), normalizeContentMode("FULL"), normalizeContentMode(" full ")], ["full", "full", "full"]);
  check("other values stay metadata", normalizeContentMode("true"), "metadata");
}

for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
