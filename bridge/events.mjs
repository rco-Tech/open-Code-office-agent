/**
 * OpenCode upstream event normalization.
 *
 * The bridge consumes one SSE stream (`/api/event`) and must understand two
 * protocols:
 *
 *   v1 (legacy): `message.part.updated` with `properties.part` / `delta`.
 *   v2: `session.text.delta`, `session.text.ended`, `session.tool.*`,
 *       `session.execution.*`, `session.permission.asked`, `session.idle`.
 *
 * Only these small, normalized events cross into the task pane:
 *
 *   { type: "delta",      delta }        append streamed text
 *   { type: "text",       text, final }  replace the answer with full text
 *   { type: "tool",       name, state }  tool lifecycle (informational only)
 *   { type: "status",     text, state }  execution step (informational only)
 *   { type: "permission", tool }         a blocked tool request
 *   { type: "retry",      retry }        provider retry
 *   { type: "error",      message }      a user-visible error
 *   { type: "idle" }                     the turn produced no more work
 *
 * Anything else is dropped. Raw upstream type names are never forwarded, so a
 * model- or provider-controlled string cannot change the pane's behavior.
 */

const MAX_TOOL_NAME = 64;
const MAX_STATE = 32;
const MAX_ERROR = 500;

const VALID_EVENT_TYPES = new Set([
  "delta",
  "text",
  "tool",
  "status",
  "permission",
  "retry",
  "error",
  "idle",
]);

const EXECUTION_LABELS = {
  started: "Running step…",
  updated: "Running step…",
  progress: "Running step…",
  completed: "Step complete",
  ended: "Step complete",
  failed: "Step failed",
  error: "Step failed",
  aborted: "Step cancelled",
  canceled: "Step cancelled",
  cancelled: "Step cancelled",
};

function clip(value, limit) {
  const text = typeof value === "string" ? value : "";
  return text.length > limit ? text.slice(0, limit) : text;
}

function propsOf(evt) {
  return evt && typeof evt.properties === "object" && evt.properties ? evt.properties : {};
}

function isAssistant(info) {
  return !!info && (info.type === "assistant" || info.role === "assistant");
}

function errorText(raw, fallback = "OpenCode reported an error") {
  if (typeof raw === "string" && raw) return clip(raw, MAX_ERROR);
  if (raw && typeof raw.message === "string" && raw.message) return clip(raw.message, MAX_ERROR);
  return fallback;
}

function toolName(props) {
  const raw =
    props.tool ||
    props.name ||
    props.part?.tool ||
    props.part?.name ||
    props.call?.name ||
    "";
  return clip(String(raw || "tool"), MAX_TOOL_NAME);
}

function toolState(props) {
  const raw = props.state?.status ?? props.part?.state?.status ?? props.status?.type ?? props.status ?? "";
  return clip(typeof raw === "string" ? raw : "", MAX_STATE);
}

function deltaText(props) {
  if (typeof props.delta === "string") return props.delta;
  if (typeof props.part?.delta === "string") return props.part.delta;
  return "";
}

function fullText(props) {
  if (typeof props.text === "string") return props.text;
  if (props.part?.type === "text" && typeof props.part.text === "string") return props.part.text;
  if (props.content?.type === "text" && typeof props.content.text === "string") return props.content.text;
  return "";
}

/**
 * Session id carried by an event, across v1 and v2 shapes.
 * Returns null when the event belongs to no identifiable session.
 */
export function eventSessionID(evt) {
  const p = propsOf(evt);
  return (
    p.sessionID ||
    p.sessionId ||
    p.part?.sessionID ||
    p.part?.sessionId ||
    p.info?.sessionID ||
    p.info?.sessionId ||
    p.message?.sessionID ||
    p.message?.sessionId ||
    p.execution?.sessionID ||
    p.execution?.sessionId ||
    null
  );
}

/**
 * Map one upstream event to zero or more normalized bridge events.
 * Pure: no turn state, no I/O.
 */
export function translateEvent(evt) {
  if (!evt || typeof evt !== "object") return [];
  const type = typeof evt.type === "string" ? evt.type : "";
  if (!type) return [];
  const props = propsOf(evt);

  /* ---------------------------------------------------------------- v2 ---- */

  if (type === "session.text.delta") {
    const delta = deltaText(props);
    return delta ? [{ type: "delta", delta }] : [];
  }

  if (type === "session.text.ended" || type === "session.text.completed") {
    const text = fullText(props);
    // An empty ended event carries no information; do not erase the answer.
    return text ? [{ type: "text", text, final: true }] : [];
  }

  if (type.startsWith("session.tool.")) {
    const suffix = type.slice("session.tool.".length);
    const state = toolState(props) || suffix;
    return [{ type: "tool", name: toolName(props), state }];
  }

  if (type.startsWith("session.execution.")) {
    const state = type.slice("session.execution.".length);
    const out = [];
    if (state === "failed" || state === "error") {
      out.push({ type: "error", message: errorText(props.error ?? props.message) });
    }
    out.push({ type: "status", text: EXECUTION_LABELS[state] || "Working…", state: clip(state, MAX_STATE) });
    return out;
  }

  if (type === "session.permission.asked" || type === "permission.asked") {
    const perm = props.permission || props;
    return [{ type: "permission", tool: clip(String(perm.tool || perm.pattern || "tool"), MAX_TOOL_NAME) }];
  }

  if (type === "session.error" || type === "message.error") {
    return [{ type: "error", message: errorText(props.error?.message ?? props.error ?? props.message) }];
  }

  if (type === "session.idle") {
    return [{ type: "idle" }];
  }

  if (type === "session.status") {
    const status = props.status;
    const idle = status === "idle" || status?.type === "idle";
    return idle ? [{ type: "idle" }] : [];
  }

  /* ---------------------------------------------------------------- v1 ---- */

  if (type === "message.part.updated") {
    const part = props.part || {};
    const delta = deltaText(props);
    if (delta) return [{ type: "delta", delta }];
    if (part.type === "text" && typeof part.text === "string") {
      return [{ type: "text", text: part.text, final: false }];
    }
    if (part.type === "tool") return [{ type: "tool", name: toolName(props), state: toolState(props) }];
    return [];
  }

  if (type === "message.updated") {
    const info = props.info || props.message || {};
    if (!isAssistant(info)) return [];
    const out = [];
    if (info.error?.message) out.push({ type: "error", message: errorText(info.error.message) });
    if (info.retry) out.push({ type: "retry", retry: info.retry });
    return out;
  }

  if (type.includes("retry")) {
    return [{ type: "retry", retry: props.retry || props }];
  }

  /* -------------------------------------------------------------- unknown -- */

  return [];
}

/** True when a normalized event is one the pane understands. */
export function isBridgeEvent(evt) {
  return !!evt && VALID_EVENT_TYPES.has(evt.type);
}

export const EVENT_LIMITS = { MAX_TOOL_NAME, MAX_STATE, MAX_ERROR };
