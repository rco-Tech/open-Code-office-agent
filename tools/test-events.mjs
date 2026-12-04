/**
 * Upstream event normalization tests. These run offline against
 * bridge/events.mjs; no OpenCode or network is required.
 *
 *   node tools/test-events.mjs
 */
import { EVENT_LIMITS, eventSessionID, isBridgeEvent, translateEvent } from "../bridge/events.mjs";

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

const types = (evt) => translateEvent(evt).map((e) => e.type);

/* -------------------------------------------------------------------------- */

console.log("== v2 text streaming ==");
{
  check("delta maps to a delta event", translateEvent({
    type: "session.text.delta",
    properties: { sessionID: "ses_1", delta: "hello " },
  }), [{ type: "delta", delta: "hello " }]);

  check("empty delta is dropped", translateEvent({
    type: "session.text.delta",
    properties: { sessionID: "ses_1", delta: "" },
  }), []);

  check("delta nested in part is accepted", translateEvent({
    type: "session.text.delta",
    properties: { sessionID: "ses_1", part: { delta: "x" } },
  }), [{ type: "delta", delta: "x" }]);

  check("text.ended is final text", translateEvent({
    type: "session.text.ended",
    properties: { sessionID: "ses_1", text: "full answer" },
  }), [{ type: "text", text: "full answer", final: true }]);

  check("text.completed is treated as ended", types({
    type: "session.text.completed",
    properties: { sessionID: "ses_1", text: "done" },
  }), ["text"]);

  check("empty text.ended does not erase the answer", translateEvent({
    type: "session.text.ended",
    properties: { sessionID: "ses_1" },
  }), []);
}

console.log("\n== v2 tool and execution lifecycle ==");
{
  check("tool.started", translateEvent({
    type: "session.tool.started",
    properties: { sessionID: "ses_1", tool: "read", state: { status: "started" } },
  }), [{ type: "tool", name: "read", state: "started" }]);

  check("tool.completed", translateEvent({
    type: "session.tool.completed",
    properties: { sessionID: "ses_1", tool: "read" },
  }), [{ type: "tool", name: "read", state: "completed" }]);

  check("tool.failed keeps the state", types({
    type: "session.tool.failed",
    properties: { sessionID: "ses_1", name: "bash" },
  }), ["tool"]);

  check("tool name falls back to \"tool\"", translateEvent({
    type: "session.tool.updated",
    properties: { sessionID: "ses_1" },
  })[0].name, "tool");

  check("tool name is clipped", translateEvent({
    type: "session.tool.started",
    properties: { sessionID: "ses_1", tool: "x".repeat(200) },
  })[0].name.length, EVENT_LIMITS.MAX_TOOL_NAME);

  check("execution.started is a status event", translateEvent({
    type: "session.execution.started",
    properties: { sessionID: "ses_1", executionID: "exe_1" },
  }), [{ type: "status", text: "Running step…", state: "started" }]);

  check("execution.completed is a status event", translateEvent({
    type: "session.execution.completed",
    properties: { sessionID: "ses_1" },
  }), [{ type: "status", text: "Step complete", state: "completed" }]);

  check("execution.failed emits an error then a status", types({
    type: "session.execution.failed",
    properties: { sessionID: "ses_1", error: { message: "step blew up" } },
  }), ["error", "status"]);

  const failed = translateEvent({
    type: "session.execution.failed",
    properties: { sessionID: "ses_1", error: { message: "step blew up" } },
  });
  check("execution failure message is surfaced", failed[0].message, "step blew up");

  check("execution cancelled is informational only", types({
    type: "session.execution.cancelled",
    properties: { sessionID: "ses_1" },
  }), ["status"]);
}

