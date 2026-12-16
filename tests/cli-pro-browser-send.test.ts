import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendChatGptPromptMock = vi.hoisted(() => vi.fn());
const listChatGptProjectsWithIdsMock = vi.hoisted(() => vi.fn());
const deleteChatGptProjectMock = vi.hoisted(() => vi.fn());
const listChatGptModelOptionsMock = vi.hoisted(() => vi.fn());
const openChatGptBrowserMock = vi.hoisted(() => vi.fn());
const openChatGptTabMock = vi.hoisted(() => vi.fn());
const getChatGptBrowserStatusMock = vi.hoisted(() => vi.fn());
const recoverChatGptAnswerFromThreadMock = vi.hoisted(() => vi.fn());

vi.mock("../src/chatgpt-browser.js", async () => {
  const actual = await vi.importActual<typeof import("../src/chatgpt-browser.js")>("../src/chatgpt-browser.js");
  return {
    ...actual,
    sendChatGptPrompt: sendChatGptPromptMock,
    // The wedged scan reads this machine's process table; a Chrome running here
    // must not decide whether recovery is allowed to launch in a unit test.
    findWedgedBrowser: () => [],
    listChatGptProjectsWithIds: listChatGptProjectsWithIdsMock,
    deleteChatGptProject: deleteChatGptProjectMock,
    listChatGptModelOptions: listChatGptModelOptionsMock,
    openChatGptBrowser: openChatGptBrowserMock,
    openChatGptTab: openChatGptTabMock,
    getChatGptBrowserStatus: getChatGptBrowserStatusMock,
    recoverChatGptAnswerFromThread: recoverChatGptAnswerFromThreadMock
  };
});

import { runCli } from "../src/cli.js";
import { shellQuote } from "../src/cli-args.js";
import { loadLocalConfig, writeLocalConfig } from "../src/config.js";
import { sendPacingMarkerPath, withBrowserSendLock } from "../src/browser-send-lock.js";
import { setSafeFileTestHooks } from "../src/safe-file.js";
import { setBridgeStoreTestHooks } from "../src/store.js";
import { normalizeChatGptThreadUrl } from "../src/chatgpt-browser.js";

const originalLastLoginFile = process.env.PRODEX_LAST_LOGIN_FILE;
const originalProdexSessionKey = process.env.PRODEX_SESSION_KEY;
const originalCodexThreadId = process.env.CODEX_THREAD_ID;
let isolatedLoginDir: string;

beforeEach(async () => {
  openChatGptTabMock.mockReset();
  process.env.PRODEX_MIN_SEND_INTERVAL_MS = "0";
  isolatedLoginDir = await mkdtemp(path.join(tmpdir(), "prodex-send-login-state-"));
  process.env.PRODEX_LAST_LOGIN_FILE = path.join(isolatedLoginDir, "last-login.json");
});

afterEach(async () => {
  setBridgeStoreTestHooks({});
  delete process.env.PRODEX_MIN_SEND_INTERVAL_MS;
  if (originalProdexSessionKey === undefined) delete process.env.PRODEX_SESSION_KEY;
  else process.env.PRODEX_SESSION_KEY = originalProdexSessionKey;
  if (originalCodexThreadId === undefined) delete process.env.CODEX_THREAD_ID;
  else process.env.CODEX_THREAD_ID = originalCodexThreadId;
  if (originalLastLoginFile === undefined) delete process.env.PRODEX_LAST_LOGIN_FILE;
  else process.env.PRODEX_LAST_LOGIN_FILE = originalLastLoginFile;
  await rm(isolatedLoginDir, { recursive: true, force: true });
});


// Since 2026-10-20 a blocked MCP consult returns its blocked record (with the
// pro_recover call when one applies) instead of throwing the text.
async function expectMcpBlocked(run: Promise<unknown>, pattern: RegExp): Promise<Record<string, unknown>> {
  const outcome = (await run) as Record<string, unknown>;
  expect(outcome.status).toBe("blocked");
  expect(String(outcome.message)).toMatch(pattern);
  return outcome;
}

