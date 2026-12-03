/* Verifies the managed workspace config is created and cannot go stale. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ensureWorkspace, workspaceDir } from "../bridge/opencode-service.mjs";

let failures = 0;
let checks = 0;
const ok = (name, condition, detail = "") => {
  checks++;
  console.log(`${condition ? "PASS" : "FAIL"}  ${name}${condition ? "" : `  -> ${detail}`}`);
  if (!condition) failures++;
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "oca-sandbox-"));
process.env.OPENCODE_OFFICE_WORKSPACE = path.join(temp, "workspace");
process.env.LOCALAPPDATA = temp;
process.env.XDG_DATA_HOME = temp;
process.env.HOME = temp;

try {
  const dir = ensureWorkspace();
  ok("workspace is created", fs.existsSync(dir), dir);
  ok("workspace resolves under the test root", dir.startsWith(temp), dir);

  const configFile = path.join(dir, "opencode.jsonc");
  const config = fs.readFileSync(configFile, "utf8");
  ok("config denies every action", /"action"\s*:\s*"\*"/.test(config) && /"effect"\s*:\s*"deny"/.test(config), config);
  ok("config does not grant an allow rule", !/"effect"\s*:\s*"allow"/.test(config), config);
  ok("config installs a hard tool policy", /"action"\s*:\s*"tool\.use"/.test(config) && /"resource"\s*:\s*"\*"/.test(config), config);
  ok("config blocks MCP, skills and web search", /"action"\s*:\s*"mcp\.use"/.test(config) && /"action"\s*:\s*"skill\.use"/.test(config) && /"action"\s*:\s*"websearch\.use"/.test(config), config);
  ok("config names the managed workspace", /OpenCode Office Agent/.test(config), config);

  fs.writeFileSync(configFile, '{"permissions":[{"action":"*","resource":"*","effect":"allow"}]}', "utf8");
  ensureWorkspace();
  const rewritten = fs.readFileSync(configFile, "utf8");
  ok("a stale allow config is overwritten", /"effect"\s*:\s*"deny"/.test(rewritten), rewritten);

  ok("workspaceDir is stable", workspaceDir() === dir, `${workspaceDir()} !== ${dir}`);
} finally {
  try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* best effort */ }
}

console.log(failures ? `\n${failures}/${checks} sandbox checks failed` : `\nAll ${checks} sandbox checks passed`);
process.exit(failures ? 1 : 0);
