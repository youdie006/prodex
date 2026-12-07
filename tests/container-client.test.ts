import { spawn as spawnProcess, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rename, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import {
  buildDockerExecArgs,
  buildMcpServerArgs,
  buildProArgs,
  parseClientArgs,
  parseStatus,
  parseViewerUrl,
  isRemoteDockerHost,
  remoteContext,
  buildStatusReadArgs,
  buildPasswordReadArgs,
  freezeTarget,
  selectClipboard,
  runStreaming,
  runMcpRelay,
  scriptReloader,
  takeRelayHandover,
  relayIdleMs,
  relaySessionKey,
  nativeRelayPath,
  selectRelayImpl,
  parseRelayArgs,
  runClient,
  copyViewerPassword,
  writeClipboard,
  explainUnavailable
} from "../scripts/container-client.mjs";

const target = { context: "lab", container: "browser-2" };

describe("native MCP relay selection", () => {
  const available = { env: {}, platform: "linux", stdinTty: false, execve: () => {}, binary: "/checkout/relay/target/release/prodex-relay",
    stat: () => ({ isFile: () => true }), access: () => {} };

  it("finds the binary beside the script's real checkout", () => {
    expect(nativeRelayPath("/link/scripts/container-client.mjs", () => "/real/scripts/container-client.mjs"))
      .toBe(path.join("/real", "relay", "target", "release", "prodex-relay"));
  });

  it.skipIf(process.platform === "win32")("checks real executable permissions and follows the script's checkout symlink", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "prodex-native-selection-"));
    const script = path.join(dir, "checkout", "scripts", "container-client.mjs");
    const link = path.join(dir, "client.mjs");
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(script, "// checkout script\n");
    await symlink(script, link);
    const binary = nativeRelayPath(link);
    expect(binary).toBe(path.join(dir, "checkout", "relay", "target", "release", "prodex-relay"));
    const options = { env: {}, platform: "linux", stdinTty: false, execve: () => {}, binary };
    expect(selectRelayImpl(options)).toBe("js");
    await mkdir(path.dirname(binary), { recursive: true });
    await writeFile(binary, "#!/bin/sh\nexit 0\n", { mode: 0o600 });
    expect(selectRelayImpl(options)).toBe("js");
    await chmod(binary, 0o700);
    expect(selectRelayImpl(options)).toBe("rust");
    expect(selectRelayImpl({ ...options, binary: path.dirname(binary) })).toBe("js");
  });

  it("selects an available executable on Linux and macOS and honors js", () => {
    expect(selectRelayImpl(available)).toBe("rust");
    expect(selectRelayImpl({ ...available, platform: "darwin" })).toBe("rust");
    expect(selectRelayImpl({ ...available, env: { PRODEX_RELAY_IMPL: "rust" } })).toBe("rust");
    expect(selectRelayImpl({ ...available, env: { PRODEX_RELAY_IMPL: "js" } })).toBe("js");
  });

  it("falls back silently in auto and explains unavailable forced Rust", () => {
    for (const missing of [
      { platform: "win32" }, { stdinTty: true }, { execve: null },
      { stat: () => { throw new Error("ENOENT"); } }, { stat: () => ({ isFile: () => false }) },
      { access: () => { throw new Error("EACCES"); } }
    ]) {
      expect(selectRelayImpl({ ...available, ...missing })).toBe("js");
      expect(() => selectRelayImpl({ ...available, ...missing, env: { PRODEX_RELAY_IMPL: "rust" } }))
        .toThrow(/native relay.*unavailable/i);
    }
    expect(() => selectRelayImpl({ ...available, env: { PRODEX_RELAY_IMPL: "invalid" } })).toThrow(/PRODEX_RELAY_IMPL/);
  });

  it("accepts the hidden relay CLI without interpreting Docker's arguments", () => {
    expect(parseClientArgs(["relay", "--idle-ms", "0", "--", "--context", "lab", "exec"])).toMatchObject({
      command: "relay", rest: ["--idle-ms", "0", "--", "--context", "lab", "exec"]
    });
    expect(parseRelayArgs(["--idle-ms", "20", "--park-grace-ms", "30", "--queue-timeout-ms", "40", "--retry-ms", "1,2,3", "--", "exec", "-i", "browser"]))
      .toEqual({ args: ["exec", "-i", "browser"], options: { idleAfterMs: 20, parkGraceMs: 30, queueTimeoutMs: 40, retryDelaysMs: [1, 2, 3] } });
    expect(parseRelayArgs(["--", "exec"])).toEqual({ args: ["exec"], options: {} });
    for (const args of [["exec"], ["--idle-ms", "-1", "--"], ["--retry-ms", "", "--"], ["--unknown", "1", "--"]]) {
      expect(() => parseRelayArgs(args)).toThrow();
    }
    expect(parseClientArgs(["--context", "lab", "explain-unavailable"])).toMatchObject({ command: "explain-unavailable" });
  });

  it("explains missing Docker and exits zero even before the active context can be read", async () => {
    vi.stubEnv("PATH", "");
    vi.stubEnv("DOCKER_HOST", "");
    vi.stubEnv("DOCKER_CONTEXT", "");
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      await expect(runClient(["explain-unavailable"])).resolves.toBe(0);
      expect(output.mock.calls.map(([line]) => String(line)).join("")).toMatch(/docker command is not on this process's PATH/);
    } finally {
      output.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe("container client arguments", () => {
  it("selects an explicit Docker context and container without shell interpolation", () => {
    expect(parseClientArgs(["--context", "lab", "--container", "browser-2", "mcp"])).toEqual({
      ...target, command: "mcp", rest: []
    });
    expect(buildDockerExecArgs(target, ["node", "/app/dist/cli.js", "mcp", "--cwd", "/home/node/bridge"])).toEqual([
      "--context", "lab", "exec", "-i", "--workdir", "/app", "-e", "PRODEX_NO_AUTO_LOGIN=1",
      "browser-2", "node", "/app/dist/cli.js", "mcp", "--cwd", "/home/node/bridge"
    ]);
  });

  it("uses the installed default container and rejects unsafe names, duplicates, and unknown flags", () => {
    expect(parseClientArgs(["status"])).toEqual({ context: undefined, container: "prodex-browser-browser-1", command: "status", rest: [] });
    for (const args of [
      ["--context", "--help", "status"], ["--container", "-bad", "status"],
      ["--context", "name;echo", "status"], ["--container", "bad/name", "status"],
      ["--context", "a", "--context", "b", "status"], ["--unknown", "status"],
      ["status", "extra"], ["viewer", "--unknown"]
    ]) expect(() => parseClientArgs(args)).toThrow();
  });

  it("passes selection and continuation through the ask CLI, defaulting to Pro only when unselected", () => {
    expect(buildProArgs(["--", "hello"])).toEqual([
      "node", "/app/dist/cli.js", "pro", "browser", "ask", "--cwd", "/home/node/bridge", "--no-auto-login", "--effort", "Pro", "--", "hello"
    ]);
    expect(buildProArgs(["--effort", "높음", "--continue-task", "task_1", "--", "next"])).toEqual([
      "node", "/app/dist/cli.js", "pro", "browser", "ask", "--cwd", "/home/node/bridge", "--no-auto-login",
      "--effort", "높음", "--continue-task", "task_1", "--", "next"
    ]);
    expect(buildProArgs(["--model", "Pro", "--stdin"])).not.toContain("--effort");
    expect(buildProArgs(["--pro-mode", "확장", "prompt"])).not.toContain("--effort");
    for (const args of [
      ["--auto-login", "prompt"], ["--cwd", "/tmp/other", "prompt"],
      ["--source-cli", "/tmp/other.js", "prompt"], ["--port", "9222", "prompt"]
    ]) expect(() => buildProArgs(args)).toThrow(/unavailable|fixed/i);
    expect(buildProArgs(["--", "--auto-login"])).toContain("--auto-login");
  });

  it("pins the active Docker context before subsequent inspect and exec calls", () => {
    expect(freezeTarget({ context: undefined, container: "browser-2" }, "colima", {})).toEqual({
      context: "colima", contextLabel: "colima", container: "browser-2"
    });
    expect(freezeTarget({ context: "lab", container: "browser-2" }, "colima", {})).toEqual({
      context: "lab", contextLabel: "lab", container: "browser-2"
    });
    expect(freezeTarget({ context: undefined, container: "browser-2" }, undefined, { DOCKER_HOST: "ssh://server" })).toEqual({
      context: undefined, contextLabel: "DOCKER_HOST", container: "browser-2"
    });
    expect(() => freezeTarget({ context: undefined, container: "browser-2" }, "unknown context!", {})).toThrow(/context/i);
  });
});

// Measured 2026-11-01 in the WSL container's results: 20 of the consults since
// 2026-10-10 were sent with no model selected, and so ran on whatever model
// another session had left selected in the shared browser. The MCP server runs
// inside the container, so the env block of the client's MCP entry never
// reached it, and the bridge there saves no defaults.
describe("browser defaults for the MCP server in the container", () => {
  const server = ["node", "/app/dist/cli.js", "mcp", "--cwd", "/home/node/bridge"];
  const base = ["--context", "lab", "exec", "-i", "--workdir", "/app", "-e", "PRODEX_NO_AUTO_LOGIN=1"];

  it("asks for Pro when the client names no model, as the pro command does", () => {
    expect(buildMcpServerArgs(target, {})).toEqual([...base, "-e", "PRODEX_DEFAULT_MODEL=Pro", "browser-2", ...server]);
  });

  it("passes the client's own defaults on instead", () => {
    expect(buildMcpServerArgs(target, { PRODEX_DEFAULT_MODEL: " Thinking ", PRODEX_DEFAULT_PROJECT: "Codex", HOME: "/home/x" })).toEqual([
      ...base, "-e", "PRODEX_DEFAULT_MODEL=Thinking", "-e", "PRODEX_DEFAULT_PROJECT=Codex", "browser-2", ...server
    ]);
    // An effort is its own selection, so Pro is not added next to it.
    expect(buildMcpServerArgs(target, { PRODEX_DEFAULT_EFFORT: "높음" })).toEqual([...base, "-e", "PRODEX_DEFAULT_EFFORT=높음", "browser-2", ...server]);
    // A Pro mode only refines Pro.
    expect(buildMcpServerArgs(target, { PRODEX_DEFAULT_PRO_MODE: "확장" })).toEqual([
      ...base, "-e", "PRODEX_DEFAULT_PRO_MODE=확장", "-e", "PRODEX_DEFAULT_MODEL=Pro", "browser-2", ...server
    ]);
  });

  it("passes the client's default session key so it outlives the server it starts", () => {
    expect(buildMcpServerArgs(target, { PRODEX_RELAY_SESSION_KEY: "mcp-relay-1" })).toEqual([
      ...base, "-e", "PRODEX_DEFAULT_MODEL=Pro", "-e", "PRODEX_MCP_SESSION_KEY=mcp-relay-1", "browser-2", ...server
    ]);
    expect(buildMcpServerArgs(target, { PRODEX_RELAY_SESSION_KEY: "not a key" })).toEqual([
      ...base, "-e", "PRODEX_DEFAULT_MODEL=Pro", "browser-2", ...server
    ]);
  });

  it("ignores blank values and values that are not one line", () => {
    expect(buildMcpServerArgs(target, { PRODEX_DEFAULT_MODEL: "  ", PRODEX_DEFAULT_PROJECT: "a\nb" })).toEqual([
      ...base, "-e", "PRODEX_DEFAULT_MODEL=Pro", "browser-2", ...server
    ]);
  });
});

describe("safe status and viewer", () => {
  const inspect = {
    Name: "/browser-2", Image: `sha256:${"a".repeat(64)}`,
    Config: { Image: "prodex-browser:experimental", Env: ["SECRET=private"] },
    State: { Running: true, Health: { Status: "healthy" } },
    NetworkSettings: { Ports: { "6080/tcp": [{ HostIp: "127.0.0.1", HostPort: "39333" }] } }
  };

  it("projects only safe status fields and refuses stopped targets", () => {
    const runtime = { version: "0.40.18", browser_mode: "headed", browser_reachable: true,
      ready: false, blocker: "login_required", url: "https://private", title: "private title" };
    const result = parseStatus(target, inspect, runtime);
    expect(result).toMatchObject({ context: "lab", container: "browser-2", image: "prodex-browser:experimental",
      image_id: `sha256:${"a".repeat(64)}`, version: "0.40.18", running: true, health: "healthy", browser_mode: "headed", ready: false,
      blocker: "login_required" });
    expect(JSON.stringify(result)).not.toMatch(/SECRET|private|title|url/i);
    expect(() => parseStatus(target, { ...inspect, State: { Running: false } }, runtime)).toThrow(/browser-2 is not running in Docker context lab.*`docker --context lab start browser-2`/);
    expect(() => parseStatus({ context: undefined, container: "browser-2" }, inspect, runtime)).toThrow(/context/i);
  });

  it("uses the selected loopback mapping and rejects unsafe and remote mappings", () => {
    const url = parseViewerUrl(inspect, { context: "lab", container: "browser-2", remote: false });
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:39333\/vnc\.html\?/);
    expect(url).toContain("path=websockify");
    expect(() => parseViewerUrl(inspect, { context: "lab", container: "browser-2", remote: true })).toThrow(/forwarded-port/i);
    expect(parseViewerUrl(inspect, { context: "lab", container: "browser-2", remote: true, forwardedPort: 39334 }))
      .toContain(":39334/vnc.html");
    const publicInspect = structuredClone(inspect);
    publicInspect.NetworkSettings.Ports["6080/tcp"].push({ HostIp: "0.0.0.0", HostPort: "39333" });
    expect(() => parseViewerUrl(publicInspect, { context: "lab", container: "browser-2", remote: false })).toThrow(/loopback/i);
  });

  it("classifies Docker endpoints conservatively before constructing a viewer URL", () => {
    expect(isRemoteDockerHost("unix:///var/run/docker.sock")).toBe(false);
    expect(isRemoteDockerHost("npipe:////./pipe/docker_engine")).toBe(false);
    expect(isRemoteDockerHost("tcp://127.0.0.1:2375")).toBe(true);
    expect(isRemoteDockerHost("tcp://localhost:2375")).toBe(true);
    expect(isRemoteDockerHost("ssh://operator@example.org")).toBe(true);
    expect(isRemoteDockerHost("tcp://192.0.2.10:2375")).toBe(true);
    expect(isRemoteDockerHost(undefined)).toBe(true);
  });

  it("does not confuse a context named DOCKER_HOST with the environment endpoint", async () => {
    const env = { DOCKER_HOST: "unix:///var/run/docker.sock" };
    const selected = freezeTarget({ context: "DOCKER_HOST", container: "browser-2" }, undefined, env);
    const runDocker = vi.fn(async () => JSON.stringify([{ Endpoints: { docker: { Host: "ssh://operator@example.org" } } }]));
    expect(await remoteContext(selected, env, runDocker)).toBe(true);
    expect(runDocker).toHaveBeenCalledExactlyOnceWith(selected, ["context", "inspect", "DOCKER_HOST"]);
  });

  it("uses the environment endpoint only when no named context is selected", async () => {
    const env = { DOCKER_HOST: "ssh://operator@example.org" };
    const selected = freezeTarget({ context: undefined, container: "browser-2" }, undefined, env);
    const runDocker = vi.fn();
    expect(await remoteContext(selected, env, runDocker)).toBe(true);
    expect(runDocker).not.toHaveBeenCalled();
  });

  it("derives browser mode from the matching process identity, never environment flags", () => {
    const expression = buildStatusReadArgs(target).at(-1) as string;
    expect(expression).toContain("findMatchingBrowserProcesses");
    expect(expression).toContain("defaultChatGptProfileDir");
    expect(expression).toContain("browserProcessHasFlag");
    expect(expression).not.toContain("PRODEX_HEADLESS");
    expect(expression).toContain("browser_mode = 'unknown'");
  });

  it("reads only the fixed saved password path with a read-only verifier", () => {
    const args = buildPasswordReadArgs(target);
    expect(args.slice(0, 10)).toEqual(["--context", "lab", "exec", "--workdir", "/app", "-e",
      "PRODEX_NO_AUTO_LOGIN=1", "browser-2", "node", "--input-type=module"]);
    expect(args).toContain("-e");
    const expression = args.at(-1) as string;
    expect(expression).toContain("/home/node/.vnc/viewer-password");
    expect(expression).toContain("O_NOFOLLOW");
    expect(expression).toContain("s.nlink !== 1");
    expect(expression).not.toMatch(/loadOrCreate|writeFile|createWriteStream|ABCDEFGH/);
  });

  it("requires both terminal ends before any password read", async () => {
    const readPassword = vi.fn(async () => "ABCDEFGH");
    await expect(copyViewerPassword({ stdinTty: true, stdoutTty: false, readPassword, writeClipboard: vi.fn() }))
      .rejects.toThrow(/TTY/i);
    expect(readPassword).not.toHaveBeenCalled();
  });

  it("copies a verified secret without including it in output or subprocess arguments", async () => {
    const password = "AbC_123-";
    const writeClipboard = vi.fn(async (_plan, value) => { expect(value).toBe(password); });
    const output = vi.fn();
    await copyViewerPassword({ stdinTty: true, stdoutTty: true, readPassword: async () => password,
      writeClipboard, output, platform: "darwin", env: {} });
    expect(writeClipboard.mock.calls[0][0]).toEqual({ command: "pbcopy", args: [], foreground: false });
    expect(JSON.stringify(writeClipboard.mock.calls[0][0])).not.toContain(password);
    expect(JSON.stringify(output.mock.calls)).not.toContain(password);
    expect(() => selectClipboard("linux", {})).toThrow(/clipboard/i);
    expect(selectClipboard("linux", { WSL_DISTRO_NAME: "Ubuntu" })).toEqual({ command: "clip.exe", args: [], foreground: false });
    expect(selectClipboard("linux", { WAYLAND_DISPLAY: "wayland-0" })).toMatchObject({ command: "wl-copy", foreground: true });
    expect(selectClipboard("linux", { DISPLAY: ":0" })).toMatchObject({ command: "xclip", foreground: true });
  });

  it("bounds a stalled clipboard utility with TERM then KILL, without exposing the secret", async () => {
    vi.useFakeTimers();
    try {
      const parent = new EventEmitter();
      const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; kill: ReturnType<typeof vi.fn> };
      child.stdin = new PassThrough();
      child.kill = vi.fn((signal: string) => { if (signal === "SIGKILL") child.emit("close", null, "SIGKILL"); return true; });
      const spawn = vi.fn(() => child);
      const running = writeClipboard({ command: "pbcopy", args: [], foreground: false }, "AbC_123-",
        { parent, spawn, timeoutMs: 5, killGraceMs: 5 });
      const result = expect(running).rejects.toThrow(/timed out|failed/i);
      await vi.advanceTimersByTimeAsync(11);
      await result;
      expect(child.kill.mock.calls.map(call => call[0])).toEqual(["SIGTERM", "SIGKILL"]);
      expect(spawn.mock.calls[0][1]).toEqual([]);
      expect(JSON.stringify(spawn.mock.calls)).not.toContain("AbC_123-");
      expect(parent.listenerCount("SIGTERM")).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

// Found 2026-11-10: every way of not reaching the container read "was not found
// or Docker is unavailable ... (no auto-start)": a wrong context name, a stopped
// Docker engine or Linux VM, and a missing container alike. M3's colima VM stayed
// stopped for about a day after a macOS restart, and nothing said that, or what
// to start, on any platform.
describe("saying what to start when the container cannot be reached", () => {
  const colima = { context: "colima-prodex-check", container: "prodex-browser-browser-1" };
  const endpoint = (host: string) => JSON.stringify([{ Endpoints: { docker: { Host: host } } }]);
  const running = JSON.stringify([{ State: { Running: true, Status: "running" } }]);
  /** A Docker CLI that answers only the subcommands given; the rest fail as an unreachable engine does. */
  const dockerAnswering = (answers: Record<string, string>) => vi.fn(async (_target: unknown, args: string[]) => {
    const answer = answers[args[0]];
    if (answer === undefined) throw new Error("Docker command failed");
    return answer;
  });
  const engineDown = (host: string) => dockerAnswering({ context: endpoint(host) });

  it("names a Docker context that does not exist", async () => {
    expect(await explainUnavailable(target, { runDocker: dockerAnswering({}) })).toMatch(/Docker context lab does not exist.*docker context ls/);
  });

  // Found 2026-11-10 in a cold start on M3: `colima stop` deletes the profile's
  // Docker context, so a stopped colima VM read "Docker context
  // colima-prodex-check does not exist here", which names nothing to start.
  async function colimaHome(...profiles: string[]) {
    const home = await mkdtemp(path.join(tmpdir(), "prodex-colima-home-"));
    for (const profile of profiles) {
      await mkdir(path.join(home, profile), { recursive: true });
      await writeFile(path.join(home, profile, "colima.yaml"), "cpu: 2\n");
    }
    return home;
  }

  it("says to start a stopped colima VM, whose Docker context colima removes", async () => {
    const env = { COLIMA_HOME: await colimaHome("prodex-check", "default") };
    const message = await explainUnavailable(colima, { runDocker: dockerAnswering({}), platform: "darwin", env });
    expect(message).toMatch(/^colima profile prodex-check looks stopped: Docker context colima-prodex-check is gone, and colima removes it while the VM is stopped\./);
    expect(message).toContain("`colima start --profile prodex-check`");
    expect(message).toContain("`colima stop --force --profile prodex-check`");
    const plain = await explainUnavailable({ context: "colima", container: "browser-2" }, { runDocker: dockerAnswering({}), platform: "darwin", env });
    expect(plain).toContain("`colima start`");
    expect(plain).not.toContain("--profile");
  });

  it("keeps the plain message for a colima-like context with no colima profile behind it", async () => {
    const env = { COLIMA_HOME: await colimaHome("other") };
    for (const context of ["colima-prodex-check", "colima-a;b"]) {
      expect(await explainUnavailable({ context, container: "browser-2" }, { runDocker: dockerAnswering({}), platform: "darwin", env }))
        .toMatch(/^Docker context .* does not exist here; list the contexts with `docker context ls`\.$/);
    }
  });

  it("says to start a stopped colima VM, and how to clear the Broken state a macOS restart leaves", async () => {
    const message = await explainUnavailable(colima, { runDocker: engineDown("unix:///Users/me/.colima/prodex-check/docker.sock"), platform: "darwin", env: {} });
    expect(message).toMatch(/^Docker for context colima-prodex-check is not answering, so prodex-browser-browser-1 cannot run\./);
    expect(message).toContain("`colima start --profile prodex-check`");
    expect(message).toContain("`colima stop --force --profile prodex-check`");
    const plain = await explainUnavailable({ context: "colima", container: "browser-2" },
      { runDocker: engineDown("unix:///Users/me/.colima/default/docker.sock"), platform: "darwin", env: {} });
    expect(plain).toContain("`colima start`");
    expect(plain).not.toContain("--profile");
    const odd = await explainUnavailable(colima, { runDocker: engineDown("unix:///Users/me/.colima/a;b/docker.sock"), platform: "darwin", env: {} });
    expect(odd).toMatch(/colima/);
    expect(odd).not.toContain("a;b");
  });

  it("says to start Docker Desktop for its socket or named pipe", async () => {
    for (const host of ["unix:///Users/me/.docker/run/docker.sock", "npipe:////./pipe/dockerDesktopLinuxEngine"]) {
      expect(await explainUnavailable(target, { runDocker: engineDown(host), platform: "darwin", env: {} })).toMatch(/Start Docker Desktop/);
    }
  });

  it("says to start the Docker service on Linux, and in the distro on WSL", async () => {
    const linux = await explainUnavailable(target, { runDocker: engineDown("unix:///var/run/docker.sock"), platform: "linux", env: {} });
    expect(linux).toContain("`sudo systemctl start docker`");
    expect(linux).not.toMatch(/WSL/);
    const wsl = await explainUnavailable(target, { runDocker: engineDown("unix:///var/run/docker.sock"), platform: "linux", env: { WSL_DISTRO_NAME: "Ubuntu" } });
    expect(wsl).toMatch(/WSL distro/);
    expect(wsl).toContain("`sudo systemctl start docker`");
  });

  // A running engine this user may not use is not a stopped one.
  it("says the user may not use the engine instead of asking to start it", async () => {
    const runDocker = vi.fn(async (_target: unknown, args: string[]) => {
      if (args[0] === "context") return endpoint("unix:///var/run/docker.sock");
      throw Object.assign(new Error("Docker command failed"), { code: "EACCES" });
    });
    const message = await explainUnavailable(target, { runDocker, platform: "linux", env: {} });
    expect(message).toMatch(/Docker context lab refused this user.*docker group/);
    expect(message).not.toMatch(/systemctl start|not answering/);
  });

  it("asks to check a remote Docker host instead of naming a local engine", async () => {
    const message = await explainUnavailable(target, { runDocker: engineDown("ssh://operator@example.org"), platform: "linux", env: {} });
    expect(message).toMatch(/remote Docker host.*reachable/);
    expect(message).not.toMatch(/systemctl|colima|Desktop|operator/);
  });

  it("reads the endpoint from DOCKER_HOST when no context was selected", async () => {
    const selected = freezeTarget({ context: undefined, container: "browser-2" }, undefined, { DOCKER_HOST: "unix:///Users/me/.colima/work/docker.sock" });
    const runDocker = dockerAnswering({});
    const message = await explainUnavailable(selected, { runDocker, platform: "darwin", env: { DOCKER_HOST: "unix:///Users/me/.colima/work/docker.sock" } });
    expect(message).toMatch(/^Docker for DOCKER_HOST is not answering/);
    expect(message).toContain("`colima start --profile work`");
    expect(runDocker.mock.calls.map(([, args]) => args[0])).not.toContain("context");
  });

  it("says a container that does not exist has to be created", async () => {
    const runDocker = dockerAnswering({ context: endpoint("unix:///var/run/docker.sock"), version: "29.2.1" });
    expect(await explainUnavailable(target, { runDocker })).toMatch(/browser-2 does not exist in Docker context lab.*containers\/browser/);
  });

  it("says how to start a stopped container, and does not start it", async () => {
    const runDocker = dockerAnswering({ context: endpoint("unix:///var/run/docker.sock"), version: "29.2.1",
      container: JSON.stringify([{ State: { Running: false, Status: "exited" } }]) });
    expect(await explainUnavailable(target, { runDocker })).toMatch(/browser-2 is not running \(exited\) in Docker context lab.*`docker --context lab start browser-2`/);
    expect(runDocker.mock.calls.map(([, args]) => args.join(" "))).not.toContainEqual(expect.stringMatching(/\bstart\b/));
  });

  it("says nothing when the container is running", async () => {
    const runDocker = dockerAnswering({ context: endpoint("unix:///var/run/docker.sock"), version: "29.2.1", container: running });
    expect(await explainUnavailable(target, { runDocker })).toBeUndefined();
  });

  // A client started from a GUI or launchd often has a short PATH without the
  // directory that holds docker; that is not a missing context.
  it("says the docker command is missing instead of blaming the context", async () => {
    const runDocker = vi.fn(async () => { throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" }); });
    const message = await explainUnavailable(target, { runDocker });
    expect(message).toMatch(/docker command is not on this process's PATH/);
    expect(message).not.toMatch(/does not exist/);
  });
});

describe("streaming process lifecycle", () => {
  it("pipes non-TTY stdin and terminates only its owned child on SIGTERM", async () => {
    const parent = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: { isTTY: boolean } };
    parent.stdin = new PassThrough();
    parent.stdout = { isTTY: false };
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; kill: ReturnType<typeof vi.fn> };
    child.stdin = new PassThrough();
    child.kill = vi.fn(() => { child.emit("close", null, "SIGTERM"); return true; });
    const spawn = vi.fn(() => child);
    const running = runStreaming(["exec", "-i", "browser", "node"], { parent, spawn });
    expect(spawn).toHaveBeenCalledWith("docker", ["exec", "-i", "browser", "node"],
      expect.objectContaining({ shell: false, stdio: ["pipe", "inherit", "inherit"] }));
    parent.stdin.write("request\n");
    expect(child.stdin.read()?.toString()).toBe("request\n");
    parent.emit("SIGTERM");
    await expect(running).resolves.toBe(143);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(parent.listenerCount("SIGTERM")).toBe(0);
  });

  it("reports child spawn failure without leaving process signal handlers", async () => {
    const parent = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: { isTTY: boolean } };
    parent.stdin = new PassThrough();
    parent.stdout = { isTTY: false };
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; kill: ReturnType<typeof vi.fn> };
    child.stdin = new PassThrough();
    child.kill = vi.fn();
    const running = runStreaming(["exec"], { parent, spawn: () => { queueMicrotask(() => child.emit("error", new Error("ENOENT"))); return child; } });
    await expect(running).rejects.toThrow(/Docker.*start|ENOENT/i);
    expect(parent.listenerCount("SIGTERM")).toBe(0);
  });

  it("terminates an already-started Docker helper when it emits an error", async () => {
    const parent = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: { isTTY: boolean } };
    parent.stdin = new PassThrough();
    parent.stdout = { isTTY: false };
    const child = new EventEmitter() as EventEmitter & { pid: number; stdin: PassThrough; kill: ReturnType<typeof vi.fn> };
    child.pid = 123;
    child.stdin = new PassThrough();
    child.kill = vi.fn(() => { child.emit("close", null, "SIGTERM"); return true; });
    const running = runStreaming(["exec"], { parent, spawn: () => child });
    child.emit("error", new Error("transport failed"));
    await expect(running).rejects.toThrow(/Docker helper/i);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(parent.listenerCount("SIGTERM")).toBe(0);
  });

  it("closes an MCP child after piped input closes without killing unrelated processes", async () => {
    const parent = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: { isTTY: boolean } };
    parent.stdin = new PassThrough();
    parent.stdout = { isTTY: false };
    const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; kill: ReturnType<typeof vi.fn> };
    child.stdin = new PassThrough();
    child.kill = vi.fn();
    const running = runStreaming(["exec", "-i"], { parent, spawn: () => child, closeInputStopsChild: true });
    child.stdin.resume();
    const inputEnded = new Promise<void>(resolve => child.stdin.once("end", resolve));
    parent.stdin.end("last request\n");
    await inputEnded;
    child.emit("close", 0, null);
    await expect(running).resolves.toBe(0);
    expect(child.kill).not.toHaveBeenCalled();
    expect(parent.listenerCount("SIGINT")).toBe(0);
  });
});

// Measured 2026-11-01: swapping the WSL browser container ended every
// `container-client.mjs mcp` process with its `docker exec`, so each of the
// Claude Code sessions using it lost the prodex tools until someone typed
// /mcp in it. The relay now outlives the container: it reconnects, replays the
// client's handshake to the new server, and fails only what was in flight.
type Message = Record<string, unknown>;

function lineReader(stream: PassThrough): () => Message[] {
  const messages: Message[] = [];
  let buffer = "";
  stream.on("data", (chunk) => {
    buffer += chunk.toString();
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      messages.push(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
    }
  });
  return () => messages;
}

function fakeMcpChild() {
  const child = new EventEmitter() as EventEmitter & { pid: number; stdin: PassThrough; stdout: PassThrough; kill: ReturnType<typeof vi.fn> };
  child.pid = 4321;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = vi.fn((signal: string) => { queueMicrotask(() => child.emit("close", null, signal)); return true; });
  const received = lineReader(child.stdin);
  return Object.assign(child, {
    received,
    answer: (message: Message) => child.stdout.write(`${JSON.stringify(message)}\n`),
    exit: (code: number) => child.emit("close", code, null)
  });
}

function fakeMcpParent() {
  const parent = new EventEmitter() as EventEmitter & { stdin: PassThrough & { isTTY?: boolean }; stdout: PassThrough };
  parent.stdin = new PassThrough();
  parent.stdout = new PassThrough();
  const received = lineReader(parent.stdout);
  return Object.assign(parent, { received, send: (message: Message) => parent.stdin.write(`${JSON.stringify(message)}\n`) });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } } };
