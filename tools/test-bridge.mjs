/**
 * Bridge test suite: service discovery, auth recovery, sandbox enforcement,
 * resilience (dead SSE stream, rejected agent selection), and HTTP hardening.
 *
 *   node tools/test-bridge.mjs
 */
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BRIDGE_PORT = process.env.TEST_BRIDGE_PORT || "3100";
const MOCK_PORT = process.env.TEST_MOCK_PORT || "28895";
const DEFAULT_PORT = process.env.TEST_DEFAULT_PORT || "49376";
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
const BRIDGE = `https://localhost:${BRIDGE_PORT}`;
const TMP = path.join(os.tmpdir(), "bridgetest");
const BRIDGE_TOKEN = "bridge-test-token";
const rawFetch = globalThis.fetch;

// Routine bridge calls authenticate exactly as the task pane does. Security
// regressions use rawFetch below to verify missing/invalid credentials fail.
globalThis.fetch = (url, options = {}) => {
  if (!String(url).startsWith(`${BRIDGE}/api/`)) return rawFetch(url, options);
  const headers = new Headers(options.headers || {});
  headers.set("x-opencode-excel-token", BRIDGE_TOKEN);
  return rawFetch(url, { ...options, headers });
};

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(file, env) {
  const proc = spawn(process.execPath, [path.join(ROOT, "tools", file)], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stderr.on("data", (d) => process.stderr.write(`[${file}] ${d}`));
  return proc;
}

function startBridge(env, home) {
  const proc = spawn(process.execPath, [path.join(ROOT, "bridge", "server.mjs")], {
    env: {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: path.join(home, ".local", "state"),
      XDG_CONFIG_HOME: path.join(home, ".config"),
      OPENCODE_SERVICE_DEFAULT_PORTS: DEFAULT_PORT,
      BRIDGE_API_TOKEN: BRIDGE_TOKEN,
      BRIDGE_SKIP_CERT_INSTALL: "1",
      SERVICE_HEALTH_INTERVAL_MS: "150",
      OPENCODE_OFFICE_WORKSPACE: path.join(home, "workspace"),
      AUDIT_CONTENT: "metadata",
      PORT: BRIDGE_PORT,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout.on("data", (d) => (log += d.toString()));
  proc.stderr.on("data", (d) => (log += d.toString()));
  return { proc, getLog: () => log };
}

async function waitForStatus(predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BRIDGE}/api/status`);
      last = await res.json();
      if (predicate(last)) return last;
    } catch {
      /* not up yet */
    }
    await sleep(300);
  }
  return last;
}

/** Open an SSE stream and collect events until `done` or timeout. */
async function collectEvents(sessionID, timeoutMs = 30000) {
  const res = await fetch(`${BRIDGE}/api/events?sessionID=${encodeURIComponent(sessionID)}`, {
    headers: { accept: "text/event-stream" },
  });
  const events = [];
  const reader = res.body.getReader();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { value, done } = await Promise.race([
      reader.read(),
      sleep(Math.max(0, deadline - Date.now())).then(() => ({ value: undefined, done: true })),
    ]);
    if (done || !value) break;
    buffer += Buffer.from(value).toString("utf8");
    let i;
    while ((i = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      const line = frame.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      try {
        const evt = JSON.parse(line.slice(5).trim());
        events.push(evt);
        if (evt.type === "done") {
          await reader.cancel();
          return events;
        }
      } catch {
        /* ignore */
      }
    }
  }
  try {
    await reader.cancel();
  } catch {}
  return events;
}

async function newSession() {
  const res = await fetch(`${BRIDGE}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  return res.json();
}

/** Fetch a raw status code while overriding the Host header (fetch may ignore it). */
function statusWithHost(host) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port: BRIDGE_PORT,
        path: "/api/status",
        method: "GET",
        headers: { host },
        rejectUnauthorized: false,
        timeout: 5000,
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      }
    );
    req.on("timeout", () => req.destroy(new Error("host probe timed out")));
    req.on("error", reject);
    req.end();
  });
}

