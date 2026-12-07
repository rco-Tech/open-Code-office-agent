/**
 * Mock OpenCode v2 service - used only to test the bridge without OpenCode running.
 *   node tools/mock-opencode.mjs   (then set OPENCODE_SERVICE_URL=http://127.0.0.1:28894)
 *
 * Mirrors the v2.1.x shapes the real service returns:
 *   - messages are newest-first and use `type` + `content[]`
 *   - assistant messages carry `time.created` / `time.completed`
 *   - models are listed by /api/model and selected per session
 */

import http from "node:http";

const PORT = Number(process.env.PORT || 28894);
const PASSWORD = process.env.MOCK_PASSWORD || "testpw";
const SESSION = "ses_mock_1";
const DELAY = Number(process.env.MOCK_DELAY || 40);
// "v2" emits session.text.delta / session.tool.* / session.execution.*;
// "v1" (default) emits message.part.updated so the legacy path stays covered.
const EVENT_PROTOCOL = process.env.MOCK_EVENT_PROTOCOL === "v2" ? "v2" : "v1";
const EMIT_TOOL_EVENTS = process.env.MOCK_EMIT_TOOLS === "1";
// Simulates a thinking model: the assistant message carries reasoning for this
// long before any text part appears.
const REASONING_MS = Number(process.env.MOCK_REASONING_MS || 0);
// Simulates a turn where the assistant never produces a message at all.
const NO_ASSISTANT = process.env.MOCK_NO_ASSISTANT === "1";
let serviceVersion = process.env.MOCK_VERSION || "2.2.6-mock";

const ANSWER = [
  "Here is a formula that flags duplicates in column B:\n\n",
  "```excel\n=IF(COUNTIF($B$2:$B$100,B2)>1,\"duplicate\",\"\")\n```\n\n",
  "And the top offenders as a table:\n\n```tsv\nValue\tCount\n",
  "ACME\t4\nGlobex\t3\nInitech\t2\n```\n",
];

// When a prompt contains this marker the mock answers with a structured edit
// plan instead of the canned text answer. Used by tools/test-pane.mjs.
const PLAN_MARKER = "PLAN_REQUEST";
const SAFE_PLAN_MARKER = "SAFE_PLAN_REQUEST";
const BORDER_PLAN_MARKER = "BORDER_PLAN_REQUEST";
const DESTRUCTIVE_PLAN_MARKER = "DESTRUCTIVE_PLAN_REQUEST";
const INVALID_PLAN_MARKER = "INVALID_PLAN_REQUEST";
const SHAPELESS_PLAN_MARKER = "SHAPELESS_PLAN_REQUEST";
const VERBOSE_PLAN_MARKER = "VERBOSE_PLAN_REQUEST";
const FALLBACK_MARKER = "FALLBACK_REQUEST";
const EMPTY_MARKER = "EMPTY_REQUEST";
const USAGE_LIMIT_MARKER = "USAGE_LIMIT_REQUEST";
const PLAN_ANSWER = "```json\n" +
JSON.stringify({
  summary: "Add Budget sheet and rewrite the top-left table",
  operations: [
    { op: "addSheet", name: "Budget", description: "Add a Budget tab" },
    { op: "setValues", sheet: "Sheet1", range: "A1:B2", values: [["Item","Total"],["Widgets",300]], description: "Rewrite header and data" },
    { op: "formatRange", sheet: "Sheet1", range: "A1:B1", format: { bold: true, fill: "#1F3864" }, description: "Style header" }
  ]
}, null, 1) +
"\n```\n";
const SAFE_PLAN_ANSWER = "```json\n" +
JSON.stringify({
  summary: "Update two cells",
  operations: [
    { op: "setValues", sheet: "Sheet1", range: "D5:E5", values: [["Safe","Plan"]], description: "Write two cells" },
    { op: "formatRange", sheet: "Sheet1", range: "D5", format: { bold: true }, description: "Style one cell" }
  ]
}, null, 1) +
"\n```\n";
const BORDER_PLAN_ANSWER = "```json\n" +
JSON.stringify({
  summary: "Add a red bottom border",
  operations: [
    { op: "formatRange", sheet: "Sheet1", range: "A1", format: { borders: { EdgeBottom: { style: "Continuous", weight: "Thick", color: "#FF0000" } } }, description: "Red bottom border on A1" }
  ]
}, null, 1) +
"\n```\n";
const DESTRUCTIVE_PLAN_ANSWER = "```json\n" +
JSON.stringify({
  summary: "Delete a worksheet",
  operations: [
    { op: "deleteSheet", name: "Sheet1", description: "Delete Sheet1" }
  ]
}, null, 1) +
"\n```\n";
const INVALID_PLAN_ANSWER = "```json\n" +
JSON.stringify({
  summary: "Write to a named range",
  operations: [
    { op: "setValues", sheet: "Sheet1", range: "SalesTotal", values: [[42]], description: "Write through an unbounded name" }
  ]
}, null, 1) +
"\n```\n";
const SHAPELESS_PLAN_ANSWER = JSON.stringify({
  summary: "Delete old data",
  steps: [{ op: "deleteSheet", name: "Sheet1" }]
});
const VERBOSE_PLAN_ANSWER = "```json\n" +
JSON.stringify({
  summary: "Apply the requested workbook color treatment and create a concise, reviewable result. ".repeat(8),
  assumptions: ["Use the current workbook conventions and preserve the surrounding layout. ".repeat(8)],
  operations: [
    { op: "formatRange", sheet: "Sheet1", range: "A1:B1", format: { bold: true, fill: "#1F3864" }, description: "Apply the selected header formatting. ".repeat(16) }
  ]
}, null, 1) +
"\n```\n";