describe("pro browser ask persistence", () => {
  beforeEach(() => {
    sendChatGptPromptMock.mockReset();
    recoverChatGptAnswerFromThreadMock.mockReset();
    openChatGptBrowserMock.mockReset();
    openChatGptTabMock.mockReset();
    // Default to a realistic unreachable status so pro browser check keeps
    // working; auto-recovery tests override per-case.
    getChatGptBrowserStatusMock.mockReset();
    getChatGptBrowserStatusMock.mockResolvedValue({
      reachable: false,
      loggedInLikely: false,
      hasComposer: false,
      modelHints: [],
      blocker: {
        code: "browser_unreachable",
        message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
        retryable: true,
        next_step: "Run `prodex pro browser login`, log in, then retry."
      }
    });
    setSafeFileTestHooks({});
  });

  afterEach(() => {
    setSafeFileTestHooks({});
  });

  it("rejects conflicting dry-run and send modes before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(
      runCli(["pro", "browser", "ask", "--dry-run", "--send", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/dry-run.*send|send.*dry-run/i);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("rejects pro browser ask dry-run mode before creating a preview", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(
      runCli(["pro", "browser", "ask", "--dry-run", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/pro browser ask.*visible-browser send|Use `prodex pro ask`/i);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("rejects direct raw ask-pro sends before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(
      runCli(["ask-pro", "--send", "--timeout-ms", "1", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/pro browser ask/);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("runs the advertised pro browser smoke command through the visible-browser adapter", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/smoke",
      title: "ChatGPT",
      answer: "PRODEX_PRO_SMOKE_OK",
      modelHints: ["GPT-5 Pro"],
      warnings: []
    });
    const out: string[] = [];

    await runCli(["pro", "browser", "smoke", "--port", "65530", "--timeout-ms", "123"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    // In a fresh chat: measured 2026-10-08, the smoke prompt landed in the
    // conversation that happened to be open, and the daily watchdog runs it.
    // On Pro, the default every send now gets: the smoke checks the path a
    // consult takes, not whatever step the shared picker was left on.
    expect(sendChatGptPromptMock).toHaveBeenCalledWith({
      port: 65530,
      prompt: "This is a one-time prodex smoke test. Reply exactly: PRODEX_PRO_SMOKE_OK",
      timeoutMs: 123,
      newChat: true,
      model: "Pro",
      onProgress: expect.any(Function)
    });
    expect(JSON.parse(out.join("\n"))).toEqual(
      expect.objectContaining({
        url: "https://chatgpt.com/c/smoke",
        answer: "PRODEX_PRO_SMOKE_OK"
      })
    );
  });

  it("prints a machine-readable answer for pro latest and pro show", async () => {
    // Every other read path an agent uses is JSON; these two were prose only,
    // so an agent that wanted the thread or the model behind an answer had to
    // scrape a human-facing rendering.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/json-latest",
      title: "ChatGPT",
      answer: "the recorded answer",
      modelHints: [],
      modelSlug: "gpt-5-6-pro",
      warnings: []
    });
    await runCli(["pro", "browser", "ask", "--new-chat", "Question"], { cwd, stdout: () => {}, stderr: () => {} });

    const latest: string[] = [];
    await runCli(["pro", "latest", "--json"], { cwd, stdout: (line) => latest.push(line), stderr: () => {} });
    const parsed = JSON.parse(latest.join("\n"));
    expect(parsed.status).toBe("done");
    expect(parsed.answer).toBe("the recorded answer");
    expect(parsed.thread).toBe("https://chatgpt.com/c/json-latest");
    expect(parsed.model_used).toBe("gpt-5-6-pro");
    expect(typeof parsed.task_id).toBe("string");

    // The same for an explicit task id, so scripts do not need two shapes.
    const shown: string[] = [];
    await runCli(["pro", "show", parsed.task_id, "--json"], { cwd, stdout: (line) => shown.push(line), stderr: () => {} });
    expect(JSON.parse(shown.join("\n")).answer).toBe("the recorded answer");
  });

  it("previews a project deletion and refuses to delete without an explicit confirmation", async () => {
    // Deleting a project cannot be undone from here, so the default is a
    // preview: it says exactly what would go, and deletes nothing.
    listChatGptProjectsWithIdsMock.mockResolvedValue([
      { id: "g-p-ccc", name: "Codex" },
      { id: "g-p-aaa", name: "prodex-smoke-2" },
      { id: "g-p-bbb", name: "prodex-smoke-2" }
    ]);
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const out: string[] = [];

    const code = await runCli(["pro", "browser", "project-delete", "--name", "Codex"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    expect(code).toBe(0);
    expect(out.join("\n")).toContain("g-p-ccc");
    // Deletion is not automated (the browser layer refuses it), so the preview
    // must not promise that --confirm-delete goes ahead - it used to.
    expect(out.join("\n")).not.toMatch(/--confirm-delete to go ahead/);
    expect(out.join("\n")).toMatch(/ChatGPT UI/);
    expect(deleteChatGptProjectMock).not.toHaveBeenCalled();

    // An ambiguous name is refused outright rather than resolved by guessing.
    await expect(
      runCli(["pro", "browser", "project-delete", "--name", "prodex-smoke-2", "--confirm-delete"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/more than one/i);
    expect(deleteChatGptProjectMock).not.toHaveBeenCalled();

    // With the confirmation and an unambiguous target, it deletes that one.
    deleteChatGptProjectMock.mockResolvedValueOnce(undefined);
    await runCli(["pro", "browser", "project-delete", "--id", "g-p-bbb", "--confirm-delete"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });
    expect(deleteChatGptProjectMock).toHaveBeenCalledWith(expect.objectContaining({ projectId: "g-p-bbb" }));
  });

  it("lets a chosen effort override a pinned Pro model", async () => {
    // Pinning model=Pro is the normal setup, but a quick question does not want
    // minutes of Pro reasoning. Picking an effort is choosing the reasoning
    // axis, and ChatGPT deselects Pro when an effort is set - so applying the
    // pinned Pro first was selecting a model only to undo it.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await mkdir(path.join(cwd, ".bridge"), { recursive: true });
    await writeFile(
      path.join(cwd, ".bridge", "config.local.json"),
      `${JSON.stringify(
        {
          schema_version: 1,
          host: "127.0.0.1",
          port: 8787,
          token: "test-token",
          server_url: "http://127.0.0.1:8787/mcp",
          browser_defaults: { model: "Pro" },
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z"
        },
        null,
        2
      )}\n`,
      "utf8"
    );
    const answer = {
      url: "https://chatgpt.com/c/effort",
      title: "ChatGPT",
      answer: "quick answer",
      modelHints: [],
      warnings: []
    };

    // First prove the pinned model really is being read, or the check below
    // would pass for the wrong reason.
    sendChatGptPromptMock.mockResolvedValueOnce(answer);
    await runCli(["pro", "browser", "ask", "--new-chat", "--json", "Question"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock.mock.lastCall?.[0]?.model).toBe("Pro");

    sendChatGptPromptMock.mockResolvedValueOnce(answer);
    await runCli(["pro", "browser", "ask", "--new-chat", "--effort", "instant", "--json", "Quick question"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock.mock.lastCall?.[0]?.effort).toMatch(/instant|즉시/);
    expect(sendChatGptPromptMock.mock.lastCall?.[0]?.model).toBeUndefined();
  });

  it("lets a send opt out of the pinned default project", async () => {
    // A repo can pin a default project so every consult lands there. Without a
    // way to say "not this time", a one-off question had no route to the plain
    // chat list - which is exactly what an interactive picker has to offer.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await mkdir(path.join(cwd, ".bridge"), { recursive: true });
    await writeFile(
      path.join(cwd, ".bridge", "config.local.json"),
      `${JSON.stringify(
        {
          schema_version: 1,
          host: "127.0.0.1",
          port: 8787,
          token: "test-token",
          server_url: "http://127.0.0.1:8787/mcp",
          browser_defaults: { project: "Pinned Project" },
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z"
        },
        null,
        2
      )}\n`,
      "utf8"
    );
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/no-project",
      title: "ChatGPT",
      answer: "answered outside the project",
      modelHints: [],
      warnings: []
    });

    // Prove the pinned project is actually read first, or the check below could
    // pass simply because nothing was configured.
    await runCli(["pro", "browser", "ask", "--json", "Question"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock.mock.lastCall?.[0]?.project).toBe("Pinned Project");

    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/no-project",
      title: "ChatGPT",
      answer: "answered outside the project",
      modelHints: [],
      warnings: []
    });
    await runCli(["pro", "browser", "ask", "--no-project", "--json", "Question"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });
    expect(sendChatGptPromptMock.mock.lastCall?.[0]?.project).toBeUndefined();
  });

  it("reports the thread a blocker landed in, not the one the caller asked for", async () => {
    // --tool deep-research posts into a NEW thread and then blocks, because the
    // report never renders here. The URL of that thread is the only thing the
    // caller can act on, so it has to reach `thread` - not just prose inside
    // next_step.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "deep_research_not_readable",
      message: "The deep research run was started, but prodex cannot read deep research reports from its browser session.",
      retryable: false,
      next_step: "Open the run in your own browser and read it there: https://chatgpt.com/c/started",
      thread: "https://chatgpt.com/c/started"
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }));
    const out: string[] = [];

    await expect(
      runCli(["pro", "browser", "ask", "--new-chat", "--tool", "deep-research", "--json", "Research this"], {
        cwd,
        stdout: (line) => out.push(line),
        stderr: () => {}
      })
    ).rejects.toThrow(/blocked consult recorded: task_/);

    const printed = JSON.parse(out.join("\n"));
    expect(printed.status).toBe("blocked");
    expect(printed.thread).toBe("https://chatgpt.com/c/started");
    expect(printed.blocker.thread).toBe("https://chatgpt.com/c/started");
  });

  it("records a blocked smoke consult when ChatGPT does not return the exact smoke token", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/smoke",
      title: "ChatGPT",
      answer: "Sure, the smoke test passed.",
      modelHints: ["GPT-5 Pro"],
      warnings: []
    });

    await expect(
      runCli(["pro", "browser", "smoke"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/smoke.*unexpected|PRODEX_PRO_SMOKE_OK/i);

    const out: string[] = [];
    await runCli(["pro", "latest"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain("smoke_token_mismatch");
    expect(text).toContain("Expected exactly PRODEX_PRO_SMOKE_OK");
  });

  it("records a blocked smoke consult when pro browser smoke hits a visible-browser blocker", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--timeout-ms", "10"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/blocked consult recorded: task_/);

    const out: string[] = [];
    await runCli(["pro", "latest"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain("- code: captcha_required");
    expect(text).toContain("- next_step: Solve it manually in the visible browser, then retry.");
    const taskId = text.match(/task_id: (task_[^\n]+)/)?.[1];
    expect(taskId).toBeDefined();
    expect(taskId).toContain("gpt-pro-smoke");
    const task = JSON.parse(await readFile(path.join(cwd, ".bridge", "tasks", `${taskId}.json`), "utf8")) as { title: string };
    expect(task.title).toBe("GPT Pro smoke");
  });

  it("prints source-checkout retry commands when inspecting blocked smoke consults", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const sourceCli = path.join(cwd, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--timeout-ms", "10"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/captcha/i);

    const out: string[] = [];
    await runCli(["pro", "latest", "--source-cli", sourceCli], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain(
      `Next: Solve it manually in the visible browser, then run \`node ${shellQuote(sourceCli)} pro browser smoke --source-cli ${shellQuote(sourceCli)}\`.`
    );
    expect(text).toContain(
      `- next_step: Solve it manually in the visible browser, then run \`node ${shellQuote(sourceCli)} pro browser smoke --source-cli ${shellQuote(sourceCli)}\`.`
    );
    expect(text).not.toContain("then retry.");
  });

  it("keeps explicit cwd in retry commands when inspecting blocked smoke consults from elsewhere", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const launcherCwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-launcher-"));
    const sourceRoot = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-source-"));
    const sourceCli = path.join(sourceRoot, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--timeout-ms", "10"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/captcha/i);

    const latestOut: string[] = [];
    await runCli(["pro", "latest", "--cwd", cwd, "--source-cli", sourceCli], {
      cwd: launcherCwd,
      stdout: (line) => latestOut.push(line),
      stderr: () => {}
    });
    const latestText = latestOut.join("\n");
    const taskId = latestText.match(/task_id: (task_[^\n]+)/)?.[1];
    expect(taskId).toBeDefined();
    expect(latestText).toContain(
      `- next_step: Solve it manually in the visible browser, then run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser smoke --source-cli ${shellQuote(sourceCli)}\`.`
    );

    const showOut: string[] = [];
    await runCli(["pro", "show", taskId as string, "--cwd", cwd, "--source-cli", sourceCli], {
      cwd: launcherCwd,
      stdout: (line) => showOut.push(line),
      stderr: () => {}
    });

    expect(showOut.join("\n")).toContain(
      `- next_step: Solve it manually in the visible browser, then run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser smoke --source-cli ${shellQuote(sourceCli)}\`.`
    );
  });

  it("prints source-checkout retry commands when listing blocked smoke consults", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const sourceCli = path.join(cwd, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--timeout-ms", "10"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/captcha/i);

    const out: string[] = [];
    await runCli(["pro", "list", "--source-cli", sourceCli], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain(`then run \`node ${shellQuote(sourceCli)} pro browser smoke --source-cli ${shellQuote(sourceCli)}\`.`);
    expect(text).not.toContain("then retry.");
  });

  it("records source-checkout next steps for blocked pro browser smoke", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const sourceCli = path.join(cwd, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--timeout-ms", "10", "--source-cli", sourceCli], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/node .*pro browser login --source-cli/);

    const out: string[] = [];
    await runCli(["pro", "latest"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain(
      `- next_step: Run \`node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)}\`, log in, then retry.`
    );
    expect(text).not.toContain("prodex pro browser login");
  });

  it("records smoke blockers in explicit --cwd when launched from elsewhere", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const launcherCwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-launcher-"));
    const sourceRoot = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-source-"));
    const sourceCli = path.join(sourceRoot, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--cwd", cwd, "--port", "65534", "--timeout-ms", "10", "--source-cli", sourceCli], {
        cwd: launcherCwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(
      new RegExp(
        escapeRegExp(
          `cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)} --port 65534`
        )
      )
    );

    expect(sendChatGptPromptMock).toHaveBeenCalledWith({
      port: 65534,
      prompt: "This is a one-time prodex smoke test. Reply exactly: PRODEX_PRO_SMOKE_OK",
      timeoutMs: 10,
      newChat: true,
      model: "Pro",
      onProgress: expect.any(Function)
    });
    await expect(readdir(path.join(launcherCwd, ".bridge"))).rejects.toThrow();

    const out: string[] = [];
    await runCli(["pro", "latest", "--cwd", cwd], {
      cwd: launcherCwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain(
      `- next_step: Run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)} --port 65534\`, log in, then retry.`
    );
  });

  it("throws cwd-aware smoke blocker guidance without --source-cli", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const launcherCwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-launcher-"));
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--cwd", cwd, "--port", "65534", "--timeout-ms", "10"], {
        cwd: launcherCwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(`cd ${shellQuote(cwd)} && prodex pro browser login --port 65534`);

    await expect(readdir(path.join(launcherCwd, ".bridge"))).rejects.toThrow();

    const out: string[] = [];
    await runCli(["pro", "latest", "--cwd", cwd], {
      cwd: launcherCwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    expect(out.join("\n")).toContain(
      `- next_step: Run \`cd ${shellQuote(cwd)} && prodex pro browser login --port 65534\`, log in, then retry.`
    );
  });

  it("upgrades stored cwd smoke retry commands when later inspected with --source-cli", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const launcherCwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-launcher-"));
    const sourceRoot = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-source-"));
    const sourceCli = path.join(sourceRoot, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "smoke", "--cwd", cwd, "--port", "65534", "--timeout-ms", "10"], {
        cwd: launcherCwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/blocked consult recorded/);

    const out: string[] = [];
    await runCli(["pro", "latest", "--cwd", cwd, "--source-cli", sourceCli], {
      cwd: launcherCwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain(
      `- next_step: Run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)} --port 65534\`, log in, then retry.`
    );
    expect(text).not.toContain("prodex pro browser login");
  });

  it("normalizes a stored port-only smoke login next_step when later checked with --source-cli", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const sourceRoot = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-source-"));
    const sourceCli = path.join(sourceRoot, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    // Store a blocked smoke task with --port but no --source-cli, so the stored next_step
    // carries the port flag inside the backticked `prodex pro browser login` command.
    await expect(
      runCli(["pro", "browser", "smoke", "--port", "65534", "--timeout-ms", "10"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow();

    // A later source-checkout aware check must re-render the stored next_step in node-source
    // form; a source checkout cannot run the bare prodex command.
    const out: string[] = [];
    await runCli(["pro", "browser", "check", "--port", "65534", "--timeout-ms", "10", "--source-cli", sourceCli], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const latestNextLine = out.find((line) => line.startsWith("latest_pro_next:"));
    expect(out.some((line) => line.startsWith("latest_pro: blocked"))).toBe(true);
    expect(latestNextLine).toBeDefined();
    expect(latestNextLine).toContain(
      `node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)} --port 65534`
    );
    expect(latestNextLine).not.toContain("prodex pro browser login");
  });

  // Until 2026-12-16 a send that named nothing, from a repo with nothing saved,
  // ran on whatever step the shared picker held and only warned about it
  // (model_selection_warning). The M3 browser sat on "6.2 Sol - Instant", so
  // such a consult was answered by Instant. It now selects Pro.
  it("selects Pro when a send names no model and nothing is saved", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValue({
      url: "https://chatgpt.com/c/x",
      title: "ChatGPT",
      answer: "answer",
      modelHints: [],
      warnings: []
    });
    const stderrLines: string[] = [];
    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: (line) => stderrLines.push(line)
    });
    expect(sendChatGptPromptMock).toHaveBeenLastCalledWith(expect.objectContaining({ model: "Pro" }));
    expect(stderrLines.join("\n")).not.toMatch(/model_selection_warning/);

    // An explicit effort still replaces it, as a saved Pro default would be.
    await runCli(["pro", "browser", "ask", "--effort", "높음", "Review this"], { cwd, stdout: () => {}, stderr: () => {} });
    const last = sendChatGptPromptMock.mock.lastCall?.[0] as { model?: string; effort?: string };
    expect(last.model).toBeUndefined();
    expect(last.effort).toBe("높음");
    sendChatGptPromptMock.mockReset();
  });

  it("defaults the send timeout to 15 minutes when the effective model is Pro", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValue({
      url: "https://chatgpt.com/c/x",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });
    // Pro reasoning routinely runs for many minutes; the old elevated default
    // was keyed to the removed --pro-mode, so --model Pro sends fell back to
    // 90s and chronically timed out (field failure).
    await runCli(["pro", "browser", "ask", "--model", "Pro", "p"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 1_200_000 }));

    // No model flag and no saved default: the send selects Pro, so it gets
    // Pro's budget too.
    await runCli(["pro", "browser", "ask", "p"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 1_200_000 }));

    // Any other selection gets 5 minutes rather than 90s. Field failure: the
    // 90s guess chronically hit "Timed out after 90000ms" on ordinary consults.
    await runCli(["pro", "browser", "ask", "--effort", "즉시", "p"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 300_000 }));

    await runCli(["pro", "browser", "ask", "--model", "Pro", "--timeout-ms", "1234", "p"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock).toHaveBeenLastCalledWith(expect.objectContaining({ timeoutMs: 1234 }));
    sendChatGptPromptMock.mockReset();
  });

  // Found 2026-11-09: `prodex ui` drew its bar against a fixed 20 minutes while
  // the send it started waited 5. The picker is now told the budget the send
  // settled on, the same one the browser wait is given.
  it("tells the caller the answer budget it settled on", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValue({ url: "https://chatgpt.com/c/x", title: "ChatGPT", answer: "ok", modelHints: [], warnings: [] });
    for (const args of [["--model", "Pro"], [], ["--effort", "즉시"], ["--model", "Pro", "--timeout-ms", "1234"]]) {
      const reported: number[] = [];
      await runCli(["pro", "browser", "ask", ...args, "p"], {
        cwd,
        stdout: () => {},
        stderr: () => {},
        onSendBudget: (budgetMs) => reported.push(budgetMs)
      });
      const sentWith = (sendChatGptPromptMock.mock.lastCall?.[0] as { timeoutMs?: number }).timeoutMs;
      expect(reported).toEqual([sentWith]);
    }
    expect(sendChatGptPromptMock.mock.calls.map((call) => (call[0] as { timeoutMs?: number }).timeoutMs)).toEqual([1_200_000, 1_200_000, 300_000, 1234]);
    sendChatGptPromptMock.mockReset();
  });

  it("serializes concurrent browser sends via the machine-global lock", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lockFile = path.join(cwd, "send.lock");
    const priorLock = process.env.PRODEX_SEND_LOCK_FILE;
    process.env.PRODEX_SEND_LOCK_FILE = lockFile;
    let signalFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      signalFirstStarted = resolve;
    });
    let releaseFirst!: () => void;
    const firstCanFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let first: Promise<number> | undefined;
    let queued: Promise<number> | undefined;
    try {
      const order: string[] = [];
      sendChatGptPromptMock.mockImplementation(async ({ prompt }: { prompt: string }) => {
        const which = prompt.includes("first") ? "first" : "second";
        order.push(`start:${which}`);
        if (which === "first") {
          signalFirstStarted();
          await firstCanFinish;
        }
        order.push(`end:${which}`);
        return { url: "https://chatgpt.com/c/x", title: "ChatGPT", answer: "ok", modelHints: [], warnings: [] };
      });
      const second: string[] = [];
      first = runCli(["pro", "browser", "ask", "--model", "Pro", "first prompt"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      });
      void first.catch(() => undefined);
      await untilStartedOrEnded(firstStarted, first, "The first send");

      queued = runCli(["pro", "browser", "ask", "--model", "Pro", "--busy-wait-ms", "30000", "second prompt"], {
        cwd,
        stdout: () => {},
        stderr: (line) => second.push(line)
      });
      void queued.catch(() => undefined);
      await untilQueuedBehindLock(second, queued);
      releaseFirst();
      await Promise.all([first, queued]);
      // The second send must not start until the first finished.
      expect(order).toEqual(["start:first", "end:first", "start:second", "end:second"]);
    } finally {
      releaseFirst();
      await Promise.allSettled([first, queued].filter((send): send is Promise<number> => send !== undefined));
      // Restore the per-worker isolated lock path (setup-registry-isolation),
      // never delete it - a bare delete leaks later tests onto the real
      // ~/.local/share/prodex machine lock.
      if (priorLock === undefined) delete process.env.PRODEX_SEND_LOCK_FILE;
      else process.env.PRODEX_SEND_LOCK_FILE = priorLock;
      sendChatGptPromptMock.mockReset();
    }
  });

  it("fails fast on a held send lock with --busy-wait-ms 0, and reaps a dead holder", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lockFile = path.join(cwd, "send.lock");
    const priorLock = process.env.PRODEX_SEND_LOCK_FILE;
    process.env.PRODEX_SEND_LOCK_FILE = lockFile;
    try {
      // Held by THIS live process -> fail fast only when the wait budget is
      // explicitly zero (the default queues behind the holder).
      await writeFile(lockFile, JSON.stringify({ pid: process.pid }), "utf8");
      await expect(
        runCli(["pro", "browser", "ask", "--model", "Pro", "--busy-wait-ms", "0", "prompt"], {
          cwd,
          stdout: () => {},
          stderr: () => {}
        })
      ).rejects.toThrow(/[Aa]nother prodex browser send is in progress/);

      // Held by a dead pid -> reaped, send proceeds.
      await writeFile(lockFile, JSON.stringify({ pid: 999999 }), "utf8");
      sendChatGptPromptMock.mockResolvedValueOnce({
        url: "https://chatgpt.com/c/x",
        title: "ChatGPT",
        answer: "ok",
        modelHints: [],
        warnings: []
      });
      const out: string[] = [];
      await runCli(["pro", "browser", "ask", "--model", "Pro", "prompt"], { cwd, stdout: (l) => out.push(l), stderr: () => {} });
      expect(out.join("\n")).toContain("ok");
    } finally {
      if (priorLock === undefined) delete process.env.PRODEX_SEND_LOCK_FILE;
      else process.env.PRODEX_SEND_LOCK_FILE = priorLock;
    }
  });

  it("records the thread URL on a timed-out consult so recover has a target", async () => {
    // recover exists for exactly this case, but a timed-out consult saved no
    // thread URL - so the user had to hunt the conversation down by hand
    // (observed live). The blocked record now carries it, and the next step
    // spells out the recover command.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const thread = "https://chatgpt.com/g/g-p-abc-demo/c/timed-out-thread";
    const requestId = "9cb9650622e74a62bd9074c42a311945";
    sendChatGptPromptMock.mockRejectedValueOnce(
      Object.assign(new Error("Timed out after 4 min (240000ms) waiting for ChatGPT to respond."), { thread, requestId })
    );

    await expect(
      runCli(["pro", "browser", "ask", "--model", "Pro", "prompt"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/Timed out/);

    const results = await readdir(path.join(cwd, ".bridge", "results"));
    const record = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", results[0]), "utf8")) as {
      blocker?: { thread?: string; next_step?: string };
    };
    expect(record.blocker?.thread).toBe(thread);
    expect(record.blocker?.next_step).toContain(`pro browser recover --target-url ${thread}`);
    expect(record.blocker?.next_step).toContain(`--request-id ${requestId}`);
    expect(record.blocker?.next_step).not.toContain("pro browser ask");
  });

  it("queues behind a live lock holder by default, with no --busy-wait-ms passed", async () => {
    // Field failure: MCP consults cannot pass --busy-wait-ms at all, so a
    // live holder made pro_consult fail instantly with advice the caller had
    // no way to follow (observed twice back-to-back in one session).
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lockFile = path.join(cwd, "send.lock");
    const priorLock = process.env.PRODEX_SEND_LOCK_FILE;
    process.env.PRODEX_SEND_LOCK_FILE = lockFile;
    try {
      await writeFile(lockFile, JSON.stringify({ pid: process.pid }), "utf8");
      sendChatGptPromptMock.mockResolvedValue({
        url: "https://chatgpt.com/c/x",
        title: "ChatGPT",
        answer: "queued ok",
        modelHints: [],
        warnings: []
      });
      const err: string[] = [];
      const send = runCli(["pro", "browser", "ask", "--model", "Pro", "--timeout-ms", "60000", "prompt"], {
        cwd,
        stdout: () => {},
        stderr: (line) => err.push(line)
      });
      await untilQueuedBehindLock(err, send);
      // Release the lock while the send is queued; it must then proceed.
      await rm(lockFile, { force: true });
      await expect(send).resolves.toBeDefined();
    } finally {
      if (priorLock === undefined) delete process.env.PRODEX_SEND_LOCK_FILE;
      else process.env.PRODEX_SEND_LOCK_FILE = priorLock;
      sendChatGptPromptMock.mockReset();
    }
  });

  it.each([
    { url: "https://chatgpt.com/c/root-thread", warns: true },
    { url: "https://chatgpt.com/g/g-p-abc123-sandbox-demo/c/in-project-thread", warns: false }
  ])("reports project landing warnings=$warns for $url", async ({ url, warns }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url,
      title: "ChatGPT",
      answer: "answer",
      modelHints: [],
      warnings: []
    });
    const errors: string[] = [];
    await runCli(["pro", "browser", "ask", "--model", "Pro", "--project", "sandbox-demo", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: (line) => errors.push(line)
    });
    expect(/project_landing_warning/.test(errors.join("\n"))).toBe(warns);
  });

  it("redacts the project name in the persisted blocked consult but keeps it in the local error", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const projectName = "S2-SECRET-PROJECT";
    sendChatGptPromptMock.mockRejectedValueOnce(
      new Error(`ChatGPT project not found in sidebar: ${projectName} (2 projects visible)`)
    );

    let thrown: Error | undefined;
    try {
      await runCli(["pro", "browser", "ask", "--model", "Pro", "--project", projectName, "hi"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      });
    } catch (error) {
      thrown = error as Error;
    }
    // Local error keeps the name (useful to the operator running the CLI).
    expect(thrown?.message).toContain(projectName);

    // Persisted task/result/session cross the MCP boundary -> project redacted.
    const tasksDir = path.join(cwd, ".bridge", "tasks");
    const taskFiles = (await readdir(tasksDir)).filter((f) => f.endsWith(".json"));
    expect(taskFiles).toHaveLength(1);
    const taskId = taskFiles[0].replace(/\.json$/, "");
    const task = JSON.parse(await readFile(path.join(tasksDir, taskFiles[0]), "utf8")) as {
      blocker?: { message?: string };
      provenance: { session_id: string };
    };
    // The blocker on the task crosses MCP via bridge_get_task.
    expect(task.blocker?.message ?? "").not.toContain(projectName);
    expect(task.blocker?.message ?? "").toContain("<project>");
    // The summary lives in the result record, read over MCP via bridge_fetch_result.
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      summary?: string;
      blocker?: { message?: string };
    };
    expect(result.summary ?? "").not.toContain(projectName);
    expect(result.summary ?? "").toContain("<project>");
    const session = JSON.parse(
      await readFile(path.join(cwd, ".bridge", "sessions", `${task.provenance.session_id}.json`), "utf8")
    ) as { blocker?: { message?: string } };
    expect(session.blocker?.message ?? "").not.toContain(projectName);
  });

  it("does not reap a live send holder based on age", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lockFile = path.join(cwd, "send.lock");
    const priorLock = process.env.PRODEX_SEND_LOCK_FILE;
    const priorStale = process.env.PRODEX_SEND_LOCK_STALE_MS;
    process.env.PRODEX_SEND_LOCK_FILE = lockFile;
    process.env.PRODEX_SEND_LOCK_STALE_MS = "1";
    try {
      // Age does not prove the owner stopped using the browser. A bounded
      // queue budget must fail without allowing a second sender to enter.
      await writeFile(
        lockFile,
        // Old, yet after this process started, as a real holder's must be: a
        // lock older than its own pid's process is reaped as pid reuse.
        JSON.stringify({ pid: process.pid, started_at: new Date(Date.now() - process.uptime() * 1000 + 1_000).toISOString() }),
        "utf8"
      );
      sendChatGptPromptMock.mockResolvedValueOnce({
        url: "https://chatgpt.com/c/x",
        title: "ChatGPT",
        answer: "ok",
        modelHints: [],
        warnings: []
      });
      await expect(runCli(["pro", "browser", "ask", "--model", "Pro", "--busy-wait-ms", "0", "hi"], {
        cwd, stdout: () => {}, stderr: () => {}
      })).rejects.toThrow(/send.*in progress|wait budget/i);
      expect(sendChatGptPromptMock).not.toHaveBeenCalled();
      expect(JSON.parse(await readFile(lockFile, "utf8")).pid).toBe(process.pid);
    } finally {
      if (priorLock === undefined) delete process.env.PRODEX_SEND_LOCK_FILE;
      else process.env.PRODEX_SEND_LOCK_FILE = priorLock;
      if (priorStale === undefined) delete process.env.PRODEX_SEND_LOCK_STALE_MS;
      else process.env.PRODEX_SEND_LOCK_STALE_MS = priorStale;
    }
  });

  it("pro browser recover requires --target-url and records the recovered answer", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-recover-"));

    // Missing --target-url -> clear guidance, no browser touched.
    await expect(
      runCli(["pro", "browser", "recover"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/requires --target-url/);
    expect(recoverChatGptAnswerFromThreadMock).not.toHaveBeenCalled();

    // With --target-url -> reads the finished answer from the thread and records
    // a done consult (recovers a send that timed out but whose answer finished).
    recoverChatGptAnswerFromThreadMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/recovered-thread",
      title: "ChatGPT",
      answer: "the recovered verdict",
      modelHints: [],
      requestVerified: false,
      warnings: [
        "request_unverified: recovered the latest answer in the named conversation without a request ID. Verify the preceding question before using this as a review."
      ]
    });
    const out: string[] = [];
    const err: string[] = [];
    await runCli(
      ["pro", "browser", "recover", "--target-url", "https://chatgpt.com/c/recovered-thread", "--cwd", cwd],
      { cwd, stdout: (line) => out.push(line), stderr: (line) => err.push(line) }
    );
    const text = out.join("\n");
    expect(text).toContain("\tdone\t");
    expect(text).toContain("the recovered verdict");
    expect(err).toContainEqual(expect.stringContaining("request_unverified"));

    // Recorded durably: `pro latest` re-prints it.
    const latest: string[] = [];
    await runCli(["pro", "latest", "--cwd", cwd], { cwd, stdout: (line) => latest.push(line), stderr: () => {} });
    expect(latest.join("\n")).toContain("the recovered verdict");
  });

  it("correlates recovery to a validated browser request id", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-recover-"));
    const requestId = "9cb9650622e74a62bd9074c42a311945";
    recoverChatGptAnswerFromThreadMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/recovered-correlated",
      title: "ChatGPT",
      answer: "the correlated verdict",
      modelHints: [],
      warnings: [],
      requestId,
      requestVerified: true
    });
    const err: string[] = [];

    await runCli(
      [
        "pro",
        "browser",
        "recover",
        "--target-url",
        "https://chatgpt.com/c/recovered-correlated",
        "--request-id",
        requestId
      ],
      { cwd, stdout: () => {}, stderr: (line) => err.push(line) }
    );

    expect(recoverChatGptAnswerFromThreadMock).toHaveBeenCalledWith(expect.objectContaining({ requestId }));
    expect(err).toContain(`request_id: ${requestId}`);
    expect(err).toContain("request_verified: yes");
  });

  it("rejects a malformed recovery request id before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-recover-"));

    await expect(
      runCli(
        ["pro", "browser", "recover", "--target-url", "https://chatgpt.com/c/recovered", "--request-id", "not-a-request"],
        { cwd, stdout: () => {}, stderr: () => {} }
      )
    ).rejects.toThrow(/request-id.*32.*hex/i);
    expect(recoverChatGptAnswerFromThreadMock).not.toHaveBeenCalled();
  });

  it("rejects a recovery target that is not a conversation before touching the browser", async () => {
    // Measured 2026-10-26: `recover --target-url "https://chatgpt.com/c/abc def"`
    // passed the URL check, took the send lock and moved the shared tab to
    // /c/abc%20def; a bad host failed with "Resolve the visible browser issue
    // manually", which is not what was wrong.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-recover-"));
    for (const targetUrl of ["https://chatgpt.com/c/abc def", "https://chatgpt.com/", "https://chatgpt.com/g/g-p-abc-project/project", "https://example.com/c/abc"]) {
      let message = "";
      try {
        await runCli(["pro", "browser", "recover", "--target-url", targetUrl], { cwd, stdout: () => {}, stderr: () => {} });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toMatch(/conversation URL.*chatgpt\.com\/c\//);
      expect(message).not.toMatch(/visible browser issue/);
    }
    expect(recoverChatGptAnswerFromThreadMock).not.toHaveBeenCalled();
  });

  it("accepts conversation URLs, inside a project too", () => {
    expect(normalizeChatGptThreadUrl("https://chatgpt.com/c/6ad9be5b-f0ec-83ee-a8ea-dcb1dfd30c8b/")).toBe(
      "https://chatgpt.com/c/6ad9be5b-f0ec-83ee-a8ea-dcb1dfd30c8b"
    );
    expect(normalizeChatGptThreadUrl("https://chatgpt.com/g/g-p-6a3b2405-codex/c/recovered-thread?model=x")).toBe(
      "https://chatgpt.com/g/g-p-6a3b2405-codex/c/recovered-thread"
    );
  });

  it("records a blocked consult when the visible browser send fails", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockRejectedValueOnce(new Error("ChatGPT is asking you to log in."));

    let thrown: Error | undefined;
    try {
      await runCli(["pro", "browser", "ask", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      });
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown?.message).toMatch(/log in/i);
    expect(thrown?.message).toMatch(/blocked consult recorded: task_/);
    expect(thrown?.message).toContain("prodex pro show");
    expect(thrown?.message).toContain("prodex pro latest");

    const out: string[] = [];
    await runCli(["pro", "latest"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain("blocker:");
    expect(text).toContain("- code: browser_send_failed");
    expect(text).toContain("- retryable: true");
    expect(text).toContain("- next_step: Resolve the visible browser issue manually, then rerun the consult if needed.");
    expect(text).toContain("ChatGPT is asking you to log in.");
    const taskId = text.match(/task_id: (task_[^\n]+)/)?.[1];
    expect(taskId).toBeDefined();

    const checkOut: string[] = [];
    await runCli(["pro", "browser", "check", "--port", "65534", "--timeout-ms", "10"], {
      cwd,
      stdout: (line) => checkOut.push(line),
      stderr: () => {}
    });
    const checkText = checkOut.join("\n");
    expect(checkText).toContain(`latest_pro: blocked ${taskId}`);
    expect(checkText).toContain("latest_pro_next: Resolve the visible browser issue manually, then rerun the consult if needed.");

    const task = JSON.parse(await readFile(path.join(cwd, ".bridge", "tasks", `${taskId}.json`), "utf8")) as {
      status: string;
      provenance: { session_id: string };
    };
    expect(task.status).toBe("blocked");
    const session = JSON.parse(await readFile(path.join(cwd, ".bridge", "sessions", `${task.provenance.session_id}.json`), "utf8")) as {
      status: string;
      task_id?: string;
      blocker?: { code: string };
    };
    expect(session).toEqual(
      expect.objectContaining({
        status: "blocked",
        task_id: taskId,
        blocker: expect.objectContaining({ code: "browser_send_failed" })
      })
    );
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      blocker?: { code: string; retryable: boolean; next_step?: string };
    };
    expect(result.blocker).toEqual(
      expect.objectContaining({
        code: "browser_send_failed",
        retryable: true
      })
    );
  });

  it("preserves visible-browser blocker details when the adapter provides them", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(
      Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker })
    );

    await expect(
      runCli(["pro", "browser", "ask", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/captcha/i);

    const out: string[] = [];
    await runCli(["pro", "latest"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain("- code: captcha_required");
    expect(text).toContain("- retryable: true");
    expect(text).toContain("- next_step: Solve it manually in the visible browser, then retry.");
    expect(text).not.toContain("browser_send_failed");
    const taskId = text.match(/task_id: (task_[^\n]+)/)?.[1];
    expect(taskId).toBeDefined();
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      blocker?: { code: string; message: string; retryable: boolean; next_step?: string };
    };
    expect(result.blocker).toEqual(blocker);
  });

  it("records source-checkout next steps for blocked pro browser ask", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const sourceCli = path.join(cwd, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    let thrown: Error | undefined;
    try {
      await runCli(["pro", "browser", "ask", "--source-cli", sourceCli, "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      });
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown?.message).toContain(
      `cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)}`
    );
    expect(thrown?.message).toContain(`blocked consult recorded:`);
    expect(thrown?.message).toContain(`node ${shellQuote(sourceCli)} pro show`);
    expect(thrown?.message).toContain(`--source-cli ${shellQuote(sourceCli)} --cwd ${shellQuote(cwd)}`);
    expect(thrown?.message).toContain(
      `node ${shellQuote(sourceCli)} pro latest --source-cli ${shellQuote(sourceCli)} --cwd ${shellQuote(cwd)}`
    );

    const out: string[] = [];
    await runCli(["pro", "latest"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain(
      `- next_step: Run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)}\`, log in, then retry.`
    );
    expect(text).not.toContain("prodex pro browser login");
  });

  it("records pro browser ask blockers in explicit --cwd when launched from elsewhere", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const launcherCwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-launcher-"));
    const sourceRoot = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-source-"));
    const sourceCli = path.join(sourceRoot, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    await writeFile(path.join(cwd, "notes.md"), "target browser ask notes\n", "utf8");
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:65534.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    let thrown: Error | undefined;
    try {
      await runCli(["pro", "browser", "ask", "--cwd", cwd, "--port", "65534", "--timeout-ms", "10", "--source-cli", sourceCli, "--file", "notes.md", "Review this"], {
        cwd: launcherCwd,
        stdout: () => {},
        stderr: () => {}
      });
    } catch (error) {
      thrown = error as Error;
    }

    expect(thrown?.message).toContain(
      `cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)} --port 65534`
    );
    expect(thrown?.message).toContain(`node ${shellQuote(sourceCli)} pro show`);
    expect(thrown?.message).toContain(`--source-cli ${shellQuote(sourceCli)} --cwd ${shellQuote(cwd)}`);
    await expect(readdir(path.join(launcherCwd, ".bridge"))).rejects.toThrow();

    const out: string[] = [];
    await runCli(["pro", "latest", "--cwd", cwd], {
      cwd: launcherCwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain(
      `- next_step: Run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser login --source-cli ${shellQuote(sourceCli)} --port 65534\`, log in, then retry.`
    );
    const taskId = text.match(/task_id: (task_[^\n]+)/)?.[1];
    expect(taskId).toBeDefined();
    const task = JSON.parse(await readFile(path.join(cwd, ".bridge", "tasks", `${taskId}.json`), "utf8")) as { prompt: string };
    expect(task.prompt).toContain("target browser ask notes");
  });

  it("prints source-checkout target-url commands when inspecting blocked pro browser asks", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const sourceCli = path.join(cwd, "dist", "cli.js");
    await mkdir(path.dirname(sourceCli), { recursive: true });
    await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
    const blocker = {
      code: "ambiguous_chatgpt_tabs",
      message: "Multiple visible or unverified ChatGPT tabs or windows are available.",
      retryable: true,
      next_step: "Close extra ChatGPT windows, leave only the intended tab visible, or pass --target-url with --confirm-target."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

    await expect(
      runCli(["pro", "browser", "ask", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/Multiple visible/i);

    const out: string[] = [];
    await runCli(["pro", "latest", "--source-cli", sourceCli], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const text = out.join("\n");
    expect(text).toContain(
      `- next_step: Close extra ChatGPT windows, leave only the intended tab visible, or run \`cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser ask --source-cli ${shellQuote(sourceCli)} --target-url <chatgpt-url> --confirm-target "prompt"\`.`
    );
    expect(text).not.toContain("pass --target-url with --confirm-target");
    expect(text).not.toContain("prodex pro browser ask");
  });

  it("prints actual target-url retry commands for targeted browser ask blockers", async () => {
    const scenarios = [
      {
        code: "target_url_mismatch",
        message: "ChatGPT tab is not at the confirmed target URL.",
        targetUrl: "https://chatgpt.com/c/target",
        next_step: "Open https://chatgpt.com/c/target in the visible browser and retry. Current: https://chatgpt.com/c/current",
        expected:
          "Open https://chatgpt.com/c/target in the visible browser and run `SOURCE_COMMAND`. Current: https://chatgpt.com/c/current"
      },
      {
        code: "target_tab_missing",
        message: "No open ChatGPT tab matches the confirmed target URL.",
        targetUrl: "https://chatgpt.com/c/missing",
        next_step: "Open https://chatgpt.com/c/missing in the dedicated browser and retry.",
        expected: "Open https://chatgpt.com/c/missing in the dedicated browser and run `SOURCE_COMMAND`."
      }
    ];

    for (const scenario of scenarios) {
      const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
      const sourceCli = path.join(cwd, "dist", "cli.js");
      await mkdir(path.dirname(sourceCli), { recursive: true });
      await writeFile(sourceCli, "#!/usr/bin/env node\n", "utf8");
      const blocker = {
        code: scenario.code,
        message: scenario.message,
        retryable: true,
        next_step: scenario.next_step
      };
      sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));

      let thrown: Error | undefined;
      try {
        await runCli(["pro", "browser", "ask", "--source-cli", sourceCli, "--target-url", scenario.targetUrl, "--confirm-target", "Review this"], {
          cwd,
          stdout: () => {},
          stderr: () => {}
        });
      } catch (error) {
        thrown = error as Error;
      }
      const command = `cd ${shellQuote(cwd)} && node ${shellQuote(sourceCli)} pro browser ask --source-cli ${shellQuote(sourceCli)} --target-url ${shellQuote(scenario.targetUrl)} --confirm-target "prompt"`;
      const expected = scenario.expected.replace("SOURCE_COMMAND", command);
      expect(thrown?.message).toContain(expected);

      const out: string[] = [];
      await runCli(["pro", "latest", "--source-cli", sourceCli], {
        cwd,
        stdout: (line) => out.push(line),
        stderr: () => {}
      });

      expect(out.join("\n")).toContain(`- next_step: ${expected}`);
    }
  });

  it("stores successful browser answers as a receipt-backed artifact before result finalization", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "Use the receipt-gated write flow next.",
      modelHints: ["GPT-5 Pro"],
      warnings: ["model hint observed"]
    });
    const out: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const taskId = out[0].split("\t")[0];
    const task = JSON.parse(await readFile(path.join(cwd, ".bridge", "tasks", `${taskId}.json`), "utf8")) as {
      provenance: { session_id: string; thread?: string };
    };
    expect(task.provenance.thread).toBe("https://chatgpt.com/c/abc");
    const session = JSON.parse(await readFile(path.join(cwd, ".bridge", "sessions", `${task.provenance.session_id}.json`), "utf8")) as {
      status: string;
      task_id?: string;
      thread?: string;
      warnings: string[];
    };
    expect(session).toEqual(
      expect.objectContaining({
        status: "done",
        task_id: taskId,
        thread: "https://chatgpt.com/c/abc",
        // The send passed no model flag and this repo has no saved default, so
        // the model-selection nudge is recorded alongside the send warning. An
        // answer that names no model is the normal case and is not a warning.
        warnings: ["model hint observed"]
      })
    );
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      artifacts: Array<{ path: string; role: string }>;
    };
    const resultArtifact = result.artifacts.find((artifact) => artifact.role === "result");
    expect(resultArtifact?.path).toBe(`.bridge/artifacts/pro-consults/${taskId}.md`);
    await expect(readFile(path.join(cwd, resultArtifact!.path), "utf8")).resolves.toContain("Use the receipt-gated write flow next.");

    const receiptFiles = await readdir(path.join(cwd, ".bridge", "receipts"));
    const receipts = await Promise.all(
      receiptFiles.map(async (file) => JSON.parse(await readFile(path.join(cwd, ".bridge", "receipts", file), "utf8")) as { kind: string; task_id?: string })
    );
    expect(receipts).toContainEqual(expect.objectContaining({ kind: "consult_answer_saved", task_id: taskId }));
  });

  it("keeps oversized browser answers without listing an unfetchable artifact", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const largeAnswer = "x".repeat(120_000);
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/large",
      title: "ChatGPT",
      answer: largeAnswer,
      modelHints: ["GPT-5 Pro"],
      warnings: []
    });
    const out: string[] = [];
    const err: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    const taskId = out[0].split("\t")[0];
    expect(out[0]).toContain("\tdone\t");
    expect(out.join("\n")).toContain(largeAnswer.slice(0, 200));
    expect(err.join("\n")).toContain("answer_artifact_warning");
    expect(err.join("\n")).toContain("too large");
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      summary: string;
      artifacts: Array<{ path: string; role: string }>;
      warnings: string[];
    };
    expect(result.summary).toBe(largeAnswer);
    expect(result.artifacts).toEqual([]);
    expect(result.warnings.join("\n")).toContain("too large");
    await expect(readdir(path.join(cwd, ".bridge", "artifacts", "pro-consults"))).rejects.toThrow();
  });

  it("does not overwrite a saved answer as a browser failure when result finalization fails", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "The answer was already received.",
      modelHints: [],
      warnings: []
    });
    let answerArtifactSeen = false;
    let threwFinalTaskUpdate = false;
    setSafeFileTestHooks({
      beforeOpen: (filePath, operation) => {
        if (operation !== "write") return;
        if (filePath.includes(`${path.sep}artifacts${path.sep}pro-consults${path.sep}`)) {
          answerArtifactSeen = true;
        }
      }
    });
    setBridgeStoreTestHooks({
      beforeRecordRename: (kind) => {
        if (!answerArtifactSeen || kind !== "tasks") return;
        if (!threwFinalTaskUpdate) {
          threwFinalTaskUpdate = true;
          throw new Error("forced final result write failure");
        }
      }
    });

    const out: string[] = [];
    await expect(
      runCli(["pro", "browser", "ask", "Review this"], {
        cwd,
        stdout: (line) => out.push(line),
        stderr: () => {}
      })
    ).rejects.toThrow(/forced final result write failure/);
    expect(out.join("\n")).toContain("consult_answer_received_but_not_saved:");
    expect(out.join("\n")).toContain("The answer was already received.");

    const artifactFiles = await readdir(path.join(cwd, ".bridge", "artifacts", "pro-consults"));
    expect(artifactFiles).toHaveLength(1);
    await expect(readFile(path.join(cwd, ".bridge", "artifacts", "pro-consults", artifactFiles[0]), "utf8")).resolves.toContain(
      "The answer was already received."
    );

    const receiptFiles = await readdir(path.join(cwd, ".bridge", "receipts"));
    const receipts = await Promise.all(
      receiptFiles.map(async (file) => JSON.parse(await readFile(path.join(cwd, ".bridge", "receipts", file), "utf8")) as { kind: string })
    );
    expect(receipts).toContainEqual(expect.objectContaining({ kind: "consult_answer_saved" }));

    const resultFiles = await readdir(path.join(cwd, ".bridge", "results"));
    expect(resultFiles).toHaveLength(1);
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", resultFiles[0]), "utf8")) as {
      status: string;
      summary: string;
      artifacts: Array<{ path: string; role: string }>;
    };
    expect(result.status).toBe("done");
    expect(result.summary).toContain("The answer was already received.");
    expect(result.artifacts).toContainEqual(expect.objectContaining({ role: "result" }));
  });

  it("keeps the received answer when answer artifact storage fails", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "Artifact storage failed after this answer arrived.",
      modelHints: [],
      warnings: []
    });
    setSafeFileTestHooks({
      beforeOpen: (filePath, operation) => {
        if (operation === "write" && filePath.includes(`${path.sep}artifacts${path.sep}pro-consults${path.sep}`)) {
          throw new Error("forced artifact write failure");
        }
      }
    });
    const out: string[] = [];
    const err: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    const taskId = out[0].split("\t")[0];
    expect(out[0]).toContain("\tdone\t");
    expect(out.join("\n")).toContain("Artifact storage failed after this answer arrived.");
    expect(err.join("\n")).toContain("answer_artifact_warning");
    expect(err.join("\n")).toContain("forced artifact write failure");
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      summary: string;
      artifacts: Array<{ path: string; role: string }>;
      warnings: string[];
    };
    expect(result.summary).toContain("Artifact storage failed after this answer arrived.");
    expect(result.artifacts).toEqual([]);
    expect(result.warnings.join("\n")).toContain("forced artifact write failure");
    const receiptFiles = await readdir(path.join(cwd, ".bridge", "receipts"));
    const receipts = await Promise.all(
      receiptFiles.map(async (file) => JSON.parse(await readFile(path.join(cwd, ".bridge", "receipts", file), "utf8")) as { kind: string; task_id?: string })
    );
    expect(receipts).toContainEqual(expect.objectContaining({ kind: "consult_answer_saved", task_id: taskId }));
  });

  it("keeps the received answer when answer receipt storage fails", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "Receipt storage failed after this answer arrived.",
      modelHints: [],
      warnings: []
    });
    let artifactSeen = false;
    let receiptFailureThrown = false;
    setSafeFileTestHooks({
      beforeOpen: (filePath, operation) => {
        if (operation !== "write") return;
        if (filePath.includes(`${path.sep}artifacts${path.sep}pro-consults${path.sep}`)) {
          artifactSeen = true;
        }
      }
    });
    setBridgeStoreTestHooks({
      beforeRecordRename: (kind) => {
        if (
          artifactSeen &&
          !receiptFailureThrown &&
          kind === "receipts"
        ) {
          receiptFailureThrown = true;
          throw new Error("forced receipt write failure");
        }
      }
    });
    const out: string[] = [];
    const err: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    const taskId = out[0].split("\t")[0];
    expect(out[0]).toContain("\tdone\t");
    expect(out.join("\n")).toContain("Receipt storage failed after this answer arrived.");
    expect(err.join("\n")).toContain("receipt_record_warning");
    expect(err.join("\n")).toContain("forced receipt write failure");
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      summary: string;
      artifacts: Array<{ path: string; role: string }>;
      warnings: string[];
    };
    expect(result.summary).toContain("Receipt storage failed after this answer arrived.");
    expect(result.artifacts).toContainEqual(expect.objectContaining({ role: "result" }));
    expect(result.warnings.join("\n")).toContain("forced receipt write failure");
  });

  it("rejects the browser consult before send when the running session record cannot be written", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    setBridgeStoreTestHooks({
      beforeRecordRename: (kind) => {
        if (kind === "sessions") {
          throw new Error("forced running session write failure");
        }
      }
    });

    await expect(
      runCli(["pro", "browser", "ask", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/blocked consult recorded: task_.*record.*session.*before.*send|forced running session write failure/i);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    const taskFiles = await readdir(path.join(cwd, ".bridge", "tasks"));
    expect(taskFiles).toHaveLength(1);
    const taskId = taskFiles[0].replace(/\.json$/, "");
    const task = JSON.parse(await readFile(path.join(cwd, ".bridge", "tasks", taskFiles[0]), "utf8")) as { status: string };
    expect(task.status).toBe("blocked");
    const result = JSON.parse(await readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")) as {
      blocker?: { code: string; retryable: boolean };
    };
    expect(result.blocker).toEqual(
      expect.objectContaining({
        code: "session_record_failed",
        retryable: true
      })
    );
    await expect(readdir(path.join(cwd, ".bridge", "sessions"))).resolves.toEqual([]);
  });

  it("completes the browser consult when optional final session writes fail", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "Session recording can fail without losing the answer.",
      modelHints: [],
      warnings: []
    });
    let sessionWriteCount = 0;
    setBridgeStoreTestHooks({
      beforeRecordRename: (kind) => {
        if (kind === "sessions") {
          sessionWriteCount += 1;
          if (sessionWriteCount > 1) {
            throw new Error("forced final session write failure");
          }
        }
      }
    });
    const out: string[] = [];
    const err: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line)
    });

    const taskId = out[0].split("\t")[0];
    expect(out[0]).toContain("\tdone\t");
    await expect(readFile(path.join(cwd, ".bridge", "results", `${taskId}.json`), "utf8")).resolves.toContain(
      "Session recording can fail without losing the answer."
    );
    expect(err.join("\n")).toContain("session_record_warning");
    expect(err.join("\n")).toContain("forced final session write failure");
  });
});

