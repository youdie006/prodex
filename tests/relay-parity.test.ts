import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdtemp, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));
const script = path.join(root, "scripts/container-client.mjs");
const binary = path.join(root, "relay/target/release/prodex-relay");
const initialize = { jsonrpc: "2.0", id: "init", method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "parity", version: "1" } } };
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
const serverInfo = { protocolVersion: "2024-11-05", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fake-docker", version: "1" } };
const reply = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const list = (id: unknown) => ({ jsonrpc: "2.0", id, method: "tools/list" });
const call = (id: unknown, name: string, args?: unknown) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const changed = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };
const lost = (id: unknown) => ({ jsonrpc: "2.0", id, error: { code: -32000, message: "The prodex browser container restarted while this request was in flight, so its answer was lost. If it was a consult, its prompt may already be posted: run pro_recover with its request id before sending it again." } });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
type Event = { type: string; invocation: number; args?: string[]; sessionKey?: string; handover?: string; line?: string };
type Peer = Awaited<ReturnType<typeof start>>;
const peers: Peer[] = [];

async function until(check: () => boolean | Promise<boolean>, diagnostic: () => string = () => "condition", timeout = 10_000) {
  const end = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() >= end) throw new Error(`Timed out waiting for ${diagnostic()}`);
    await sleep(10);
  }
}