const MODELS = [
  { id: "flint-40b-free", providerID: "opencode", name: "Flint 40B Free", enabled: true, status: "active", variants: [{ id: "low", settings: { reasoningEffort: "low" } }, { id: "high", settings: { reasoningEffort: "high" } }, { id: "max", settings: { reasoningEffort: "max" } }], cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] },
  // Same id and name under a second provider, like the real free vs subscription
  // tiers. Used to check that the pane disambiguates the two entries.
  { id: "flint-40b-free", providerID: "opencode-go", name: "Flint 40B Free", enabled: true, status: "active", cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }] },
  // Subscription-tier fast model: the preferred automatic fallback.
  { id: "glm-5.3-flash", providerID: "opencode-go", name: "GLM-5.3-Flash", enabled: true, status: "active", cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }] },
  { id: "mimo-v2.6-flash-free", providerID: "opencode", name: "MiMo V2.6 Flash Free", enabled: true, status: "active", cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] },
  { id: "mock-smart", providerID: "mock", name: "Mock Smart", enabled: true, status: "active", cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] },
  { id: "paid-dashboard", providerID: "openai", name: "Paid Dashboard", enabled: true, status: "active", cost: [{ input: 1, output: 2, cache: { read: 0.1, write: 1 } }] },
  { id: "disabled-model", providerID: "mock", name: "Disabled Model", enabled: false, status: "active" },
];

let assistantText = "";
let assistantReasoning = "";
let assistantCreated = 0;
let assistantCompleted = 0;
let assistantError = null;
let selectedModel = { id: "flint-40b-free", providerID: "opencode" };
let selectedAgent = null;
let sessionLocation = process.env.MOCK_SESSION_LOCATION || null;
let lastPromptText = "";
let lastPromptFiles = [];
let phase = 0; // 0 = idle, 1 = streaming
const subscribers = new Set();

function broadcast(event) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of subscribers) {
    try {
      res.write(payload);
    } catch {
      subscribers.delete(res);
    }
  }
}

