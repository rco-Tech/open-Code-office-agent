/**
 * Local audit-log storage.
 *
 * Records are metadata-only by default. The bridge derives event type, hashed
 * session/request identifiers, model identifiers, operation/result counts,
 * success/failure, and character/byte counts. Prompt text, model responses,
 * cell values, formulas, sheet names, ranges, and attachment names/contents are
 * not written unless the operator explicitly sets `AUDIT_CONTENT=full`.
 *
 * Storage is bounded: when the active file would exceed `maxBytes`, it is
 * rotated to `audit.log.1` and a new active file starts. At most two files are
 * kept. A single record is capped by `maxRecordBytes`; an oversized full-body
 * record falls back to metadata with `truncated: true`.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const AUDIT_VERSION = 2;
export const AUDIT_FILE = "audit.log";
export const AUDIT_ROTATE_FILE = "audit.log.1";
export const DEFAULT_AUDIT_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_AUDIT_MAX_RECORD_BYTES = 256 * 1024;
export const AUDIT_CONTENT_METADATA = "metadata";
export const AUDIT_CONTENT_FULL = "full";

const MIN_AUDIT_MAX_BYTES = 4096;
const MAX_AUDIT_MAX_BYTES = 100 * 1024 * 1024;
const MIN_AUDIT_MAX_RECORD_BYTES = 1024;
const MAX_MODEL_TOKEN_LENGTH = 80;
const MAX_READ_ENTRIES = 1000;

// Mirrors ALLOWED_OPS in src/plan.js. Unknown names are counted as "unknown"
// so a model reply cannot smuggle arbitrary text into the audit metadata.
const KNOWN_OPERATIONS = new Set([
  "addSheet", "renameSheet", "deleteSheet",
  "setValues", "setFormulas", "clearRange",
  "insertRows", "deleteRows", "insertColumns", "deleteColumns",
  "formatRange", "autofitRange", "mergeRange", "unmergeRange",
  "addTable", "deleteTable", "sortRange",
  "addChart", "deleteChart", "freezePanes",
  "conditionalFormat", "viewSettings", "comments",
]);

const state = {
  dir: null,
  contentMode: AUDIT_CONTENT_METADATA,
  maxBytes: DEFAULT_AUDIT_MAX_BYTES,
  maxRecordBytes: DEFAULT_AUDIT_MAX_RECORD_BYTES,
};

/** Configure the process-wide audit store. Safe to call again in tests. */
export function configureAudit(options = {}) {
  state.dir = options.workspace ? path.resolve(String(options.workspace)) : null;
  state.contentMode = normalizeContentMode(options.contentMode);
  state.maxBytes = clampInt(options.maxBytes, DEFAULT_AUDIT_MAX_BYTES, MIN_AUDIT_MAX_BYTES, MAX_AUDIT_MAX_BYTES);
  state.maxRecordBytes = clampInt(
    options.maxRecordBytes,
    DEFAULT_AUDIT_MAX_RECORD_BYTES,
    MIN_AUDIT_MAX_RECORD_BYTES,
    state.maxBytes
  );
  return auditInfo();
}

/** Current storage configuration. Contains no user or workbook data. */
export function auditInfo() {
  return {
    version: AUDIT_VERSION,
    contentMode: state.contentMode,
    path: state.dir ? path.join(state.dir, AUDIT_FILE) : null,
    rotatePath: state.dir ? path.join(state.dir, AUDIT_ROTATE_FILE) : null,
    maxBytes: state.maxBytes,
    maxRecordBytes: state.maxRecordBytes,
  };
}

/** `AUDIT_CONTENT=full` is the only opt-in; everything else stays private. */
export function normalizeContentMode(value) {
  return String(value == null ? "" : value).trim().toLowerCase() === AUDIT_CONTENT_FULL
    ? AUDIT_CONTENT_FULL
    : AUDIT_CONTENT_METADATA;
}

/**
 * Convert one pane/bridge event into the stored record shape.
 *
 * `options.content === "full"` keeps the original payload. The default never
 * copies prompt text, responses, cell values, formulas, sheet names, ranges, or
 * attachment names into the record.
 */