console.log("\n== v2 control events ==");
{
  check("permission.asked", translateEvent({
    type: "permission.asked",
    properties: { sessionID: "ses_1", permission: { tool: "bash" } },
  }), [{ type: "permission", tool: "bash" }]);

  check("session.permission.asked", translateEvent({
    type: "session.permission.asked",
    properties: { sessionID: "ses_1", pattern: "mcp_*" },
  }), [{ type: "permission", tool: "mcp_*" }]);

  check("session.error formats the message", translateEvent({
    type: "session.error",
    properties: { sessionID: "ses_1", error: { message: "provider down" } },
  }), [{ type: "error", message: "provider down" }]);

  check("session.error with no detail is still explicit", translateEvent({
    type: "session.error",
    properties: { sessionID: "ses_1" },
  })[0].message.length > 0, true);

  check("session.idle maps to idle", translateEvent({
    type: "session.idle",
    properties: { sessionID: "ses_1", status: "idle" },
  }), [{ type: "idle" }]);

  check("session.status idle maps to idle", types({
    type: "session.status",
    properties: { sessionID: "ses_1", status: { type: "idle" } },
  }), ["idle"]);

  check("session.status busy is dropped", translateEvent({
    type: "session.status",
    properties: { sessionID: "ses_1", status: "busy" },
  }), []);
}

console.log("\n== v1 compatibility ==");
{
  check("v1 delta", translateEvent({
    type: "message.part.updated",
    properties: { sessionID: "ses_1", delta: "abc", part: { type: "text", text: "abc" } },
  }), [{ type: "delta", delta: "abc" }]);

  check("v1 full text", translateEvent({
    type: "message.part.updated",
    properties: { sessionID: "ses_1", part: { type: "text", text: "abc" } },
  }), [{ type: "text", text: "abc", final: false }]);

  check("v1 tool part", translateEvent({
    type: "message.part.updated",
    properties: { sessionID: "ses_1", part: { type: "tool", tool: "read", state: { status: "running" } } },
  }), [{ type: "tool", name: "read", state: "running" }]);

  check("v1 assistant error", translateEvent({
    type: "message.updated",
    properties: { sessionID: "ses_1", info: { role: "assistant", error: { message: "boom" } } },
  }), [{ type: "error", message: "boom" }]);

  check("v1 assistant retry", types({
    type: "message.updated",
    properties: { sessionID: "ses_1", info: { role: "assistant", retry: { attempt: 2, error: { message: "503" } } } },
  }), ["retry"]);

  check("v1 user message is ignored", translateEvent({
    type: "message.updated",
    properties: { sessionID: "ses_1", info: { role: "user" } },
  }), []);

  check("generic retry event", types({
    type: "provider.retry",
    properties: { sessionID: "ses_1", retry: { attempt: 1 } },
  }), ["retry"]);
}

console.log("\n== unknown and hostile input ==");
{
  check("unknown session event is dropped", translateEvent({
    type: "session.something.new",
    properties: { sessionID: "ses_1", text: "leak" },
  }), []);

  check("unknown type never passes through", translateEvent({
    type: "assistant.delta",
    properties: { sessionID: "ses_1", delta: "x" },
  }), []);

  check("malformed event is dropped", [translateEvent(null), translateEvent("x"), translateEvent({})], [[], [], []]);

  const hostile = translateEvent({
    type: "session.text.delta",
    properties: { sessionID: "ses_1", delta: "<img src=x onerror=alert(1)>" },
  });
  check("text is passed as data, not markup", hostile[0].delta, "<img src=x onerror=alert(1)>");

  let allKnown = true;
  const samples = [
    "session.text.delta", "session.text.ended", "session.tool.started", "session.execution.failed",
    "permission.asked", "session.error", "session.idle", "message.part.updated", "message.updated",
    "message.error", "session.status", "provider.retry",
  ];
  for (const type of samples) {
    for (const evt of translateEvent({ type, properties: { sessionID: "s", delta: "d", text: "t", tool: "x", error: { message: "e" } } })) {
      if (!isBridgeEvent(evt)) allKnown = false;
    }
  }
  ok("every emitted event is a pane-safe type", allKnown);
}

console.log("\n== session id extraction ==");
{
  check("properties.sessionID", eventSessionID({ properties: { sessionID: "ses_a" } }), "ses_a");
  check("properties.sessionId", eventSessionID({ properties: { sessionId: "ses_b" } }), "ses_b");
  check("nested part", eventSessionID({ properties: { part: { sessionID: "ses_c" } } }), "ses_c");
  check("nested info", eventSessionID({ properties: { info: { sessionID: "ses_d" } } }), "ses_d");
  check("nested execution", eventSessionID({ properties: { execution: { sessionID: "ses_e" } } }), "ses_e");
  check("missing id is null", eventSessionID({ type: "x", properties: {} }), null);
  check("null event is null", eventSessionID(null), null);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