describe("pro browser ask model/project selection", () => {
  beforeEach(() => {
    sendChatGptPromptMock.mockReset();
    openChatGptBrowserMock.mockReset();
    getChatGptBrowserStatusMock.mockReset();
    getChatGptBrowserStatusMock.mockResolvedValue({
      reachable: false,
      loggedInLikely: false,
      hasComposer: false,
      modelHints: [],
      blocker: {
        code: "browser_unreachable",
        message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
        retryable: true,
        next_step: "Run `prodex pro browser login`, log in, then retry."
      }
    });
    setSafeFileTestHooks({});
  });

  afterEach(() => {
    setSafeFileTestHooks({});
  });

  it("forwards model, Pro sub-mode, and project selection to the visible-browser send", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(
      ["pro", "browser", "ask", "--model", "Pro", "--pro-mode", "확장", "--project", "sandbox-demo", "Review this"],
      { cwd, stdout: () => {}, stderr: () => {} }
    );

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Review this"),
        model: "Pro",
        proMode: "확장",
        project: "sandbox-demo"
      })
    );
  });

  it("normalizes --effort onto the exact menu label before sending", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "--effort", "매우높음", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(expect.objectContaining({ effort: "매우 높음" }));
  });

  it("records the selection in the consult receipt metadata", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "--model", "Pro", "--pro-mode", "기본", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    const receiptsDir = path.join(cwd, ".bridge", "receipts");
    const files = await readdir(receiptsDir);
    const receipts = await Promise.all(
      files
        .filter((name) => name.endsWith(".json"))
        .map(async (name) =>
          JSON.parse(await readFile(path.join(receiptsDir, name), "utf8")) as {
            kind?: string;
            metadata?: { selection?: Record<string, string> };
          }
        )
    );
    const consult = receipts.find((entry) => entry.kind === "consult_answer_saved");
    expect(consult?.metadata?.selection).toEqual({ model: "Pro", pro_mode: "기본" });
  });

  it("rejects an unknown --effort before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(["pro", "browser", "ask", "--effort", "turbo", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/--effort must be one of/);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("rejects combining --project and --project-new before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(["pro", "browser", "ask", "--project", "sandbox-a", "--project-new", "sandbox-b", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/--project.*--project-new|--project-new/);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("forwards --project-new to the visible-browser send and suppresses the default project", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { project: "sandbox-default" } });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "--project-new", "sandbox-new", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectNew: "sandbox-new", project: undefined })
    );
  });

  it("rejects combining --target-url with --project-new before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(
        [
          "pro",
          "browser",
          "ask",
          "--target-url",
          "https://chatgpt.com/c/abc",
          "--confirm-target",
          "--project-new",
          "sandbox-new",
          "Review this"
        ],
        { cwd, stdout: () => {}, stderr: () => {} }
      )
    ).rejects.toThrow(/--target-url.*--project/);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("rejects combining --pro-mode and --effort before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(["pro", "browser", "ask", "--pro-mode", "확장", "--effort", "높음", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/--pro-mode.*--effort|--effort.*--pro-mode/);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("persists browser defaults from the setup command", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await runCli(["setup", "--token", "test-token", "--model", "Pro", "--pro-mode", "확장", "--project", "sandbox-demo"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    const config = await loadLocalConfig(cwd);
    expect(config.browser_defaults).toEqual({ model: "Pro", pro_mode: "확장", project: "sandbox-demo" });
  });

  it("applies persisted browser defaults when no per-ask flag is given", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { model: "Pro", proMode: "기본", project: "sandbox-demo" } });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "Review this"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: "Pro", proMode: "기본", project: "sandbox-demo" })
    );
  });

  it("rejects combining --target-url with --project before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(
        [
          "pro",
          "browser",
          "ask",
          "--target-url",
          "https://chatgpt.com/c/abc",
          "--confirm-target",
          "--project",
          "sandbox-demo",
          "Review this"
        ],
        { cwd, stdout: () => {}, stderr: () => {} }
      )
    ).rejects.toThrow(/--target-url.*--project|--project.*--target-url/);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    await expect(readdir(path.join(cwd, ".bridge"))).rejects.toThrow();
  });

  it("suppresses the default project when --target-url pins the destination", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { project: "sandbox-demo" } });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(
      ["pro", "browser", "ask", "--target-url", "https://chatgpt.com/c/abc", "--confirm-target", "Review this"],
      { cwd, stdout: () => {}, stderr: () => {} }
    );

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetUrl: "https://chatgpt.com/c/abc", project: undefined })
    );
  });

  it("raises the default timeout for Pro extended sends", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "--pro-mode", "확장", "Review this"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(expect.objectContaining({ proMode: "확장", timeoutMs: 1_200_000 }));
  });

  it("keeps an explicit --timeout-ms even for Pro extended sends", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "--pro-mode", "확장", "--timeout-ms", "120000", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 120000 }));
  });

  it("clears individual browser defaults via setup --clear-* flags", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await writeLocalConfig(cwd, {
      token: "test-token",
      browserDefaults: { model: "Pro", proMode: "확장", project: "sandbox-demo" }
    });

    await runCli(["setup", "--token", "test-token", "--clear-pro-mode", "--clear-project"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    const config = await loadLocalConfig(cwd);
    expect(config.browser_defaults).toEqual({ model: "Pro" });
  });

  it("rejects combining a set flag with its clear flag in setup", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(["setup", "--token", "test-token", "--model", "Pro", "--clear-model"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      })
    ).rejects.toThrow(/--model.*--clear-model|--clear-model.*--model/);
  });

  it("shows browser defaults in status output", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { model: "Pro", effort: "높음" } });
    const out: string[] = [];

    await runCli(["status"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });

    const parsed = JSON.parse(out.join("\n")) as { browser_defaults?: Record<string, string> | null };
    expect(parsed.browser_defaults).toEqual({ model: "Pro", effort: "높음" });
  });

  it("redacts the project name from receipt display output", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });
    await runCli(["pro", "browser", "ask", "--model", "Pro", "--project", "sandbox-demo", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    const listOut: string[] = [];
    await runCli(["receipts", "list"], { cwd, stdout: (line) => listOut.push(line), stderr: () => {} });
    const consultReceiptId = listOut
      .join("\n")
      .split("\n")
      .find((line) => line.includes("consult_answer_saved"))
      ?.split("\t")[0];
    expect(consultReceiptId).toBeDefined();

    const out: string[] = [];
    await runCli(["receipts", "show", consultReceiptId as string], { cwd, stdout: (line) => out.push(line), stderr: () => {} });
    const text = out.join("\n");
    expect(text).not.toContain("sandbox-demo");
    expect(text).toContain("project_redacted");
    expect(text).toContain("Pro");
  });

  it("collects browser defaults through the interactive setup wizard", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    const answers = ["1", "2", "sandbox-demo"]; // model=Pro, sub-mode=확장, project name
    const asked: string[] = [];

    await runCli(["setup", "--token", "test-token", "--interactive"], {
      cwd,
      stdout: () => {},
      stderr: () => {},
      promptUser: async (question: string) => {
        asked.push(question);
        return answers.shift() ?? "";
      }
    });

    const config = await loadLocalConfig(cwd);
    expect(config.browser_defaults).toEqual({ model: "Pro", pro_mode: "확장", project: "sandbox-demo" });
    expect(asked.length).toBe(3);
  });

  it("asks for effort instead of sub-mode when the wizard model is not Pro", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    const answers = ["", "4", ""]; // skip model, effort=매우 높음, skip project

    await runCli(["setup", "--token", "test-token", "--interactive"], {
      cwd,
      stdout: () => {},
      stderr: () => {},
      promptUser: async () => answers.shift() ?? ""
    });

    const config = await loadLocalConfig(cwd);
    expect(config.browser_defaults).toEqual({ effort: "매우 높음" });
  });

  it("re-asks on invalid wizard input before giving up", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    const answers = ["9", "1", "1", ""]; // invalid model choice, then Pro, sub-mode 기본, skip project

    await runCli(["setup", "--token", "test-token", "--interactive"], {
      cwd,
      stdout: () => {},
      stderr: () => {},
      promptUser: async () => answers.shift() ?? ""
    });

    const config = await loadLocalConfig(cwd);
    expect(config.browser_defaults).toEqual({ model: "Pro", pro_mode: "기본" });
  });

  it("rejects --interactive combined with selection flags", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));

    await expect(
      runCli(["setup", "--token", "test-token", "--interactive", "--model", "Pro"], {
        cwd,
        stdout: () => {},
        stderr: () => {},
        promptUser: async () => ""
      })
    ).rejects.toThrow(/--interactive/);
  });

  it("saves a partial answer with an answer_incomplete warning instead of discarding it", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "Partial reasoning that got cut off",
      modelHints: [],
      warnings: [
        "answer_incomplete: ChatGPT was still generating after 90000ms, so the answer below may be truncated. Raise --timeout-ms and retry for the full response."
      ]
    });
    const out: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });

    expect(out[0]).toContain("\tdone\t");
    const receiptsDir = path.join(cwd, ".bridge", "receipts");
    const receipts = await Promise.all(
      (await readdir(receiptsDir))
        .filter((name) => name.endsWith(".json"))
        .map(async (name) => JSON.parse(await readFile(path.join(receiptsDir, name), "utf8")) as { kind?: string; metadata?: { warnings?: string[] } })
    );
    const consult = receipts.find((entry) => entry.kind === "consult_answer_saved");
    expect(JSON.stringify(consult?.metadata?.warnings)).toContain("answer_incomplete");
  });

  it("records a likely-UI-change failure as a send_ui_changed blocker with an update hint", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockRejectedValueOnce(
      new Error(
        "Timed out after 90000ms and ChatGPT never registered the prompt (the composer still holds the prompt). The ChatGPT web UI may have changed, so prodex could not submit. Update prodex (npm i -g @youdie006/prodex@latest); if it persists, report it at https://github.com/youdie006/prodex/issues. You can also paste the prompt manually in the visible browser."
      )
    );

    await expect(
      runCli(["pro", "browser", "ask", "Review this"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/blocked consult recorded|UI may have changed/);

    const out: string[] = [];
    await runCli(["pro", "latest"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });
    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain("send_ui_changed");
    expect(text).toContain("npm i -g @youdie006/prodex@latest");
  });

  it("records a timeout as an actionable send_timeout blocker with a --timeout-ms hint", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    sendChatGptPromptMock.mockRejectedValueOnce(
      new Error("Timed out after 90000ms waiting for ChatGPT to respond. Raise --timeout-ms and retry (Pro extended already uses a higher default).")
    );

    await expect(
      runCli(["pro", "browser", "ask", "Review this"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/blocked consult recorded|Timed out/);

    const out: string[] = [];
    await runCli(["pro", "latest"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });
    const text = out.join("\n");
    expect(text).toContain("status: blocked");
    expect(text).toContain("send_timeout");
    expect(text).toContain("--timeout-ms");
  });

  it("suggests correlated recovery instead of resending after a submitted timeout", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    const thread = "https://chatgpt.com/c/timeout-recovery";
    const requestId = "bfa9650622e74a62bd9074c42a311942";
    sendChatGptPromptMock.mockRejectedValueOnce(
      Object.assign(new Error("Timed out after 90000ms waiting for ChatGPT to respond."), { thread, requestId })
    );

    await expect(runCli(["pro", "browser", "ask", "Review this"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow(
      new RegExp(`pro browser recover.*--request-id ${requestId}`)
    );

    const out: string[] = [];
    await runCli(["pro", "latest"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });
    const text = out.join("\n");
    expect(text).toContain(`pro browser recover --target-url ${thread} --request-id ${requestId}`);
    expect(text).not.toContain("pro browser ask --timeout-ms");
  });

  it("prints a saved-artifact footer with a re-print command after a successful ask", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/footer",
      title: "ChatGPT",
      answer: "footer answer",
      modelHints: [],
      warnings: []
    });
    const errs: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: (line) => errs.push(line)
    });

    const footer = errs.find((line) => line.startsWith("saved: "));
    expect(footer).toBeDefined();
    expect(footer).toMatch(/saved: \.bridge\/artifacts\/pro-consults\/task_[^\s]+\.md/);
    expect(footer).toContain("re-print: prodex pro latest");
  });

  it("lists model menu options read-only via pro browser models", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    listChatGptModelOptionsMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/",
      options: [
        { label: "높음", kind: "radio", checked: false },
        { label: "Pro", kind: "radio", checked: true },
        { label: "Model", kind: "submenu", checked: false, value: "GPT-5.6 Sol" },
        { label: "Effort", kind: "submenu", checked: false }
      ]
    });
    const out: string[] = [];

    await runCli(["pro", "browser", "models"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });

    const text = out.join("\n");
    expect(listChatGptModelOptionsMock).toHaveBeenCalledWith({ port: undefined, timeoutMs: undefined });
    expect(text).toContain("* Pro");
    expect(text).toContain("  높음");
    // The picker stopped listing models: the row says "Model" and the value it
    // is set to is the second line. Calling that row unselectable was also
    // wrong - measured against the same UI, --model Pro selects through it.
    expect(text).toContain("  Model  ->  GPT-5.6 Sol");
    expect(text).toContain("  Effort");
    expect(text).not.toMatch(/not selectable/i);
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("accepts --cwd on read-only pro browser models/projects (uniform with sibling commands)", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    listChatGptModelOptionsMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/",
      options: [{ label: "Pro", kind: "radio", checked: true }]
    });
    // --cwd must not be rejected as an unknown option; an agent that passes
    // --cwd on every prodex call should not break on a repo-independent read.
    await runCli(["pro", "browser", "models", "--cwd", cwd], { cwd, stdout: () => {}, stderr: () => {} });
    expect(listChatGptModelOptionsMock).toHaveBeenCalled();

    // projects is not mocked here: with --cwd accepted it reaches the browser
    // (unreachable port) and fails with a browser error, NOT "Unknown option".
    let thrown: Error | undefined;
    try {
      await runCli(["pro", "browser", "projects", "--cwd", cwd, "--port", "65534", "--timeout-ms", "50"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      });
    } catch (error) {
      thrown = error as Error;
    }
    expect(thrown).toBeDefined();
    expect(thrown?.message).not.toMatch(/Unknown option/);
  });

  // Neither test below measures how long a send takes before it paces: on the
  // Windows CI runner one send took 4 to 14 s, longer than any interval worth
  // waiting out in a test, so a pause that had to survive that work flaked.
  it("stamps the machine-wide pacing marker, not one inside the repo", async () => {
    // The marker used to live in each repo's .bridge, so a send from a second
    // repo (or worktree) followed the first at machine speed although they
    // share one browser.
    process.env.PRODEX_MIN_SEND_INTERVAL_MS = "0";
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pace-a-"));
    const before = Date.now();

    await runCli(["pro", "browser", "ask", "First"], { cwd, stdout: () => {}, stderr: () => {} });

    const stamped = Date.parse((await readFile(sendPacingMarkerPath(), "utf8")).trim());
    expect(stamped).toBeGreaterThanOrEqual(before - 1_000);
    await expect(readFile(path.join(cwd, ".bridge", "last-browser-send"), "utf8")).rejects.toThrow();
  });

  it("paces a send queued behind another once it holds the lock", async () => {
    // The pause used to run before the lock, so a send that queued behind
    // another posted the moment the lock freed. Here the test holds the lock,
    // stamps a send as it lets go, and the queued send must pause after that.
    process.env.PRODEX_MIN_SEND_INTERVAL_MS = "5000";
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });
    let release!: () => void;
    let entered!: () => void;
    const holding = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = withBrowserSendLock(0, () => undefined, () =>
      new Promise<void>((resolve) => {
        release = resolve;
        entered();
      })
    );
    await holding;
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pace-b-"));
    const err: string[] = [];
    const send = runCli(["pro", "browser", "ask", "Queued"], { cwd, stdout: () => {}, stderr: (line) => err.push(line) });
    while (!err.some((line) => line.includes("another prodex send holds the browser"))) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await writeFile(sendPacingMarkerPath(), `${new Date().toISOString()}\n`, "utf8");
    release();
    await held;

    await send;
    expect(err.join("\n")).toContain("send_pacing");
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("does not throttle when pacing is disabled", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await mkdir(path.join(cwd, ".bridge"), { recursive: true });
    await writeFile(sendPacingMarkerPath(), `${new Date().toISOString()}\n`, "utf8");
    process.env.PRODEX_MIN_SEND_INTERVAL_MS = "0";
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });
    const err: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], { cwd, stdout: () => {}, stderr: (line) => err.push(line) });

    expect(err.join("\n")).not.toContain("send_pacing");
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
  });

  it("lets an explicit per-ask flag override the persisted default", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-select-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { model: "Pro", proMode: "기본" } });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/abc",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["pro", "browser", "ask", "--pro-mode", "확장", "Review this"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(expect.objectContaining({ model: "Pro", proMode: "확장" }));
  });

  it("streams progress lines to stderr during a visible-browser send", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockImplementationOnce(
      async (options: { onProgress?: (event: { phase: string; elapsedMs: number; detail?: string }) => void }) => {
        options.onProgress?.({ phase: "connecting", elapsedMs: 0, detail: "port 9333" });
        options.onProgress?.({ phase: "waiting", elapsedMs: 12_000, detail: "generating" });
        options.onProgress?.({ phase: "answered", elapsedMs: 13_000 });
        return {
          url: "https://chatgpt.com/c/progress",
          title: "ChatGPT",
          answer: "done",
          modelHints: [],
          warnings: []
        };
      }
    );
    const errs: string[] = [];

    await runCli(["pro", "browser", "ask", "check progress"], {
      cwd,
      stdout: () => {},
      stderr: (line) => errs.push(line)
    });

    expect(errs).toContain("progress: connecting to browser (port 9333)");
    expect(errs).toContain("progress: waiting 12s (generating)");
    expect(errs).toContain("progress: answer received after 13s");
  });

  it("reopens a closed tab before an MCP send without restarting or asking for login", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = { code: "chatgpt_page_missing", message: "No ChatGPT tab is open", retryable: true };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }))
      .mockResolvedValueOnce({ url: "https://chatgpt.com/c/reopened", title: "ChatGPT", answer: "saved login reused", modelHints: [], warnings: [] });
    getChatGptBrowserStatusMock.mockResolvedValueOnce({ reachable: true, loggedInLikely: false, hasComposer: false, modelHints: [], blocker })
      .mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });
    openChatGptTabMock.mockResolvedValue(true);
    const { performBrowserConsultForMcp } = await import("../src/cli-pro.js");
    const result = await performBrowserConsultForMcp(cwd, { prompt: "test reopened tab" });
    expect(result.status).toBe("done");
    expect(result.answer).toBe("saved login reused");
    expect(openChatGptTabMock).toHaveBeenCalledTimes(1);
    expect(openChatGptBrowserMock).not.toHaveBeenCalled();
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(2);
    expect(result.notes.join("\n")).toContain("browser_tab_reopened:");
  });

  it.each([
    { retryable: false },
    { retryable: true, thread: "https://chatgpt.com/c/already-submitted" }
  ])("does not recover a missing tab after a possibly submitted request %j", async (details) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = { code: "chatgpt_page_missing", message: "No ChatGPT tab", ...details };
    sendChatGptPromptMock.mockRejectedValue(Object.assign(new Error(blocker.message), { blocker }));
    await expect(runCli(["ask", "--auto-login", "Do not duplicate"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow();
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
    expect(openChatGptTabMock).not.toHaveBeenCalled();
  });

  it("does not reopen a visible tab after a temporary authentication window closes", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lastLoginFile = path.join(cwd, "last-login.json");
    await writeFile(lastLoginFile, JSON.stringify({ port: Number(process.env.PRODEX_CDP_PORT), profile_dir: "/saved/profile", headless: false, resume_headless: true }));
    process.env.PRODEX_LAST_LOGIN_FILE = lastLoginFile;
    const blocker = { code: "chatgpt_page_missing", message: "No ChatGPT tab", retryable: true };
    sendChatGptPromptMock.mockRejectedValue(Object.assign(new Error(blocker.message), { blocker }));
    getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: false, hasComposer: false, modelHints: [], blocker });
    const { performBrowserConsultForMcp } = await import("../src/cli-pro.js");
    try {
      await expectMcpBlocked(performBrowserConsultForMcp(cwd, { prompt: "keep this request headless" }), /temporary visible browser is still running/i);
      expect(openChatGptTabMock).not.toHaveBeenCalled();
      expect(openChatGptBrowserMock).not.toHaveBeenCalled();
      expect(sendChatGptPromptMock).toHaveBeenCalledOnce();
      const out: string[] = [];
      await runCli(["pro", "latest", "--json"], { cwd, stdout: (line) => out.push(line), stderr: () => {} });
      const receipt = JSON.parse(out.join("\n"));
      expect(receipt.blocker.code).toBe("browser_mode_transition_required");
      expect(receipt.blocker.retryable).toBe(false);
    } finally {
      delete process.env.PRODEX_LAST_LOGIN_FILE;
    }
  });

  it.each([
    { headless: true, env: undefined },
    { headless: false, env: "0" }
  ])("keeps missing-tab recovery for a headless browser or an explicit headed override: %j", async ({ headless, env }) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lastLoginFile = path.join(cwd, "last-login.json");
    await writeFile(lastLoginFile, JSON.stringify({ port: Number(process.env.PRODEX_CDP_PORT), profile_dir: "/saved/profile", headless, resume_headless: true }));
    process.env.PRODEX_LAST_LOGIN_FILE = lastLoginFile;
    const prior = process.env.PRODEX_HEADLESS;
    if (env === undefined) delete process.env.PRODEX_HEADLESS;
    else process.env.PRODEX_HEADLESS = env;
    const blocker = { code: "chatgpt_page_missing", message: "No ChatGPT tab", retryable: true };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }))
      .mockResolvedValueOnce({ url: "https://chatgpt.com/c/reopened", title: "ChatGPT", answer: "recovered", modelHints: [], warnings: [] });
    getChatGptBrowserStatusMock.mockResolvedValueOnce({ reachable: true, loggedInLikely: false, hasComposer: false, modelHints: [], blocker })
      .mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });
    openChatGptTabMock.mockResolvedValue(true);
    const { performBrowserConsultForMcp } = await import("../src/cli-pro.js");
    try {
      const result = await performBrowserConsultForMcp(cwd, { prompt: "recover an allowed tab" });
      expect(result.answer).toBe("recovered");
      expect(openChatGptTabMock).toHaveBeenCalledOnce();
      expect(openChatGptBrowserMock).not.toHaveBeenCalled();
    } finally {
      delete process.env.PRODEX_LAST_LOGIN_FILE;
      if (prior === undefined) delete process.env.PRODEX_HEADLESS;
      else process.env.PRODEX_HEADLESS = prior;
    }
  });

  it("attempts a missing-tab open only once when the control endpoint refuses it", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = { code: "chatgpt_page_missing", message: "No ChatGPT tab", retryable: true };
    sendChatGptPromptMock.mockRejectedValue(Object.assign(new Error(blocker.message), { blocker }));
    getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: false, hasComposer: false, modelHints: [], blocker });
    openChatGptTabMock.mockResolvedValue(false);
    await expect(runCli(["ask", "--auto-login", "One recovery"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow();
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
    expect(openChatGptTabMock).toHaveBeenCalledTimes(1);
    expect(openChatGptBrowserMock).not.toHaveBeenCalled();
  });

  it("auto-recovers a closed browser and retries the send once with --auto-login", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock
      .mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }))
      .mockResolvedValueOnce({
        url: "https://chatgpt.com/c/recovered",
        title: "ChatGPT",
        answer: "recovered answer",
        modelHints: [],
        warnings: []
      });
    openChatGptBrowserMock.mockReturnValueOnce({
      port: 9333,
      profileDir: "/tmp/fake-profile",
      waitForEarlyExit: async () => undefined
    });
    getChatGptBrowserStatusMock.mockResolvedValue({
      reachable: true,
      loggedInLikely: true,
      hasComposer: true,
      modelHints: []
    });
    const out: string[] = [];
    const errs: string[] = [];

    getChatGptBrowserStatusMock.mockResolvedValueOnce({
      reachable: false, loggedInLikely: false, hasComposer: false, modelHints: [], blocker
    });
    await runCli(["ask", "--auto-login", "Recover please"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: (line) => errs.push(line)
    });

    expect(openChatGptBrowserMock).toHaveBeenCalledTimes(1);
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(2);
    expect(out.join("\n")).toContain("recovered answer");
    expect(errs.some((line) => line.startsWith("recover:"))).toBe(true);
  });

  it.each([
    ["auto-login", "https://chatgpt.com/c/already-submitted"],
    ["interactive", "https://chatgpt.com/c/already-submitted"],
    ["mcp", "https://chatgpt.com/c/already-submitted"],
    ["auto-login", undefined],
    ["interactive", undefined],
    ["mcp", undefined]
  ])("does not resend after browser loss mid-answer (%s, thread=%s)", async (mode, thread) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const { browserLostMidWaitBlocker, ChatGptBrowserBlockerError } = await import("../src/chatgpt-browser.js");
    const blocker = browserLostMidWaitBlocker(thread);
    sendChatGptPromptMock
      .mockRejectedValueOnce(new ChatGptBrowserBlockerError(blocker))
      .mockResolvedValueOnce({ url: thread ?? "https://chatgpt.com/", title: "ChatGPT", answer: "duplicate", modelHints: [], warnings: [] });
    openChatGptBrowserMock.mockReturnValueOnce({ port: 9333, profileDir: "/tmp/fake-profile", waitForEarlyExit: async () => undefined });
    getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });
    const { performBrowserConsultForMcp } = await import("../src/cli-pro.js");
    const run = mode === "mcp"
      ? performBrowserConsultForMcp(cwd, { prompt: "Send only once" })
      : runCli(["ask", ...(mode === "auto-login" ? ["--auto-login"] : []), "Send only once"], {
          cwd, stdout: () => {}, stderr: () => {}, isInteractive: mode === "interactive"
        });
    if (mode === "mcp") await expectMcpBlocked(run, /blocked consult recorded/);
    else await expect(run).rejects.toThrow(/blocked consult recorded/);
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
    expect(openChatGptBrowserMock).not.toHaveBeenCalled();
    const latest: string[] = [];
    await runCli(["pro", "latest", "--json"], { cwd, stdout: (line) => latest.push(line), stderr: () => {} });
    const record = JSON.parse(latest.join("\n"));
    expect(record.status).toBe("blocked");
    expect(record.blocker.retryable).toBe(false);
    if (thread) {
      expect(record.thread).toBe(thread);
      expect(record.blocker.next_step).toContain("pro browser recover");
      expect(record.blocker.next_step).toContain(thread);
    }
  });

  it("recovers with the last recorded login profile, not the default", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lastLoginFile = path.join(cwd, "last-login.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(lastLoginFile, JSON.stringify({ profile_dir: "/custom/chrome-profile", port: 9333 }), "utf8");
    process.env.PRODEX_LAST_LOGIN_FILE = lastLoginFile;
    try {
      const blocker = {
        code: "browser_unreachable",
        message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
        retryable: true,
        next_step: "Run `prodex pro browser login`, log in, then retry."
      };
      sendChatGptPromptMock
        .mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }))
        .mockResolvedValueOnce({
          url: "https://chatgpt.com/c/profile",
          title: "ChatGPT",
          answer: "profile ok",
          modelHints: [],
          warnings: []
        });
      openChatGptBrowserMock.mockReturnValueOnce({
        port: 9333,
        profileDir: "/custom/chrome-profile",
        waitForEarlyExit: async () => undefined
      });
      getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });

      getChatGptBrowserStatusMock.mockResolvedValueOnce({
        reachable: false, loggedInLikely: false, hasComposer: false, modelHints: [], blocker
      });
      await runCli(["ask", "--port", "9333", "--auto-login", "Recover with profile"], { cwd, stdout: () => {}, stderr: () => {} });

      expect(openChatGptBrowserMock).toHaveBeenCalledWith(
        expect.objectContaining({ profileDir: "/custom/chrome-profile" })
      );
    } finally {
      delete process.env.PRODEX_LAST_LOGIN_FILE;
    }
  });

  it("auto-recovers an MCP consult with no terminal, in the recorded window mode", async () => {
    // Field failure: a closed browser made every pro_consult fail, because the
    // auto-recovery gate only fired for interactive terminals - an MCP caller
    // has none, and no MCP tool can start the browser.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lastLoginFile = path.join(cwd, "last-login.json");
    const port = Number(process.env.PRODEX_CDP_PORT);
    await writeFile(lastLoginFile, JSON.stringify({ profile_dir: "/custom/chrome-profile", port, headless: true }), "utf8");
    process.env.PRODEX_LAST_LOGIN_FILE = lastLoginFile;
    const { performBrowserConsultForMcp } = await import("../src/cli-pro.js");
    try {
      const blocker = {
        code: "browser_unreachable",
        message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
        retryable: true,
        next_step: "Run `prodex pro browser login` to reopen the dedicated window."
      };
      sendChatGptPromptMock
        .mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }))
        .mockResolvedValueOnce({
          url: "https://chatgpt.com/c/mcp-recovered",
          title: "ChatGPT",
          answer: "mcp recovered answer",
          modelHints: [],
          warnings: []
        });
      openChatGptBrowserMock.mockReturnValueOnce({
        port,
        profileDir: "/custom/chrome-profile",
        waitForEarlyExit: async () => undefined
      });
      getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });

      getChatGptBrowserStatusMock.mockResolvedValueOnce({
        reachable: false, loggedInLikely: false, hasComposer: false, modelHints: [], blocker
      });
      const outcome = await performBrowserConsultForMcp(cwd, { prompt: "consult after the browser died" });

      expect(openChatGptBrowserMock).toHaveBeenCalledWith(expect.objectContaining({ headless: true }));
      expect(outcome.answer).toContain("mcp recovered answer");
    } finally {
      delete process.env.PRODEX_LAST_LOGIN_FILE;
    }
  });

  it("honors PRODEX_NO_AUTO_LOGIN for MCP consults", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const priorOptOut = process.env.PRODEX_NO_AUTO_LOGIN;
    process.env.PRODEX_NO_AUTO_LOGIN = "1";
    const { performBrowserConsultForMcp } = await import("../src/cli-pro.js");
    try {
      const blocker = {
        code: "browser_unreachable",
        message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
        retryable: true,
        next_step: "Run `prodex pro browser login` to reopen the dedicated window."
      };
      sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }));

      await expectMcpBlocked(performBrowserConsultForMcp(cwd, { prompt: "no auto login please" }), /No Chrome DevTools endpoint/);
      expect(openChatGptBrowserMock).not.toHaveBeenCalled();
    } finally {
      if (priorOptOut === undefined) delete process.env.PRODEX_NO_AUTO_LOGIN;
      else process.env.PRODEX_NO_AUTO_LOGIN = priorOptOut;
    }
  });

  it("records the login launch so recovery can reuse the profile", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const lastLoginFile = path.join(cwd, "last-login.json");
    const profileDir = path.resolve("/custom/other-profile");
    process.env.PRODEX_LAST_LOGIN_FILE = lastLoginFile;
    try {
      openChatGptBrowserMock.mockReturnValueOnce({
        port: 9444,
        profileDir,
        waitForEarlyExit: async () => undefined
      });
      getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });

      await runCli(["pro", "browser", "login", "--no-wait", "--profile-dir", profileDir, "--port", "9444"], {
        cwd,
        stdout: () => {},
        stderr: () => {}
      });

      const { readFile } = await import("node:fs/promises");
      const recorded = JSON.parse(await readFile(lastLoginFile, "utf8")) as { profile_dir: string; port: number };
      expect(recorded.profile_dir).toBe(profileDir);
      expect(recorded.port).toBe(9444);
    } finally {
      delete process.env.PRODEX_LAST_LOGIN_FILE;
    }
  });

  it("auto-recovers in an interactive terminal without --auto-login", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock
      .mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }))
      .mockResolvedValueOnce({
        url: "https://chatgpt.com/c/tty",
        title: "ChatGPT",
        answer: "tty recovered",
        modelHints: [],
        warnings: []
      });
    openChatGptBrowserMock.mockReturnValueOnce({ port: 9333, profileDir: "/tmp/p", waitForEarlyExit: async () => undefined });
    getChatGptBrowserStatusMock.mockResolvedValue({ reachable: true, loggedInLikely: true, hasComposer: true, modelHints: [] });
    const out: string[] = [];

    getChatGptBrowserStatusMock.mockResolvedValueOnce({
      reachable: false, loggedInLikely: false, hasComposer: false, modelHints: [], blocker
    });
    await runCli(["ask", "Recover please"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {},
      isInteractive: true
    });

    expect(openChatGptBrowserMock).toHaveBeenCalledTimes(1);
    expect(out.join("\n")).toContain("tty recovered");
  });

  it("honors --no-auto-login even in an interactive terminal", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }));

    await expect(
      runCli(["ask", "--no-auto-login", "Recover please"], {
        cwd,
        stdout: () => {},
        stderr: () => {},
        isInteractive: true
      })
    ).rejects.toThrow(/blocked consult recorded/);

    expect(openChatGptBrowserMock).not.toHaveBeenCalled();
  });

  it("does not auto-recover in non-interactive runs by default", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }));

    await expect(
      runCli(["ask", "Recover please"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/blocked consult recorded/);

    expect(openChatGptBrowserMock).not.toHaveBeenCalled();
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the blocker when recovery never becomes ready", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "browser_unreachable",
      message: "No Chrome DevTools endpoint is reachable on 127.0.0.1:9333.",
      retryable: true,
      next_step: "Run `prodex pro browser login`, log in, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(blocker.message), { blocker }));
    openChatGptBrowserMock.mockReturnValueOnce({
      port: 9333,
      profileDir: "/tmp/fake-profile",
      waitForEarlyExit: async () => ({ code: 1, signal: null })
    });
    getChatGptBrowserStatusMock.mockResolvedValue({
      reachable: false,
      loggedInLikely: false,
      hasComposer: false,
      modelHints: []
    });

    await expect(
      runCli(["ask", "--auto-login", "Recover please"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/blocked consult recorded/);

    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
  });

  it("emits structured JSON with --json instead of the tab header format", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/json",
      title: "ChatGPT",
      answer: "json answer",
      modelHints: [],
      warnings: []
    });
    const out: string[] = [];

    await runCli(["ask", "--json", "--session-key", "codex-thread-json", "Structured please"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    const payload = JSON.parse(out.join("\n")) as {
      task_id: string;
      status: string;
      thread: string;
      answer: string;
      warnings: string[];
      session_key: string;
    };
    expect(payload.status).toBe("done");
    expect(payload.task_id).toMatch(/^task_/);
    expect(payload.thread).toBe("https://chatgpt.com/c/json");
    expect(payload.answer).toBe("json answer");
    expect(payload.session_key).toBe("codex-thread-json");
    expect(payload.warnings).toEqual([]);
  });

  it("starts an ordinary consult in a fresh chat while keeping the default project", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { project: "sandbox-default" } });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/g/g-p-abc-sandbox-default/c/fresh-default",
      title: "ChatGPT",
      answer: "fresh",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "Ordinary consult"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ newChat: true, project: "sandbox-default" })
    );
  });

  it("scopes --continue to the current session key", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const { BridgeStore } = await import("../src/store.js");
    const store = new BridgeStore(cwd);
    await store.writeSession({
      direction: "codex_to_chatgpt",
      backend: "chatgpt-control",
      task_id: "task_client_a",
      thread: "https://chatgpt.com/g/g-p-abc-notes/c/client-a",
      session_key: "client-a",
      status: "done"
    });
    await store.writeSession({
      direction: "codex_to_chatgpt",
      backend: "chatgpt-control",
      task_id: "task_client_b",
      thread: "https://chatgpt.com/g/g-p-abc-notes/c/client-b",
      session_key: "client-b",
      status: "done"
    });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/g/g-p-abc-notes/c/client-a",
      title: "ChatGPT",
      answer: "continued a",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--continue", "--session-key", "client-a", "--project", "notes", "Follow up"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUrl: "https://chatgpt.com/g/g-p-abc-notes/c/client-a",
        navigateToTargetUrl: true
      })
    );
    expect(sendChatGptPromptMock).toHaveBeenCalledWith(expect.not.objectContaining({ newChat: true }));
  });

  it("refuses duplicate sidebar project names even when only one was previously recorded", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const { BridgeStore } = await import("../src/store.js");
    await new BridgeStore(cwd).writeSession({
      direction: "codex_to_chatgpt", backend: "chatgpt-control", task_id: "task_notes",
      thread: "https://chatgpt.com/g/g-p-abc-notes/c/old", session_key: "client-a", status: "done"
    });
    listChatGptProjectsWithIdsMock.mockResolvedValueOnce([
      { id: "g-p-abc", name: "Notes" }, { id: "g-p-def", name: "Notes" }
    ]);
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/g/g-p-abc-notes/c/old", title: "ChatGPT", answer: "wrong guess", modelHints: [], warnings: []
    });
    await expect(runCli(["ask", "--continue", "--session-key", "client-a", "--project", "Notes", "Follow up"], {
      cwd, stdout: () => {}, stderr: () => {}
    })).rejects.toThrow(/ambiguous.*--continue-task/is);
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("uses CODEX_THREAD_ID as the CLI session key fallback", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    process.env.CODEX_THREAD_ID = "codex-thread-env";
    const { BridgeStore } = await import("../src/store.js");
    const store = new BridgeStore(cwd);
    await store.writeSession({
      direction: "codex_to_chatgpt",
      backend: "chatgpt-control",
      task_id: "task_env",
      thread: "https://chatgpt.com/c/env-thread",
      session_key: "codex-thread-env",
      status: "done"
    });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/env-thread",
      title: "ChatGPT",
      answer: "continued env",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--continue", "Follow up"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetUrl: "https://chatgpt.com/c/env-thread", navigateToTargetUrl: true })
    );
  });

  it("refuses an unkeyed --continue instead of using the repo-global latest session", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    delete process.env.PRODEX_SESSION_KEY;
    delete process.env.CODEX_THREAD_ID;

    await expect(
      runCli(["ask", "--continue", "Follow up"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/--session-key|--continue-task/i);
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("allows explicit --continue-task without a session key", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    delete process.env.PRODEX_SESSION_KEY;
    delete process.env.CODEX_THREAD_ID;
    const { BridgeStore } = await import("../src/store.js");
    const store = new BridgeStore(cwd);
    await store.writeSession({
      direction: "codex_to_chatgpt",
      backend: "chatgpt-control",
      task_id: "task_deliberate",
      thread: "https://chatgpt.com/c/deliberate",
      session_key: "another-client",
      status: "done"
    });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/deliberate",
      title: "ChatGPT",
      answer: "deliberate continuation",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--continue-task", "task_deliberate", "Follow up"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetUrl: "https://chatgpt.com/c/deliberate", navigateToTargetUrl: true })
    );
  });

  it("emits blocked-consult JSON on stdout when --json is set", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const blocker = {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser, then retry."
    };
    sendChatGptPromptMock.mockRejectedValueOnce(Object.assign(new Error(`${blocker.message} Next: ${blocker.next_step}`), { blocker }));
    const out: string[] = [];

    await expect(
      runCli(["ask", "--json", "Blocked please"], { cwd, stdout: (line) => out.push(line), stderr: () => {} })
    ).rejects.toThrow(/blocked consult recorded/);

    const payload = JSON.parse(out.join("\n")) as {
      task_id: string;
      status: string;
      blocker: { code: string; next_step?: string };
    };
    expect(payload.status).toBe("blocked");
    expect(payload.task_id).toMatch(/^task_/);
    expect(payload.blocker.code).toBe("captcha_required");
  });

  it("applies a persisted default project under --new-chat (fresh thread IN the project)", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { project: "sandbox-default" } });
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/g/g-p-abc-sandbox-default/c/fresh-proj",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    // The whole point of a pinned default project is that consults stop
    // landing in the general chat list - including fresh --new-chat threads.
    await runCli(["ask", "--new-chat", "Fresh question"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ newChat: true, project: "sandbox-default" })
    );
  });

  it("keeps an explicit --project even with --new-chat", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/fresh-proj",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--new-chat", "--project", "sandbox-explicit", "Fresh question"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ newChat: true, project: "sandbox-explicit" })
    );
  });

  it("rejects --json on the dry-run preview path", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(
      runCli(["pro", "ask", "--json", "preview"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/--json.*visible-browser send/i);
  });

  it("appends piped stdin to the prompt when --stdin is set", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/stdin",
      title: "ChatGPT",
      answer: "stdin ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--stdin", "Review this diff"], {
      cwd,
      stdout: () => {},
      stderr: () => {},
      readStdin: async () => "diff --git a/x b/x\n+added line"
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Review this diff")
      })
    );
    const sentPrompt = (sendChatGptPromptMock.mock.calls[0][0] as { prompt: string }).prompt;
    expect(sentPrompt).toContain("--- piped input (stdin) ---");
    expect(sentPrompt).toContain("+added line");
  });

  it("uses piped stdin as the whole prompt when --stdin has no positional prompt", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/stdin2",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    // `git diff | prodex ask --stdin` - no positional instruction; the piped
    // text IS the prompt (previously this errored with "requires a prompt").
    await runCli(["ask", "--stdin"], {
      cwd,
      stdout: () => {},
      stderr: () => {},
      readStdin: async () => "review this on its own"
    });

    const sentPrompt = (sendChatGptPromptMock.mock.calls[0][0] as { prompt: string }).prompt;
    expect(sentPrompt).toContain("review this on its own");
    expect(sentPrompt).not.toContain("--- piped input (stdin) ---");
  });

  it("refuses to upload a sensitive file or a symlink that leaves the repo, as --file does", async () => {
    // Measured 2026-10-26 in the code: --attach checked only that the path was
    // inside the repo and existed. `--attach .env` and `--attach link` (a
    // symlink to a file outside the repo) both reached the upload, while
    // --file and repo_read_file refuse the same paths. MCP attach takes the
    // same route.
    const parent = await mkdtemp(path.join(tmpdir(), "prodex-attach-"));
    const cwd = path.join(parent, "repo");
    await mkdir(path.join(cwd, ".git"), { recursive: true });
    await writeFile(path.join(cwd, ".env"), "SECRET=1\n", "utf8");
    await writeFile(path.join(cwd, ".git", "config"), "[remote]\n", "utf8");
    await writeFile(path.join(cwd, "id_rsa"), "key\n", "utf8");
    await writeFile(path.join(parent, "outside.pdf"), "%PDF-1.4\n", "utf8");
    await symlink(path.join(parent, "outside.pdf"), path.join(cwd, "link.pdf"));
    for (const target of [".env", ".git/config", "id_rsa", "link.pdf"]) {
      await expect(
        runCli(["ask", "--attach", target, "look"], { cwd, stdout: () => {}, stderr: () => {} })
      ).rejects.toThrow(/--attach .*(sensitive|outside the repo|escapes)/);
    }
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("accepts an absolute --file inside the repo and rejects one outside it", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await writeFile(path.join(cwd, "note.txt"), "note body", "utf8");
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/file",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    // Absolute path INSIDE the repo -> accepted (converted to repo-relative).
    await runCli(["ask", "--file", path.join(cwd, "note.txt"), "summarize"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);

    // Absolute path OUTSIDE the repo -> clear rejection, not the generic
    // "must be repo-relative".
    await expect(
      runCli(["ask", "--file", "/etc/hostname", "x"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/outside the repo root/);
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
  });

  it("resolves a relative --file with .. the same way as an absolute one", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    const cwd = path.join(parent, "repo");
    await mkdir(cwd);
    await writeFile(path.join(cwd, "note.txt"), "note body", "utf8");
    await writeFile(path.join(parent, "outside.txt"), "outside", "utf8");
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/file",
      title: "ChatGPT",
      answer: "ok",
      modelHints: [],
      warnings: []
    });

    // ../repo/note.txt leaves and re-enters the repo: it is inside, so it is sent.
    await runCli(["ask", "--file", "../repo/note.txt", "summarize"], { cwd, stdout: () => {}, stderr: () => {} });
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
    expect(sendChatGptPromptMock.mock.calls[0]?.[0]?.prompt ?? JSON.stringify(sendChatGptPromptMock.mock.calls[0])).toContain("note body");

    // ../outside.txt escapes: same guidance as an absolute path outside the
    // repo, not the internal "repo-relative root" wording.
    await expect(
      runCli(["ask", "--file", "../outside.txt", "x"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/--file "\.\.\/outside\.txt" is outside the repo root .*--cwd/);
    await expect(
      runCli(["ask", "--file", ".", "x"], { cwd, stdout: () => {}, stderr: () => {} })
    ).rejects.toThrow(/--file "\." is the repo root itself/);
    expect(sendChatGptPromptMock).toHaveBeenCalledTimes(1);
  });

  it("rejects --stdin when no piped input arrives", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(
      runCli(["ask", "--stdin", "Review this"], {
        cwd,
        stdout: () => {},
        stderr: () => {},
        readStdin: async () => "   "
      })
    ).rejects.toThrow(/--stdin.*no piped input/i);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("forwards --new-chat to the visible-browser send", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/fresh",
      title: "ChatGPT",
      answer: "fresh ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--new-chat", "Fresh question"], { cwd, stdout: () => {}, stderr: () => {} });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(expect.objectContaining({ newChat: true }));
  });

  it("rejects --new-chat combined with --target-url before touching the browser", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(
      runCli(
        ["pro", "browser", "ask", "--new-chat", "--target-url", "https://chatgpt.com/c/abc", "--confirm-target", "Question"],
        { cwd, stdout: () => {}, stderr: () => {} }
      )
    ).rejects.toThrow(/new-chat.*target-url|target-url.*new-chat/i);

    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("reports prompt errors for the ask alias without leaking the internal ask-pro name", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(runCli(["ask"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow(/^ask requires a prompt/);
    await expect(runCli(["ask"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.not.toThrow(/ask-pro/);
  });

  it("reports prompt errors for pro browser ask under its own name", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(runCli(["pro", "browser", "ask"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow(
      /^pro browser ask requires a prompt/
    );
  });

  it("reports prompt errors for pro ask under its own name, not ask-pro", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(runCli(["pro", "ask"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow(
      /^pro ask requires a prompt/
    );
    await expect(runCli(["pro", "ask"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.not.toThrow(/ask-pro/);
  });

  it("rewrites the dry-run guidance for alias users to say ask", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));

    await expect(runCli(["ask", "--dry-run", "x"], { cwd, stdout: () => {}, stderr: () => {} })).rejects.toThrow(
      /prodex ask is an explicit visible-browser send/
    );
  });

  it("echoes answer_incomplete warnings to stderr so truncation is visible at runtime", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/truncated",
      title: "ChatGPT",
      answer: "partial answer",
      modelHints: [],
      warnings: [
        "answer_incomplete: ChatGPT was still generating after 10ms, so the answer below may be truncated. Raise --timeout-ms and retry for the full response."
      ]
    });
    const errs: string[] = [];

    await runCli(["pro", "browser", "ask", "Review this"], {
      cwd,
      stdout: () => {},
      stderr: (line) => errs.push(line)
    });

    expect(errs.some((line) => line.startsWith("answer_incomplete:"))).toBe(true);
  });

  it("routes top-level prodex ask to the visible-browser send", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/alias",
      title: "ChatGPT",
      answer: "alias ok",
      modelHints: [],
      warnings: []
    });
    const out: string[] = [];

    await runCli(["ask", "Quick question"], {
      cwd,
      stdout: (line) => out.push(line),
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining("Quick question") })
    );
    expect(out.join("\n")).toContain("alias ok");
  });

  it("passes selection flags through the top-level ask alias", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    sendChatGptPromptMock.mockResolvedValueOnce({
      url: "https://chatgpt.com/c/alias-flags",
      title: "ChatGPT",
      answer: "flags ok",
      modelHints: [],
      warnings: []
    });

    await runCli(["ask", "--model", "Pro", "--pro-mode", "확장", "Quick question"], {
      cwd,
      stdout: () => {},
      stderr: () => {}
    });

    expect(sendChatGptPromptMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: "Pro", proMode: "확장", timeoutMs: 1_200_000 })
    );
  });
});