const initialized = { jsonrpc: "2.0", method: "notifications/initialized" };
const serverInfo = { protocolVersion: "2024-11-05", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "prodex", version: "0.40.18" } };

function startRelay(options: Record<string, unknown> = {}) {
  const parent = fakeMcpParent();
  const children: ReturnType<typeof fakeMcpChild>[] = [];
  const spawn = vi.fn(() => { const child = fakeMcpChild(); children.push(child); return child; });
  const running = runMcpRelay(["exec", "-i", "browser", "node"], { parent, spawn, retryDelaysMs: [0], log: () => {}, ...options });
  return { parent, children, spawn, running };
}

async function connected() {
  const relay = startRelay();
  relay.parent.send(initialize);
  await settle();
  relay.children[0].answer({ jsonrpc: "2.0", id: 1, result: serverInfo });
  relay.parent.send(initialized);
  await settle();
  return relay;
}

describe("MCP relay across container restarts", () => {
  it("passes messages both ways unchanged while the container runs", async () => {
    const { parent, children, spawn, running } = await connected();
    expect(spawn).toHaveBeenCalledWith("docker", ["exec", "-i", "browser", "node"], expect.objectContaining({ shell: false, stdio: ["pipe", "pipe", "inherit"] }));
    expect(children[0].received()).toEqual([initialize, initialized]);
    expect(parent.received()).toEqual([{ jsonrpc: "2.0", id: 1, result: serverInfo }]);
    parent.stdin.end();
    await settle();
    children[0].exit(0);
    await expect(running).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("reconnects to the restarted container, replays the handshake and fails only the call in flight", async () => {
    const { parent, children, spawn, running } = await connected();
    parent.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pro_consult", arguments: { prompt: "x" } } });
    await settle();
    children[0].exit(137);
    await settle();

    expect(parent.received()[1]).toMatchObject({ jsonrpc: "2.0", id: 2, error: { code: -32000, message: expect.stringMatching(/restarted[\s\S]*pro_recover/) } });
    expect(spawn).toHaveBeenCalledTimes(2);
    const [replay] = children[1].received();
    expect(replay).toMatchObject({ jsonrpc: "2.0", method: "initialize", params: initialize.params });
    expect(replay.id).not.toBe(1);

    children[1].answer({ jsonrpc: "2.0", id: replay.id, result: serverInfo });
    await settle();
    expect(children[1].received().slice(1)).toEqual([initialized]);
    // The replayed answer stays inside the relay; the client is told to fetch
    // the tools again, since the new server may be a newer build.
    expect(parent.received().slice(2)).toEqual([{ jsonrpc: "2.0", method: "notifications/tools/list_changed" }]);

    parent.send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    await settle();
    expect(children[1].received().at(-1)).toEqual({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    children[1].answer({ jsonrpc: "2.0", id: 3, result: { tools: [] } });
    await settle();
    expect(parent.received().at(-1)).toEqual({ jsonrpc: "2.0", id: 3, result: { tools: [] } });

    parent.stdin.end();
    await settle();
    children[1].exit(0);
    await expect(running).resolves.toBe(0);
  });

  it("keeps trying while the container is down and holds the client's requests until it is back", async () => {
    const { parent, children, spawn, running } = await connected();
    children[0].exit(137);
    await settle();
    parent.send({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    // `docker exec` into a container that is not running yet exits at once.
    children[1].exit(1);
    await settle();
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(children[1].received().map(message => message.method)).toEqual(["initialize"]);

    const [replay] = children[2].received();
    children[2].answer({ jsonrpc: "2.0", id: replay.id, result: serverInfo });
    await settle();
    expect(children[2].received().slice(1)).toEqual([initialized, { jsonrpc: "2.0", id: 4, method: "tools/list" }]);

    parent.emit("SIGTERM");
    await expect(running).resolves.toBe(143);
    expect(children[2].kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("answers a request with an error when the container stays away too long", async () => {
    const { parent, children, running } = await (async () => {
      const relay = startRelay({ queueTimeoutMs: 30 });
      relay.parent.send(initialize);
      await settle();
      relay.children[0].answer({ jsonrpc: "2.0", id: 1, result: serverInfo });
      await settle();
      return relay;
    })();
    children[0].exit(137);
    await settle();
    parent.send({ jsonrpc: "2.0", id: 5, method: "tools/list" });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(parent.received().at(-1)).toMatchObject({ jsonrpc: "2.0", id: 5, error: { code: -32000, message: expect.stringMatching(/not reachable/) } });
    parent.emit("SIGTERM");
    await expect(running).resolves.toBe(143);
  });

  // An agent whose call failed this way could only retry; the reason (a stopped
  // VM, say) and what starts it went nowhere the agent could read.
  it("says why the container stays away, and what starts it, when it can tell", async () => {
    const reason = "Docker for context lab is not answering, so browser-2 cannot run. Start the Docker engine (`sudo systemctl start docker`).";
    const logged: string[] = [];
    const relay = startRelay({ queueTimeoutMs: 30, explainAway: vi.fn(async () => reason), log: (line: string) => logged.push(line) });
    relay.parent.send(initialize);
    await settle();
    relay.children[0].answer({ jsonrpc: "2.0", id: 1, result: serverInfo });
    await settle();
    relay.children[0].exit(137);
    await settle();
    relay.parent.send({ jsonrpc: "2.0", id: 6, method: "tools/list" });
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(relay.parent.received().at(-1)).toMatchObject({ jsonrpc: "2.0", id: 6, error: { code: -32000,
      message: `The prodex browser container is not reachable: ${reason} The MCP relay keeps reconnecting and goes on once it is back.` } });
    expect(logged.filter(line => line.includes(reason))).toHaveLength(1);
    relay.parent.emit("SIGTERM");
    await expect(relay.running).resolves.toBe(143);
  });

  it("sends an unanswered initialize again instead of failing it", async () => {
    const { parent, children, running } = startRelay();
    parent.send(initialize);
    await settle();
    children[0].exit(137);
    await settle();
    expect(children[1].received()).toEqual([initialize]);
    expect(parent.received()).toEqual([]);
    children[1].answer({ jsonrpc: "2.0", id: 1, result: serverInfo });
    await settle();
    expect(parent.received()).toEqual([{ jsonrpc: "2.0", id: 1, result: serverInfo }]);
    parent.stdin.end();
    await settle();
    children[1].exit(0);
    await expect(running).resolves.toBe(0);
  });

  it("stops reconnecting once the client closes its input", async () => {
    const { parent, children, spawn, running } = await connected();
    children[0].exit(137);
    await settle();
    parent.stdin.end();
    await settle();
    children[1].exit(1);
    await expect(running).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

// Measured 2026-12-01: eleven Claude Code sessions still ran the client script
// from 2026-11-01 morning, so their consults went out without the default
// model that the same day's fix added. The relay kept them connected across the
// container swap, but nothing replaced the relay itself. It now re-executes its
// own script in place when that file changed and nothing is in flight.
describe("MCP relay reloading its own script", () => {
  const toolsList = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });
  const reloadFake = (changed = true) => ({ changed: vi.fn(() => changed), exec: vi.fn((_handover: string) => {}) });

  async function connectedWith(options: Record<string, unknown>) {
    const relay = startRelay(options);
    relay.parent.send(initialize);
    await settle();
    relay.children[0].answer({ jsonrpc: "2.0", id: 1, result: serverInfo });
    relay.parent.send(initialized);
    await settle();
    return relay;
  }

  it("hands the handshake and the request it read to the new script when idle", async () => {
    const reload = reloadFake();
    const { parent } = await connectedWith({ reload });
    parent.send(toolsList(2));
    await settle();
    expect(reload.exec).toHaveBeenCalledTimes(1);
    expect(JSON.parse(reload.exec.mock.calls[0][0])).toEqual({
      initialize: JSON.stringify(initialize),
      initialized: JSON.stringify(initialized),
      line: JSON.stringify(toolsList(2))
    });
  });

  it("waits while a request is in flight", async () => {
    const reload = reloadFake();
    const { parent, children } = await connectedWith({ reload });
    reload.changed.mockReturnValue(false);
    parent.send(toolsList(2));
    await settle();
    reload.changed.mockReturnValue(true);
    parent.send(toolsList(3));
    await settle();
    expect(reload.exec).not.toHaveBeenCalled();
    children[0].answer({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    children[0].answer({ jsonrpc: "2.0", id: 3, result: { tools: [] } });
    await settle();
    parent.send(toolsList(4));
    await settle();
    expect(reload.exec).toHaveBeenCalledTimes(1);
  });

  it("waits while more input was read with the request", async () => {
    const reload = reloadFake();
    const { parent } = await connectedWith({ reload });
    parent.stdin.write(`${JSON.stringify(toolsList(2))}\n${JSON.stringify(toolsList(3))}\n`);
    await settle();
    expect(reload.exec).not.toHaveBeenCalled();
  });

  it("goes on with the running script when the reload fails", async () => {
    const reload = reloadFake();
    reload.exec.mockImplementation(() => { throw new Error("exec format error"); });
    const logged: string[] = [];
    const { parent, children } = await connectedWith({ reload, log: (line: string) => logged.push(line) });
    parent.send(toolsList(2));
    await settle();
    expect(children[0].received().at(-1)).toEqual(toolsList(2));
    children[0].answer({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    await settle();
    expect(parent.received().at(-1)).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    expect(logged.join("\n")).toMatch(/reload failed \(exec format error\)/);
  });

  it("starts from a handover: replays the handshake, asks for the tools again and answers the request", async () => {
    const handover = { initialize: JSON.stringify(initialize), initialized: JSON.stringify(initialized), line: JSON.stringify(toolsList(2)) };
    const { parent, children, running } = startRelay({ handover });
    await settle();
    const [replay] = children[0].received();
    expect(replay).toMatchObject({ method: "initialize", params: initialize.params });
    children[0].answer({ jsonrpc: "2.0", id: replay.id, result: serverInfo });
    await settle();
    expect(children[0].received().slice(1)).toEqual([initialized, toolsList(2)]);
    children[0].answer({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    await settle();
    expect(parent.received()).toEqual([
      { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
      { jsonrpc: "2.0", id: 2, result: { tools: [] } }
    ]);
    parent.stdin.end();
    await settle();
    children[0].exit(0);
    await expect(running).resolves.toBe(0);
  });

  it("takes the handover out of the environment once", () => {
    const env: Record<string, string> = { PRODEX_RELAY_HANDOVER: JSON.stringify({ initialize: "a", initialized: "b", line: "c" }) };
    expect(takeRelayHandover(env)).toEqual({ initialize: "a", initialized: "b", line: "c" });
    expect(env).toEqual({});
    expect(takeRelayHandover({ PRODEX_RELAY_HANDOVER: "{not json" })).toBeUndefined();
    expect(takeRelayHandover({})).toBeUndefined();
  });
});

// Each version differs in size and mtime: a fast disk can hand a new file the
// inode number of an earlier one within the same millisecond (seen on the
// Node 20 CI runner), and a real update never repeats all three.
describe.skipIf(process.platform === "win32")("watching the client script", () => {
  async function script(body: string, ageMs: number) {
    const dir = await mkdtemp(path.join(tmpdir(), "prodex-reload-"));
    const file = path.join(dir, "container-client.mjs");
    await replace(file, body, ageMs);
    return file;
  }
  async function replace(file: string, body: string, ageMs: number) {
    const staged = `${file}.staged`;
    await writeFile(staged, body);
    const when = (Date.now() - ageMs) / 1000;
    await utimes(staged, when, when);
    await rename(staged, file);
  }
  const options = (execve = vi.fn()) => ({ env: {}, platform: "linux", execve, argv: ["node", "/x/client.mjs", "mcp"], execPath: "/node", execArgv: [] });

  it("reports a replaced script only once it has settled", async () => {
    const file = await script("v1", 60_000);
    const reload = scriptReloader(file, options());
    expect(reload?.changed()).toBe(false);
    await replace(file, "v2v2", 0);
    expect(reload?.changed()).toBe(false);
    await replace(file, "v3v3v3", 120_000);
    expect(reload?.changed()).toBe(true);
  });

  it("re-executes the same command with the handover and does not retry a replacement that failed", async () => {
    const file = await script("v1", 60_000);
    const execve = vi.fn(() => { throw new Error("ENOEXEC"); });
    const reload = scriptReloader(file, options(execve));
    await replace(file, "v2v2", 90_000);
    expect(() => reload?.exec("{}")).toThrow("ENOEXEC");
    expect(execve).toHaveBeenCalledWith("/node", ["/node", "/x/client.mjs", "mcp"], { PRODEX_RELAY_HANDOVER: "{}" });
    expect(reload?.changed()).toBe(false);
    await replace(file, "v3v3v3", 120_000);
    expect(reload?.changed()).toBe(true);
  });

  it("is off without process.execve, on Windows, or when PRODEX_RELAY_NO_RELOAD=1", async () => {
    const file = await script("v1", 60_000);
    // null, since an undefined option falls back to the real process.execve.
    expect(scriptReloader(file, { ...options(), execve: null })).toBeUndefined();
    expect(scriptReloader(file, { ...options(), platform: "win32" })).toBeUndefined();
    expect(scriptReloader(file, { ...options(), env: { PRODEX_RELAY_NO_RELOAD: "1" } })).toBeUndefined();
  });
});

// The real thing: a relay process whose script is replaced keeps its pid and
// its client connection, and the new script answers the request.
describe.skipIf(typeof process.execve !== "function" || process.platform === "win32")("reloading a running relay process", () => {
  const fakeServer = `import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", line => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const result = message.method === "initialize"
    ? { protocolVersion: "2024-11-05", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "fake", version: "1" } }
    : { tools: [{ name: "pro_consult" }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
});`;
  const host = (dir: string, version: string) => `// ${version}
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runMcpRelay, scriptReloader, takeRelayHandover } from ${JSON.stringify(path.resolve("scripts/container-client.mjs"))};
const handover = takeRelayHandover();
if (handover) writeFileSync(process.env.RELOAD_MARK, String(process.pid));
runMcpRelay(["unused"], {
  spawn: (_command, _args, options) => spawn(process.execPath, [${JSON.stringify(path.join(dir, "server.mjs"))}], options),
  retryDelaysMs: [0], log: () => {}, handover, reload: scriptReloader(fileURLToPath(import.meta.url))
}).then(code => { process.exitCode = code; });
`;

  it("keeps the pid and the connection, and the new script answers", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "prodex-relay-exec-"));
    const script = path.join(dir, "relay.mjs");
    const mark = path.join(dir, "mark");
    await writeFile(path.join(dir, "server.mjs"), fakeServer);
    const install = async (version: string, ageMs: number) => {
      await writeFile(`${script}.staged`, host(dir, version));
      const old = (Date.now() - ageMs) / 1000;
      await utimes(`${script}.staged`, old, old);
      await rename(`${script}.staged`, script);
    };
    await install("v1", 60_000);
    const relay = spawnProcess(process.execPath, [script], { env: { ...process.env, RELOAD_MARK: mark }, stdio: ["pipe", "pipe", "ignore"] });
    const received = lineReader(relay.stdout as unknown as PassThrough);
    const waitFor = async (predicate: () => boolean) => {
      for (let i = 0; i < 400 && !predicate(); i += 1) await new Promise(resolve => setTimeout(resolve, 25));
      expect(predicate()).toBe(true);
    };
    const send = (message: Message) => relay.stdin.write(`${JSON.stringify(message)}\n`);

    send(initialize);
    await waitFor(() => received().some(message => message.id === 1));
    send(initialized);
    await install("version 2", 120_000);
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await waitFor(() => received().some(message => message.id === 2));

    expect(await readFile(mark, "utf8")).toBe(String(relay.pid));
    expect(received().slice(1)).toEqual([
      { jsonrpc: "2.0", method: "notifications/tools/list_changed" },
      { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "pro_consult" }] } }
    ]);
    const exited = new Promise(resolve => relay.once("close", resolve));
    relay.stdin.end();
    expect(await exited).toBe(0);
  }, 20_000);
});

// Found 2026-11-10 on M3: run from /tmp, which macOS links to /private/tmp, the
// client exited 0 and printed nothing, because the check for being the main
// module compared the resolved module URL with the unresolved argv path. An MCP
// entry pointing through a symlink would have failed the same silent way.
describe.skipIf(process.platform === "win32")("starting the client", () => {
  it("runs when started through a symlink", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "prodex-client-link-"));
    const link = path.join(dir, "container-client.mjs");
    await symlink(path.resolve("scripts/container-client.mjs"), link);
    const result = spawnSync(process.execPath, [link, "help"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^Usage: node scripts\/container-client\.mjs/);
  });
});

describe("MCP relay stopping the container server while its client is idle", () => {
  const toolsList = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  async function connectedWith(options: Record<string, unknown>) {
    const relay = startRelay(options);
    relay.parent.send(initialize);
    await settle();
    relay.children[0].answer({ jsonrpc: "2.0", id: 1, result: serverInfo });
    relay.parent.send(initialized);
    await settle();
    return relay;
  }

  async function parked(options: Record<string, unknown> = {}) {
    const relay = await connectedWith({ idleAfterMs: 30, ...options });
    await wait(60);
    expect(relay.children[0].stdin.writableEnded).toBe(true);
    // The server exits when its input closes.
    relay.children[0].exit(0);
    await settle();
    return relay;
  }

  it("closes the server's input after a quiet spell and does not reconnect", async () => {
    const { parent, spawn } = await parked();
    await wait(40);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(parent.received()).toEqual([{ jsonrpc: "2.0", id: 1, result: serverInfo }]);
  });

  it("starts the server again for the next request and replays the handshake first", async () => {
    const { parent, children, spawn } = await parked();
    parent.send(toolsList(5));
    await settle();
    expect(spawn).toHaveBeenCalledTimes(2);
    const [replay] = children[1].received();
    expect(replay).toMatchObject({ method: "initialize", params: initialize.params });
    expect(replay.id).not.toBe(1);
    children[1].answer({ jsonrpc: "2.0", id: replay.id, result: serverInfo });
    await settle();
    expect(children[1].received().slice(1)).toEqual([initialized, toolsList(5)]);
    children[1].answer({ jsonrpc: "2.0", id: 5, result: { tools: [] } });
    await settle();
    expect(parent.received().at(-1)).toEqual({ jsonrpc: "2.0", id: 5, result: { tools: [] } });
  });

  it("answers a ping itself while the server is stopped", async () => {
    const { parent, spawn } = await parked();
    parent.send({ jsonrpc: "2.0", id: 7, method: "ping" });
    await settle();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(parent.received().at(-1)).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });

  it("does not let pings keep the server running", async () => {
    const { parent, children } = await connectedWith({ idleAfterMs: 40 });
    for (const id of [11, 12, 13, 14]) {
      await wait(15);
      parent.send({ jsonrpc: "2.0", id, method: "ping" });
      await settle();
      children[0].answer({ jsonrpc: "2.0", id, result: {} });
    }
    await wait(20);
    expect(children[0].stdin.writableEnded).toBe(true);
  });

  it("keeps the server while a request is in flight", async () => {
    const { parent, children } = await connectedWith({ idleAfterMs: 30 });
    parent.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pro_consult", arguments: { prompt: "x" } } });
    await wait(60);
    expect(children[0].stdin.writableEnded).toBe(false);
    children[0].answer({ jsonrpc: "2.0", id: 2, result: { content: [] } });
    await wait(60);
    expect(children[0].stdin.writableEnded).toBe(true);
  });

  it("stops a server that ignores its closed input", async () => {
    const { children } = await connectedWith({ idleAfterMs: 30, parkGraceMs: 20 });
    await wait(80);
    expect(children[0].kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("ends cleanly when the client leaves while the server is stopped", async () => {
    const { parent, spawn, running } = await parked();
    parent.stdin.end();
    await expect(running).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("reloads a changed script on the next request while the server is stopped", async () => {
    const reload = { changed: vi.fn(() => false), exec: vi.fn((_handover: string) => {}) };
    const { parent } = await parked({ reload });
    reload.changed.mockReturnValue(true);
    parent.send(toolsList(5));
    await settle();
    expect(reload.exec).toHaveBeenCalledTimes(1);
    expect(JSON.parse(reload.exec.mock.calls[0][0]).line).toBe(JSON.stringify(toolsList(5)));
  });

  it("is off unless asked for", async () => {
    const { children } = await connectedWith({});
    await wait(60);
    expect(children[0].stdin.writableEnded).toBe(false);
  });
});

describe("MCP relay defaults", () => {
  it("stops an idle server after ten minutes unless PRODEX_RELAY_IDLE_MS says otherwise", () => {
    expect(relayIdleMs({})).toBe(600_000);
    expect(relayIdleMs({ PRODEX_RELAY_IDLE_MS: "120000" })).toBe(120_000);
    expect(relayIdleMs({ PRODEX_RELAY_IDLE_MS: "0" })).toBe(0);
    expect(relayIdleMs({ PRODEX_RELAY_IDLE_MS: "soon" })).toBe(600_000);
  });

  it("makes one session key per client and keeps it in the client's environment", () => {
    const env: Record<string, string> = {};
    const key = relaySessionKey(env);
    expect(key).toMatch(/^mcp-[0-9a-f-]{36}$/);
    expect(env.PRODEX_RELAY_SESSION_KEY).toBe(key);
    expect(relaySessionKey(env)).toBe(key);
    expect(relaySessionKey({ PRODEX_RELAY_SESSION_KEY: "not a key" })).toMatch(/^mcp-/);
  });
});