async function start(implementation: "js" | "rust", options: string[] = [], env: Record<string, string> = {}, dockerArgs = ["exec", "-i", "browser", "node", "/app/dist/cli.js", "mcp"], copyBinary = false) {
  const dir = await mkdtemp(path.join(tmpdir(), "prodex-relay-parity-"));
  const docker = path.join(dir, "docker");
  await copyFile(path.join(root, "tests/fixtures/fake-docker.mjs"), docker);
  await chmod(docker, 0o755);
  const log = path.join(dir, "docker.jsonl");
  await writeFile(log, "");
  const executable = copyBinary ? path.join(dir, "prodex-relay") : binary;
  if (copyBinary) { await copyFile(binary, executable); await chmod(executable, 0o755); }
  const argv = [...(implementation === "js" ? [script, "relay"] : []), "--retry-ms", "80,100,120", ...options, "--", ...dockerArgs];
  const processEnv = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, FAKE_DOCKER_LOG: log,
    FAKE_DOCKER_COUNTER: path.join(dir, "counter"), PRODEX_RELAY_NO_RELOAD: "1", ...env };
  // A developer's current relay settings must not affect a hermetic child.
  if (!("PRODEX_RELAY_HANDOVER" in env)) delete processEnv.PRODEX_RELAY_HANDOVER;
  if (!("PRODEX_RELAY_EXPLAIN" in env)) delete processEnv.PRODEX_RELAY_EXPLAIN;
  const child: ChildProcessWithoutNullStreams = spawn(implementation === "js" ? process.execPath : executable, argv, { env: processEnv, stdio: "pipe" });
  const lines: string[] = [];
  let buffer = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) { lines.push(buffer.slice(0, index).replace(/\r$/, "")); buffer = buffer.slice(index + 1); }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {});
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  const peer = { dir, executable, child, lines, exited, stderr: () => stderr,
    messages: () => lines.map(line => JSON.parse(line)),
    send: (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`),
    events: async (): Promise<Event[]> => (await readFile(log, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line)),
    wait: async (count: number) => until(() => {
      if (lines.length < count && child.exitCode !== null) throw new Error(`Relay exited ${child.exitCode} before ${count} output lines; stderr=${stderr}`);
      return lines.length >= count;
    }, () => `${count} output lines; got ${lines.length}; stderr=${stderr}`),
    invokes: async (count: number) => until(async () => {
      if (child.exitCode !== null) throw new Error(`Relay exited ${child.exitCode}: ${stderr}`);
      return (await peer.events()).filter(event => event.type === "invoke").length >= count;
    }, () => `${count} Docker invocations; stderr=${stderr}`),
  };
  peers.push(peer);
  await peer.invokes(1);
  return peer;
}

async function connect(implementation: "js" | "rust", options: string[] = [], env: Record<string, string> = {}, dockerArgs?: string[], copyBinary = false) {
  const peer = await start(implementation, options, env, dockerArgs, copyBinary);
  peer.send(initialize);
  await peer.wait(1);
  expect(peer.messages()).toEqual([reply("init", serverInfo)]);
  peer.send(initialized);
  await until(async () => (await peer.events()).some(event => event.line === JSON.stringify(initialized)));
  return peer;
}

async function eof(peer: Peer, code = 0) {
  peer.child.stdin.end();
  expect(await peer.exited).toEqual({ code, signal: null });
}

afterEach(async () => {
  for (const peer of peers.splice(0)) {
    if (peer.child.exitCode === null && peer.child.signalCode === null) peer.child.kill("SIGTERM");
    const timer = setTimeout(() => peer.child.kill("SIGKILL"), 4000);
    await peer.exited;
    clearTimeout(timer);
    await rm(peer.dir, { recursive: true, force: true });
  }
});

// Every assertion is the same for both executables, including the complete
// client-visible transcript and process exit status. The Rust half is only
// absent on checkouts where its opt-in binary has not been built.
for (const implementation of ["js", "rust"] as const) {
  describe.skipIf(process.platform === "win32" || (implementation === "rust" && !existsSync(binary)))(`${implementation} relay parity`, () => {
    it("passes original lines both ways, dropping only blank lines and one trailing CR", async () => {
      const peer = await connect(implementation);
      peer.child.stdin.write(`\n \t\r\n  ${JSON.stringify(list(2))}  \r\n`);
      await peer.wait(2);
      peer.send(call(3, "raw"));
      await peer.wait(3);
      expect(peer.lines[2]).toBe('  { "jsonrpc" : "2.0", "id" : 3, "result" : {} }  ');
      expect((await peer.events()).some(event => event.line === `  ${JSON.stringify(list(2))}  `)).toBe(true);
      expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] }), reply(3, {})]);
      await eof(peer);
    });

    it("fails an in-flight call, replays the handshake and releases a held request", async () => {
      const peer = await connect(implementation);
      peer.send(call(2, "die"));
      await peer.wait(2);
      // A response to the vanished server has nowhere to go during replay.
      peer.send({ jsonrpc: "2.0", id: "vanished-server-request", result: {} });
      peer.send(list(3));
      await peer.wait(4);
      expect(peer.messages()).toEqual([reply("init", serverInfo), lost(2), changed, reply(3, { tools: [] })]);
      const second = (await peer.events()).filter(event => event.type === "input" && event.invocation === 2).map(event => JSON.parse(event.line!));
      expect(second).toEqual([{ ...initialize, id: "prodex-relay-replay-2" }, initialized, list(3)]);
      expect(peer.stderr()).toContain("prodex container-client: the browser container connection ended; reconnecting.\n");
      expect(peer.stderr()).toContain("prodex container-client: reconnected to the browser container.\n");
      await eof(peer);
    });

    it("holds FIFO requests while Docker keeps failing, then delivers them", async () => {
      const peer = await connect(implementation, [], { FAKE_DOCKER_FAIL_AFTER: "1", FAKE_DOCKER_FAIL_FIRST: "3" });
      peer.send(call(2, "die"));
      await peer.wait(2);
      peer.child.stdin.write([list(3), list(4)].map(message => JSON.stringify(message)).join("\n") + "\n");
      await peer.wait(5);
      expect(peer.messages()).toEqual([reply("init", serverInfo), lost(2), changed, reply(3, { tools: [] }), reply(4, { tools: [] })]);
      const delivered = (await peer.events()).filter(event => event.type === "input" && event.invocation === 4).map(event => JSON.parse(event.line!));
      expect(delivered).toEqual([{ ...initialize, id: "prodex-relay-replay-4" }, initialized, list(3), list(4)]);
      await eof(peer);
    });

    it("parks while idle, answers ping locally, and wakes with handshake replay", async () => {
      const peer = await connect(implementation, ["--idle-ms", "120", "--park-grace-ms", "40"]);
      await until(() => peer.stderr().includes("idle; stopped this client's server"));
      await sleep(80);
      peer.send({ jsonrpc: "2.0", id: 2, method: "ping" });
      await peer.wait(2);
      expect((await peer.events()).filter(event => event.type === "invoke")).toHaveLength(1);
      peer.send(list(3));
      await peer.wait(4);
      expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, {}), changed, reply(3, { tools: [] })]);
      expect((await peer.events()).filter(event => event.invocation === 2 && event.type === "input").map(event => JSON.parse(event.line!)))
        .toEqual([{ ...initialize, id: "prodex-relay-replay-2" }, initialized, list(3)]);
      await eof(peer);
    });

    it("does not count pings or their answers as activity", async () => {
      const peer = await connect(implementation, ["--idle-ms", "180"]);
      for (let id = 2; id <= 13; id++) {
        peer.send({ jsonrpc: "2.0", id, method: "ping" });
        await peer.wait(id);
        await sleep(30);
      }
      expect(peer.stderr()).toContain("idle; stopped this client's server");
      expect((await peer.events()).filter(event => event.type === "invoke")).toHaveLength(1);
      expect(peer.messages()).toEqual([reply("init", serverInfo), ...Array.from({ length: 12 }, (_, index) => reply(index + 2, {}))]);
      await eof(peer);
    });

    it("waits for pending work before parking", async () => {
      const peer = await connect(implementation, ["--idle-ms", "100"], { FAKE_DOCKER_SLOW_MS: "280" });
      peer.send(call(2, "slow"));
      await sleep(180);
      expect(peer.stderr()).not.toContain("idle; stopped");
      await peer.wait(2);
      expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, {})]);
      await eof(peer);
    });

    it("closes the server and exits cleanly on client EOF", async () => {
      const peer = await connect(implementation);
      peer.send(list(2));
      await peer.wait(2);
      expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] })]);
      await eof(peer);
    });

    it("preserves a ready child's exit code on client EOF", async () => {
      const peer = await connect(implementation, [], { FAKE_DOCKER_EOF_CODE: "7" });
      expect(peer.messages()).toEqual([reply("init", serverInfo)]);
      await eof(peer, 7);
    });

    it("exits 143 on SIGTERM", async () => {
      const peer = await connect(implementation);
      peer.child.kill("SIGTERM");
      expect(await peer.exited).toEqual({ code: 143, signal: null });
      expect(peer.messages()).toEqual([reply("init", serverInfo)]);
    });

    it("exits 130 on SIGINT", async () => {
      const peer = await connect(implementation);
      peer.child.kill("SIGINT");
      expect(await peer.exited).toEqual({ code: 130, signal: null });
      expect(peer.messages()).toEqual([reply("init", serverInfo)]);
    });

    it("keeps numeric, string and zero request ids distinct when the child dies", async () => {
      const peer = await connect(implementation, ["--retry-ms", "1000"], { FAKE_DOCKER_SLOW_MS: "1000" });
      peer.child.stdin.write([call(1, "slow"), call("1", "slow"), call(0, "die")].map(message => JSON.stringify(message)).join("\n") + "\n");
      await peer.wait(4);
      expect(peer.messages().slice(0, 4)).toEqual([reply("init", serverInfo), lost(1), lost("1"), lost(0)]);
      await eof(peer);
    });

    it("matches numeric id spellings after JSON normalization through reconnect and idle wake", async () => {
      const peer = await start(implementation, ["--idle-ms", "250"]);
      peer.child.stdin.write(`${JSON.stringify({ ...initialize, id: 1 }).replace('"id":1', '"id":1.0')}\n`);
      await peer.wait(1);
      expect(peer.messages()).toEqual([reply(1, serverInfo)]);
      peer.send(initialized);
      peer.child.stdin.write(`${JSON.stringify(list(2)).replace('"id":2', '"id":2e0')}\n`);
      await peer.wait(2);
      peer.send(call(3, "die"));
      await peer.wait(4);
      expect(peer.messages()).toEqual([reply(1, serverInfo), reply(2, { tools: [] }), lost(3), changed]);
      // Neither normalized answer may leave a ghost request preventing idle.
      await until(() => peer.stderr().includes("idle; stopped this client's server"));
      await sleep(50);
      peer.child.stdin.write(`${JSON.stringify(list(4)).replace('"id":4', '"id":4e0')}\n`);
      await peer.wait(6);
      expect(peer.messages()).toEqual([reply(1, serverInfo), reply(2, { tools: [] }), lost(3), changed, changed, reply(4, { tools: [] })]);
      const replays = (await peer.events()).filter(event => event.type === "input" && event.invocation > 1)
        .map(event => JSON.parse(event.line!)).filter(message => message.method === "initialize");
      expect(replays.map(message => message.id)).toEqual(["prodex-relay-replay-2", "prodex-relay-replay-3"]);
      await eof(peer);
    });

    it("tracks a request with deeply nested params until its in-flight answer is lost", async () => {
      const peer = await connect(implementation, ["--idle-ms", "100"], { FAKE_DOCKER_SLOW_MS: "700" });
      let args: unknown = "leaf";
      for (let depth = 0; depth < 140; depth++) args = { nested: args };
      const request = call(2, "slow", args);
      peer.send(request);
      await until(async () => (await peer.events()).some(event => event.line === JSON.stringify(request)));
      await sleep(150);
      expect(peer.stderr()).not.toContain("idle; stopped this client's server");
      peer.send(call(3, "die"));
      await peer.wait(4);
      expect(peer.messages()).toEqual([reply("init", serverInfo), lost(2), lost(3), changed]);
      await eof(peer);
    });

    it("forwards a one-megabyte line without truncation", async () => {
      const peer = await connect(implementation);
      const args = { text: "x".repeat(1024 * 1024) };
      peer.send(call(2, "echo", args));
      await peer.wait(2);
      expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, args)]);
      await eof(peer);
    });

    it("preserves a UTF-8 character split across stdin writes", async () => {
      const peer = await connect(implementation);
      const args = { text: "한🙂글" };
      const bytes = Buffer.from(`${JSON.stringify(call(2, "echo", args))}\n`);
      const split = bytes.indexOf(Buffer.from("🙂")) + 2;
      peer.child.stdin.write(bytes.subarray(0, split));
      await sleep(40);
      peer.child.stdin.write(bytes.subarray(split));
      await peer.wait(2);
      expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, args)]);
      await eof(peer);
    });

    it("passes Docker arguments and the session key unchanged across reconnect", async () => {
      const sessionKey = "mcp-parity:one/two@three.four-5";
      const args = ["--context", "lab", "exec", "-i", "-e", `PRODEX_MCP_SESSION_KEY=${sessionKey}`, "browser", "node", "/app/dist/cli.js", "mcp"];
      const peer = await connect(implementation, [], {}, args);
      peer.send(call(2, "die"));
      await peer.wait(3);
      expect(peer.messages()).toEqual([reply("init", serverInfo), lost(2), changed]);
      const invocations = (await peer.events()).filter(event => event.type === "invoke");
      expect(invocations).toHaveLength(2);
      for (const invocation of invocations) expect(invocation).toMatchObject({ args, sessionKey });
      await eof(peer);
    });

    it("times out a held request with the unchanged unavailable message", async () => {
      const peer = await start(implementation, ["--queue-timeout-ms", "120"], {
        FAKE_DOCKER_FAIL_FIRST: "100",
        PRODEX_RELAY_HANDOVER: JSON.stringify({ initialize: JSON.stringify(initialize), initialized: JSON.stringify(initialized), line: JSON.stringify(list(2)) })
      });
      await peer.wait(1);
      expect(peer.messages()).toEqual([{ jsonrpc: "2.0", id: 2, error: { code: -32000, message: "The prodex browser container is not reachable yet; the MCP relay keeps reconnecting. Retry shortly." } }]);
      await eof(peer);
    });

    it("shares an unavailable explanation across timed-out requests and logs a reason once", async () => {
      const reason = "Docker is stopped. Start its engine.";
      const explain = [process.execPath, "-e", `require("node:fs").appendFileSync(process.env.FAKE_DOCKER_LOG + ".explain", "run\\n"); setTimeout(() => process.stdout.write("  ${reason}\\n"), 180);`];
      const peer = await start(implementation, ["--queue-timeout-ms", "120"], {
        FAKE_DOCKER_FAIL_FIRST: "100", PRODEX_RELAY_EXPLAIN: JSON.stringify(explain),
        PRODEX_RELAY_HANDOVER: JSON.stringify({ initialize: JSON.stringify(initialize), initialized: JSON.stringify(initialized), line: JSON.stringify(list(2)) })
      });
      peer.send(list(3));
      await peer.wait(2);
      const unavailable = (id: number) => ({ jsonrpc: "2.0", id, error: { code: -32000, message: `The prodex browser container is not reachable: ${reason} The MCP relay keeps reconnecting and goes on once it is back.` } });
      expect(peer.messages()).toEqual([unavailable(2), unavailable(3)]);
      expect(await readFile(path.join(peer.dir, "docker.jsonl.explain"), "utf8")).toBe("run\n");
      peer.send(list(4));
      await peer.wait(3);
      expect(peer.messages()).toEqual([unavailable(2), unavailable(3), unavailable(4)]);
      expect(peer.stderr().split(`prodex container-client: ${reason}`).length - 1).toBe(1);
      await eof(peer);
    });

    it("resumes a handover without exposing it to Docker", async () => {
      const peer = await start(implementation, [], { PRODEX_RELAY_HANDOVER: JSON.stringify({ initialize: JSON.stringify(initialize), initialized: JSON.stringify(initialized), line: JSON.stringify(list(2)) }) });
      await peer.wait(2);
      expect(peer.messages()).toEqual([changed, reply(2, { tools: [] })]);
      expect((await peer.events()).filter(event => event.type === "invoke").every(event => event.handover === undefined)).toBe(true);
      await eof(peer);
    });
  });
}


describe.skipIf(process.platform === "win32" || !existsSync(binary))("native relay executable reload", () => {
  async function replace(peer: Peer, { broken = false, ageMs = 3000 } = {}) {
    const staged = `${peer.executable}.new`;
    if (broken) await writeFile(staged, "#!/nonexistent/prodex-relay-interpreter\n");
    else await copyFile(binary, staged);
    await chmod(staged, 0o755);
    const when = new Date(Date.now() - ageMs);
    await utimes(staged, when, when);
    await rename(staged, peer.executable);
  }

  const reloadable = (options: string[] = [], env: Record<string, string> = {}) =>
    connect("rust", options, { PRODEX_RELAY_NO_RELOAD: "0", ...env }, undefined, true);

  it("executes a replaced binary at a quiet request and keeps the same pid", async () => {
    const peer = await reloadable();
    const pid = peer.child.pid;
    await replace(peer);
    peer.send(list(2));
    await peer.wait(3);
    expect(peer.child.pid).toBe(pid);
    expect(peer.messages()).toEqual([reply("init", serverInfo), changed, reply(2, { tools: [] })]);
    const replay = (await peer.events()).filter(event => event.type === "input" && event.invocation === 2).map(event => JSON.parse(event.line!));
    expect(replay).toEqual([{ ...initialize, id: "prodex-relay-replay-1" }, initialized, list(2)]);
    expect(peer.stderr()).toContain("prodex container-client: this client's script changed; reloading it in place.\n");
    await eof(peer);
  });

  it("waits when a request is in flight", async () => {
    const peer = await reloadable([], { FAKE_DOCKER_SLOW_MS: "400" });
    peer.send(call(2, "slow"));
    await until(async () => (await peer.events()).some(event => event.line === JSON.stringify(call(2, "slow"))));
    await replace(peer);
    peer.send(list(3));
    await peer.wait(3);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(3, { tools: [] }), reply(2, {})]);
    expect(peer.stderr()).not.toContain("reloading it in place");
    peer.send(list(4));
    await peer.wait(5);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(3, { tools: [] }), reply(2, {}), changed, reply(4, { tools: [] })]);
    await eof(peer);
  });

  it("waits when it already read another line with the request", async () => {
    const peer = await reloadable();
    await replace(peer);
    peer.child.stdin.write(`${JSON.stringify(list(2))}\n${JSON.stringify(list(3))}\n`);
    await peer.wait(3);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] }), reply(3, { tools: [] })]);
    expect(peer.stderr()).not.toContain("reloading it in place");
    peer.send(list(4));
    await peer.wait(5);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] }), reply(3, { tools: [] }), changed, reply(4, { tools: [] })]);
    await eof(peer);
  });

  it("keeps running after exec fails and refuses that stamp only", async () => {
    const peer = await reloadable();
    await replace(peer, { broken: true });
    peer.send(list(2));
    await peer.wait(2);
    expect(peer.stderr()).toContain("prodex container-client: reload failed (");
    peer.send(list(3));
    await peer.wait(3);
    expect(peer.stderr().split("reloading it in place").length - 1).toBe(1);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] }), reply(3, { tools: [] })]);
    await replace(peer);
    peer.send(list(4));
    await peer.wait(5);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] }), reply(3, { tools: [] }), changed, reply(4, { tools: [] })]);
    await eof(peer);
  });

  it("honors PRODEX_RELAY_NO_RELOAD", async () => {
    const peer = await reloadable([], { PRODEX_RELAY_NO_RELOAD: "1" });
    await replace(peer);
    peer.send(list(2));
    await peer.wait(2);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] })]);
    expect(peer.stderr()).not.toContain("reloading it in place");
    expect((await peer.events()).filter(event => event.type === "invoke")).toHaveLength(1);
    await eof(peer);
  });

  it("reloads from the quiet parked state", async () => {
    const peer = await reloadable(["--idle-ms", "120"]);
    await until(() => peer.stderr().includes("idle; stopped this client's server"));
    await sleep(80);
    await replace(peer);
    peer.send(list(2));
    await peer.wait(3);
    expect(peer.messages()).toEqual([reply("init", serverInfo), changed, reply(2, { tools: [] })]);
    expect(peer.stderr()).toContain("reloading it in place");
    await eof(peer);
  });

  it("waits until a replacement has settled for two seconds", async () => {
    const peer = await reloadable();
    await replace(peer, { ageMs: 0 });
    peer.send(list(2));
    await peer.wait(2);
    expect(peer.stderr()).not.toContain("reloading it in place");
    await sleep(2100);
    peer.send(list(3));
    await peer.wait(4);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, { tools: [] }), changed, reply(3, { tools: [] })]);
    await eof(peer);
  });

  it("forwards a request when its handover would exceed 64 KiB", async () => {
    const peer = await reloadable();
    await replace(peer);
    const args = { text: "x".repeat(70 * 1024) };
    peer.send(call(2, "echo", args));
    await peer.wait(2);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, args)]);
    expect(peer.stderr()).not.toContain("reloading it in place");
    peer.send(list(3));
    await peer.wait(4);
    expect(peer.messages()).toEqual([reply("init", serverInfo), reply(2, args), changed, reply(3, { tools: [] })]);
    await eof(peer);
  });
});