export function sanitizeAuditRecord(record, options = {}) {
  const input = record && typeof record === "object" && !Array.isArray(record) ? record : {};
  const payload =
    input.payload && typeof input.payload === "object" && !Array.isArray(input.payload) ? input.payload : {};
  const type = safeType(input.type);
  const out = {
    v: AUDIT_VERSION,
    at: validTimestamp(input.at) || new Date().toISOString(),
    type,
  };

  const session = hashId(input.sessionID != null ? input.sessionID : input.session);
  if (session) out.session = session;
  const request = hashId(input.requestID != null ? input.requestID : input.request);
  if (request) out.request = request;

  if (type === "model-fallback") {
    const from = safeModel(payload.from);
    const to = safeModel(payload.to);
    if (from) out.modelFrom = from;
    if (to) out.model = to;
  } else {
    const model = safeModel(payload.model);
    if (model) out.model = model;
  }

  const ok = outcome(type, payload);
  if (ok !== undefined) out.ok = ok;

  const counts = buildCounts(payload);
  if (Object.keys(counts).length) out.counts = counts;

  const sizes = payloadSizes(payload);
  if (sizes.chars) {
    out.payloadChars = sizes.chars;
    out.payloadBytes = sizes.bytes;
  }

  if (options.content === AUDIT_CONTENT_FULL && Object.keys(payload).length) {
    out.content = AUDIT_CONTENT_FULL;
    out.payload = payload;
  }

  return out;
}

/**
 * Append one event. Returns the record that was written. Never trusts the
 * caller's JSON shape; all stored fields are derived or whitelisted.
 */
export function appendAuditRecord(record) {
  if (!state.dir) throw new Error("Audit log is not configured");
  fs.mkdirSync(state.dir, { recursive: true });

  let stored = sanitizeAuditRecord(record, { content: state.contentMode });
  let line = JSON.stringify(stored) + "\n";
  if (Buffer.byteLength(line, "utf8") > state.maxRecordBytes) {
    stored = sanitizeAuditRecord(record, { content: AUDIT_CONTENT_METADATA });
    stored.truncated = true;
    line = JSON.stringify(stored) + "\n";
  }
  if (Buffer.byteLength(line, "utf8") > state.maxRecordBytes) {
    // A pathological operation-type map can still exceed the cap. Keep the
    // identifying metadata and drop the counts rather than write a huge line.
    stored = minimalRecord(stored);
    line = JSON.stringify(stored) + "\n";
  }

  const bytes = Buffer.byteLength(line, "utf8");
  rotateIfNeeded(bytes);
  fs.appendFileSync(auditPath(), line, { encoding: "utf8", mode: 0o600 });
  return stored;
}

/** Read the newest `limit` records, including the rotated file. */
export function readAuditLog(limit = 200) {
  const max = clampInt(limit, 200, 1, MAX_READ_ENTRIES);
  if (!state.dir) return [];
  const entries = [];
  for (const file of [rotatePath(), auditPath()]) {
    if (!fs.existsSync(file)) continue;
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        /* skip a corrupt or partially written line */
      }
    }
  }
  return entries.slice(Math.max(0, entries.length - max));
}

/** Remove the active and rotated audit files. */
export function clearAuditLog() {
  if (!state.dir) throw new Error("Audit log is not configured");
  const removed = [];
  const errors = [];
  for (const file of [auditPath(), rotatePath()]) {
    try {
      if (!fs.existsSync(file)) continue;
      const bytes = fs.statSync(file).size;
      fs.rmSync(file, { force: true });
      removed.push({ file: path.basename(file), bytes });
    } catch (err) {
      errors.push({ file: path.basename(file), error: err.message });
    }
  }
  return { removed, errors };
}

/* ---------------------------------------------------------------- internals */

function auditPath() {
  return path.join(state.dir, AUDIT_FILE);
}

function rotatePath() {
  return path.join(state.dir, AUDIT_ROTATE_FILE);
}

function rotateIfNeeded(incomingBytes) {
  try {
    if (!fs.existsSync(auditPath())) return;
    const size = fs.statSync(auditPath()).size;
    if (size + incomingBytes <= state.maxBytes) return;
    // Keep at most one previous file. A legacy oversized log is preserved as
    // audit.log.1 until the next rotation, then replaced.
    fs.rmSync(rotatePath(), { force: true });
    fs.renameSync(auditPath(), rotatePath());
  } catch (err) {
    // Rotation must not block the audit write or the user's turn.
    console.warn("[audit] rotation failed: " + err.message);
  }
}