async function prompt(sessionID, text, agent, model) {
  const res = await fetch(`${BRIDGE}/api/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionID, text, agent, model }),
  });
  return res.json();
}

/* ---------------------------------------------------------------- scenarios */

async function scenario(name, fn) {
  console.log(`\n== ${name} ==`);
  const kill = [];
  try {
    await fn(kill);
  } catch (err) {
    checks++;
    failures++;
    console.log(`  FAIL  threw: ${err.message}`);
  } finally {
    for (const p of kill) {
      try {
        p.kill("SIGKILL");
      } catch {}
    }
    await sleep(400);
  }
}

async function main() {
  fs.rmSync(TMP, { recursive: true, force: true });

  /* 1. discovery from the registration file ------------------------------- */
  await scenario("discovery: registration file (no env vars)", async (kill) => {
    const home = path.join(TMP, "reg");
    fs.mkdirSync(path.join(home, ".local", "state", "opencode"), { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "fromfile" });
    kill.push(mock);
    await sleep(600);
    fs.writeFileSync(
      path.join(home, ".local", "state", "opencode", "service.json"),
      JSON.stringify({ id: "abc", version: "2.0.0", url: MOCK_URL, pid: 1, password: "fromfile" })
    );
    const bridge = startBridge({}, home);
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected);
    ok("connected", !!status.connected, JSON.stringify(status));
    ok("sourced from registration file", /registration/.test(status.source || ""), status.source);
    ok("password from file was accepted (no 401)", status.version === "2.2.6-mock", JSON.stringify(status));
  });

  /* 2. discovery from the service config file ----------------------------- */
  await scenario("discovery: service config file (port + password only)", async (kill) => {
    const home = path.join(TMP, "cfg");
    fs.mkdirSync(path.join(home, ".config", "opencode"), { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "cfgpass" });
    kill.push(mock);
    await sleep(600);
    fs.writeFileSync(
      path.join(home, ".config", "opencode", "service.json"),
      JSON.stringify({ port: Number(MOCK_PORT), hostname: "127.0.0.1", password: "cfgpass" })
    );
    const bridge = startBridge({}, home);
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected);
    ok("connected", !!status.connected, JSON.stringify(status));
    ok("sourced from service config", /service config/.test(status.source || ""), status.source);
  });

  /* 3. discovery from a default port -------------------------------------- */
  await scenario("discovery: default port fallback", async (kill) => {
    const home = path.join(TMP, "default");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: DEFAULT_PORT, MOCK_PASSWORD: "defpass" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_PASSWORD: "defpass" }, home);
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected);
    ok("connected", !!status.connected, JSON.stringify(status));
    ok("sourced from default port", /default port/.test(status.source || ""), status.source);
  });

  /* 4. 401 -> CLI password recovery --------------------------------------- */
  await scenario("auth: recovers password via `opencode service get password`", async (kill) => {
    const home = path.join(TMP, "cli");
    fs.mkdirSync(path.join(home, "bin"), { recursive: true });
    const fakeCli = path.join(home, "bin", "opencode");
    fs.writeFileSync(fakeCli, `#!/bin/sh\nif [ "$1" = "service" ] && [ "$2" = "get" ] && [ "$3" = "password" ]; then echo "clipass"; fi\n`);
    fs.chmodSync(fakeCli, 0o755);
    // Windows shells resolve .cmd shims, not extensionless shell scripts.
    fs.writeFileSync(
      path.join(home, "bin", "opencode.cmd"),
      '@echo off\r\nif "%1"=="service" if "%2"=="get" if "%3"=="password" echo clipass\r\n'
    );

    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "clipass" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge(
      { PATH: `${path.join(home, "bin")}${path.delimiter}${process.env.PATH}`, OPENCODE_SERVICE_URL: MOCK_URL },
      home
    );
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected);
    ok("connected after CLI password recovery", !!status.connected, JSON.stringify(status));
    ok("source mentions the CLI", /service get password/.test(status.source || ""), status.source);
  });

  /* 5. no service at all ---------------------------------------------------- */
  await scenario("no service: /api/status reports 503 with a hint", async (kill) => {
    const home = path.join(TMP, "none");
    const fakeBin = path.join(home, "bin");
    fs.mkdirSync(fakeBin, { recursive: true });
    // Shadow the real `opencode` CLI with a silent shim so it cannot point the
    // bridge at the live desktop service during this scenario.
    fs.writeFileSync(path.join(fakeBin, "opencode"), "#!/bin/sh\nexit 0\n");
    fs.writeFileSync(path.join(fakeBin, "opencode.cmd"), "@echo off\r\nexit /b 0\r\n");
    const bridge = startBridge(
      {
        OPENCODE_SERVICE_URL: "http://127.0.0.1:1",
        PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
      },
      home
    );
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected === false && !!s.hint);
    ok("reports not connected", status && status.connected === false, JSON.stringify(status));
    ok("includes an actionable hint", /opencode/i.test(status.hint || ""), status.hint);
    const res = await fetch(`${BRIDGE}/api/session`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    ok("session creation returns 503 when unconnected", res.status === 503, `status ${res.status}`);
  });

  /* 6. OpenCode v1 is refused ---------------------------------------------- */
  await scenario("OpenCode v1: sessions are refused (sandbox requires v2)", async (kill) => {
    const home = path.join(TMP, "v1");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode-v1.mjs", { PORT: "4096", MOCK_PASSWORD: "v1pass", MOCK_DELAY: "120" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: "http://127.0.0.1:4096", OPENCODE_SERVICE_PASSWORD: "v1pass" }, home);
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected === false && !!s.hint);
    ok("v1 service is detected but rejected", !status.connected && status.version === "1.1.0-mock", JSON.stringify(status));
    ok("version gate names the minimum", /2\.2\.6/.test(status.hint || ""), status.hint);

    const res = await fetch(`${BRIDGE}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    ok("v1 session creation is refused", res.status === 503, `status ${res.status}`);
    const body = await res.json();
    ok("refusal explains the version requirement", /2\.2\.6|tool-less hard policy/i.test(body.error || ""), body.error);
  });

  /* 7. sandbox escape is refused ------------------------------------------- */
  await scenario("OpenCode old-v2: 2.2.5 is refused at the policy floor", async (kill) => {
    const home = path.join(TMP, "old-v2");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", {
      PORT: MOCK_PORT,
      MOCK_PASSWORD: "secret",
      MOCK_VERSION: "2.2.5",
    });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    const status = await waitForStatus((s) => s && s.connected === false && /2\.2\.6/.test(s.hint || ""));
    ok("old v2 remains offline", status && !status.connected && status.version === "2.2.5", JSON.stringify(status));
    const res = await fetch(`${BRIDGE}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    ok("old v2 cannot create a session", res.status === 503, `status ${res.status}`);
  });

  await scenario("OpenCode version health: a downgrade invalidates discovery", async (kill) => {
    const home = path.join(TMP, "version-recheck");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const auth = "Basic " + Buffer.from("opencode:secret").toString("base64");
    const changed = await fetch(`${MOCK_URL}/api/test/version`, {
      method: "POST",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify({ version: "2.2.5" }),
    });
    ok("mock service accepts the downgrade probe", changed.status === 200, `status ${changed.status}`);
    const downgraded = await waitForStatus((s) => s && s.connected === false && /2\.2\.6/.test(s.hint || ""), 5000);
    ok("health recheck closes the version gate", downgraded && !downgraded.connected && downgraded.version === "2.2.5", JSON.stringify(downgraded));
    const session = await fetch(`${BRIDGE}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    ok("downgraded service cannot create a session", session.status === 503, `status ${session.status}`);
  });

  /* sandbox escape is refused ----------------------------------------------- */
  await scenario("sandbox: refuses sessions and prompts outside the workspace", async (kill) => {
    const home = path.join(TMP, "escape");
    fs.mkdirSync(home, { recursive: true });
    const outside = process.platform === "win32" ? "C:\\Windows\\Temp" : "/tmp";
    const mock = start("mock-opencode.mjs", {
      PORT: MOCK_PORT,
      MOCK_PASSWORD: "secret",
      MOCK_SESSION_LOCATION: outside,
    });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await fetch(`${BRIDGE}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    ok("session creation is refused", session.status === 502, `status ${session.status}`);
    const sessionBody = await session.json();
    ok("refusal explains the expected workspace", /unsandboxed session/i.test(sessionBody.error || ""), sessionBody.error);

    const prompted = await fetch(`${BRIDGE}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: "ses_mock_1", text: "hello" }),
    });
    ok("prompt is refused", prompted.status === 403, `status ${prompted.status}`);
    const promptBody = await prompted.json();
    ok("prompt refusal names the sandbox", /sandboxed workspace/i.test(promptBody.error || ""), promptBody.error);
  });

  /* 9. dead SSE stream -> polling fallback ---------------------------------- */
  await scenario("resilience: turn completes even when /api/event keeps dying", async (kill) => {
    const home = path.join(TMP, "dropevents");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DROP_EVENTS: "1", MOCK_DELAY: "20" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    await prompt(session.sessionID, "hello");
    const events = await collectEvents(session.sessionID, 40000);
    const types = events.map((e) => e.type);
    ok("turn completes despite the stream dying", types.includes("done"), JSON.stringify(types));
    const done = events.find((e) => e.type === "done");
    ok("full answer recovered by polling", !!done && done.text.includes("Initech"), JSON.stringify(done && done.text.slice(0, 80)));
  });

  /* 10. rejected agent selection is fatal ----------------------------------- */
  await scenario("prompt: an agent the server rejects is not silently dropped", async (kill) => {
    const home = path.join(TMP, "agent");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_REJECT_AGENTS: "1", MOCK_DELAY: "20" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    const blockedSkill = await fetch(`${BRIDGE}/api/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: session.sessionID, text: "hello", skill: "financial-analysis" }),
    });
    ok("managed workspace refuses prompt skill attachments", blockedSkill.status === 403, `status ${blockedSkill.status}`);
    const result = await prompt(session.sessionID, "hello", "excel");
    ok("prompt is refused", result.ok !== true, JSON.stringify(result));
    ok("error names the agent switch", /Could not switch agent/i.test(result.error || ""), result.error);

    const auth = "Basic " + Buffer.from("opencode:secret").toString("base64");
    const state = await (await fetch(`${MOCK_URL}/api/test/state`, { headers: { authorization: auth } })).json();
    ok("no prompt reached the model", !state.lastPromptText, state.lastPromptText);
  });

  /* 11. HTTP hardening ------------------------------------------------------- */
  await scenario("http hardening: 404s, bad bodies, path traversal", async (kill) => {
    const home = path.join(TMP, "hard");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const unauthAudit = await rawFetch(`${BRIDGE}/api/audit`);
    ok("audit endpoint rejects missing authentication", unauthAudit.status === 401, `status ${unauthAudit.status}`);
    const badOrigin = await rawFetch(`${BRIDGE}/api/audit`, {
      headers: { "x-opencode-excel-token": BRIDGE_TOKEN, origin: "https://unrelated.example" },
    });
    ok("API rejects an unrelated browser origin", badOrigin.status === 403, `status ${badOrigin.status}`);
    const badHostStatus = await statusWithHost(`example.test:${BRIDGE_PORT}`);
    ok("bridge rejects an unrelated Host header", badHostStatus === 403, `status ${badHostStatus}`);

    const unknown = await fetch(`${BRIDGE}/api/nope`);
    ok("unknown endpoint -> 404", unknown.status === 404, `status ${unknown.status}`);

    const missing = await fetch(`${BRIDGE}/api/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionID: "x" }) });
    ok("prompt without text -> 400", missing.status === 400, `status ${missing.status}`);

    const badJson = await fetch(`${BRIDGE}/api/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    ok("malformed JSON body -> 400 (no crash)", badJson.status === 400, `status ${badJson.status}`);

    const upload = await fetch(`${BRIDGE}/api/attachment`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "../budget.csv", type: "text/csv", data: Buffer.from("Month,Amount\nJan,10").toString("base64") }),
    });
    const uploaded = await upload.json();
    ok("attachment upload is accepted", upload.status === 201 && uploaded.id && /^file:/.test(uploaded.uri || ""), JSON.stringify(uploaded));
    ok("attachment filename is sanitized", uploaded.name === "budget.csv", uploaded.name);
    const attachmentSession = await newSession();
    const attachmentPrompt = await fetch(`${BRIDGE}/api/prompt`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: attachmentSession.sessionID, text: "read this file", files: [{ id: uploaded.id, uri: uploaded.uri, name: uploaded.name }] }),
    });
    const attachmentPromptBody = await attachmentPrompt.json();
    const auth = "Basic " + Buffer.from("opencode:secret").toString("base64");
    const attachmentState = await (await fetch(`${MOCK_URL}/api/test/state`, { headers: { authorization: auth } })).json();
    ok("attachment URI reaches the OpenCode prompt API", attachmentPromptBody.ok === true && attachmentState.lastPromptFiles?.[0]?.uri === uploaded.uri, JSON.stringify(attachmentState.lastPromptFiles));
    const badUpload = await fetch(`${BRIDGE}/api/attachment`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "bad.bin", data: "not-base64" })
    });
    ok("invalid attachment data is rejected", badUpload.status === 400, `status ${badUpload.status}`);
    const removeUpload = await fetch(`${BRIDGE}/api/attachment?id=${encodeURIComponent(uploaded.id)}`, { method: "DELETE" });
    ok("attachment can be removed", removeUpload.status === 200, `status ${removeUpload.status}`);

    const traversal = await fetch(`${BRIDGE}/assets/..%2f..%2fpackage.json`);
    ok("path traversal blocked", traversal.status === 404 || traversal.status === 403, `status ${traversal.status}`);
    const outside = await fetch(`${BRIDGE}/assets/../../etc/passwd`);
    ok("no file outside the project is served", outside.status !== 200, `status ${outside.status}`);

    const pane = await fetch(`${BRIDGE}/taskpane.html`);
    ok("pane served as html", pane.status === 200 && /text\/html/.test(pane.headers.get("content-type") || ""), pane.headers.get("content-type"));
    const paneBody = await pane.text();
    ok("pane loads the formatter script", paneBody.includes('src="format.js"'));
    ok("pane receives the bridge API token", paneBody.includes(`content="${BRIDGE_TOKEN}"`), paneBody.slice(0, 200));
    ok("pane does not expose the token placeholder", !paneBody.includes("__OPENCODE_EXCEL_BRIDGE_TOKEN__"));
    const css = await fetch(`${BRIDGE}/taskpane-clean.css`);
    ok("clean UI css served with the right mime type", /text\/css/.test(css.headers.get("content-type") || ""), css.headers.get("content-type"));
    const cssBody = await css.text();
    ok("settings popover blocks horizontal overflow", /\.settings-popover[\s\S]*?overflow-x:\s*hidden/.test(cssBody), cssBody.slice(0, 500));
    const format = await fetch(`${BRIDGE}/format.js`);
    const formatBody = await format.text();
    ok("formatter script is served", format.status === 200 && /javascript/.test(format.headers.get("content-type") || ""), `status ${format.status}, ${format.headers.get("content-type")}`);
    ok("formatter script defines formatSheet", formatBody.includes("OpenCodeExcelFormat") && formatBody.includes("formatSheet"));
    const icon = await fetch(`${BRIDGE}/assets/icon-80.png`);
    ok("icon served", icon.status === 200 && /image\/png/.test(icon.headers.get("content-type") || ""), icon.headers.get("content-type"));

    // still healthy after all that
    const after = await (await fetch(`${BRIDGE}/api/status`)).json();
    ok("bridge still connected after bad requests", after.connected === true, JSON.stringify(after));
  });

  /* 10. two panes share one session ----------------------------------------- */
  await scenario("two clients receive the same stream", async (kill) => {
    const home = path.join(TMP, "two");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DELAY: "30" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    const [a, b] = await Promise.all([collectEvents(session.sessionID, 25000), (async () => { await sleep(150); await prompt(session.sessionID, "hello"); return collectEvents(session.sessionID, 25000); })()]);
    ok("client A saw the turn complete", a.map((e) => e.type).includes("done"), JSON.stringify(a.map((e) => e.type)));
    ok("client B saw the turn complete", b.map((e) => e.type).includes("done"), JSON.stringify(b.map((e) => e.type)));
    const textA = (a.find((e) => e.type === "done") || {}).text || "";
    const textB = (b.find((e) => e.type === "done") || {}).text || "";
    ok("both clients got identical text", textA === textB && textA.length > 0, `${textA.length} vs ${textB.length}`);
  });

  /* 10b. v2 upstream event protocol ---------------------------------------- */
  await scenario("v2 events: deltas, text.ended, tool and execution are translated", async (kill) => {
    const home = path.join(TMP, "v2events");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", {
      PORT: MOCK_PORT,
      MOCK_PASSWORD: "secret",
      MOCK_EVENT_PROTOCOL: "v2",
      MOCK_EMIT_TOOLS: "1",
      MOCK_DELAY: "20",
    });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    const observed = collectEvents(session.sessionID, 30000);
    // Let the bridge finish connecting to the mock's stream before the turn starts.
    await sleep(600);
    await prompt(session.sessionID, "hello");
    const events = await observed;
    const types = events.map((e) => e.type);

    ok("v2 deltas reach the pane as delta events", types.filter((t) => t === "delta").length > 3, JSON.stringify(types));
    ok(
      "v2 tool lifecycle reaches the pane",
      events.some((e) => e.type === "tool" && e.name === "read"),
      JSON.stringify(events.filter((e) => e.type === "tool"))
    );
    ok(
      "v2 execution lifecycle arrives as status",
      events.some((e) => e.type === "status"),
      JSON.stringify(events.filter((e) => e.type === "status"))
    );
    const done = events.find((e) => e.type === "done");
    ok("turn completes with the v2 stream", !!done, JSON.stringify(types));
    ok("final text matches the full answer", !!done && done.text.includes("Initech"), done && done.text.slice(0, 80));
    const known = new Set(["ready", "delta", "text", "tool", "status", "permission", "retry", "error", "done"]);
    ok("no raw upstream event names reach the pane", types.every((t) => known.has(t)), JSON.stringify(types));
  });

  /* 10c. thinking models must not be aborted ------------------------------- */
  await scenario("reasoning: a long thinking phase is not mistaken for silence", async (kill) => {
    const home = path.join(TMP, "reasoning");
    fs.mkdirSync(home, { recursive: true });
    // The mock reasons for 5s before emitting any text; the bridge's silence
    // grace is 1.5s, so a naive "no text means no work" rule would abort it.
    const mock = start("mock-opencode.mjs", {
      PORT: MOCK_PORT,
      MOCK_PASSWORD: "secret",
      MOCK_DELAY: "20",
      MOCK_REASONING_MS: "5000",
    });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge(
      {
        OPENCODE_SERVICE_URL: MOCK_URL,
        OPENCODE_SERVICE_PASSWORD: "secret",
        EMPTY_TURN_GRACE_MS: "1500",
      },
      home
    );
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    await prompt(session.sessionID, "hello");
    const events = await collectEvents(session.sessionID, 40000);
    const done = events.find((e) => e.type === "done");
    const types = events.map((e) => e.type);

    ok("turn completes during reasoning", !!done, JSON.stringify(types));
    ok(
      "turn is not aborted for producing nothing",
      !!done && !/produced no|no reply/i.test(done.error || ""),
      JSON.stringify(done && done.error)
    );
    ok("final text still arrives after thinking", !!done && done.text.includes("Initech"), done && done.text.slice(0, 80));
    ok("reasoning progress is surfaced as status", types.includes("status"), JSON.stringify(types));
    ok("no reasoning text reaches the pane", !JSON.stringify(events).includes("weighing the workbook"), "reasoning leaked");
  });

  /* 10d. a genuinely silent turn must still end ---------------------------- */
  await scenario("reasoning: a turn with no assistant message still ends", async (kill) => {
    const home = path.join(TMP, "silent");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", {
      PORT: MOCK_PORT,
      MOCK_PASSWORD: "secret",
      MOCK_DELAY: "20",
      MOCK_NO_ASSISTANT: "1",
    });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge(
      {
        OPENCODE_SERVICE_URL: MOCK_URL,
        OPENCODE_SERVICE_PASSWORD: "secret",
        EMPTY_TURN_GRACE_MS: "1500",
      },
      home
    );
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    await prompt(session.sessionID, "hello");
    const started = Date.now();
    const events = await collectEvents(session.sessionID, 40000);
    const done = events.find((e) => e.type === "done");
    ok("silent turn still completes", !!done, JSON.stringify(events.map((e) => e.type)));
    ok("silent turn does not hang for the full timeout", Date.now() - started < 30000, `${Date.now() - started}ms`);
  });

  /* 10e. bridge-side prompt limits ------------------------------------------ */
  await scenario("limits: oversized prompts, attachment count, and per-session rate", async (kill) => {    const home = path.join(TMP, "limits");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DELAY: "20" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge(
      {
        OPENCODE_SERVICE_URL: MOCK_URL,
        OPENCODE_SERVICE_PASSWORD: "secret",
        PROMPT_RATE_LIMIT: "3",
        PROMPT_RATE_WINDOW_MS: "60000",
      },
      home
    );
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    const post = (body) =>
      fetch(`${BRIDGE}/api/prompt`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const oversized = await post({ sessionID: session.sessionID, text: "x".repeat(200001) });
    ok("oversized prompt is rejected", oversized.status === 413, `status ${oversized.status}`);
    const oversizedBody = await oversized.json();
    ok("oversized prompt names the character limit", /200000/.test(oversizedBody.error || ""), oversizedBody.error);

    const tooManyFiles = await post({
      sessionID: session.sessionID,
      text: "hello",
      files: new Array(21).fill({ id: "missing", uri: "file:///missing" }),
    });
    ok("more than 20 attachments is rejected", tooManyFiles.status === 400, `status ${tooManyFiles.status}`);

    const statuses = [];
    let limited = null;
    for (let i = 0; i < 4; i++) {
      const res = await post({ sessionID: session.sessionID, text: "turn " + i });
      statuses.push(res.status);
      if (i === 3) limited = res;
    }
    check("three prompts are admitted", statuses.slice(0, 3), [200, 200, 200]);
    check("the fourth prompt is rate limited", statuses[3], 429);
    ok("rate limit sends Retry-After", /^[0-9]+$/.test(limited.headers.get("retry-after") || ""), limited.headers.get("retry-after"));
  });

  /* 11. model list + model switch ------------------------------------------ */
  await scenario("models: list, reject unknown, switch before prompting", async (kill) => {
    const home = path.join(TMP, "models");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DELAY: "20" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const models = await (await fetch(`${BRIDGE}/api/models`)).json();
    // The mock lists one model under two providers, and a Go-tier fast model, so
    // the pane's provider disambiguation and fallback order are exercised.
    check(
      "models endpoint returns every enabled model",
      models.models.map((m) => m.providerID + "/" + m.id).sort(),
      [
        "mock/mock-smart",
        "openai/paid-dashboard",
        "opencode-go/flint-40b-free",
        "opencode-go/glm-5.3-flash",
        "opencode/flint-40b-free",
        "opencode/mimo-v2.6-flash-free",
      ]
    );
    ok("models carry id + providerID", models.models.every((m) => m.id && m.providerID && m.name), JSON.stringify(models));
    ok("disabled models are hidden", !models.models.some((m) => m.id === "disabled-model"), JSON.stringify(models));
    ok("free OpenCode models are marked for safe fallback", models.models.filter((m) => m.providerID === "opencode").every((m) => m.isFree === true), JSON.stringify(models));
    ok("paid models are never marked free", models.models.find((m) => m.id === "paid-dashboard")?.isFree === false, JSON.stringify(models));
    ok(
      "the same model id can be listed under two providers",
      models.models.filter((m) => m.id === "flint-40b-free").map((m) => m.providerID).sort(),
      ["opencode", "opencode-go"]
    );
    ok(
      "a paid provider copy of a free id is not marked free",
      models.models.find((m) => m.id === "flint-40b-free" && m.providerID === "opencode-go")?.isFree === false,
      JSON.stringify(models.models)
    );
    check("default model is returned in compact form", models.defaultModel && models.defaultModel.id, "flint-40b-free");

    const session = await newSession();
    const bad = await prompt(session.sessionID, "hello", null, { id: "nope", providerID: "mock" });
    ok("unknown model is rejected", /Could not switch model/.test(bad.error || ""), JSON.stringify(bad));

    const good = await prompt(session.sessionID, "hello", null, { id: "mock-smart", providerID: "mock" });
    ok("known model is accepted", good.ok === true, JSON.stringify(good));

    const auth = "Basic " + Buffer.from("opencode:secret").toString("base64");
    const state = await (await fetch(`${MOCK_URL}/api/test/state`, { headers: { authorization: auth } })).json();
    check("session switched to the requested model", state.model, { id: "mock-smart", providerID: "mock" });

    const events = await collectEvents(session.sessionID, 20000);
    const done = events.find((e) => e.type === "done");
    ok("turn after the switch completes", !!done, JSON.stringify(events.map((e) => e.type)));
    ok("switched turn returns the v2 text content", !!done && done.text.includes("Initech"), done && done.text.slice(0, 80));
  });

  /* 11b. reasoning effort (model variants) --------------------------------- */
  await scenario("effort: variants are exposed, validated, and passed through", async (kill) => {
    const home = path.join(TMP, "effort");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DELAY: "20" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const models = await (await fetch(`${BRIDGE}/api/models`)).json();
    const flint = models.models.find((m) => m.id === "flint-40b-free");
    ok("models expose their effort variants", !!flint && Array.isArray(flint.variants), JSON.stringify(flint));
    check("variant ids are reported", flint && flint.variants.map((v) => v.id), ["low", "high", "max"]);
    check(
      "variant reasoning effort is reported",
      flint && flint.variants.map((v) => v.reasoningEffort),
      ["low", "high", "max"]
    );
    const plain = models.models.find((m) => m.id === "mock-smart");
    check("models without variants report an empty list", plain && plain.variants, []);

    const session = await newSession();
    const posted = async (body) =>
      fetch(`${BRIDGE}/api/prompt`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const bogus = await posted({
      sessionID: session.sessionID,
      text: "hello",
      model: { providerID: "opencode", id: "flint-40b-free", variant: "ultra" },
    });
    ok("an unknown variant is refused", bogus.status === 400, `status ${bogus.status}`);
    const bogusBody = await bogus.json();
    ok("the refusal names the available variants", /low, high, max/.test(bogusBody.error || ""), bogusBody.error);

    const noVariants = await posted({
      sessionID: session.sessionID,
      text: "hello",
      model: { providerID: "mock", id: "mock-smart", variant: "high" },
    });
    ok("a variant on a model without variants is refused", noVariants.status === 400, `status ${noVariants.status}`);

    const good = await posted({
      sessionID: session.sessionID,
      text: "hello",
      model: { providerID: "opencode", id: "flint-40b-free", variant: "high" },
    });
    ok("a declared variant is accepted", good.status === 200, JSON.stringify(await good.json()));

    const auth = "Basic " + Buffer.from("opencode:secret").toString("base64");
    const state = await (await fetch(`${MOCK_URL}/api/test/state`, { headers: { authorization: auth } })).json();
    check("the variant reaches the OpenCode session", state.model, {
      id: "flint-40b-free",
      providerID: "opencode",
      variant: "high",
    });
  });

  /* 12. agent list ---------------------------------------------------------- */
  await scenario("agents: list only visible primary/all agents", async (kill) => {
    const home = path.join(TMP, "agents-list");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DELAY: "20" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const data = await (await fetch(`${BRIDGE}/api/agents`)).json();
    const ids = (data.agents || []).map((a) => a.id);
    ok("lists a primary agent", ids.includes("build"), JSON.stringify(ids));
    ok("lists an all-mode agent", ids.includes("writer"), JSON.stringify(ids));
    ok("hides a subagent", !ids.includes("explore"), JSON.stringify(ids));
  });

  /* 13. provider failure surfaced as an error ------------------------------ */
  await scenario("errors: provider failure is surfaced instead of an empty answer", async (kill) => {
    const home = path.join(TMP, "fail");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret", MOCK_DELAY: "20", MOCK_FAIL: "1" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge({ OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret" }, home);
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const session = await newSession();
    const result = await prompt(session.sessionID, "hello");
    ok("prompt is admitted", result.ok === true, JSON.stringify(result));

    const events = await collectEvents(session.sessionID, 20000);
    const done = events.find((e) => e.type === "done");
    ok("turn completes on a provider failure", !!done, JSON.stringify(events.map((e) => e.type)));
    ok("done carries the provider error", !!done && /503 Upstream request failed/.test(done.error || ""), JSON.stringify(done));
    ok("no text is invented", !!done && done.text === "", JSON.stringify(done));
  });

  /* 14. audit log: metadata-only default, rotation, clear ------------------ */
  await scenario("audit: metadata only, bounded rotation, and clear", async (kill) => {
    const home = path.join(TMP, "audit-meta");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge(
      { OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret", AUDIT_MAX_BYTES: "4096" },
      home
    );
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const postAudit = (record) =>
      fetch(`${BRIDGE}/api/audit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(record),
      });

    const secretPrompt = "AUDIT_SECRET_PROMPT payroll";
    const requestPost = await postAudit({
      sessionID: "ses_audit_secret",
      requestID: "req_audit_secret",
      type: "request",
      at: "2026-12-04T10:00:00.000Z",
      payload: {
        prompt: secretPrompt,
        selection: "SensitiveSheet!A1:B2",
        sheets: ["SensitiveSheet"],
        model: { providerID: "mock", id: "mock-smart" },
        attachments: [{ name: "secret.csv", size: 42, type: "text/csv" }],
      },
    });
    ok("request audit event accepted", requestPost.status === 200, `status ${requestPost.status}`);

    await postAudit({
      type: "apply",
      sessionID: "ses_audit_secret",
      payload: {
        summary: "SECRET_APPLY_SUMMARY",
        operations: [{ op: "setValues" }, { op: "addSheet" }],
        results: [{ ok: true }, { ok: false }],
        verification: [],
      },
    });
    await postAudit({
      type: "undo",
      sessionID: "ses_audit_secret",
      payload: { summary: "SECRET_UNDO_SUMMARY", operations: [{ op: "setValues" }] },
    });

    const listed = await (await fetch(`${BRIDGE}/api/audit?limit=50`)).json();
    ok("audit reports metadata mode", listed.contentMode === "metadata", listed.contentMode);
    const types = listed.entries.map((e) => e.type);
    for (const type of ["request", "apply", "undo"]) {
      ok(`bridge stores ${type} events`, types.includes(type), JSON.stringify(types));
    }
    const serialized = JSON.stringify(listed.entries);
    for (const secret of [secretPrompt, "SECRET_APPLY_SUMMARY", "SECRET_UNDO_SUMMARY", "SensitiveSheet", "secret.csv", "ses_audit_secret", "req_audit_secret"]) {
      ok("audit response omits " + JSON.stringify(secret.slice(0, 24)), !serialized.includes(secret), serialized.slice(0, 400));
    }
    const requestEntry = listed.entries.find((e) => e.type === "request");
    ok("session id is hashed", /^sha256:[0-9a-f]{16}$/.test(requestEntry.session || ""), requestEntry.session);
    ok("request id is hashed", /^sha256:[0-9a-f]{16}$/.test(requestEntry.request || ""), requestEntry.request);
    check("request metadata counts", requestEntry.counts, {
      promptChars: secretPrompt.length,
      selection: 1,
      sheets: 1,
      attachments: 1,
      attachmentBytes: 42,
    });
    const applyEntry = listed.entries.find((e) => e.type === "apply");
    check(
      "apply metadata counts",
      [applyEntry.counts.operations, applyEntry.counts.results, applyEntry.counts.resultsOk, applyEntry.ok],
      [2, 2, 1, false]
    );

    const activePath = path.join(home, "workspace", "audit.log");
    const rotatedPath = path.join(home, "workspace", "audit.log.1");
    ok("raw audit file omits prompt text", !fs.readFileSync(activePath, "utf8").includes(secretPrompt), fs.readFileSync(activePath, "utf8").slice(0, 300));

    for (let i = 0; i < 40; i++) {
      await postAudit({
        type: "request",
        sessionID: "ses_audit_secret",
        payload: { prompt: "p".repeat(120), sheets: ["SensitiveSheet"] },
      });
    }
    ok("audit rotates to audit.log.1", fs.existsSync(rotatedPath));
    ok("active audit file is bounded", fs.statSync(activePath).size <= 4096, String(fs.statSync(activePath).size));
    ok("rotated audit file is bounded", fs.statSync(rotatedPath).size <= 4096, String(fs.statSync(rotatedPath).size));

    const clear = await fetch(`${BRIDGE}/api/audit`, { method: "DELETE" });
    const cleared = await clear.json();
    ok("clear succeeds", clear.status === 200 && cleared.ok === true, JSON.stringify(cleared));
    const after = await (await fetch(`${BRIDGE}/api/audit`)).json();
    check("clear removes all entries", after.entries, []);
    ok("clear removes both audit files", !fs.existsSync(activePath) && !fs.existsSync(rotatedPath));
  });

  /* 15. audit log: full content is an explicit opt-in ---------------------- */
  await scenario("audit: full-content mode is an explicit opt-in", async (kill) => {
    const home = path.join(TMP, "audit-full");
    fs.mkdirSync(home, { recursive: true });
    const mock = start("mock-opencode.mjs", { PORT: MOCK_PORT, MOCK_PASSWORD: "secret" });
    kill.push(mock);
    await sleep(600);
    const bridge = startBridge(
      { OPENCODE_SERVICE_URL: MOCK_URL, OPENCODE_SERVICE_PASSWORD: "secret", AUDIT_CONTENT: "full" },
      home
    );
    kill.push(bridge.proc);
    await waitForStatus((s) => s && s.connected);

    const secretPrompt = "FULL_AUDIT_SECRET";
    const posted = await fetch(`${BRIDGE}/api/audit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "request", sessionID: "ses_full", payload: { prompt: secretPrompt } }),
    });
    ok("full-mode audit event accepted", posted.status === 200, `status ${posted.status}`);

    const listed = await (await fetch(`${BRIDGE}/api/audit?limit=10`)).json();
    ok("audit reports full mode", listed.contentMode === "full", listed.contentMode);
    const entry = listed.entries.find((e) => e.type === "request");
    check("full-content marker", entry.content, "full");
    check("full payload is retained", entry.payload.prompt, secretPrompt);
    ok("raw full record contains the body", fs.readFileSync(path.join(home, "workspace", "audit.log"), "utf8").includes(secretPrompt));
  });

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