// The same turn, emitted in whichever protocol the test asked for.
function emitTextDelta(piece, full) {
  if (EVENT_PROTOCOL === "v2") {
    broadcast({ type: "session.text.delta", properties: { sessionID: SESSION, delta: piece } });
    return;
  }
  broadcast({
    type: "message.part.updated",
    properties: { sessionID: SESSION, delta: piece, part: { type: "text", sessionID: SESSION, text: full } },
  });
}

function emitTextEnded(full) {
  if (EVENT_PROTOCOL !== "v2") return;
  broadcast({ type: "session.text.ended", properties: { sessionID: SESSION, text: full } });
}

function emitTool(name, state) {
  if (EVENT_PROTOCOL === "v2") {
    broadcast({ type: `session.tool.${state}`, properties: { sessionID: SESSION, tool: name, state: { status: state } } });
    return;
  }
  broadcast({
    type: "message.part.updated",
    properties: { sessionID: SESSION, part: { type: "tool", sessionID: SESSION, tool: name, state: { status: state } } },
  });
}

function emitExecution(state) {
  if (EVENT_PROTOCOL !== "v2") return;
  broadcast({ type: `session.execution.${state}`, properties: { sessionID: SESSION, executionID: "exe_mock_1" } });
}

function authorized(req) {
  const header = req.headers.authorization || "";
  const expected = "Basic " + Buffer.from(`opencode:${PASSWORD}`).toString("base64");
  return header === expected;
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

function noContent(res) {
  res.writeHead(204);
  res.end();
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return chunks.length ? Buffer.concat(chunks).toString("utf8") : "";
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (!authorized(req)) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "unauthorized" }));
  }

  if (url.pathname === "/api/info") return send(res, 200, { version: serviceVersion, pid: process.pid });
  if (url.pathname === "/api/test/version" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    if (typeof body.version !== "string" || !body.version.trim()) return send(res, 400, { error: "version required" });
    serviceVersion = body.version.trim();
    return send(res, 200, { version: serviceVersion });
  }
  if (url.pathname === "/api/agent") return send(res, 200, { data: [
    { name: "build", mode: "primary", description: "Primary agent for completing workbook requests." },
    { name: "writer", mode: "all", description: "Writes and reviews workbook changes." },
    { name: "explore", mode: "subagent", description: "Fast agent specialized for exploring codebases. When calling this agent, specify the desired thoroughness level and include all relevant context." },
  ] });
  if (url.pathname === "/api/skill") return send(res, 200, { data: [
    { id: "financial-analysis", name: "Financial analysis", description: "Analyze financial statements, trends, ratios, forecasts, and supporting workbook ranges in detail." },
  ] });
  if (url.pathname === "/api/model/default") {
    const model = MODELS.find((m) => m.id === "flint-40b-free");
    return send(res, 200, { location: {}, data: model });
  }
  if (url.pathname === "/api/model") return send(res, 200, { location: {}, data: MODELS });

  if (url.pathname === "/api/test/state") {
    return send(res, 200, {
      model: selectedModel,
      agent: selectedAgent,
      lastPromptText,
      lastPromptFiles,
      assistantError,
      phase,
    });
  }

  if (url.pathname === "/api/session" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    sessionLocation = process.env.MOCK_SESSION_LOCATION || body.location?.directory || null;
    return send(res, 200, { data: { id: SESSION, title: "mock session" } });
  }

  if (url.pathname === `/api/session/${SESSION}` && req.method === "GET") {
    return send(res, 200, {
      data: {
        id: SESSION,
        location: sessionLocation ? { directory: sessionLocation } : {},
      },
    });
  }

  if (url.pathname === `/api/session/${SESSION}/agent` && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    if (process.env.MOCK_REJECT_AGENTS === "1" || !body.agent) {
      return send(res, 400, { error: "unknown agent" });
    }
    selectedAgent = body.agent;
    return noContent(res);
  }

  if (url.pathname === `/api/session/${SESSION}/model` && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    const model = body.model;
    if (!model || !model.id || !model.providerID) return send(res, 400, { error: "model required" });
    const known = MODELS.find(
      (m) => m.enabled && m.id === model.id && m.providerID === model.providerID
    );
    if (!known) return send(res, 400, { error: `unknown model ${model.providerID}/${model.id}` });
    selectedModel = { id: known.id, providerID: known.providerID };
    if (model.variant) {
      const allowed = (known.variants || []).map((v) => v.id);
      if (allowed.indexOf(model.variant) < 0) {
        return send(res, 400, { error: `unknown variant ${model.variant} for ${known.providerID}/${known.id}` });
      }
      selectedModel.variant = model.variant;
    }
    return noContent(res);
  }

  if (url.pathname === `/api/session/${SESSION}/prompt` && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    if (typeof body.text !== "string") return send(res, 400, { error: "text required" });
    if (body.agents && process.env.MOCK_REJECT_AGENTS === "1") {
      return send(res, 400, { error: "unknown agent" });
    }

    lastPromptText = body.text;
    lastPromptFiles = body.files || [];

    if (body.text.includes("RANGE_READ_REQUEST")) {
      assistantText = JSON.stringify({read_ranges:[{sheet:"Sheet2",range:"A1:B2"}],reason:"Need details outside the sample"});
      assistantCreated = Date.now(); assistantCompleted = Date.now(); assistantError = null; phase = 0;
      broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      return send(res, 200, { data: { admitted: true } });
    }

    if (body.text.includes(INVALID_PLAN_MARKER)) {
      assistantText = INVALID_PLAN_ANSWER;
      assistantCreated = Date.now();
      assistantCompleted = Date.now();
      assistantError = null;
      phase = 0;
      broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      return send(res, 200, { data: { admitted: true } });
    }
    if (body.text.includes(SHAPELESS_PLAN_MARKER)) {
      assistantText = SHAPELESS_PLAN_ANSWER;
      assistantCreated = Date.now();
      assistantCompleted = Date.now();
      assistantError = null;
      phase = 0;
      broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      return send(res, 200, { data: { admitted: true } });
    }
    if (body.text.includes(VERBOSE_PLAN_MARKER)) {
      assistantText = VERBOSE_PLAN_ANSWER;
      assistantCreated = Date.now();
      assistantCompleted = Date.now();
      assistantError = null;
      phase = 0;
      broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      return send(res, 200, { data: { admitted: true } });
    }

    if (body.text.includes(SAFE_PLAN_MARKER) || body.text.includes(BORDER_PLAN_MARKER) ||
        body.text.includes(DESTRUCTIVE_PLAN_MARKER) || body.text.includes(PLAN_MARKER)) {
      assistantText = body.text.includes(SAFE_PLAN_MARKER)
        ? SAFE_PLAN_ANSWER
        : body.text.includes(BORDER_PLAN_MARKER)
          ? BORDER_PLAN_ANSWER
          : body.text.includes(DESTRUCTIVE_PLAN_MARKER)
            ? DESTRUCTIVE_PLAN_ANSWER
            : PLAN_ANSWER;
      assistantCreated = Date.now();
      assistantCompleted = Date.now();
      assistantError = null;
      phase = 0;
      broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      return send(res, 200, { data: { admitted: true } });
    }
    assistantText = "";
    assistantCreated = Date.now();
    assistantCompleted = 0;
    assistantError =
      process.env.MOCK_FAIL === "1" || (body.text.includes(FALLBACK_MARKER) && selectedModel.id === "flint-40b-free")
        ? { type: "provider", message: "503 Upstream request failed: Endpoint is unavailable", status: 503 }
        : body.text.includes(USAGE_LIMIT_MARKER)
          ? { type: "provider", message: "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.", status: 429 }
          : null;
    if (body.text.includes(FALLBACK_MARKER) && selectedModel.id === "flint-40b-free") {
      assistantError.message = "Upstream request failed: Model is unavailable.";
    }
    phase = 1;

    if (assistantError) {
      broadcast({ type: "session.error", properties: { sessionID: SESSION, error: assistantError } });
      setTimeout(() => {
        assistantCompleted = Date.now();
        phase = 0;
        broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      }, 50);
      return send(res, 200, { data: { admitted: true } });
    }

    if (body.text.includes(EMPTY_MARKER) && selectedModel.id === "flint-40b-free") {
      setTimeout(() => {
        assistantCompleted = Date.now();
        phase = 0;
        broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
      }, 50);
      return send(res, 200, { data: { admitted: true } });
    }

    // Stream the canned answer with deltas, then go idle.
    (async () => {
      if (REASONING_MS > 0) {
        assistantReasoning = "weighing the workbook columns ".repeat(40);
        await new Promise((r) => setTimeout(r, REASONING_MS));
      }
      emitExecution("started");
      if (EMIT_TOOL_EVENTS) emitTool("read", "started");
      for (const chunk of ANSWER) {
        for (const piece of chunk.match(/[\s\S]{1,18}/g)) {
          await new Promise((r) => setTimeout(r, DELAY));
          assistantText += piece;
          emitTextDelta(piece, assistantText);
        }
      }
      if (EMIT_TOOL_EVENTS) emitTool("read", "completed");
      emitTextEnded(assistantText);
      emitExecution("completed");
      await new Promise((r) => setTimeout(r, 300));
      assistantCompleted = Date.now();
      phase = 0;
      broadcast({ type: "session.idle", properties: { sessionID: SESSION, status: "idle" } });
    })();
    return send(res, 200, { data: { admitted: true } });
  }

  if (url.pathname === `/api/session/${SESSION}/message`) {
    const messages = [];
    const now = assistantCreated || Date.now();
    messages.push({
      id: "msg_idle",
      type: "idle",
      time: { created: assistantCompleted || now },
    });
    if (NO_ASSISTANT) {
      messages.push({
        id: "msg_user",
        type: "user",
        time: { created: now - 5 },
        text: lastPromptText || "hello",
      });
      return send(res, 200, { data: messages, cursor: null });
    }
    if (assistantCreated) {
      messages.push({
        id: "msg_assistant",
        type: "assistant",
        agent: "build",
        model: selectedModel,
        time: {
          created: assistantCreated,
          ...(assistantCompleted ? { completed: assistantCompleted } : {}),
        },
        content: [
          ...(assistantReasoning ? [{ type: "reasoning", text: assistantReasoning }] : []),
          { type: "reasoning", text: "Thinking about the spreadsheet request." },
          ...(assistantText ? [{ type: "text", text: assistantText }] : []),
        ],
        ...(assistantError ? { error: assistantError } : {}),
      });
    }
    messages.push({
      id: "msg_user",
      type: "user",
      time: { created: now - 5 },
      text: lastPromptText || "hello",
    });
    return send(res, 200, { data: messages, cursor: null });
  }

  if (url.pathname === `/api/session/${SESSION}/interrupt`) {
    phase = 0;
    return send(res, 200, { data: true });
  }

  if (url.pathname === "/api/event") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    subscribers.add(res);
    res.write(`data: ${JSON.stringify({ type: "server.connected", properties: {} })}\n\n`);
    req.on("close", () => subscribers.delete(res));
    if (process.env.MOCK_DROP_EVENTS === "1") {
      // Simulate OpenCode v2 closing /api/event mid-turn: no deltas ever arrive
      // over SSE, so the bridge must finish the turn via message polling.
      setTimeout(() => {
        subscribers.delete(res);
        try { res.end(); } catch {}
      }, 100);
    }
    return;
  }

  return send(res, 404, { error: `mock: no route ${url.pathname}` });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`mock opencode v2 service on http://127.0.0.1:${PORT} (password: ${PASSWORD})`);
});