function clampInt(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function validTimestamp(value) {
  if (typeof value !== "string" || !value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function hashId(value) {
  if (value == null || value === "") return null;
  return "sha256:" + crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 16);
}

function safeType(value) {
  const text = String(value == null ? "" : value).trim().toLowerCase();
  return /^[a-z][a-z0-9-]{0,39}$/.test(text) ? text : "unknown";
}

function safeModelToken(value) {
  if (typeof value !== "string") return null;
  const token = value.trim();
  if (!token || token.length > MAX_MODEL_TOKEN_LENGTH) return null;
  return /^[A-Za-z0-9._:@/-]+$/.test(token) ? token : null;
}

function safeModel(model) {
  if (!model || typeof model !== "object" || Array.isArray(model)) return null;
  const provider = safeModelToken(model.providerID != null ? model.providerID : model.provider);
  const id = safeModelToken(model.id != null ? model.id : model.modelID);
  if (!provider && !id) return null;
  const out = {};
  if (provider) out.provider = provider;
  if (id) out.id = id;
  return out;
}

function minimalRecord(record) {
  const out = { v: record.v, at: record.at, type: record.type, truncated: true };
  if (record.session) out.session = record.session;
  if (record.request) out.request = record.request;
  if (record.model) out.model = record.model;
  if (record.ok !== undefined) out.ok = record.ok;
  if (record.payloadChars) {
    out.payloadChars = record.payloadChars;
    out.payloadBytes = record.payloadBytes;
  }
  return out;
}

function outcome(type, payload) {
  if (type === "response") return !payload.error;
  if (type === "apply") {
    if (!Array.isArray(payload.results) || !payload.results.length) return undefined;
    return payload.results.every((item) => item && item.ok === true);
  }
  if (type === "format-sheet") {
    return !(Array.isArray(payload.warnings) && payload.warnings.length);
  }
  if (type === "model-fallback") return false;
  return undefined;
}

function buildCounts(payload) {
  const counts = {};
  if (typeof payload.prompt === "string") counts.promptChars = payload.prompt.length;
  if (typeof payload.text === "string") counts.responseChars = payload.text.length;
  if (payload.selection != null && payload.selection !== "") counts.selection = 1;
  if (Array.isArray(payload.sheets)) counts.sheets = payload.sheets.length;
  if (Array.isArray(payload.ranges)) counts.ranges = payload.ranges.length;

  if (Array.isArray(payload.attachments)) {
    counts.attachments = payload.attachments.length;
    counts.attachmentBytes = payload.attachments.reduce(
      (sum, item) => sum + positiveNumber(item && item.size),
      0
    );
  }

  const operations = Array.isArray(payload.operations)
    ? payload.operations
    : Array.isArray(payload.ops)
      ? payload.ops
      : null;
  if (operations) {
    const types = {};
    for (const item of operations) {
      const name = item && typeof item.op === "string" && KNOWN_OPERATIONS.has(item.op)
        ? item.op
        : "unknown";
      types[name] = (types[name] || 0) + 1;
    }
    counts.operations = operations.length;
    counts.operationTypes = types;
  }

  if (Array.isArray(payload.results)) {
    counts.results = payload.results.length;
    counts.resultsOk = payload.results.filter((item) => item && item.ok === true).length;
  }

  if (Array.isArray(payload.verification)) {
    counts.verification = payload.verification.length;
    counts.verificationWarnings = payload.verification.filter(
      (item) => item && (item.status !== "verified" || (Array.isArray(item.errors) && item.errors.length > 0))
    ).length;
  }

  if (typeof payload.dataRows === "number" && Number.isFinite(payload.dataRows)) {
    counts.dataRows = payload.dataRows;
  }
  if (Array.isArray(payload.warnings)) counts.warnings = payload.warnings.length;
  return counts;
}

function payloadSizes(payload) {
  let json = "";
  try {
    json = JSON.stringify(payload) || "";
  } catch {
    json = "";
  }
  return { chars: json.length, bytes: Buffer.byteLength(json, "utf8") };
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