// A send writes several records before it reaches the send lock, and on macOS
// and Windows every record write runs in a child process (see
// runAnchoredWrite), started through tsx when the tests run from sources. So
// how long a send takes to get there depends on the machine: on CI's macOS
// Intel runner the tests in this file took about 25 times as long as on Linux,
// and once a queued send did not reach the lock within a 10 s window (run
// 43987836115). These waits have no deadline of their own. They end when the
// send gets there, or fail as soon as it ends without getting there; the
// test's own timeout catches a send that hangs.
async function untilQueuedBehindLock(lines: readonly string[], send: Promise<unknown>): Promise<void> {
  let ended = false;
  void send.then(
    () => (ended = true),
    () => (ended = true)
  );
  while (!lines.some((line) => /another prodex send holds the browser/.test(line))) {
    if (ended) throw new Error(`The send ended without queueing behind the lock:\n${lines.join("\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function untilStartedOrEnded(started: Promise<void>, send: Promise<unknown>, which: string): Promise<void> {
  await Promise.race([
    started,
    send.then(() => {
      throw new Error(`${which} ended before its browser send started`);
    })
  ]);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("blank project names", () => {
  // Measured: `--project "  "` and `--project-new "  "` passed every check and
  // went to the browser, where --project-new would type a blank name into
  // ChatGPT's new-project dialog; `setup --project "  "` saved a blank default
  // that every later send then tried to open.
  const io = (cwd: string) => ({ cwd, stdout: () => {}, stderr: () => {} });
  beforeEach(() => {
    sendChatGptPromptMock.mockClear();
  });

  it.each(["--project", "--project-new"])("refuses a blank %s before touching the browser", async (flag) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await expect(runCli(["pro", "browser", "ask", "--send", flag, "   ", "Review this"], io(cwd))).rejects.toThrow(
      new RegExp(`${flag} .*blank`)
    );
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });

  it("refuses a blank default project saved before blank names were refused", async () => {
    // Measured 2026-10-28: a repo whose config still held project " " (saved
    // by an earlier setup) sent into the shared browser, which looked through
    // the sidebar for a project with no name before failing as
    // project_not_found. It has to stop before the browser, and say how out.
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await writeLocalConfig(cwd, { token: "test-token", browserDefaults: { project: " " } });
    await expect(runCli(["pro", "browser", "ask", "--send", "Review this"], io(cwd))).rejects.toThrow(
      /default project .*blank.*--clear-project/
    );
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
    // An explicit project, or opting out, still gets past a saved blank one.
    sendChatGptPromptMock.mockResolvedValueOnce({ url: "https://chatgpt.com/c/abc", title: "ChatGPT", answer: "ok", modelHints: [], warnings: [] });
    await expect(runCli(["pro", "browser", "ask", "--send", "--no-project", "Review this"], io(cwd))).resolves.toBe(0);
  });

  it("refuses to save a blank default project", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await expect(runCli(["setup", "--project", "   "], io(cwd))).rejects.toThrow(/--project .*blank/);
  });
});

describe("blank composer tools", () => {
  // Measured 2026-10-29: `--tool "  "` (a script's empty variable, say) was
  // accepted and the prompt went out with no tool at all, so a send that asked
  // for a tool got none without a word. MCP pro_consult passes its tools here.
  const io = (cwd: string) => ({ cwd, stdout: () => {}, stderr: () => {} });
  beforeEach(() => {
    sendChatGptPromptMock.mockClear();
  });

  it.each(["   ", "\t"])("refuses --tool %j before touching the browser", async (value) => {
    const cwd = await mkdtemp(path.join(tmpdir(), "prodex-pro-send-"));
    await expect(runCli(["pro", "browser", "ask", "--send", "--tool", "web-search", "--tool", value, "Review this"], io(cwd))).rejects.toThrow(
      /--tool .*blank/
    );
    expect(sendChatGptPromptMock).not.toHaveBeenCalled();
  });
});
