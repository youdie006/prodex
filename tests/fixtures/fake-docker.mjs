#!/usr/bin/env node
// A real stdio MCP peer for both relay implementations; no Docker daemon needed.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const record = event => appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify(event)}\n`);
const args = process.argv.slice(2);
const sessionArg = args.find(value => value.startsWith("PRODEX_MCP_SESSION_KEY="));
let invocation = 1;
try { invocation += Number(readFileSync(process.env.FAKE_DOCKER_COUNTER, "utf8")); } catch { /* First invocation. */ }
writeFileSync(process.env.FAKE_DOCKER_COUNTER, String(invocation));
record({ type: "invoke", invocation, args, sessionKey: sessionArg?.slice("PRODEX_MCP_SESSION_KEY=".length) ?? process.env.PRODEX_MCP_SESSION_KEY,
  handover: process.env.PRODEX_RELAY_HANDOVER });
if (invocation > Number(process.env.FAKE_DOCKER_FAIL_AFTER ?? 0) && invocation <= Number(process.env.FAKE_DOCKER_FAIL_FIRST ?? 0)) process.exit(1);

const result = (id, value) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: value })}\n`);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  record({ type: "input", invocation, line });
  let message;
  try { message = JSON.parse(line); } catch { process.stdout.write(`${line}\n`); return; }
  const { id, method, params } = message;
  if (method === "initialize") {
    result(id, { protocolVersion: "2024-11-05", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fake-docker", version: "1" } });
  } else if (method === "tools/list") result(id, { tools: [] });
  else if (method === "ping") result(id, {});
  else if (method === "tools/call") {
    if (params?.name === "die") process.exit(137);
    else if (params?.name === "slow") setTimeout(() => result(id, {}), Number(process.env.FAKE_DOCKER_SLOW_MS ?? 150));
    else if (params?.name === "raw") process.stdout.write(`  { "jsonrpc" : "2.0", "id" : ${JSON.stringify(id)}, "result" : {} }  \r\n`);
    else result(id, params?.arguments ?? {});
  }
});
input.on("close", () => process.exit(Number(process.env.FAKE_DOCKER_EOF_CODE ?? 0)));
