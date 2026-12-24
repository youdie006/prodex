import { existsSync, realpathSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import path from "node:path";
import { BrowserProcessInspectionError } from "./browser-process.js";
import { buildDryRunBundle } from "./bundle.js";
import {
  type BrowserWindowMode,
  type ChatGptBrowserLaunch,
  type SendChatGptProgressEvent,
  ChatGptBrowserBlockerError,
  DEFAULT_CDP_PORT,
  resolveCdpPort,
  resolveConversationToDelete,
  resolveProjectToDelete,
  chatGptVisibilityBlocker,
  defaultChatGptProfileDir,
  formatDurationMs,
  getChatGptBrowserStatus,
  inspectConfiguredBrowserSelectors,
  formatModelMenuOption,
  listChatGptModelOptions,
  deleteChatGptConversation,
  endWedgedBrowser,
  browserRecoveryPlan,
  findWedgedBrowser,
  wedgedBrowserBlocker,
  deleteChatGptProject,
  listChatGptProjectsWithIds,
  listRecentChatGptConversations,
  listChatGptSidebarProjects,
  normalizeChatGptTargetUrl,
  openChatGptBrowser,
  openChatGptTab,
  parseProMode,
  parseReasoningEffort,
  defaultTimeoutForTools,
  ensureVirtualDisplay,
  minimizeChatGptWindow,
  readLastBrowserLoginLaunch,
  resolveBrowserWindowMode,
  recordBrowserLoginLaunch,
  recoverChatGptAnswerFromThread,
  sendChatGptPrompt,
  statusMeansBrowserDead,
  namesPro,
  sendWarningsFromError,
  destinationVerification,
  chatGptProjectIdFromUrl,
  chatStepNamedAsModel,
  normalizeChatGptThreadUrl
} from "./chatgpt-browser.js";
import {
  ASK_PRO_BOOLEAN_FLAGS,
  ASK_PRO_PREVIEW_VALUE_FLAGS,
  ASK_PRO_VALUE_FLAGS,
  type HelpRequestOptions,
  assertHelpRequestArgs,
  assertNoExtraArgs,
  assertOnlyOptions,
  findHelpFlagIndexBeforePromptDelimiter,
  findHelpRequestIndex,
  formatCliCommand,
  hasAskProDryRunMode,
  hasAskProMode,
  hasAskProSendMode,
  isHelpSubcommand,
  parseAskProArgs,
  printHelpIfRequested,
  readFlag,
  readPortFlag,
  readPositionalsWithOptions,
  readNonNegativeIntegerFlag,
  readPositiveIntegerFlag,
  readRepeatedFlag,
  resolveCwdFlag,
  resolveOptionalFileFlag,
  unknownSubcommandError,
  assertProjectName
} from "./cli-args.js";
import { printProBrowserHelp, printProHelp } from "./cli-help.js";
import { listRawResultsForInspection, listTasksForInspection } from "./cli-ledger.js";
import { formatBrowserDefaults, redactServerUrl } from "./cli-server.js";
import {
  type BrowserCommandOptions,
  errorMessage,
  firstLine,
  formatBlockedConsultRecordedMessage,
  formatProLatestCommand,
  formatBrowserCheckCommand,
  formatBrowserLoginCommand,
  formatBrowserSmokeCommand,
  formatBrowserTargetAskCommand,
  formatInitCommand,
  formatSetupCommand,
  isMissingFileError,
  computeSendPacingWaitMs,
  isUntrustedResultError,
  resolveMinSendIntervalMs,
  sourceAwareBrowserBlocker,
  sourceAwareBrowserNextStep,
  sourceAwareResultError,
  sourceAwareResultMessage,
  sourceAwareSetupMessage
} from "./cli-shared.js";
import { BUILT_IN_BROWSER_SELECTION, getTokenExpiryStatus, loadBrowserDefaults, loadLocalConfig, loadSavedBrowserDefaults } from "./config.js";
import { sendPacingMarkerPath, withBrowserSendLock } from "./browser-send-lock.js";
import { blockerCause, buildBlockerReport, CATCH_ALL_CODES, type BlockerConsult } from "./blocker-report.js";
import { isChatGptConversationUrl, projectIdFromSidebar, resolveContinuationThread } from "./continue-thread.js";
import { assertFollowupAvailable, FollowupApprovalRequired, reserveFollowup, resolveMaxAutoFollowups, type FollowupBudget } from "./followup-budget.js";
import { readBridgeRoots } from "./registry.js";
import { ProdexRequestIdSchema, SessionKeySchema } from "./schema.js";
import { BridgeStore, MAX_FETCHABLE_RESULT_ARTIFACT_BYTES } from "./store.js";
import { CLI_VERSION } from "./cli-help.js";
import { assertRepoRelativePath, assertResolvedRepoPathAllowed } from "./repo.js";
import { PRODEX_ISSUE_REPO, buildIssueReport, fileGitHubIssue } from "./issue-report.js";
import type { CliIO } from "./cli.js";

export type RunCliFn = (args: string[], io: CliIO) => Promise<number>;

function resolveBrowserProfileDirForLaunch(profileDir: string, launchCwd = process.cwd()): string {
  const resolved = path.resolve(launchCwd, profileDir);
  try {
    return statSync(resolved).isDirectory() ? realpathSync(resolved) : resolved;
  } catch {
    return resolved;
  }
}

export async function runChatgptCommand(rest: string[], io: CliIO): Promise<number> {
    const [subcommand, ...chatgptArgs] = rest;
    if (!subcommand || isHelpSubcommand(subcommand)) {
      throw legacyChatGptNamespaceError();
    }
    if (subcommand === "open") {
      assertOnlyOptions(chatgptArgs, "chatgpt open", ["--port", "--profile-dir", "--url"]);
      const opened = openChatGptBrowser({
        port: resolveCdpPort(readPortFlag(chatgptArgs, "--port")),
        profileDir: readFlag(chatgptArgs, "--profile-dir"),
        url: readChatGptBrowserUrlFlag(chatgptArgs)
      });
      await assertBrowserLaunchStayedAlive(opened);
      io.stdout(`Opened ChatGPT browser via ${opened.command}.`);
      io.stdout(`Profile: ${opened.profileDir}`);
      io.stdout(`Debug: http://127.0.0.1:${opened.port}`);
      return 0;
    }
    if (subcommand === "status") {
      assertOnlyOptions(chatgptArgs, "chatgpt status", ["--port"]);
      const status = await getChatGptBrowserStatus({ port: resolveCdpPort(readPortFlag(chatgptArgs, "--port")) });
      io.stdout(JSON.stringify(status, null, 2));
      return 0;
    }
    if (subcommand === "smoke") {
      assertOnlyOptions(chatgptArgs, "chatgpt smoke", ["--cwd", "--port", "--timeout-ms", "--source-cli"]);
      const targetCwd = resolveCwdFlag(io.cwd, chatgptArgs);
      const targetStore = new BridgeStore(targetCwd);
      const sourceCli = resolveOptionalFileFlag(io.cwd, chatgptArgs, "--source-cli");
      const port = resolveCdpPort(readPortFlag(chatgptArgs, "--port"));
      // 5 minutes: the smoke runs on the reasoning selection a send gets (Pro
      // unless the repo or PRODEX_DEFAULT_* names another), and on a high
      // effort the 90 s it had timed out (six watchdog reports on issue #4).
      const timeoutMs = readPositiveIntegerFlag(chatgptArgs, "--timeout-ms") ?? 300000;
      // Only the reasoning axes: a smoke never enters a project, so it cannot
      // land in someone's project chat. A config that cannot be read falls back
      // to the built-in selection rather than stopping the check of the browser.
      const smokeSelection = resolveSelectionAxes({
        explicit: {},
        defaults: await loadBrowserDefaults(targetCwd).catch(() => ({ ...BUILT_IN_BROWSER_SELECTION }))
      });
      const commandOptions = {
        ...(readFlag(chatgptArgs, "--cwd") ? { cwd: targetCwd } : {}),
        ...(readFlag(chatgptArgs, "--port") ? { port } : {})
      };
      const smokePrompt = `This is a one-time prodex smoke test. Reply exactly: ${PRO_BROWSER_SMOKE_TOKEN}`;
      const recordBlockedSmoke = async (
        summary: string,
        blocker: { code: string; message: string; retryable: boolean; next_step?: string },
        thread?: string
      ): Promise<string> => {
        const bundle = await buildDryRunBundle(targetCwd, { prompt: smokePrompt, files: [] });
        const task = await targetStore.createTask({
          source: "codex",
          title: "GPT Pro smoke",
          prompt: bundle.sendText,
          repo_id: "default",
          provenance: {
            adapter: "chatgpt-control",
            session_id: bundle.id,
            thread,
            warnings: []
          }
        });
        await targetStore.claimTask(task.id, "chatgpt-pro");
        await targetStore.completeTask(task.id, {
          status: "blocked",
          summary,
          commands: ["visible ChatGPT browser smoke"],
          blocker
        });
        await writeSessionBestEffort(
          targetStore,
          {
            id: bundle.id,
            direction: "codex_to_chatgpt",
            backend: "chatgpt-control",
            task_id: task.id,
            thread,
            status: "blocked",
            blocker,
            warnings: []
          },
          io
        );
        return task.id;
      };
      let result: Awaited<ReturnType<typeof sendChatGptPrompt>>;
      try {
        result = await withBrowserSendLock(0, (detail) => io.stderr(`progress: ${detail}`), () =>
          sendChatGptPrompt({
            port,
            prompt: smokePrompt,
            timeoutMs,
            // A fresh chat: without it the smoke prompt landed in whatever
            // conversation was open (measured 2026-10-08), which the daily
            // watchdog would do to someone's thread.
            newChat: true,
            ...(smokeSelection.model !== undefined ? { model: smokeSelection.model } : {}),
            ...(smokeSelection.proMode !== undefined ? { proMode: smokeSelection.proMode } : {}),
            ...(smokeSelection.effort !== undefined ? { effort: smokeSelection.effort } : {}),
            onProgress: createBrowserSendProgressPrinter(io.stderr)
          })
        );
      } catch (error) {
        const blocker = sourceAwareBrowserBlocker(browserSendBlockerFromError(error), sourceCli, commandOptions);
        const message = blocker.next_step ? `${blocker.message} Next: ${blocker.next_step}` : errorMessage(error);
        let taskId: string;
        try {
          taskId = await recordBlockedSmoke(message, blocker);
        } catch (recordError) {
          throw new Error(`${message} (also failed to record blocked smoke: ${errorMessage(recordError)})`);
        }
        throw new Error(formatBlockedConsultRecordedMessage(message, taskId, sourceCli, { cwd: targetCwd }));
      }
      if (result.answer.trim() !== PRO_BROWSER_SMOKE_TOKEN) {
        const message = `Pro browser smoke returned an unexpected answer. Expected exactly ${PRO_BROWSER_SMOKE_TOKEN}. Actual: ${firstLine(result.answer)}`;
        const blocker = {
          code: "smoke_token_mismatch",
          message,
          retryable: true,
          next_step: `Retry \`${formatBrowserSmokeCommand(sourceCli, commandOptions)}\` after selecting the intended Pro model, or inspect the visible ChatGPT answer.`
        };
        let taskId: string;
        try {
          taskId = await recordBlockedSmoke(message, blocker, result.url);
        } catch (recordError) {
          throw new Error(`${message} (also failed to record blocked smoke: ${errorMessage(recordError)})`);
        }
        throw new Error(formatBlockedConsultRecordedMessage(message, taskId, sourceCli, { cwd: targetCwd }));
      }
      io.stdout(JSON.stringify(result, null, 2));
      return 0;
    }
    throw legacyChatGptNamespaceError(subcommand);
}

export async function runProCommand(rest: string[], io: CliIO, runCliFn: RunCliFn): Promise<number> {
    const [subcommand, ...proArgs] = rest;
    if (!subcommand || isHelpSubcommand(subcommand)) {
      assertNoExtraArgs(proArgs, "pro help", 0);
      printProHelp(io.stdout);
      return 0;
    }
    if (subcommand === "ask") {
      if (
        printHelpIfRequested(proArgs, "pro ask", io.stdout, printProHelp, {
          valueFlags: [...ASK_PRO_PREVIEW_VALUE_FLAGS],
          booleanFlags: [...ASK_PRO_BOOLEAN_FLAGS],
          promptWords: true
        })
      ) {
        return 0;
      }
      parseAskProArgs(proArgs, ASK_PRO_PREVIEW_VALUE_FLAGS, "pro ask");
      if (hasAskProSendMode(proArgs)) {
        throw new Error("prodex pro ask is a dry-run preview. Use `prodex pro browser ask` for visible-browser sends.");
      }
      // Send-only flags have no effect on the dry-run bundle (which uses only the
      // prompt, --file, and --cwd) and their values were not even validated.
      // Reject them with guidance instead of silently ignoring them.
      const straySendFlag = [
        "--port",
        "--timeout-ms",
        "--busy-wait-ms",
        "--target-url",
        "--confirm-target",
        "--project",
        "--project-new",
        "--no-project",
        "--model",
        "--pro-mode",
        "--effort",
        "--new-chat",
        "--temporary",
        "--continue",
        "--continue-task",
        "--auto-login",
        "--no-auto-login"
        // Only before --: the words after it are the prompt, which may well
        // mention an option (found 2026-11-09: "what does --project do").
      ].find((flag) => (proArgs.includes("--") ? proArgs.slice(0, proArgs.indexOf("--")) : proArgs).includes(flag));
      if (straySendFlag) {
        throw new Error(`${straySendFlag} only applies when sending; \`prodex pro ask\` is a dry-run preview. Use \`prodex pro browser ask\` (or \`prodex ask\`) to send.`);
      }
      const hasDryRun = hasAskProDryRunMode(proArgs);
      try {
        return await runCliFn(["ask-pro", ...(hasDryRun ? [] : ["--dry-run"]), ...proArgs], io);
      } catch (error) {
        // Validation errors from the internal dispatch name ask-pro; present
        // them as the `pro ask` the user actually typed.
        if (error instanceof Error && /\bask-pro\b/.test(error.message)) {
          throw new Error(error.message.replace(/\bask-pro\b/g, "pro ask"), { cause: error });
        }
        throw error;
      }
    }
    if (subcommand === "browser") {
      const [browserSubcommand, ...browserArgs] = proArgs;
      if (!browserSubcommand || isHelpSubcommand(browserSubcommand)) {
        assertOnlyOptions(browserArgs, "pro browser help", ["--source-cli"]);
        const sourceCli = resolveOptionalFileFlag(io.cwd, browserArgs, "--source-cli");
        printProBrowserHelp(io.stdout, sourceCli);
        return 0;
      }
      if (browserSubcommand === "login") {
        if (
          printProBrowserHelpIfRequested(browserArgs, "pro browser login", io, {
            valueFlags: ["--cwd", "--profile-dir", "--port", "--url", "--source-cli", "--launch-timeout-ms", "--wait-timeout-ms"],
            booleanFlags: ["--dry-run", "--wait", "--no-wait", "--headed", "--headless", "--minimized", "--virtual-display", "--background", "--recover-visible"]
          })
        ) {
          return 0;
        }
        assertOnlyOptions(
          browserArgs,
          "pro browser login",
          ["--cwd", "--profile-dir", "--port", "--url", "--source-cli", "--launch-timeout-ms", "--wait-timeout-ms"],
          ["--dry-run", "--wait", "--no-wait", "--headed", "--headless", "--minimized", "--virtual-display", "--background", "--recover-visible"]
        );
        const background = browserArgs.includes("--background");
        const recoverVisible = browserArgs.includes("--recover-visible");
        if (recoverVisible && !browserArgs.includes("--headed")) {
          throw new Error("--recover-visible requires explicit --headed mode.");
        }
        if (recoverVisible && browserArgs.some((arg) => ["--headless", "--minimized", "--virtual-display", "--background"].includes(arg))) {
          throw new Error("--recover-visible cannot combine with --headless, --minimized, --virtual-display, or --background.");
        }
        if (background && browserArgs.some((arg) => ["--headed", "--headless", "--minimized", "--virtual-display", "--no-wait"].includes(arg))) {
          throw new Error("--background cannot combine with another window mode or --no-wait: it waits for login, then verifies the headless handoff.");
        }
        if (browserArgs.includes("--wait") && browserArgs.includes("--no-wait")) {
          throw new Error("pro browser login cannot combine --wait and --no-wait");
        }
        const loginUrl = readChatGptBrowserUrlFlag(browserArgs);
        const sourceCli = resolveOptionalFileFlag(io.cwd, browserArgs, "--source-cli");
        const targetCwd = readFlag(browserArgs, "--cwd") ? resolveCwdFlag(io.cwd, browserArgs) : undefined;
        const requestedProfileFlag = readFlag(browserArgs, "--profile-dir");
        const requestedProfileDir = requestedProfileFlag
          ? resolveBrowserProfileDirForLaunch(requestedProfileFlag)
          : undefined;
        const port = resolveCdpPort(readPortFlag(browserArgs, "--port"));
        const launchTimeoutMs = readPositiveIntegerFlag(browserArgs, "--launch-timeout-ms");
        const savedLaunch = await readLastBrowserLoginLaunch();
        // A saved launch belongs to a control port. Reusing its profile for a
        // different port would silently widen the existing custom-port rules.
        const savedLaunchForPort = savedLaunch?.port === port ? savedLaunch : undefined;
        const savedProfileDir = savedLaunchForPort?.profile_dir
          ? resolveBrowserProfileDirForLaunch(savedLaunchForPort.profile_dir)
          : undefined;
        const profileDir = requestedProfileDir ?? savedProfileDir;
        const windowModeOptions = {
          flags: background ? (savedLaunchForPort?.headless === true ? { headless: true } : { headed: true }) : {
            ...(browserArgs.includes("--headed") ? { headed: true } : {}),
            ...(browserArgs.includes("--headless") ? { headless: true } : {}),
            ...(browserArgs.includes("--virtual-display") ? { virtualDisplay: true } : {}),
            ...(browserArgs.includes("--minimized") ? { minimized: true } : {})
          },
          // Window mode is a user preference across launches; only the saved
          // profile and display identity are scoped to this resolved port.
          ...(savedLaunch ? { lastLogin: savedLaunch } : {})
        };
        let windowMode = resolveBrowserWindowMode({ ...windowModeOptions, forRelaunch: true });
        const commandOptions = {
          ...(targetCwd ? { cwd: targetCwd } : {}),
          ...(requestedProfileDir ? { profileDir: requestedProfileDir } : {}),
          ...(port !== DEFAULT_CDP_PORT ? { port } : {}),
          ...(readFlag(browserArgs, "--url") ? { url: loginUrl } : {}),
          ...(launchTimeoutMs !== undefined ? { launchTimeoutMs } : {})
        };
        if (browserArgs.includes("--dry-run")) {
          printBrowserLoginGuide(io.stdout, {
            opened: false,
            headless: windowMode.headless,
            virtualDisplay: windowMode.virtualDisplay,
            loginUrl,
            profileDir: profileDir ?? defaultChatGptProfileDir(),
            port,
            sourceCli,
            commandOptions,
            reusedProfile: savedProfileDir !== undefined
          });
          if (background) io.stdout("background: verify login, then hand the same profile to headless Chrome under the shared send lock. No prompt is sent.");
          if (recoverVisible) io.stdout(`recovery: preview only; no browser will be closed or opened. Run \`${formatVisibleAuthRecoveryCommand(sourceCli, { ...commandOptions, profileDir: profileDir ?? defaultChatGptProfileDir(), port })}\` to perform the guarded switch.`);
          return 0;
        }
        // If the dedicated Chrome is already reachable on this port, do NOT spawn
        // again: Chrome's singleton would just open ANOTHER window (the recurring
        // "extra windows" problem, which then blocks sends as
        // ambiguous_chatgpt_tabs). Reuse the running instance instead.
        const alreadyRunning = (await getChatGptBrowserStatus({ port })).reachable;
        if (alreadyRunning) windowMode = resolveBrowserWindowMode(windowModeOptions);
        if (background && alreadyRunning) {
          const { getDedicatedBrowserHeadlessMode } = await import("./browser-handoff.js");
          windowMode = { headless: getDedicatedBrowserHeadlessMode({ port, profileDir: profileDir ?? defaultChatGptProfileDir() }), virtualDisplay: false, minimized: false };
        }
        const headless = windowMode.headless;
        const wantsVirtualDisplay = windowMode.virtualDisplay;
        if (alreadyRunning) {
          if (
            requestedProfileDir &&
            savedProfileDir &&
            requestedProfileDir !== savedProfileDir
          ) {
            throw new Error(
              `A ChatGPT browser is already running on port ${port} with profile ${savedProfileDir}; a different profile was requested. Close the existing browser yourself, then rerun with the intended profile.`
            );
          }
          if (recoverVisible) {
            return completeVisibleAuthRecovery(io, {
              port,
              profileDir: profileDir ?? defaultChatGptProfileDir(),
              sourceCli,
              commandOptions,
              shouldWait: !browserArgs.includes("--no-wait") && (browserArgs.includes("--wait") || io.isInteractive === true),
              timeoutMs: readPositiveIntegerFlag(browserArgs, "--wait-timeout-ms") ?? 300_000
            });
          }
          // One Chrome profile cannot serve a headed and a headless instance at
          // once, and reusing the running one would silently ignore the
          // requested mode. Say so instead of pretending the switch took.
          const runningHeadless = background ? headless : savedLaunchForPort ? savedLaunchForPort.headless === true : undefined;
          if (runningHeadless !== undefined && runningHeadless !== headless) {
            throw new Error(
              `A ${runningHeadless ? "headless" : "headed"} ChatGPT browser is already running on port ${port}, but ${headless ? "headless" : "headed"} was requested. Close the existing browser yourself, then rerun; prodex will not end it.`
            );
          }
          // Same for the display: a browser already on your desktop cannot be
          // moved onto a virtual display by reusing it, and silently reusing
          // it would leave the window exactly where the user asked it not to be.
          const runningVirtual = savedLaunchForPort ? savedLaunchForPort.virtual_display !== undefined : undefined;
          if (runningVirtual !== undefined && runningVirtual !== wantsVirtualDisplay) {
            throw new Error(
              `A ChatGPT browser is already running on port ${port} on ${runningVirtual ? "a virtual display" : "your desktop"}, but ${wantsVirtualDisplay ? "a virtual display" : "your desktop"} was requested. Close the existing browser yourself, then rerun; prodex will not end it.`
            );
          }
          if (savedLaunchForPort?.minimized === true && !windowMode.minimized) {
            throw new Error(
              `A minimized ChatGPT browser is already running on port ${port}, but a visible headed browser was requested. Close the existing browser yourself, then rerun with --headed; prodex will not end it or pretend the minimized window was restored.`
            );
          }
        }
        if (recoverVisible) {
          throw new Error(`--recover-visible requires a running headless ChatGPT browser on port ${port}; no browser was launched.`);
        }
        // Allocate/rejoin a display only for a new browser. An already-running
        // virtual browser owns its saved display identity and needs no new X
        // server just because login was invoked again.
        const virtualDisplay = wantsVirtualDisplay && !alreadyRunning
          ? await ensureVirtualDisplay(
              savedLaunchForPort?.virtual_display !== undefined
                ? { displayNumber: savedLaunchForPort.virtual_display }
                : {}
            )
          : undefined;
        // A wedged browser is unreachable, so without this login would launch a
        // second Chrome onto the same profile and leave the first one burning
        // CPU - the same mistake the unattended recovery path made. Checked
        // here, after the arguments are validated, so a bad flag still reports
        // as a bad flag.
        if (!alreadyRunning) {
          const wedgedPids = findWedgedBrowser({ port, ...(profileDir ? { profileDir } : {}) });
          if (wedgedPids.length > 0) {
            const wedgedBlocker = wedgedBrowserBlocker(wedgedPids, port);
            throw new Error(`${wedgedBlocker.message} ${wedgedBlocker.next_step}`);
          }
        }
        const opened: Pick<ChatGptBrowserLaunch, "profileDir" | "port"> = alreadyRunning
          ? { profileDir: profileDir ?? defaultChatGptProfileDir(), port }
          : openChatGptBrowser({
              port,
              profileDir,
              url: loginUrl,
              // Pass false too: openChatGptBrowser otherwise consults the env
              // again and can resurrect a mode the shared resolver disabled.
              headless,
              ...(virtualDisplay ? { virtualDisplay: { displayNumber: virtualDisplay.displayNumber, xauthority: virtualDisplay.xauthority } } : {})
            });
        if (!alreadyRunning) {
          await assertBrowserLaunchStayedAlive(opened as ChatGptBrowserLaunch, launchTimeoutMs);
        }
        // Remember this launch so ask auto-recovery reuses the same profile
        // AND the same window mode.
        // Minimize BEFORE recording, so the record reflects what actually
        // happened (a desktop that hides minimized windows gets restored and
        // recorded as a normal window).
        let minimized = false;
        let minimizeNote: string | undefined;
        if (windowMode.minimized && !headless) {
          try {
            const outcome = await minimizeChatGptWindow({ port: opened.port });
            minimized = outcome.minimized;
            minimizeNote = outcome.minimized
              ? "window: minimized out of the way - the tab still reads visible, so consults keep working."
              : `window: this desktop reports a minimized window as ${outcome.visibilityState}, and prodex will not send into a tab it cannot read - the window was restored. Keep it open behind your editor instead.`;
          } catch (error) {
            minimizeNote = `window: could not minimize (${errorMessage(error)}); leaving it as it is.`;
          }
        }
        // A reused browser with neither an explicit nor saved profile is
        // reachable, but its actual profile cannot be inferred from the port.
        // Do not overwrite a useful launch record with an invented default.
        if (!alreadyRunning || profileDir) {
          await recordBrowserLoginLaunch({
            profile_dir: opened.profileDir,
            port: opened.port,
            headless,
            minimized,
            // A blocked background handoff must not make a temporary auth window permanent.
            ...(alreadyRunning && savedLaunchForPort?.resume_headless === true &&
              (background || (!Object.values(windowModeOptions.flags).some((value) => typeof value === "boolean") &&
                !["PRODEX_HEADLESS", "PRODEX_VIRTUAL_DISPLAY", "PRODEX_MINIMIZE_WINDOW"].some((key) => (process.env[key] ?? "").trim() !== "")))
              ? { resume_headless: true } : {}),
            ...(virtualDisplay
              ? { virtual_display: virtualDisplay.displayNumber }
              : wantsVirtualDisplay && savedLaunchForPort?.virtual_display !== undefined
                ? { virtual_display: savedLaunchForPort.virtual_display }
                : {})
          });
        }
        const virtualDisplayNumber = virtualDisplay?.displayNumber ?? savedLaunchForPort?.virtual_display;
        if (wantsVirtualDisplay && virtualDisplayNumber !== undefined) {
          io.stdout(
            `window: none - running on virtual display :${virtualDisplayNumber}${virtualDisplay?.startedNow ? " (started now)" : " (reused)"}.`
          );
        }
        printBrowserLoginGuide(io.stdout, {
          opened: !alreadyRunning,
          reused: alreadyRunning,
          headless,
          virtualDisplay: wantsVirtualDisplay,
          loginUrl,
          profileDir: opened.profileDir,
          port: opened.port,
          sourceCli,
          commandOptions,
          reusedProfile: savedProfileDir !== undefined
        });
        if (minimizeNote) io.stdout(minimizeNote);
        if (background && !headless) io.stdout("background: keep this window open until login is ready; prodex will close the idle dedicated browser and verify the same profile headless.");
        if (headless) {
          // Nobody can sign in to a window that does not exist, so a headless
          // launch is only useful when the profile is already logged in.
          // Verify it here (bounded, no human to wait for) instead of letting
          // the first consult fail with a confusing not-logged-in blocker.
          const headlessWaitMs = readPositiveIntegerFlag(browserArgs, "--wait-timeout-ms") ?? 30_000;
          const visibleRecoveryCommand = formatVisibleAuthRecoveryCommand(sourceCli, { ...commandOptions, profileDir: opened.profileDir, port: opened.port });
          const headlessReady = await waitForChatGptLoginReady(io.stderr, {
            port: opened.port,
            timeoutMs: headlessWaitMs,
            windowMode,
            headedLoginCommand: formatHeadedBrowserLoginCommand(sourceCli, commandOptions),
            headlessRecoveryCommand: visibleRecoveryCommand
          });
          if (!headlessReady) {
            // A challenge is not evidence of a lost login. Report the observed
            // blocker without promising that another login fixes it.
            const finalStatus = await getChatGptBrowserStatus({ port: opened.port, timeoutMs: 5_000 }).catch(() => undefined);
            const challenged = finalStatus?.blocker?.code === "cloudflare_check";
            const visibleStep = needsVisibleAuthRecovery(finalStatus?.blocker?.code)
              ? `Run \`${visibleRecoveryCommand}\` for a visible interactive check.`
              : `Follow the reported readiness or limit step. ${manualVisibleInspectionStep(formatHeadedBrowserLoginCommand(sourceCli, { ...commandOptions, profileDir: opened.profileDir, port: opened.port }))}`;
            io.stdout("");
            io.stdout(
              challenged
                ? `headless: Cloudflare challenged this headless browser and ChatGPT did not become ready. Run \`${visibleRecoveryCommand}\` for a visible interactive check. This does not prove that the saved login was lost.`
                : `headless: readiness was not confirmed (${finalStatus?.blocker?.code ?? "not_ready"}). This does not prove that the saved login was lost. ${visibleStep}`
            );
            return 1;
          }
          if (background) {
            const { getDedicatedBrowserHeadlessMode } = await import("./browser-handoff.js");
            if (!getDedicatedBrowserHeadlessMode({ port: opened.port, profileDir: opened.profileDir })) throw new Error("The browser is not actually headless; background readiness was not confirmed.");
            io.stdout("background: READY - the saved login works headless. Later consults reuse this mode.");
          }
          io.stdout("headless: signed-in session confirmed - consults will run with no visible window.");
          return 0;
        }
        // Guided wait: interactive terminals walk the user to a verified READY
        // state instead of returning while login is still unfinished. Scripts
        // and agents (non-TTY) keep the immediate return unless --wait is
        // passed; --no-wait always skips.
        const shouldWaitForReady =
          background || (!browserArgs.includes("--no-wait") && (browserArgs.includes("--wait") || io.isInteractive === true));
        if (!shouldWaitForReady) return 0;
        const waitTimeoutMs = readPositiveIntegerFlag(browserArgs, "--wait-timeout-ms") ?? 300_000;
        const ready = await waitForChatGptLoginReady(io.stderr, {
          port: opened.port,
          timeoutMs: waitTimeoutMs,
          windowMode,
          headedLoginCommand: formatHeadedBrowserLoginCommand(sourceCli, commandOptions)
        });
        if (ready && background) {
          return completeBackgroundBrowserLogin(io, {
            port: opened.port,
            profileDir: opened.profileDir,
            timeoutMs: readPositiveIntegerFlag(browserArgs, "--wait-timeout-ms") ?? 30_000,
            headedLoginCommand: formatHeadedBrowserLoginCommand(sourceCli, commandOptions),
            headlessRecoveryCommand: formatVisibleAuthRecoveryCommand(sourceCli, { ...commandOptions, profileDir: opened.profileDir, port: opened.port })
          });
        }
        return ready ? 0 : 1;
      }
      if (browserSubcommand === "ask") {
        if (
          printProBrowserHelpIfRequested(browserArgs, "pro browser ask", io, {
            valueFlags: [...ASK_PRO_VALUE_FLAGS],
            booleanFlags: [...ASK_PRO_BOOLEAN_FLAGS],
            promptWords: true
          })
        ) {
          return 0;
        }
        if (hasAskProDryRunMode(browserArgs) && hasAskProSendMode(browserArgs)) {
          throw new Error("ask-pro cannot combine --dry-run and --send");
        }
        if (hasAskProDryRunMode(browserArgs)) {
          throw new Error("prodex pro browser ask is an explicit visible-browser send. Use `prodex pro ask` for dry-run previews.");
        }
        const hasMode = hasAskProMode(browserArgs);
        try {
          return await runCliFn(["ask-pro", ...(hasMode ? [] : ["--send"]), ...browserArgs], { ...io, allowAskProBrowserSend: true });
        } catch (error) {
          // Validation errors from the internal dispatch name ask-pro, which
          // the user never typed - present them as pro browser ask.
          if (error instanceof Error && /\bask-pro\b/.test(error.message)) {
            throw new Error(error.message.replace(/\bask-pro\b/g, "pro browser ask"), { cause: error });
          }
          throw error;
        }
      }
      if (browserSubcommand === "open" || browserSubcommand === "status" || browserSubcommand === "doctor") {
        throw new Error(
          `Use \`prodex pro browser ${legacyBrowserSubcommandReplacement(browserSubcommand)}\` for explicit browser automation.`
        );
      }
      if (browserSubcommand === "smoke") {
        if (printProBrowserHelpIfRequested(browserArgs, "pro browser smoke", io, { valueFlags: ["--cwd", "--port", "--timeout-ms", "--source-cli"] })) return 0;
        return runCliFn(["chatgpt", browserSubcommand, ...browserArgs], io);
      }
      if (browserSubcommand === "check") {
        if (printProBrowserHelpIfRequested(browserArgs, "pro browser check", io, { valueFlags: ["--cwd", "--port", "--timeout-ms", "--source-cli"] })) return 0;
        assertOnlyOptions(browserArgs, "pro browser check", ["--cwd", "--port", "--timeout-ms", "--source-cli"]);
        const targetCwd = resolveCwdFlag(io.cwd, browserArgs);
        readPortFlag(browserArgs, "--port");
        readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        const healthy = await printProductCheck(new BridgeStore(targetCwd), io, browserArgs, targetCwd);
        return healthy ? 0 : 1;
      }
      if (browserSubcommand === "models") {
        // --cwd is accepted (and ignored) for uniformity with the other pro
        // browser subcommands: an agent that passes --cwd on every prodex call
        // should not get "Unknown option" on a repo-independent sidebar read.
        if (printProBrowserHelpIfRequested(browserArgs, "pro browser models", io, { valueFlags: ["--cwd", "--port", "--timeout-ms", "--source-cli"] })) return 0;
        assertOnlyOptions(browserArgs, "pro browser models", ["--cwd", "--port", "--timeout-ms", "--source-cli"]);
        const modelsSourceCli = resolveOptionalFileFlag(io.cwd, browserArgs, "--source-cli");
        // Parse flags OUTSIDE the browser-error adapter: a flag-validation
        // error is a usage error, not a browser blocker.
        const modelsPort = readPortFlag(browserArgs, "--port");
        const modelsTimeoutMs = readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        // Port-awareness must reflect the RESOLVED port (PRODEX_CDP_PORT env
        // included), not just the raw --port flag.
        const modelsResolvedPort = resolveCdpPort(modelsPort);
        let listed: Awaited<ReturnType<typeof listChatGptModelOptions>>;
        try {
          // Reading the ladder WALKS the slider, so it must not interleave with
          // a send: two processes driving one browser is how a listing ended up
          // changing the model a consult was about to use. Waits for a send in
          // flight rather than barging in.
          listed = await withBrowserSendLock(
            modelsTimeoutMs ?? 60_000,
            (detail) => io.stderr(`progress: ${detail}`),
            () =>
              listChatGptModelOptions({
                port: modelsPort,
                timeoutMs: modelsTimeoutMs
              })
          );
        } catch (error) {
          // Keep the next step actionable for a custom port: the raw blocker
          // suggests the default-port login command, which would not fix a
          // 9444-style setup.
          const blocker = sourceAwareBrowserBlocker(browserSendBlockerFromError(error), modelsSourceCli, {
            ...(modelsResolvedPort !== DEFAULT_CDP_PORT ? { port: modelsResolvedPort } : {})
          });
          throw new Error(blocker.next_step ? `${blocker.message} Next: ${blocker.next_step}` : errorMessage(error));
        }
        if (listed.surface) {
          io.stdout(`Read from ChatGPT's ${listed.surface} surface. Chat and Work have different pickers - only one of them offers Pro.`);
        }
        io.stdout("Model menu options in the visible ChatGPT tab (read-only; nothing was selected):");
        for (const option of listed.options) {
          io.stdout(formatModelMenuOption(option));
        }
        if (listed.effortSteps) {
          io.stdout("");
          // One slider walks a ladder of model-and-effort pairs, so the same
          // effort name appears at more than one rung with a different model
          // behind it. Printing bare names hid that.
          io.stdout("Power slider on this account (the slider was walked and put back):");
          const rungs = listed.effortSteps.rungs;
          const width = String(rungs.length).length;
          for (const rung of rungs) {
            const here = rung.effort === listed.effortSteps.current ? "*" : " ";
            const step = String(rung.position + 1).padStart(width, " ");
            io.stdout(`${here} ${step}/${rungs.length}  ${rung.model ?? "?"}  -  ${rung.effort}`);
          }
          io.stdout("Each row is one position of that single slider: it sets the model and the effort together, so they cannot be chosen apart. The list is complete - the slider shows one position at a time, so reading it any other way sees only the current one.");
        } else {
          io.stdout("An arrow shows what that row is set to now; --model / --effort reach into those submenus (e.g. --model Pro).");
        }
        return 0;
      }
      if (browserSubcommand === "projects") {
        // --cwd is accepted (and ignored) for uniformity with the other pro
        // browser subcommands (see models above).
        if (printProBrowserHelpIfRequested(browserArgs, "pro browser projects", io, { valueFlags: ["--cwd", "--port", "--timeout-ms", "--source-cli"] })) return 0;
        assertOnlyOptions(browserArgs, "pro browser projects", ["--cwd", "--port", "--timeout-ms", "--source-cli"]);
        const projectsSourceCli = resolveOptionalFileFlag(io.cwd, browserArgs, "--source-cli");
        const projectsPort = readPortFlag(browserArgs, "--port");
        const projectsTimeoutMs = readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        const projectsResolvedPort = resolveCdpPort(projectsPort);
        let listed: Awaited<ReturnType<typeof listChatGptSidebarProjects>>;
        try {
          listed = await listChatGptSidebarProjects({ port: projectsPort, timeoutMs: projectsTimeoutMs });
        } catch (error) {
          const blocker = sourceAwareBrowserBlocker(browserSendBlockerFromError(error), projectsSourceCli, {
            ...(projectsResolvedPort !== DEFAULT_CDP_PORT ? { port: projectsResolvedPort } : {})
          });
          throw new Error(blocker.next_step ? `${blocker.message} Next: ${blocker.next_step}` : errorMessage(error));
        }
        if (listed.projects.length === 0) {
          io.stdout("No projects visible in the ChatGPT sidebar (read-only check).");
          io.stdout("If you expect projects, open the sidebar's Projects section once in the visible browser, then retry.");
          return 0;
        }
        io.stdout("ChatGPT sidebar projects (read-only; exact names as rendered):");
        // The rendered sidebar can lag reality - it still showed a project that
        // had just been deleted - so print the account's own listing when it is
        // readable, and its ids, which `project-delete --id` needs to tell two
        // projects of the same name apart.
        const withIds = await listChatGptProjectsWithIds({
          ...(projectsPort !== undefined ? { port: projectsPort } : {}),
          ...(projectsTimeoutMs !== undefined ? { timeoutMs: projectsTimeoutMs } : {})
        }).catch(() => []);
        if (withIds.length > 0) for (const project of withIds) io.stdout(`  ${project.name}   ${project.id}`);
        else for (const name of listed.projects) io.stdout(`  ${name}`);
        io.stdout("Use with `pro browser ask --project \"<name>\"` or pin one with `prodex setup --project \"<name>\"`.");
        return 0;
      }
      if (browserSubcommand === "recover") {
        if (printProBrowserHelpIfRequested(browserArgs, "pro browser recover", io, { valueFlags: ["--cwd", "--port", "--timeout-ms", "--target-url", "--request-id", "--source-cli"] })) return 0;
        assertOnlyOptions(browserArgs, "pro browser recover", ["--cwd", "--port", "--timeout-ms", "--target-url", "--request-id", "--source-cli"]);
        const recoverCwd = resolveCwdFlag(io.cwd, browserArgs);
        const recoverSourceCli = resolveOptionalFileFlag(io.cwd, browserArgs, "--source-cli");
        const targetUrl = readFlag(browserArgs, "--target-url");
        if (!targetUrl) {
          throw new Error(
            "pro browser recover requires --target-url <thread-url> - the ChatGPT conversation URL whose finished answer to recover (e.g. the thread from a send_timeout blocker)."
          );
        }
        // Checked here, before the send lock and the navigation it guards, and
        // outside the catch below that dresses errors as browser failures.
        normalizeChatGptThreadUrl(targetUrl);
        const recoverPort = readPortFlag(browserArgs, "--port");
        const recoverTimeoutMs = readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        const recoverRequestIdRaw = readFlag(browserArgs, "--request-id");
        const recoverRequestId = recoverRequestIdRaw === undefined
          ? undefined
          : validatedProdexRequestId(recoverRequestIdRaw, "--request-id");
        const recoverResolvedPort = resolveCdpPort(recoverPort);
        let consult: Awaited<ReturnType<typeof recoverChatGptAnswerFromThread>>;
        try {
          // Recovery NAVIGATES the tab to the thread it is reading. Doing that
          // under a send in flight walks the browser off the conversation that
          // send is streaming into, which is the consult it would destroy - and
          // recovery is exactly what gets run after a send appears to hang, so
          // the two meeting is a when rather than an if.
          consult = await withBrowserSendLock(
            recoverTimeoutMs ?? 60_000,
            (detail) => io.stderr(`progress: ${detail}`),
            () => recoverChatGptAnswerFromThread({
              port: recoverPort,
              targetUrl,
              timeoutMs: recoverTimeoutMs,
              ...(recoverRequestId ? { requestId: recoverRequestId } : {})
            })
          );
        } catch (error) {
          const blocker = sourceAwareBrowserBlocker(browserSendBlockerFromError(error), recoverSourceCli, {
            ...(recoverResolvedPort !== DEFAULT_CDP_PORT ? { port: recoverResolvedPort } : {})
          });
          throw new Error(blocker.next_step ? `${blocker.message} Next: ${blocker.next_step}` : errorMessage(error));
        }
        // Record the recovered answer as a done consult so `pro latest` re-prints it.
        const recoverStore = new BridgeStore(recoverCwd);
        const recoveredTask = await recoverStore.createTask({
          source: "codex",
          title: "GPT Pro consult (recovered)",
          prompt: `Recovered answer from ${consult.url}`,
          repo_id: "default",
          files: [],
          provenance: { adapter: "chatgpt-control", thread: consult.url, warnings: [] }
        });
        const recoveredArtifactText = formatProConsultArtifact(consult);
        let recoveredArtifactPath: string | undefined;
        try {
          recoveredArtifactPath = await recoverStore.writeArtifactText(
            `.bridge/artifacts/pro-consults/${recoveredTask.id}.md`,
            recoveredArtifactText
          );
        } catch (error) {
          io.stderr(`answer_artifact_warning: ${errorMessage(error)}`);
        }
        for (const warning of consult.warnings) io.stderr(warning);
        if (consult.requestId) io.stderr(`request_id: ${consult.requestId}`);
        if (consult.requestVerified !== undefined) io.stderr(`request_verified: ${consult.requestVerified ? "yes" : "no"}`);
        await recoverStore.completeTask(recoveredTask.id, {
          status: "done",
          summary: consult.answer,
          artifacts: recoveredArtifactPath
            ? [{ path: recoveredArtifactPath, role: "result", bytes: Buffer.byteLength(recoveredArtifactText, "utf8") }]
            : [],
          commands: ["recovered ChatGPT answer from thread"],
          warnings: consult.warnings,
          provenance: { thread: consult.url, warnings: consult.warnings }
        });
        io.stdout(`${recoveredTask.id}\tdone\t${consult.url}`);
        io.stdout("");
        io.stdout(consult.answer);
        io.stderr(`recovered: answer saved to .bridge; re-print with \`prodex pro latest --cwd ${recoverCwd}\``);
        return 0;
      }
      if (browserSubcommand === "reset") {
        if (
          printProBrowserHelpIfRequested(browserArgs, "pro browser reset", io, {
            valueFlags: ["--port", "--profile-dir", "--source-cli"],
            booleanFlags: ["--confirm"]
          })
        ) {
          return 0;
        }
        assertOnlyOptions(browserArgs, "pro browser reset", ["--port", "--profile-dir", "--source-cli"], ["--confirm"]);
        const resetPort = readPortFlag(browserArgs, "--port");
        const resetProfileDir = readFlag(browserArgs, "--profile-dir");
        const reachable = (await getChatGptBrowserStatus({ ...(resetPort !== undefined ? { port: resetPort } : {}), timeoutMs: 2_000 }))
          .reachable;
        const pids = findWedgedBrowser({
          ...(resetPort !== undefined ? { port: resetPort } : {}),
          ...(resetProfileDir ? { profileDir: resetProfileDir } : {})
        });
        if (pids.length === 0) {
          io.stdout("No browser launched by prodex is running; nothing to reset.");
          return 0;
        }
        // A browser that still answers is doing its job - ending it would take
        // an in-flight consult with it.
        if (reachable) {
          io.stdout(`The dedicated browser is running and answering (pid ${pids.join(", ")}). Nothing was ended.`);
          io.stdout("Close it yourself if you meant to, or run this again once it stops responding.");
          return 0;
        }
        if (!browserArgs.includes("--confirm")) {
          io.stdout(`Would end the wedged browser: pid ${pids.join(", ")}.`);
          io.stdout("It is not answering its control port, so nothing in flight is lost; the profile and login stay on disk.");
          io.stdout("Nothing was ended. Re-run with --confirm to go ahead.");
          return 0;
        }
        const outcome = await endWedgedBrowser(pids);
        if (outcome.ended.length > 0) io.stdout(`ended wedged browser: pid ${outcome.ended.join(", ")}`);
        if (outcome.failed.length > 0) io.stdout(`could not end: pid ${outcome.failed.join(", ")} (try again from the account that started it)`);
        io.stdout("Run `prodex pro browser login` to start a fresh one; it reuses the same profile.");
        return 0;
      }
      if (browserSubcommand === "chats") {
        if (printProBrowserHelpIfRequested(browserArgs, "pro browser chats", io, { valueFlags: ["--port", "--timeout-ms", "--limit", "--source-cli"] })) return 0;
        assertOnlyOptions(browserArgs, "pro browser chats", ["--port", "--timeout-ms", "--limit", "--source-cli"]);
        const chatsPort = readPortFlag(browserArgs, "--port");
        const chatsTimeoutMs = readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        const chatsLimit = readPositiveIntegerFlag(browserArgs, "--limit");
        const chats = await listRecentChatGptConversations({
          ...(chatsPort !== undefined ? { port: chatsPort } : {}),
          ...(chatsTimeoutMs !== undefined ? { timeoutMs: chatsTimeoutMs } : {}),
          ...(chatsLimit !== undefined ? { limit: chatsLimit } : {})
        });
        if (chats.length === 0) {
          io.stdout("No recent conversations were readable.");
          return 0;
        }
        io.stdout("Recent ChatGPT conversations (newest first):");
        for (const chat of chats) io.stdout(`  ${chat.title}   ${chat.id}`);
        io.stdout("Delete one with `pro browser chat-delete --id <id> --confirm-delete`.");
        return 0;
      }
      if (browserSubcommand === "chat-delete") {
        if (
          printProBrowserHelpIfRequested(browserArgs, "pro browser chat-delete", io, {
            valueFlags: ["--port", "--timeout-ms", "--title", "--id", "--limit", "--source-cli"],
            booleanFlags: ["--confirm-delete"]
          })
        ) {
          return 0;
        }
        assertOnlyOptions(
          browserArgs,
          "pro browser chat-delete",
          ["--port", "--timeout-ms", "--title", "--id", "--limit", "--source-cli"],
          ["--confirm-delete"]
        );
        const chatDeletePort = readPortFlag(browserArgs, "--port");
        const chatDeleteTimeoutMs = readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        const chatDeleteLimit = readPositiveIntegerFlag(browserArgs, "--limit");
        const chats = await listRecentChatGptConversations({
          ...(chatDeletePort !== undefined ? { port: chatDeletePort } : {}),
          ...(chatDeleteTimeoutMs !== undefined ? { timeoutMs: chatDeleteTimeoutMs } : {}),
          limit: chatDeleteLimit ?? 40
        });
        const chatTarget = resolveConversationToDelete(chats, {
          ...(readFlag(browserArgs, "--title") !== undefined ? { title: readFlag(browserArgs, "--title")! } : {}),
          ...(readFlag(browserArgs, "--id") !== undefined ? { id: readFlag(browserArgs, "--id")! } : {})
        });
        if (!chatTarget.ok) throw new Error(chatTarget.reason);
        if (!browserArgs.includes("--confirm-delete")) {
          io.stdout(`Would delete the conversation "${chatTarget.title}" (${chatTarget.id}).`);
          io.stdout("Nothing was deleted. Re-run with --confirm-delete to go ahead.");
          return 0;
        }
        await deleteChatGptConversation({
          conversationId: chatTarget.id,
          ...(chatDeletePort !== undefined ? { port: chatDeletePort } : {}),
          ...(chatDeleteTimeoutMs !== undefined ? { timeoutMs: chatDeleteTimeoutMs } : {})
        });
        io.stdout(`deleted conversation "${chatTarget.title}" (${chatTarget.id})`);
        return 0;
      }
      if (browserSubcommand === "project-delete") {
        if (
          printProBrowserHelpIfRequested(browserArgs, "pro browser project-delete", io, {
            valueFlags: ["--cwd", "--port", "--timeout-ms", "--name", "--id", "--source-cli"],
            booleanFlags: ["--confirm-delete"]
          })
        ) {
          return 0;
        }
        assertOnlyOptions(
          browserArgs,
          "pro browser project-delete",
          ["--cwd", "--port", "--timeout-ms", "--name", "--id", "--source-cli"],
          ["--confirm-delete"]
        );
        const deletePort = readPortFlag(browserArgs, "--port");
        const deleteTimeoutMs = readPositiveIntegerFlag(browserArgs, "--timeout-ms");
        const projects = await listChatGptProjectsWithIds({
          ...(deletePort !== undefined ? { port: deletePort } : {}),
          ...(deleteTimeoutMs !== undefined ? { timeoutMs: deleteTimeoutMs } : {})
        });
        const target = resolveProjectToDelete(projects, {
          ...(readFlag(browserArgs, "--name") !== undefined ? { name: readFlag(browserArgs, "--name")! } : {}),
          ...(readFlag(browserArgs, "--id") !== undefined ? { id: readFlag(browserArgs, "--id")! } : {})
        });
        if (!target.ok) throw new Error(target.reason);
        // Deleting a project is not undoable from here, so the default is a
        // preview: say exactly what would go, and delete nothing. The browser
        // layer does not automate deletion at all, so the preview must not
        // promise that --confirm-delete would carry it out - it used to, and
        // the confirmed run then failed as unsupported.
        if (!browserArgs.includes("--confirm-delete")) {
          io.stdout(`Deleting project "${target.name}" (${target.id}) would remove everything filed under it.`);
          io.stdout("Nothing was deleted. prodex does not delete projects itself: delete it from its menu in the ChatGPT UI.");
          return 0;
        }
        await deleteChatGptProject({
          projectId: target.id,
          ...(deletePort !== undefined ? { port: deletePort } : {}),
          ...(deleteTimeoutMs !== undefined ? { timeoutMs: deleteTimeoutMs } : {})
        });
        io.stdout(`deleted project "${target.name}" (${target.id})`);
        return 0;
      }
      throw unknownSubcommandError("pro browser", browserSubcommand, [
        "login",
        "ask",
        "smoke",
        "check",
        "models",
        "projects",
        "project-delete",
        "chats",
        "chat-delete",
        "reset",
        "recover"
      ]);
    }
    if (subcommand === "open" || subcommand === "status" || subcommand === "smoke" || subcommand === "check" || subcommand === "doctor") {
      // Point at a subcommand that EXISTS: `pro status` used to say "use `pro
      // browser status`", which itself errors with "use `pro browser check`" -
      // a two-hop dead end that made an agent abandon the diagnosis.
      throw new Error(`Use \`prodex pro browser ${legacyBrowserSubcommandReplacement(subcommand)}\` for explicit browser automation.`);
    }
    if (subcommand === "blockers") {
      if (printHelpIfRequested(proArgs, "pro blockers", io.stdout, printProHelp, { valueFlags: ["--cwd", "--since", "--limit"], booleanFlags: ["--json"] })) return 0;
      assertOnlyOptions(proArgs, "pro blockers", ["--cwd", "--since", "--limit"], ["--json"]);
      const scopedToOneRepo = readFlag(proArgs, "--cwd") !== undefined;
      // Default to every bridge root: the failures are spread across the repos
      // consults were run from, and `pro list` already covers just this one.
      const roots = scopedToOneRepo ? [resolveCwdFlag(io.cwd, proArgs)] : await readBridgeRoots();
      const since = readSinceFlag(proArgs);
      const limit = readPositiveIntegerFlag(proArgs, "--limit") ?? 10;
      const consults: BlockerConsult[] = [];
      let readable = 0;
      for (const root of roots) {
        try {
          const results = await new BridgeStore(root).listResultsReadOnly();
          readable += 1;
          for (const result of results) {
            if (!result.task_id.includes("gpt-pro-consult")) continue;
            consults.push({
              repo: path.basename(root),
              createdAt: result.created_at,
              ...(result.blocker ? { blocker: reclassifyRecordedBlocker(result.blocker) } : {})
            });
          }
        } catch (error) {
          // A bare catch here turned one corrupt record into "No consults
          // recorded in this repo." with rc=0 (found 2026-11-09). A deleted
          // root does not get here: it reads as empty or is not listed. The
          // repo asked for fails with the record's own advice; across every
          // root, the rest are still reported and this one is named.
          if (scopedToOneRepo) throw error;
          io.stderr(`blockers_warning: skipped ${root}: ${errorMessage(error)}`);
        }
      }
      const report = buildBlockerReport({
        consults,
        roots: readable,
        ...(since ? { since } : {}),
        limit
      });
      if (proArgs.includes("--json")) {
        io.stdout(JSON.stringify(report, null, 2));
        return 0;
      }
      io.stdout(formatBlockerReport(report, { since, scopedToOneRepo }));
      return 0;
    }
    if (subcommand === "list") {
      if (printHelpIfRequested(proArgs, "pro list", io.stdout, printProHelp, { valueFlags: ["--cwd", "--source-cli"], booleanFlags: ["--json"] })) return 0;
      assertOnlyOptions(proArgs, "pro list", ["--cwd", "--source-cli"], ["--json"]);
      const targetCwd = resolveCwdFlag(io.cwd, proArgs);
      const targetStore = new BridgeStore(targetCwd);
      const sourceCli = resolveOptionalFileFlag(io.cwd, proArgs, "--source-cli");
      const answerOptions = { cwd: readFlag(proArgs, "--cwd") ? targetCwd : undefined };
      const consults = await listConsultListEntries(targetStore);
      if (proArgs.includes("--json")) {
        // Structured mirror of the human tab output, for agents (empty = valid []).
        const items = consults.map((entry) =>
          entry.kind === "untrusted"
            ? {
                task_id: entry.task.id,
                status: "untrusted",
                summary: sourceAwareResultMessage(errorMessage(entry.error), sourceCli, answerOptions)
              }
            : {
                task_id: entry.consult.task.id,
                status: entry.consult.result.status,
                summary: formatProListSummary(entry.consult, sourceCli, answerOptions)
              }
        );
        io.stdout(JSON.stringify(items, null, 2));
        return 0;
      }
      if (consults.length === 0) {
        io.stdout("No GPT Pro consults yet. Run `prodex ask \"...\"` to create one.");
        return 0;
      }
      for (const entry of consults) {
        if (entry.kind === "untrusted") {
          io.stdout(`${entry.task.id}\tuntrusted\t${sourceAwareResultMessage(errorMessage(entry.error), sourceCli, answerOptions)}`);
        } else {
          io.stdout(`${entry.consult.task.id}\t${entry.consult.result.status}\t${formatProListSummary(entry.consult, sourceCli, answerOptions)}`);
        }
      }
      return 0;
    }
    if (subcommand === "report-issue") {
      if (printHelpIfRequested(proArgs, "pro report-issue", io.stdout, printProHelp, { valueFlags: ["--cwd", "--task", "--repo"], booleanFlags: ["--confirm", "--skip-if-open"] })) return 0;
      assertOnlyOptions(proArgs, "pro report-issue", ["--cwd", "--task", "--repo"], ["--confirm", "--skip-if-open"]);
      const targetCwd = resolveCwdFlag(io.cwd, proArgs);
      const targetStore = new BridgeStore(targetCwd);
      const wantedTask = readFlag(proArgs, "--task");
      const record = wantedTask
        ? await (async () => {
            const result = await targetStore.getResultReadOnly(wantedTask);
            const task = await targetStore.getTaskReadOnly(wantedTask);
            return { task, result };
          })()
        : await latestBlockedConsult(targetStore);
      if (!record) throw new Error("No blocked consult found to report. Nothing failed, so there is nothing to file.");
      const report = buildIssueReport(
        {
          task_id: record.result.task_id,
          status: record.result.status,
          blockedAt: record.result.created_at,
          ...(record.result.blocker ? { blocker: record.result.blocker } : {})
        },
        { version: CLI_VERSION, platform: process.platform, nodeVersion: process.version }
      );
      io.stdout(`title: ${report.title}`);
      io.stdout(`labels: ${report.labels.join(", ")}`);
      io.stdout("");
      io.stdout(report.body);
      io.stdout("");
      // Filing is outward-facing and public, so it never happens as a side
      // effect of looking. The preview above is the whole report.
      if (!proArgs.includes("--confirm")) {
        io.stdout("Nothing was filed. Re-run with --confirm to open this as a GitHub issue.");
        return 0;
      }
      const repo = readFlag(proArgs, "--repo") ?? PRODEX_ISSUE_REPO;
      const filed = await fileGitHubIssue(repo, report, { skipIfOpen: proArgs.includes("--skip-if-open") });
      io.stdout(`filed: ${filed}`);
      return 0;
    }
    if (subcommand === "latest") {
      if (printHelpIfRequested(proArgs, "pro latest", io.stdout, printProHelp, { valueFlags: ["--cwd", "--source-cli"], booleanFlags: ["--json"] })) return 0;
      assertOnlyOptions(proArgs, "pro latest", ["--cwd", "--source-cli"], ["--json"]);
      const targetCwd = resolveCwdFlag(io.cwd, proArgs);
      const targetStore = new BridgeStore(targetCwd);
      const sourceCli = resolveOptionalFileFlag(io.cwd, proArgs, "--source-cli");
      const answerOptions = { cwd: readFlag(proArgs, "--cwd") ? targetCwd : undefined };
      let consult: Awaited<ReturnType<typeof latestTrustedConsult>>;
      try {
        consult = await latestTrustedConsult(targetStore);
      } catch (error) {
        throw sourceAwareResultError(error, sourceCli, answerOptions);
      }
      if (!consult) throw new Error("No GPT Pro answers found");
      if (proArgs.includes("--json")) {
        const modelUsed = await recordedModelUsed(targetStore, consult.task.id);
        io.stdout(formatProAnswerJson(consult, sourceCli, answerOptions, modelUsed ? { modelUsed } : {}));
      } else {
        io.stdout(formatProAnswer(consult, sourceCli, answerOptions));
      }
      return 0;
    }
    if (subcommand === "show") {
      if (printHelpIfRequested(proArgs, "pro show", io.stdout, printProHelp, { valueFlags: ["--cwd", "--source-cli"], booleanFlags: ["--json"], maxPositionals: 1 })) return 0;
      const [taskId] = readPositionalsWithOptions(proArgs, "pro show", 1, ["--cwd", "--source-cli"], ["--json"]);
      if (!taskId) throw new Error("pro show requires <task-id|latest>");
      const targetCwd = resolveCwdFlag(io.cwd, proArgs);
      const targetStore = new BridgeStore(targetCwd);
      const sourceCli = resolveOptionalFileFlag(io.cwd, proArgs, "--source-cli");
      const answerOptions = { cwd: readFlag(proArgs, "--cwd") ? targetCwd : undefined };
      let consult: Awaited<ReturnType<typeof getConsult>>;
      try {
        consult = taskId === "latest" ? await latestTrustedConsult(targetStore) : await getConsult(targetStore, taskId, { readOnly: true });
      } catch (error) {
        throw sourceAwareResultError(error, sourceCli, answerOptions);
      }
      if (!consult) throw new Error(taskId === "latest" ? "No GPT Pro answers found" : `GPT Pro answer not found: ${taskId}`);
      if (proArgs.includes("--json")) {
        const modelUsed = await recordedModelUsed(targetStore, consult.task.id);
        io.stdout(formatProAnswerJson(consult, sourceCli, answerOptions, modelUsed ? { modelUsed } : {}));
      } else {
        io.stdout(formatProAnswer(consult, sourceCli, answerOptions));
      }
      return 0;
    }
    if (subcommand === "debate-prompt") {
      if (
        printHelpIfRequested(proArgs, "pro debate-prompt", io.stdout, printProHelp, {
          valueFlags: ["--topic", "--rounds", "--source-cli"]
        })
      ) {
        return 0;
      }
      // debate-prompt only prints a prompt (no ledger access), so --cwd is
      // meaningless here - reject it rather than silently accepting it.
      assertOnlyOptions(proArgs, "pro debate-prompt", ["--topic", "--rounds", "--source-cli"]);
      const sourceCli = resolveOptionalFileFlag(io.cwd, proArgs, "--source-cli");
      const rounds = readPositiveIntegerFlag(proArgs, "--rounds") ?? 2;
      if (rounds > 5) {
        throw new Error("--rounds must be between 1 and 5: debates are bounded consults, not loops (keep Pro usage low-volume).");
      }
      io.stdout(formatDebatePrompt({ topic: readFlag(proArgs, "--topic"), rounds, sourceCli }));
      return 0;
    }
    throw unknownSubcommandError("pro", subcommand, ["ask", "blockers", "browser", "debate-prompt", "list", "latest", "show"]);
}

export async function runConsultsCommand(rest: string[], io: CliIO): Promise<number> {
    throw new Error("The legacy `consults` alias is retired. Use `prodex pro list`, `prodex pro latest`, or `prodex pro show <task-id|latest>`.");
}

function autoLoginDisabledByEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.PRODEX_NO_AUTO_LOGIN ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

function validatedSessionKey(value: string, source: string): string {
  const parsed = SessionKeySchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(
    `${source} must be a non-empty identifier of at most 128 characters using letters, digits, '.', '_', ':', '@', '/', or '-'.`
  );
}

export function resolveProdexSessionKey(
  explicit: string | undefined,
  env: Record<string, string | undefined> = process.env
): string | undefined {
  if (explicit !== undefined) return validatedSessionKey(explicit, "--session-key");
  if (env.PRODEX_SESSION_KEY !== undefined) return validatedSessionKey(env.PRODEX_SESSION_KEY, "PRODEX_SESSION_KEY");
  if (env.CODEX_THREAD_ID !== undefined) return validatedSessionKey(env.CODEX_THREAD_ID, "CODEX_THREAD_ID");
  return undefined;
}

function validatedProdexRequestId(value: string, source: string): string {
  const parsed = ProdexRequestIdSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new Error(`${source} must be the 32-character lowercase hex request identifier returned by prodex.`);
}

// Retired browser subcommands map to the one that replaced them. Every value
// here must be a subcommand that actually exists, so the error is a single hop
// to a runnable command.
function legacyBrowserSubcommandReplacement(subcommand: string): string {
  if (subcommand === "open") return "login";
  if (subcommand === "smoke") return "smoke";
  return "check";
}

// File marker + human-pacing gate for visible-browser sends. Reads the previous
// send's start time from the machine-wide marker beside the send lock, waits
// out any remaining minimum interval (auto-throttle, not an error), then stamps
// the new send. Runs while the send lock is held: run before it, a send queued
// behind another posted the moment the lock freed, and the start it stamped was
// when it began waiting rather than when it sent.
async function enforceVisibleBrowserSendPacing(stderr: (line: string) => void): Promise<void> {
  const intervalMs = resolveMinSendIntervalMs();
  const markerPath = sendPacingMarkerPath();
  let lastSendAtMs: number | undefined;
  try {
    const parsed = Date.parse((await readFile(markerPath, "utf8")).trim());
    if (Number.isFinite(parsed)) lastSendAtMs = parsed;
  } catch {
    // no marker yet (first send) or unreadable: treat as no prior send
  }
  const waitMs = computeSendPacingWaitMs(lastSendAtMs, Date.now(), intervalMs);
  if (waitMs > 0) {
    stderr(`send_pacing: waiting ${Math.ceil(waitMs / 1000)}s to keep visible-browser sends at human pace (override with PRODEX_MIN_SEND_INTERVAL_MS).`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  try {
    await mkdir(path.dirname(markerPath), { recursive: true, mode: 0o700 });
    await writeFile(markerPath, `${new Date().toISOString()}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // best effort: pacing must never block a legitimate send on a write failure
  }
}

const PROGRESS_PHASE_LABELS: Record<Exclude<SendChatGptProgressEvent["phase"], "waiting" | "answered">, string> = {
  connecting: "connecting to browser",
  tab_ready: "chatgpt tab ready",
  selecting: "applying selection",
  sent: "prompt sent, waiting for answer"
};

/**
 * Turns send progress events into stderr lines so multi-minute Pro consults do
 * not look frozen. Phase transitions print immediately; the per-poll waiting
 * heartbeat is throttled to one line per heartbeatMs.
 */
export function createBrowserSendProgressPrinter(
  write: (line: string) => void,
  heartbeatMs = 10_000
): (event: SendChatGptProgressEvent) => void {
  let lastWaitingElapsedMs: number | undefined;
  return (event) => {
    if (event.phase === "waiting") {
      if (lastWaitingElapsedMs !== undefined && event.elapsedMs - lastWaitingElapsedMs < heartbeatMs) return;
      lastWaitingElapsedMs = event.elapsedMs;
      write(`progress: waiting ${formatDurationMs(event.elapsedMs)}${event.detail ? ` (${event.detail})` : ""}`);
      return;
    }
    if (event.phase === "answered") {
      write(`progress: answer received after ${formatDurationMs(event.elapsedMs)}${event.detail ? ` (${event.detail})` : ""}`);
      return;
    }
    write(`progress: ${PROGRESS_PHASE_LABELS[event.phase]}${event.detail ? ` (${event.detail})` : ""}`);
  };
}

export async function runAskProCommand(
  rest: string[],
  io: CliIO,
  // Runs before any task is created. The step it returns runs once the prompt
  // is typed, right before it is submitted.
  beforeSend?: (target: { store: BridgeStore; thread?: string; continuedFrom?: string }) => Promise<void | (() => Promise<void>)>
): Promise<number> {
    const parsedAskPro = parseAskProArgs(rest);
    const hasDryRunMode = parsedAskPro.optionArgs.includes("--dry-run");
    const hasSendMode = parsedAskPro.optionArgs.includes("--send");
    if (!hasDryRunMode && !hasSendMode) {
      throw new Error("ask-pro requires --dry-run or --send");
    }
    if (hasDryRunMode && hasSendMode) {
      throw new Error("ask-pro cannot combine --dry-run and --send");
    }
    if (hasSendMode && !io.allowAskProBrowserSend) {
      throw new Error("Direct ask-pro --send is disabled. Use `prodex pro browser ask` for explicit visible-browser sends.");
    }
    const targetCwd = resolveCwdFlag(io.cwd, parsedAskPro.optionArgs);
    const targetStore = new BridgeStore(targetCwd);
    const files = readRepeatedFlag(parsedAskPro.optionArgs, "--file").map((file) => {
      // Accept a --file that points INSIDE the repo, absolute or relative (even
      // ../repo/x), by converting it to the repo-relative path the reader
      // requires; reject one that escapes the repo so a file outside the project
      // (secrets, ~/.ssh, ...) is not attached to a consult by mistake. A
      // relative escape used to reach the reader and fail with its internal
      // "repo-relative root" wording instead of this guidance.
      const rel = path.relative(targetCwd, path.resolve(targetCwd, file));
      if (rel === "") {
        throw new Error(`--file "${file}" is the repo root itself (${targetCwd}). Pass a file inside it.`);
      }
      if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(
          `--file "${file}" is outside the repo root (${targetCwd}). Pass a path inside the repo (absolute or relative), or point --cwd at that repo.`
        );
      }
      return rel;
    });
    // --attach UPLOADS the file (pdf, pptx, image) instead of inlining its
    // text like --file. Same escape guard: an agent must not be able to upload
    // ~/.ssh or anything else outside the repo to a chat.
    const attachments = readRepeatedFlag(parsedAskPro.optionArgs, "--attach").map((file) => {
      const absolute = path.resolve(targetCwd, file);
      const rel = path.relative(targetCwd, absolute);
      if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error(
          `--attach "${file}" is outside the repo root (${targetCwd}). Pass a path inside the repo, or point --cwd at that repo.`
        );
      }
      if (!existsSync(absolute) || !statSync(absolute).isFile()) {
        throw new Error(`--attach "${file}" is not a readable file (looked at ${absolute}).`);
      }
      return absolute;
    });
    // An upload leaves the machine, so it gets the same guard as --file and
    // repo_read_file: no .env, .git or key files, and no symlink out of the
    // repo. --attach used to check only "inside the repo and exists", so both
    // `--attach .env` and a link to ~/.ssh reached the upload (measured
    // 2026-10-26); MCP attach takes this route too.
    for (const [index, absolute] of attachments.entries()) {
      const repoPath = path.relative(targetCwd, absolute).split(path.sep).join("/");
      try {
        assertRepoRelativePath(repoPath);
        await assertResolvedRepoPathAllowed(targetCwd, absolute, repoPath);
      } catch (error) {
        throw new Error(`--attach "${readRepeatedFlag(parsedAskPro.optionArgs, "--attach")[index]}" refused: ${errorMessage(error)}.`, { cause: error });
      }
    }
    if (attachments.length > 0 && !hasSendMode) {
      throw new Error("--attach only applies when sending (`prodex pro browser ask`); the dry-run preview cannot upload files.");
    }
    // --tool turns on a composer tool (deep-research, web-search,
    // create-image, or any label the menu shows) for this send.
    const tools = readRepeatedFlag(parsedAskPro.optionArgs, "--tool");
    // A tool is opened by its label, so a value that is only spaces names none:
    // the prompt went out with no tool and nothing said so.
    if (tools.some((tool) => !tool.trim())) {
      throw new Error("--tool is blank; name a composer tool (web-search, create-image), or leave the option out.");
    }
    if (tools.length > 0 && !hasSendMode) {
      throw new Error("--tool only applies when sending (`prodex pro browser ask`); the dry-run preview cannot open ChatGPT's tools menu.");
    }
    const targetUrl = readFlag(parsedAskPro.optionArgs, "--target-url");
    let normalizedTargetUrl = targetUrl ? normalizeChatGptTargetUrl(targetUrl) : undefined;
    let continuedFromTaskId: string | undefined;
    if (!normalizedTargetUrl && parsedAskPro.optionArgs.includes("--confirm-target")) {
      throw new Error("--confirm-target requires --target-url so the visible browser target is explicit.");
    }
    if (normalizedTargetUrl && hasSendMode && !parsedAskPro.optionArgs.includes("--confirm-target")) {
      throw new Error("--target-url requires --confirm-target after you manually verify the visible ChatGPT tab is the intended Project/thread.");
    }
    const jsonOutput = parsedAskPro.optionArgs.includes("--json");
    if (jsonOutput && !hasSendMode) {
      throw new Error("--json applies to the visible-browser send output; the dry-run preview does not support it.");
    }
    const prompt = parsedAskPro.promptParts.join(" ").trim();
    const usingStdin = parsedAskPro.optionArgs.includes("--stdin");
    // A prompt is required UNLESS --stdin supplies one: `git diff | prodex ask
    // --stdin` (piped text is the whole prompt) is as valid as `... --stdin
    // "review this"` (positional instruction + piped data below it).
    if (!prompt && !usingStdin) {
      throw new Error('ask-pro requires a prompt. Example: prodex ask "Explain this stack trace" (or pipe input: git diff | prodex ask --stdin "review this diff").');
    }
    let promptText = prompt;
    if (usingStdin) {
      const piped = ((await io.readStdin?.()) ?? "").trim();
      if (!piped) {
        throw new Error("--stdin was set but no piped input was received on stdin (pipe something in, e.g. `git diff | prodex ask --stdin \"review\"`).");
      }
      const MAX_STDIN_CHARS = 200_000;
      if (piped.length > MAX_STDIN_CHARS) {
        throw new Error(`--stdin input is too large (${piped.length} chars > ${MAX_STDIN_CHARS}); attach a file with --file instead.`);
      }
      promptText = prompt ? `${prompt}\n\n--- piped input (stdin) ---\n${piped}` : piped;
    }
    const browserDefaults = await loadBrowserDefaults(targetCwd);
    const sessionKey = resolveProdexSessionKey(readFlag(parsedAskPro.optionArgs, "--session-key"));
    const explicitProject = readFlag(parsedAskPro.optionArgs, "--project");
    const explicitProjectNew = readFlag(parsedAskPro.optionArgs, "--project-new");
    assertProjectName("--project", explicitProject);
    assertProjectName("--project-new", explicitProjectNew);
    // Opt out of a pinned default project for one send. Without this a repo
    // that pins a project has no route back to the plain chat list.
    const suppressProject = parsedAskPro.optionArgs.includes("--no-project");
    if (suppressProject && (explicitProject !== undefined || explicitProjectNew !== undefined)) {
      throw new Error("ask-pro cannot combine --no-project with --project/--project-new; pick one.");
    }
    if (explicitProject !== undefined && explicitProjectNew !== undefined) {
      throw new Error("ask-pro cannot combine --project and --project-new; pick an existing project or create one.");
    }
    if (normalizedTargetUrl && (explicitProject !== undefined || explicitProjectNew !== undefined)) {
      throw new Error(
        "ask-pro cannot combine --target-url with --project/--project-new: --target-url pins the confirmed tab while the project step navigates the sidebar away from it. Open the project thread in the browser and pass its URL as --target-url instead."
      );
    }
    // Continue the conversation a previous consult left off in. Resolved from
    // this repo's records rather than from the shared tab: the tab is whatever
    // the last person or session left on screen, and a pinned project
    // navigates away from it before every send anyway - which is why a
    // "continuing" consult on a machine with a default project measurably
    // started a new thread every time.
    const continueRequested = parsedAskPro.optionArgs.includes("--continue");
    const continueTaskId = readFlag(parsedAskPro.optionArgs, "--continue-task");
    if (continueRequested || continueTaskId !== undefined) {
      if (continueTaskId === undefined && sessionKey === undefined) {
        throw new Error(
          "--continue needs --session-key <id> (or PRODEX_SESSION_KEY/CODEX_THREAD_ID) so it cannot use another client's conversation. Use --continue-task <task_id> to name one explicitly."
        );
      }
      const conflict = [
        parsedAskPro.optionArgs.includes("--new-chat") ? "--new-chat" : undefined,
        targetUrl !== undefined ? "--target-url" : undefined,
        explicitProjectNew !== undefined ? "--project-new" : undefined,
        parsedAskPro.optionArgs.includes("--temporary") ? "--temporary" : undefined
      ].find(Boolean);
      if (conflict) {
        throw new Error(
          `ask-pro cannot combine --continue with ${conflict}: continuing means sending into the conversation a previous consult is already in.`
        );
      }
      // Scope by the project this send would have used, so a follow-up cannot
      // land in another project's conversation.
      const continuationProject = explicitProject ?? (suppressProject ? undefined : browserDefaults?.project);
      assertSavedProjectNotBlank(continuationProject);
      // The name alone cannot identify a project written in another script -
      // measured, two of this account's projects slug to nothing - so the id
      // is read off the live sidebar. A sidebar that cannot be read leaves
      // the name matching to do what it can; the send would fail on the same
      // browser anyway.
      let continuationProjectId: string | undefined;
      let ambiguousProjectName = false;
      if (continuationProject) {
        try {
          const projects = await listChatGptProjectsWithIds({ port: resolveCdpPort(readPortFlag(parsedAskPro.optionArgs, "--port")) });
          continuationProjectId = projectIdFromSidebar(projects, continuationProject);
          ambiguousProjectName = !continuationProjectId && projects.some(
            (project) => project.name.trim().toLowerCase() === continuationProject.trim().toLowerCase()
          );
        } catch {
          continuationProjectId = undefined;
        }
      }
      if (ambiguousProjectName && continueTaskId === undefined) {
        throw new Error(`Project name "${continuationProject}" is ambiguous in the sidebar. Name the intended conversation with --continue-task <task_id>.`);
      }
      const resolved = resolveContinuationThread({
        consults: (await targetStore.listSessionsReadOnly()).map((session) => ({
          taskId: session.task_id ?? "",
          ...(session.session_key ? { sessionKey: session.session_key } : {}),
          ...(session.thread ? { thread: session.thread } : {}),
          status: session.status,
          warnings: session.warnings,
          ...(session.created_at ? { createdAt: session.created_at } : {})
        })),
        ...(continuationProject ? { project: continuationProject } : {}),
        ...(continuationProjectId ? { projectId: continuationProjectId } : {}),
        ...(sessionKey ? { sessionKey } : {}),
        ...(continueTaskId !== undefined ? { taskId: continueTaskId } : {})
      });
      if ("error" in resolved) throw new Error(resolved.error);
      continuedFromTaskId = resolved.target.taskId;
      // The thread pins the tab exactly as --target-url does, and carries its
      // own project with it - so the project step is suppressed below for the
      // same reason a pinned target suppresses it.
      normalizedTargetUrl = normalizeChatGptTargetUrl(resolved.target.thread);
      io.stderr(`progress: continuing ${resolved.target.taskId}`);
    }
    const explicitlyRequestedNewChat = parsedAskPro.optionArgs.includes("--new-chat");
    const newChat = explicitlyRequestedNewChat || normalizedTargetUrl === undefined;
    // A temporary chat is not saved, so there is nothing to come back to: the
    // recovery path every timeout message points at cannot fetch it later.
    // Requiring --new-chat keeps that explicit rather than quietly turning a
    // continuation into a throwaway.
    const temporary = parsedAskPro.optionArgs.includes("--temporary");
    const temporaryConflict = temporaryProjectConflict({
      temporary,
      ...(explicitProject !== undefined ? { explicitProject } : {})
    });
    if (temporaryConflict) throw new Error(temporaryConflict);
    if (temporary && !newChat) {
      throw new Error("--temporary starts a throwaway chat, so it needs --new-chat. A temporary chat cannot be continued or recovered later.");
    }
    if (explicitlyRequestedNewChat && normalizedTargetUrl) {
      throw new Error(
        "ask-pro cannot combine --new-chat with --target-url: --new-chat navigates to a fresh chat while --target-url pins the confirmed tab."
      );
    }
    const explicitModel = readFlag(parsedAskPro.optionArgs, "--model");
    const explicitProModeRaw = readFlag(parsedAskPro.optionArgs, "--pro-mode");
    const explicitEffortRaw = readFlag(parsedAskPro.optionArgs, "--effort");
    if (explicitProModeRaw !== undefined && explicitEffortRaw !== undefined) {
      throw new Error("ask-pro cannot combine --pro-mode and --effort; Pro sub-modes and reasoning effort are different model axes.");
    }
    const explicitProMode = explicitProModeRaw === undefined ? undefined : parseProMode(explicitProModeRaw);
    const explicitEffort = explicitEffortRaw === undefined ? undefined : parseReasoningEffort(explicitEffortRaw);
    // Explicit per-ask flags override persisted defaults; resolveSelectionAxes
    // holds which default a given flag suppresses and why. The project axis is
    // separate: pinning --target-url suppresses a default project, because
    // entering one would navigate away from the confirmed tab.
    const selectionAxes = resolveSelectionAxes({
      explicit: {
        ...(explicitModel !== undefined ? { model: explicitModel } : {}),
        ...(explicitProMode !== undefined ? { proMode: explicitProMode } : {}),
        ...(explicitEffort !== undefined ? { effort: explicitEffort } : {})
      },
      ...(browserDefaults ? { defaults: browserDefaults } : {})
    });
    const selectionModel = selectionAxes.model;
    const selectionProjectNew = explicitProjectNew;
    // A persisted default project APPLIES under --new-chat: since 0.16.11 a
    // fresh chat inside the project is exactly what "--new-chat + project"
    // produces, and the whole point of pinning a default project is that
    // consults stop landing in the general chat list. Only --target-url
    // (pinned tab), --project-new, and --temporary suppress it.
    //
    // --temporary suppresses rather than conflicts: a pinned project must not
    // turn every throwaway send into an error, and attempting both is what
    // produced "composer did not rebind after entering project" - a temporary
    // chat is never saved, a project chat is, and entering a project leaves
    // temporary mode.
    // A continuation sends into a thread that already lives in its project, so
    // the project step must not run - entering a project navigates AWAY from
    // the pinned thread and starts a new chat, which is the very failure
    // --continue exists to fix. An explicit --project on a continuation is the
    // SCOPE of the search, not an instruction to navigate.
    const selectionProject = continuedFromTaskId
      ? undefined
      : explicitProject ??
      (normalizedTargetUrl || selectionProjectNew !== undefined || suppressProject || temporary
        ? undefined
        : browserDefaults?.project);
    assertSavedProjectNotBlank(selectionProject);
    const selectionProMode = selectionAxes.proMode;
    const selectionEffort = selectionAxes.effort;
    const continuationScopeProject = continuedFromTaskId
      ? explicitProject ?? (suppressProject ? undefined : browserDefaults?.project)
      : undefined;
    const selectionMetadata: Record<string, string> = {
      ...(selectionProject ?? continuationScopeProject ? { project: (selectionProject ?? continuationScopeProject)! } : {}),
      ...(selectionProjectNew ? { project_new: selectionProjectNew } : {}),
      ...(selectionModel ? { model: selectionModel } : {}),
      ...(selectionProMode ? { pro_mode: selectionProMode } : {}),
      ...(selectionEffort ? { effort: selectionEffort } : {})
    };
    const browserPort = hasSendMode ? resolveCdpPort(readPortFlag(parsedAskPro.optionArgs, "--port")) : undefined;
    const busyWaitMs = readNonNegativeIntegerFlag(parsedAskPro.optionArgs, "--busy-wait-ms");
    const allowSelectionFallback = parsedAskPro.optionArgs.includes("--allow-model-fallback");
    // Pro extended can legitimately think for minutes, so its default timeout is
    // higher; an explicit --timeout-ms always wins.
    // Pro reasoning routinely runs for many minutes (a real consult measured
    // ~13 minutes). The elevated default used to be keyed to the removed
    // --pro-mode, so --model Pro sends fell back to 90s and chronically timed
    // out. Any effective Pro selection now defaults to 15 minutes.
    // Pro can be asked for on either axis. Keying the raised budget to the
    // model alone gave `--effort Pro` five minutes for reasoning this file's
    // own comment calls 6-20 minutes, which manufactured send_timeout
    // blockers - 55 of the 267 blockers measured on one machine.
    const effectiveProSelection = isProSelection({
      ...(selectionModel !== undefined ? { model: selectionModel } : {}),
      ...(selectionProMode !== undefined ? { proMode: selectionProMode } : {}),
      ...(selectionEffort !== undefined ? { effort: selectionEffort } : {})
    });
    // Pro reasoning routinely runs 6-20 minutes; 15 min was still cutting long
    // answers off (field report), so a Pro selection defaults to 20 minutes.
    // That includes a send with no flag and nothing saved, which selects Pro.
    // Any other selection gets 5 minutes: the old 90s guess timed out ordinary
    // consults (observed in several field sessions).
    const defaultBrowserTimeoutMs = effectiveProSelection ? 1_200_000 : 300_000;
    const browserTimeoutMs = hasSendMode
      ? (readPositiveIntegerFlag(parsedAskPro.optionArgs, "--timeout-ms") ?? defaultTimeoutForTools(tools, defaultBrowserTimeoutMs))
      : undefined;
    if (browserTimeoutMs !== undefined) io.onSendBudget?.(browserTimeoutMs);
    const sourceCli = resolveOptionalFileFlag(io.cwd, parsedAskPro.optionArgs, "--source-cli");
    const bundle = await buildDryRunBundle(targetCwd, { prompt: promptText, files });
    if (hasSendMode) {
      // MCP approval checkpoints run after target validation but before any
      // task creation, pacing, browser recovery, or prompt send.
      const beforeSubmitStep = (await beforeSend?.({
        store: targetStore,
        ...(normalizedTargetUrl ? { thread: normalizedTargetUrl } : {}),
        ...(continuedFromTaskId ? { continuedFrom: continuedFromTaskId } : {})
      })) || undefined;
      // A cancelled call is stopped before its prompt is submitted: here, in
      // the send queue, instead of a browser recovery, and right before the
      // submit. After the submit it is not: an answer already on its way is
      // waited for and recorded as usual. The last check runs ahead of the
      // step, so a cancelled follow-up does not spend the budget it reserves.
      throwIfConsultCancelled(io.signal);
      const beforePromptSubmit = io.signal || beforeSubmitStep
        ? async () => {
          throwIfConsultCancelled(io.signal);
          await beforeSubmitStep?.();
        }
        : undefined;
      const browserCommandOptions = {
        cwd: targetCwd,
        port: parsedAskPro.optionArgs.includes("--port") ? browserPort : undefined
      };
      const task = await targetStore.createTask({
        source: "codex",
        title: "GPT Pro consult",
        // Record what ChatGPT actually received, not the preview rendering.
        prompt: bundle.sendText,
        repo_id: "default",
        files: files.map((file) => ({ path: file, role: "context" as const })),
        provenance: {
          adapter: "chatgpt-control",
          session_id: bundle.id,
          thread: normalizedTargetUrl,
          warnings: []
        }
      });
      await targetStore.claimTask(task.id, "chatgpt-pro");
      try {
        await writeSessionBeforeBrowserSend(
          targetStore,
          {
            id: bundle.id,
            direction: "codex_to_chatgpt",
            backend: "chatgpt-control",
            ...(sessionKey ? { session_key: sessionKey } : {}),
            task_id: task.id,
            thread: normalizedTargetUrl,
            status: "running",
            warnings: []
          }
        );
      } catch (error) {
        const blocker = {
          code: "session_record_failed",
          message: `Could not record ChatGPT browser session before send: ${errorMessage(error)}`,
          retryable: true,
          next_step: "Fix local .bridge write permissions, then rerun the consult."
        };
        try {
          await targetStore.completeTask(task.id, {
            status: "blocked",
            summary: blocker.message,
            commands: ["visible ChatGPT browser consult"],
            blocker
          });
        } catch (recordError) {
          throw new Error(`${blocker.message} (also failed to record blocked consult: ${errorMessage(recordError)})`);
        }
        throw new Error(formatBlockedConsultRecordedMessage(blocker.message, task.id, sourceCli, { cwd: targetCwd }));
      }
      // Queue behind another prodex send by default (same budget as the send
      // itself). MCP consults cannot pass --busy-wait-ms at all, so the old
      // fail-fast default made pro_consult die instantly with advice the
      // caller had no way to follow; --busy-wait-ms 0 opts back into failing
      // fast. A dead holder is still reaped immediately.
      const sendOnce = () =>
        withBrowserSendLock(busyWaitMs ?? browserTimeoutMs ?? 0, (detail) => io.stderr(`progress: ${detail}`), async () => {
        await enforceVisibleBrowserSendPacing(io.stderr);
        return sendChatGptPrompt({
          port: browserPort,
          prompt: bundle.sendText,
          targetUrl: normalizedTargetUrl,
          // Continuations and explicit TUI picks navigate while this lock is
          // held. Direct CLI targets keep their existing verification-only semantics.
          ...(continuedFromTaskId || (io.navigateInteractiveTarget === true && normalizedTargetUrl) ? { navigateToTargetUrl: true } : {}),
          timeoutMs: browserTimeoutMs,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(tools.length > 0 ? { tools } : {}),
          ...(newChat ? { newChat: true } : {}),
          ...(temporary ? { temporary: true } : {}),
          diagnosticsCwd: targetCwd,
          ...(busyWaitMs !== undefined ? { busyWaitMs } : {}),
          project: selectionProject,
          projectNew: selectionProjectNew,
          model: selectionModel,
          proMode: selectionProMode,
          effort: selectionEffort,
          ...(allowSelectionFallback ? { allowSelectionFallback: true } : {}),
          ...(beforePromptSubmit ? { beforePromptSubmit } : {}),
          onProgress: createBrowserSendProgressPrinter(io.stderr)
        });
        }, "--timeout-ms", { ...(io.signal ? { signal: io.signal } : {}), cancelledError: consultCancelledError });
      // One-command recovery: interactive terminals (or explicit --auto-login)
      // launch the dedicated browser and retry once when no browser runs.
      // Scripts and agents keep the plain blocker unless they opt in.
      const autoLoginAllowed =
        !parsedAskPro.optionArgs.includes("--no-auto-login") &&
        (parsedAskPro.optionArgs.includes("--auto-login") || io.isInteractive === true);
      let consult: Awaited<ReturnType<typeof sendChatGptPrompt>>;
      // Declared out here so a retry that fails still reports what recovery
      // did: the notes used to live inside the inner catch and were attached
      // to the ANSWER, so a recovered browser whose retry then died recorded
      // nothing about the recovery at all.
      const recoveryNotes: string[] = [];
      try {
        try {
          consult = await sendOnce();
        } catch (error) {
          const firstBlocker = browserSendBlockerFromError(error);
          // Loss while reading an already-submitted prompt must not send it again.
          // Nor is a browser launched for a call that has been cancelled.
          if (
            !["browser_unreachable", "chatgpt_page_missing"].includes(firstBlocker.code) ||
            !firstBlocker.retryable || firstBlocker.thread || !autoLoginAllowed || io.signal?.aborted
          ) throw error;
          const recover = firstBlocker.code === "chatgpt_page_missing" ? attemptMissingChatGptTabRecovery : attemptBrowserAutoRecovery;
          const recovered = await recover(io.stderr, {
            ...(browserPort !== undefined ? { port: browserPort } : {}),
            notes: recoveryNotes
          });
          if (!recovered) throw error;
          consult = await sendOnce();
          if (recoveryNotes.length > 0) consult = { ...consult, warnings: [...recoveryNotes, ...consult.warnings] };
        }
      } catch (error) {
        // Another follow-up spent the budget while this one waited for the
        // browser. Nothing was submitted; the caller asks the user instead.
        const blocker = error instanceof FollowupApprovalRequired
          ? { code: "followup_approval_required", message: error.message, retryable: false }
          : await withManualStepForWindowMode(
            sourceAwareBrowserBlocker(browserSendBlockerFromError(error), sourceCli, browserCommandOptions),
            resolveCdpPort(browserPort),
            sourceCli,
            browserCommandOptions
          );
        const message = blocker.next_step ? `${blocker.message} Next: ${blocker.next_step}` : errorMessage(error);
        // The blocker text can quote the requested/default project name (e.g. a
        // "project not found" error). Local stdout/stderr keep it (useful to the
        // operator), but the persisted task/session cross the MCP boundary, so
        // scrub the project name there the same way provenance.project is redacted.
        const redactProject = (text: string): string =>
          redactProjectNames(text, [selectionMetadata.project, selectionMetadata.project_new]);
        // Where the prompt actually landed beats where the caller aimed: with
        // --new-chat there is no target url, and a blocker that started a run
        // still has a thread worth handing back.
        const blockedThread = blocker.thread ?? normalizedTargetUrl;
        // What the send had already noticed before it died. These used to go
        // out with the result, so a failure dropped them - including the note
        // that would explain it, like having just moved off the Work surface.
        const blockedWarnings = [...recoveryNotes, ...sendWarningsFromError(error)].map(redactProject);
        for (const warning of blockedWarnings) io.stderr(warning);
        const persistedBlocker = {
          ...blocker,
          message: redactProject(blocker.message),
          ...(blocker.next_step ? { next_step: redactProject(blocker.next_step) } : {})
        };
        try {
          await targetStore.completeTask(task.id, {
            status: "blocked",
            summary: redactProject(message),
            commands: ["visible ChatGPT browser consult"],
            warnings: blockedWarnings,
            blocker: persistedBlocker,
            // What was asked for, on the record that failed. Without it a
            // timeout cannot be read back against the budget it was given.
            provenance: {
              ...(blockedThread ? { thread: blockedThread } : {}),
              ...(Object.keys(selectionMetadata).length > 0
                ? { selection: redactSelectionForRecord(selectionMetadata, redactProject) }
                : {}),
              warnings: blockedWarnings
            }
          });
          await writeSessionBestEffort(
            targetStore,
            {
              id: bundle.id,
              direction: "codex_to_chatgpt",
              backend: "chatgpt-control",
              ...(sessionKey ? { session_key: sessionKey } : {}),
              task_id: task.id,
              thread: blockedThread,
              status: "blocked",
              blocker: persistedBlocker,
              warnings: []
            },
            io
          );
        } catch (recordError) {
          throw new Error(`${message} (also failed to record blocked consult: ${errorMessage(recordError)})`);
        }
        // Keep stdout machine-parseable for --json consumers on the blocked
        // path too; the human-readable error still goes to stderr via throw.
        if (jsonOutput) {
          io.stdout(
            JSON.stringify(
              {
                task_id: task.id,
                status: "blocked",
                thread: blockedThread ?? null,
                answer: null,
                ...(sessionKey ? { session_key: sessionKey } : {}),
                warnings: blockedWarnings,
                blocker
              },
              null,
              2
            )
          );
        }
        if (error instanceof FollowupApprovalRequired) throw error;
        throw new Error(formatBlockedConsultRecordedMessage(message, task.id, sourceCli, { cwd: targetCwd }));
      }
      const answerArtifactText = formatProConsultArtifact(consult);
      // A send always selects something now: with no flag and nothing saved it
      // selects Pro (BUILT_IN_BROWSER_SELECTION), so the old
      // model_selection_warning for "whatever the ChatGPT UI last had selected"
      // can no longer happen.
      const persistenceWarnings = [...consult.warnings];
      // Where the answer actually IS, checked rather than assumed: the project
      // id the composer bound to before typing, against the project the
      // answered thread belongs to. The requested name is intent - a send that
      // ended up elsewhere was recorded under the name of the place it never
      // reached.
      const continuationProjectId = continuedFromTaskId ? chatGptProjectIdFromUrl(normalizedTargetUrl) : undefined;
      const destination = destinationVerification({
        requestedProject: Boolean(selectionMetadata.project || selectionMetadata.project_new),
        ...(consult.boundProjectId ?? continuationProjectId
          ? { boundProjectId: (consult.boundProjectId ?? continuationProjectId)! }
          : {}),
        ...(consult.url ? { answeredUrl: consult.url } : {})
      });
      if (destination.warning) persistenceWarnings.push(destination.warning);
      if (consult.requestVerified === false && !persistenceWarnings.some((warning) => warning.startsWith("request_unverified:"))) {
        persistenceWarnings.push("request_unverified: the saved answer was not verified against its requested user turn. Review the original conversation before continuing.");
      }
      const modelUsed = consult.modelSlug ?? "unknown";
      // Truncation and other send warnings must be visible at runtime, not
      // only inside the persisted receipt: a caller who never opens .bridge
      // would otherwise treat a cut-off answer as complete.
      for (const warning of persistenceWarnings) io.stderr(warning);
      io.stderr(modelUsedLine(consult.modelSlug));
      if (consult.pickerEffort) io.stderr(`picker_effort: ${consult.pickerEffort}`);
      if (consult.requestId) io.stderr(`request_id: ${consult.requestId}`);
      if (consult.requestVerified !== undefined) io.stderr(`request_verified: ${consult.requestVerified ? "yes" : "no"}`);
      // Which conversation this followed, and where the answer actually landed.
      // The progress line that says it is filtered out of MCP notes, so an
      // agent asking for a follow-up had no way to know which thread it got -
      // or whether the answer is in the project it asked for.
      if (continuedFromTaskId) io.stderr(`continued_from: ${continuedFromTaskId}`);
      io.stderr(
        `destination: ${destination.destination}${destination.verified === undefined ? "" : ` verified=${destination.verified}`}`
      );
      // "Can I count this as a Pro review?" - answered here rather than left
      // for whoever reads the receipt to work out from two other fields.
      const proVerified = proSelectionVerified({
        ...(selectionModel !== undefined ? { model: selectionModel } : {}),
        ...(selectionProMode !== undefined ? { proMode: selectionProMode } : {}),
        ...(selectionEffort !== undefined ? { effort: selectionEffort } : {}),
        ...(consult.modelSlug !== undefined ? { modelSlug: consult.modelSlug } : {})
      });
      if (proVerified !== undefined) io.stderr(`pro_verified: ${proVerified ? "yes" : "no"}`);
      let answerArtifactPath: string | undefined;
      const answerArtifactBytes = Buffer.byteLength(answerArtifactText, "utf8");
      if (answerArtifactBytes > MAX_FETCHABLE_RESULT_ARTIFACT_BYTES) {
        const warning = `answer_artifact_warning: answer artifact is too large for bridge_fetch_result_artifact (${answerArtifactBytes} bytes > ${MAX_FETCHABLE_RESULT_ARTIFACT_BYTES} bytes); saved answer in result summary only`;
        persistenceWarnings.push(warning);
        io.stderr(warning);
      } else {
        try {
          answerArtifactPath = await targetStore.writeArtifactText(`.bridge/artifacts/pro-consults/${task.id}.md`, answerArtifactText);
        } catch (error) {
          const warning = `answer_artifact_warning: ${errorMessage(error)}`;
          persistenceWarnings.push(warning);
          io.stderr(warning);
        }
      }
      try {
        await targetStore.writeReceipt({
          kind: "consult_answer_saved",
          task_id: task.id,
          session_id: bundle.id,
          summary: `Recorded ChatGPT answer for ${task.id}`,
          metadata: {
            ...(answerArtifactPath ? { artifact_path: answerArtifactPath } : {}),
            thread: consult.url,
            ...(Object.keys(selectionMetadata).length > 0 ? { selection: selectionMetadata } : {}),
            // What actually answered, straight from ChatGPT's own tag - the
            // receipt used to record only what prodex asked for.
            model_used: modelUsed,
            ...(consult.pickerEffort ? { picker_effort: consult.pickerEffort } : {}),
            ...(proVerified !== undefined ? { pro_verified: proVerified } : {}),
            ...(consult.requestId ? { request_id: consult.requestId } : {}),
            ...(consult.requestVerified !== undefined ? { request_verified: consult.requestVerified } : {}),
            // Intent and evidence, kept apart. `selection` is what was asked
            // for; this is where the answer turned out to be, and whether
            // anything actually confirmed it.
            ...(continuedFromTaskId ? { continued_from: continuedFromTaskId } : {}),
            destination: {
              observed: destination.destination,
              ...(destination.verified !== undefined ? { verified: destination.verified } : {})
            },
            warnings: persistenceWarnings
          }
        });
      } catch (error) {
        const warning = `receipt_record_warning: ${errorMessage(error)}`;
        persistenceWarnings.push(warning);
        io.stderr(warning);
      }
      let result: Awaited<ReturnType<BridgeStore["completeTask"]>>;
      try {
        result = await targetStore.completeTask(task.id, {
          status: "done",
          summary: consult.answer,
          artifacts: answerArtifactPath ? [{ path: answerArtifactPath, role: "result", bytes: Buffer.byteLength(answerArtifactText, "utf8") }] : [],
          commands: ["visible ChatGPT browser consult"],
          warnings: persistenceWarnings,
          provenance: {
            thread: consult.url,
            ...(Object.keys(selectionMetadata).length > 0
              ? { selection: redactSelectionForRecord(selectionMetadata, redactProjectNamesForRecord(selectionMetadata)) }
              : {}),
            warnings: persistenceWarnings
          }
        });
      } catch (error) {
        io.stdout(`consult_answer_received_but_not_saved: ${task.id} ${consult.url}`);
        io.stdout("");
        io.stdout(consult.answer);
        throw new Error(`ChatGPT answer was received but local persistence failed: ${errorMessage(error)}`);
      }
      await writeSessionBestEffort(
        targetStore,
        {
          id: bundle.id,
          direction: "codex_to_chatgpt",
          backend: "chatgpt-control",
          ...(sessionKey ? { session_key: sessionKey } : {}),
          task_id: task.id,
          thread: consult.url,
          status: "done",
          warnings: persistenceWarnings
        },
        io
      );
      if (jsonOutput) {
        io.stdout(
          JSON.stringify(
            {
              task_id: result.task_id,
              status: result.status,
              thread: consult.url,
              answer: result.summary,
              ...(sessionKey ? { session_key: sessionKey } : {}),
              ...(consult.requestId ? { request_id: consult.requestId } : {}),
              ...(consult.requestVerified !== undefined ? { request_verified: consult.requestVerified } : {}),
              ...(continuedFromTaskId ? { continued_from: continuedFromTaskId } : {}),
              model_used: modelUsed,
              ...(consult.pickerEffort ? { picker_effort: consult.pickerEffort } : {}),
              ...(proVerified !== undefined ? { pro_verified: proVerified } : {}),
              destination: {
                observed: destination.destination,
                ...(destination.verified !== undefined ? { verified: destination.verified } : {})
              },
              warnings: persistenceWarnings
            },
            null,
            2
          )
        );
      } else {
        io.stdout(`${result.task_id}\t${result.status}\t${consult.url}`);
        io.stdout("");
        io.stdout(result.summary);
      }
      // Discoverability footer on stderr: the answer above is also persisted,
      // and `pro latest` re-prints it without a new browser send.
      const cwdForHints = readFlag(parsedAskPro.optionArgs, "--cwd") ? targetCwd : undefined;
      io.stderr(
        `${answerArtifactPath ? `saved: ${answerArtifactPath}` : "saved: task result (answer too large for a fetchable artifact)"} | re-print: ${formatProLatestCommand(sourceCli, { cwd: cwdForHints })}`
      );
    } else {
      await writeSessionBestEffort(
        targetStore,
        {
          id: bundle.id,
          direction: "codex_to_chatgpt",
          backend: "manual",
          ...(sessionKey ? { session_key: sessionKey } : {}),
          status: "preview",
          warnings: []
        },
        io
      );
      await targetStore.writeReceipt({
        kind: "consult_preview",
        session_id: bundle.id,
        summary: `Created dry-run consult preview ${bundle.id}`
      });
      io.stdout(`DRY RUN ${bundle.id}`);
      io.stdout(bundle.text);
    }
    return 0;
}

export const PRO_BROWSER_SMOKE_TOKEN = "PRODEX_PRO_SMOKE_OK";

/**
 * Paste-into-agent orchestration prompt for a structured debate between the
 * agent (Claude/Codex/...) and the user's ChatGPT Pro via pro_consult. The
 * reliability guidance (new_chat per round, generous timeout, no blocked-
 * consult retry loops) comes from live debate runs.
 */
export function formatDebatePrompt(options: { topic?: string; rounds: number; sourceCli?: string }): string {
  const topic = options.topic ?? "<fill in the debate topic>";
  const askFallback = `${formatCliCommand(options.sourceCli)} ask --new-chat --timeout-ms 240000 "<round prompt>"`;
  return `prodex debate orchestration

Topic: ${topic}

You are one side of a structured debate. Your opponent is the user's ChatGPT
(Pro), reached through the prodex MCP tool pro_consult (CLI fallback:
\`${askFallback}\`). Run exactly ${options.rounds} rounds.

Rules:
1. Open by stating your position on the topic in at most 5 bullets.
2. Each round:
   - Send the opponent ONE self-contained pro_consult prompt: restate the
     topic, quote your current argument verbatim, and ask for the strongest
     rebuttal in at most 3 bullets ("bullets only, no preamble").
   - Always pass new_chat: true (a fresh chat per round keeps sends
     reliable) and timeout_ms: 240000 (debate turns need thinking time).
   - Read the rebuttal, then defend or update your position in at most 3
     bullets before the next round.
3. Consults are auto-paced (about one per 10s). If a consult returns a
   blocker, report it and stop - never retry blocked consults in a loop.
4. In the final round's consult, ask the opponent for its final position in
   2 bullets plus one explicit concession.
5. Close with a synthesis: your final position, the strongest point you
   concede to the opponent, the decisive argument of the debate, and open
   questions. Cite the pro_consult task_id of every round so the receipts
   under .bridge/ back each quote.

Write the debate in the language of the topic.`;
}

export interface BrowserConsultInput {
  prompt: string;
  session_key?: string;
  model?: string;
  pro_mode?: string;
  effort?: string;
  project?: string;
  timeout_ms?: number;
  files?: string[];
  /** Repo-relative paths to UPLOAD as real ChatGPT attachments (pdf, pptx, images). */
  attach?: string[];
  /** Composer tools to enable: deep-research, web-search, create-image. */
  tools?: string[];
  /**
   * Follow up inside the conversation a previous consult is already in,
   * resolved from this repo's records rather than from the shared tab.
   */
  continue_thread?: boolean;
  /** Continue one named past consult, when the newest is not the one meant. */
  continue_task?: string;
  /** Caller attestation: the user explicitly requested/approved this continuation. */
  user_approved?: boolean;
  /** Explicitly request the default fresh-chat behavior; false does not reuse the shared tab. */
  new_chat?: boolean;
  /** Send even when the requested model/effort could not be applied. Off by default. */
  allow_model_fallback?: boolean;
}

export interface BrowserConsultOutcome {
  /** Null for a response-only approval checkpoint: no consult task was created. */
  task_id: string | null;
  status: string;
  thread: string;
  answer: string;
  session_key?: string;
  request_id?: string;
  request_verified?: boolean;
  model_used?: string;
  /** The step the picker's effort slider read before the prompt was typed. */
  picker_effort?: string;
  pro_verified?: boolean;
  continued_from?: string;
  continuation?: Pick<BrowserConsultInput, "continue_task" | "session_key" | "model" | "effort" | "project">;
  followup_budget?: FollowupBudget;
  blocker?: { code: string; message: string; retryable: boolean; next_step: string };
  warnings?: string[];
  notes: string[];
}

/**
 * MCP-facing wrapper around the visible-browser ask flow. Reuses the full CLI
 * path (send pacing, task/session/receipt persistence, artifact save) by
 * invoking runAskProCommand with captured io, then returns structured fields
 * instead of printed lines. Registered only on the local stdio MCP server -
 * never on the HTTP MCP surface, which is exposed to ChatGPT itself.
 */
export interface BrowserRecoverInput {
  /** ChatGPT conversation URL whose finished answer to fetch. */
  thread: string;
  request_id?: string;
  timeout_ms?: number;
}

function browserMetadataFromNotes(notes: readonly string[]): {
  request_id?: string;
  request_verified?: boolean;
} {
  const requestId = notes.find((line) => line.startsWith("request_id: "))?.slice("request_id: ".length).trim();
  const verified = notes.find((line) => line.startsWith("request_verified: "))?.slice("request_verified: ".length).trim();
  return {
    ...(requestId ? { request_id: requestId } : {}),
    ...(verified === "yes" ? { request_verified: true } : verified === "no" ? { request_verified: false } : {})
  };
}

/**
 * MCP-side counterpart to `pro browser recover`. A consult that outlives its
 * budget hands back the thread it landed in, but until now the only way to act
 * on that was a shell command - which an agent reaching prodex over MCP may not
 * be able to run. Recovery has to be reachable the same way the consult was.
 */
export async function performBrowserRecoverForMcp(cwd: string, input: BrowserRecoverInput): Promise<BrowserConsultOutcome> {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const argv = [
    "browser",
    "recover",
    "--target-url",
    input.thread,
    ...(input.request_id !== undefined ? ["--request-id", input.request_id] : []),
    ...(input.timeout_ms !== undefined ? ["--timeout-ms", String(input.timeout_ms)] : [])
  ];
  await runProCommand(argv, {
    cwd,
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line)
  }, async () => 0);
  const header = stdoutLines[0] ?? "";
  const [taskId = "", status = "", thread = ""] = header.split("\t");
  const metadata = browserMetadataFromNotes(stderrLines);
  return {
    task_id: taskId,
    status,
    thread,
    answer: stdoutLines.slice(2).join("\n"),
    ...metadata,
    notes: stderrLines
  };
}

function consultCancelledError(): ChatGptBrowserBlockerError {
  return new ChatGptBrowserBlockerError({
    code: "consult_cancelled",
    message: "The client cancelled this consult before its prompt was submitted, so nothing was sent to ChatGPT.",
    retryable: true,
    next_step: "Nothing to recover. Send the consult again if it is still wanted."
  });
}

function throwIfConsultCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw consultCancelledError();
}

/** The marker the send prints before throwing, when the answer outlived its record. */
const ANSWER_NOT_SAVED_MARKER = "consult_answer_received_but_not_saved:";

/**
 * Pull an answer out of a send that got one and then failed to record it.
 *
 * The CLI prints `consult_answer_received_but_not_saved: <task> <thread>`,
 * a blank line, and the answer, then throws - so a person still has the text.
 * An agent calling through MCP only saw the throw, which discarded exactly the
 * answer that was most expensive to get.
 */
export function answerRescuedFromFailedPersistence(
  stdoutLines: readonly string[]
): { taskId: string; thread: string; answer: string } | undefined {
  const index = stdoutLines.findIndex((line) => line.startsWith(ANSWER_NOT_SAVED_MARKER));
  if (index === -1) return undefined;
  const [taskId = "", thread = ""] = stdoutLines[index].slice(ANSWER_NOT_SAVED_MARKER.length).trim().split(/\s+/);
  const answer = stdoutLines
    .slice(index + 1)
    .join("\n")
    .replace(/^\n+/, "")
    .trim();
  if (!answer) return undefined;
  return { taskId, thread, answer };
}

/**
 * The --json blocked record a failed consult printed, for an MCP caller.
 *
 * Measured 2026-10-20: a pro_consult that timed out came back to the agent as
 * plain text naming a CLI command, while the record with its thread and
 * blocker was dropped - and pro_recover asks for that thread. The record is
 * returned instead, with the pro_recover call to make when the request
 * reached a thread.
 */
export function mcpBlockedConsultOutcome(stdoutLines: readonly string[], error: unknown): Record<string, unknown> | undefined {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(stdoutLines.join("\n")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!record || record.status !== "blocked") return undefined;
  const blocker = (record.blocker ?? {}) as { next_step?: string; thread?: string };
  const thread = typeof record.thread === "string" ? record.thread : blocker.thread;
  const requestId = /--request-id ([a-f0-9]{32})/.exec(blocker.next_step ?? "")?.[1];
  return {
    ...record,
    message: errorMessage(error),
    ...(requestId ? { request_id: requestId } : {}),
    ...(thread && requestId ? { recover: { tool: "pro_recover", arguments: { thread, request_id: requestId } } } : {})
  };
}

export async function performBrowserConsultForMcp(
  cwd: string,
  input: BrowserConsultInput,
  onProgress?: (message: string) => void,
  signal?: AbortSignal
): Promise<BrowserConsultOutcome> {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const sessionKey = resolveProdexSessionKey(input.session_key);
  const limit = resolveMaxAutoFollowups();
  let followupBudget: FollowupBudget = { limit, used: 0, remaining: limit };
  let continuationTarget: { taskId: string; thread: string } | undefined;
  const continuationArgs = (taskId: string): NonNullable<BrowserConsultOutcome["continuation"]> => ({
    continue_task: taskId,
    ...(sessionKey ? { session_key: sessionKey } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.effort !== undefined ? { effort: input.effort } : {}),
    ...(input.project !== undefined ? { project: input.project } : {})
  });
  const argv = [
    "--send",
    "--json",
    // MCP callers have no terminal, so the interactive auto-recovery gate
    // never fired for them: a closed browser made every pro_consult fail with
    // a step the agent had to shell out for (the single most common field
    // failure). Recovery reuses the saved profile and window mode, and
    // PRODEX_NO_AUTO_LOGIN=1 turns it off.
    ...(autoLoginDisabledByEnv() ? ["--no-auto-login"] : ["--auto-login"]),
    ...(input.model !== undefined ? ["--model", input.model] : []),
    ...(input.pro_mode !== undefined ? ["--pro-mode", input.pro_mode] : []),
    ...(input.effort !== undefined ? ["--effort", input.effort] : []),
    ...(input.project !== undefined ? ["--project", input.project] : []),
    ...(sessionKey !== undefined ? ["--session-key", sessionKey] : []),
    ...(input.timeout_ms !== undefined ? ["--timeout-ms", String(input.timeout_ms)] : []),
    ...(input.files ?? []).flatMap((file) => ["--file", file]),
    ...(input.attach ?? []).flatMap((file: string) => ["--attach", file]),
    ...(input.tools ?? []).flatMap((tool: string) => ["--tool", tool]),
    ...(input.new_chat ? ["--new-chat"] : []),
    ...(input.continue_thread ? ["--continue"] : []),
    ...(input.continue_task !== undefined ? ["--continue-task", input.continue_task] : []),
    ...(input.allow_model_fallback ? ["--allow-model-fallback"] : []),
    "--",
    input.prompt
  ];
  try {
    await runAskProCommand(argv, {
      cwd,
      stdout: (line) => stdoutLines.push(line),
      stderr: (line) => {
        stderrLines.push(line);
        if (onProgress && line.startsWith("progress:")) onProgress(line);
      },
      allowAskProBrowserSend: true,
      ...(signal ? { signal } : {})
    }, async ({ store, thread, continuedFrom }) => {
      if (!thread || !continuedFrom) return;
      continuationTarget = { taskId: continuedFrom, thread };
      const reservation = { thread, taskId: continuedFrom, userApproved: input.user_approved === true, limit };
      await assertFollowupAvailable(store, reservation);
      // Spent only when the prompt is about to be submitted, and once: a retry
      // after browser recovery is the same follow-up.
      let reserved = false;
      return async () => {
        if (reserved) return;
        followupBudget = await reserveFollowup(store, reservation);
        reserved = true;
      };
    });
  } catch (error) {
    if (error instanceof FollowupApprovalRequired && continuationTarget) {
      const nextStep = "Ask the user whether to continue this task. Only after explicit approval, repeat the intended follow-up with user_approved:true and the same continuation target. Do not start a new chat or change session keys to evade this checkpoint.";
      return {
        task_id: null,
        status: "awaiting_user",
        thread: continuationTarget.thread,
        answer: "",
        ...(sessionKey ? { session_key: sessionKey } : {}),
        continued_from: continuationTarget.taskId,
        continuation: continuationArgs(continuationTarget.taskId),
        followup_budget: error.budget,
        blocker: { code: "followup_approval_required", message: error.message, retryable: false, next_step: nextStep },
        notes: [error.message, nextStep]
      };
    }
    // A send whose ANSWER arrived and whose recording then failed prints the
    // answer and throws, so the CLI caller still has it. Rethrowing here threw
    // it away instead - the one case where that costs the most, since the
    // answer is usually a Pro run someone waited minutes for. Hand it back
    // with the failure attached rather than losing it.
    const rescued = answerRescuedFromFailedPersistence(stdoutLines);
    if (!rescued) {
      const blocked = mcpBlockedConsultOutcome(stdoutLines, error);
      if (blocked) return blocked as unknown as BrowserConsultOutcome;
      throw error;
    }
    const notes = [
      ...stderrLines.filter((line) => !line.startsWith("progress:")),
      `answer_not_saved: ${errorMessage(error)}`
    ];
    return {
      task_id: rescued.taskId,
      status: "answered_not_saved",
      thread: rescued.thread,
      answer: rescued.answer,
      ...(sessionKey ? { session_key: sessionKey } : {}),
      ...browserMetadataFromNotes(notes),
      followup_budget: followupBudget,
      notes
    };
  }
  const result = JSON.parse(stdoutLines.join("\n")) as BrowserConsultOutcome;
  const notes = stderrLines.filter((line) => !line.startsWith("progress:"));
  const canContinue = result.status === "done" && result.request_verified === true && isChatGptConversationUrl(result.thread)
    && !notes.some((line) => /^(?:session_record_warning|receipt_record_warning|answer_incomplete):/.test(line));
  return {
    ...result,
    ...(sessionKey ? { session_key: sessionKey } : {}),
    ...(canContinue && result.task_id ? { continuation: continuationArgs(result.task_id) } : {}),
    followup_budget: followupBudget,
    notes
  };
}

/**
 * One-command recovery for interactive asks: when the send fails because no
 * browser is running, launch the dedicated browser, wait until the saved
 * session is READY, and let the caller retry once. Returns false (never
 * throws) when recovery does not reach readiness, so the original blocker
 * flow stays intact.
 */
/**
 * Is the control port really dead, or was that one unlucky poll?
 *
 * A browser writing a long answer can miss a probe. Ending that one would throw
 * away a consult in flight, so silence has to hold across several tries before
 * anything gets killed.
 */
async function confirmBrowserSilence(port: number | undefined, probes = 3, gapMs = 2_000): Promise<boolean> {
  for (let attempt = 0; attempt < probes; attempt += 1) {
    if (attempt > 0) await sleep(gapMs);
    const status = await getChatGptBrowserStatus({ ...(port !== undefined ? { port } : {}), timeoutMs: 2_000 });
    // Slow is not silent. Three 2s timeouts on a loaded machine used to read as
    // a dead browser, and what followed was SIGTERM to a live one mid-answer.
    if (!statusMeansBrowserDead(status)) return false;
  }
  return true;
}

function autoClearDisabledByEnv(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.PRODEX_NO_AUTO_CLEAR ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

function reportResidualBrowserRecoveryBlocker(
  stderr: (line: string) => void,
  pids: number[],
  port: number
): false {
  const blocker = wedgedBrowserBlocker([...new Set(pids)].sort((left, right) => left - right), port);
  stderr(`recover: failed - ${blocker.message}`);
  stderr(`recover: ${blocker.next_step}`);
  return false;
}

/**
 * What recovery did to the browser, in the words the receipt keeps.
 *
 * Both halves are recorded because both change what the answer came from. The
 * ending case takes someone's running browser with it; the launch case is the
 * quieter one and used to record nothing at all - measured, killing the
 * dedicated browser and sending with --auto-login recovered in three seconds
 * and left warnings: [] on the receipt, the result and the task.
 */
export function browserRecoveredNote(ended: readonly number[]): string {
  return ended.length > 0
    ? `browser_recovered: the dedicated browser stopped answering its control port and prodex ended it (pid ${ended.join(", ")}) and started a fresh one before sending. Anything it was doing at the time is gone; the profile and login were kept.`
    : "browser_recovered: the dedicated browser was not running, so prodex started it with the saved profile before sending. The login was kept; anything the old browser had open is gone.";
}

async function attemptMissingChatGptTabRecovery(
  stderr: (line: string) => void,
  options: { port?: number; notes?: string[] }
): Promise<boolean> {
  const port = resolveCdpPort(options.port);
  return withBrowserSendLock(30_000, (detail) => stderr(`recover: ${detail}`), async () => {
    const saved = await readLastBrowserLoginLaunch();
    if (saved?.port !== undefined && saved.port !== port) {
      throw new Error("Saved browser identity belongs to a different port; no tab was opened.");
    }
    let status = await getChatGptBrowserStatus({ port, timeoutMs: 2_000 });
    if (status.loggedInLikely && status.hasComposer && !status.blocker) return true;
    if (!status.reachable || status.blocker?.code !== "chatgpt_page_missing") {
      if (status.blocker) throw new ChatGptBrowserBlockerError(status.blocker);
      return false;
    }
    if (saved?.headless !== true && resolveBrowserWindowMode({ lastLogin: saved, forRelaunch: true }).headless) {
      throw new ChatGptBrowserBlockerError({
        code: "browser_mode_transition_required",
        message: "The temporary visible browser is still running after its ChatGPT tab closed; reopening a tab would show another window.",
        retryable: false,
        next_step: "Fully quit only the dedicated browser, then retry to launch the saved profile headlessly. On macOS, closing a window alone does not quit Chrome. Do not log in again solely because this transition stopped."
      });
    }
    stderr("recover: the browser is running but its ChatGPT tab was closed; opening one tab and checking the saved login...");
    if (!await openChatGptTab(port)) return false;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      status = await getChatGptBrowserStatus({ port, timeoutMs: 2_000 });
      if (status.loggedInLikely && status.hasComposer && !status.blocker) {
        options.notes?.push("browser_tab_reopened: reopened the closed ChatGPT tab in the running browser and verified the saved login before sending. No previous prompt was resent.");
        return true;
      }
      if (status.blocker && !["login_required", "chatgpt_page_missing", "composer_not_ready", "browser_slow"].includes(status.blocker.code)) {
        throw new ChatGptBrowserBlockerError(status.blocker);
      }
      await sleep(Math.min(500, Math.max(1, deadline - Date.now())));
    }
    if (status.blocker) throw new ChatGptBrowserBlockerError(status.blocker);
    return false;
  });
}

export async function attemptBrowserAutoRecovery(
  stderr: (line: string) => void,
  options: {
    port?: number;
    /** Receives what recovery did to the browser, so the receipt can say it. */
    notes?: string[];
  }
): Promise<boolean> {
  try {
    return await withBrowserSendLock(30_000, (detail) => stderr(`recover: ${detail}`),
      () => recoverBrowserUnderSendLock(stderr, options));
  } catch (error) {
    stderr(`recover: failed - ${errorMessage(error)}`);
    return false;
  }
}

async function recoverBrowserUnderSendLock(
  stderr: (line: string) => void,
  options: { port?: number; notes?: string[] }
): Promise<boolean> {
  const recoveryPort = resolveCdpPort(options.port);
  // Launching is right when the browser is gone and wrong when it is only deaf:
  // a second Chrome on the same profile joins the wedged one rather than
  // replacing it, and the wedged one keeps burning CPU while nobody looks. This
  // runs unattended for agents, so it is the path that let four days pass.
  // The same record the relaunch below reads, read once and used for both: the
  // scan matches the main process by port but its helpers by profile, so
  // scanning the DEFAULT profile for a custom-profile user put a second,
  // healthy browser's renderers on the list this function kills.
  const lastLogin = await readLastBrowserLoginLaunch().catch(() => undefined);
  const savedIdentityBelongsToAnotherPort =
    lastLogin?.port !== undefined &&
    lastLogin.port !== recoveryPort;
  if (savedIdentityBelongsToAnotherPort) {
    stderr(
      `recover: failed - saved browser identity belongs to port ${lastLogin.port}, not requested port ${recoveryPort}. Run \`prodex pro browser login --port ${recoveryPort} --headed\` with the intended profile before retrying; prodex will not launch an unknown account.`
    );
    return false;
  }
  const current = await getChatGptBrowserStatus({ port: recoveryPort, timeoutMs: 2_000 });
  if (current.reachable && current.loggedInLikely && current.hasComposer && !current.blocker) {
    if (!lastLogin?.profile_dir) {
      stderr("recover: stopped - a READY browser has no saved profile identity; no automatic retry is allowed.");
      return false;
    }
    const { getDedicatedBrowserHeadlessMode } = await import("./browser-handoff.js");
    // The process check also verifies canonical profile ownership.
    getDedicatedBrowserHeadlessMode({ port: recoveryPort, profileDir: lastLogin.profile_dir });
    stderr("recover: browser is READY - reusing it without relaunching...");
    return true;
  }
  if (current.reachable || !statusMeansBrowserDead(current)) {
    const state = current.blocker?.code ?? "not_ready";
    stderr(`recover: stopped - browser is not confirmed stopped or ready (${state}); no browser was ended, launched, or changed.`);
    return false;
  }
  const lastLoginForPort = lastLogin?.port === undefined || lastLogin.port === recoveryPort ? lastLogin : undefined;
  let windowMode: BrowserWindowMode;
  try {
    windowMode = resolveBrowserWindowMode({ ...(lastLogin ? { lastLogin } : {}), forRelaunch: true });
  } catch (error) {
    stderr(`recover: failed - ${errorMessage(error)}`);
    return false;
  }
  const scanFor = {
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(lastLoginForPort?.profile_dir ? { profileDir: lastLoginForPort.profile_dir } : {})
  };
  const wedged = findWedgedBrowser(scanFor);
  if (wedged.length > 0) {
    // Confirm the silence before ending anything: one missed poll is a busy
    // browser, several in a row is a dead one.
    const confirmedSilent = await confirmBrowserSilence(options.port);
    const plan = browserRecoveryPlan({
      reachable: false,
      wedgedPids: wedged,
      confirmedSilent,
      autoClearDisabled: autoClearDisabledByEnv()
    });
    if (plan === "reset-first") {
      const blocker = wedgedBrowserBlocker(wedged, resolveCdpPort(options.port));
      stderr(`recover: ${blocker.message}`);
      stderr(`recover: ${blocker.next_step}`);
      return false;
    }
    stderr(`recover: the browser stopped answering; ending it (pid ${wedged.join(", ")}) and starting a fresh one...`);
    // Keep the attempt even if launch fails; completion is recorded after READY.
    options.notes?.push(`browser_recovery_started: prodex began restarting the unresponsive dedicated browser (pid ${wedged.join(", ")}).`);
    const termination = await endWedgedBrowser(wedged);
    if (termination.failed.length > 0) {
      return reportResidualBrowserRecoveryBlocker(stderr, termination.failed, recoveryPort);
    }
    // Wait for the profile lock to actually clear rather than guessing at a
    // delay: the replacement launch fails outright if the old process still
    // holds it, which is how the first self-heal attempt ended.
    let residualPids: number[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      residualPids = findWedgedBrowser(scanFor);
      if (residualPids.length === 0) break;
      if (attempt < 9) await sleep(1_000);
    }
    if (residualPids.length > 0) {
      return reportResidualBrowserRecoveryBlocker(stderr, residualPids, recoveryPort);
    }
  }
  stderr("recover: browser is not running - launching the dedicated ChatGPT browser (Ctrl+C aborts)...");
  try {
    // Reuse the profile the user last logged in with; launching the default
    // profile for a custom-profile user would wait on the wrong (logged-out)
    // profile or, worse, silently send to a different account.
    // Recovery follows the same precedence as login. In particular, one
    // supplied false env setting selects the env group and disables saved
    // modes instead of being mistaken for "not configured".
    const virtualDisplay = windowMode.virtualDisplay
      ? await ensureVirtualDisplay(
          lastLoginForPort?.virtual_display !== undefined ? { displayNumber: lastLoginForPort.virtual_display } : {}
        )
      : undefined;
    const opened = openChatGptBrowser({
      ...(options.port !== undefined ? { port: options.port } : {}),
      ...(lastLoginForPort?.profile_dir ? { profileDir: lastLoginForPort.profile_dir } : {}),
      // Always pass the resolved boolean. Omitting false lets the browser
      // boundary re-read PRODEX_HEADLESS and revive stale environment state.
      headless: windowMode.headless,
      ...(virtualDisplay ? { virtualDisplay: { displayNumber: virtualDisplay.displayNumber, xauthority: virtualDisplay.xauthority } } : {})
    });
    await assertBrowserLaunchStayedAlive(opened);
    let minimized = false;
    if (windowMode.minimized) {
      const outcome = await minimizeChatGptWindow({ port: opened.port }).catch(() => undefined);
      minimized = outcome?.minimized === true;
      if (minimized) stderr("recover: window minimized again");
    }
    // Record the actual launch before waiting for authentication. A manual
    // login must target this profile and display even if readiness is blocked.
    await recordBrowserLoginLaunch({
      profile_dir: opened.profileDir,
      port: opened.port,
      headless: windowMode.headless,
      minimized,
      ...(virtualDisplay ? { virtual_display: virtualDisplay.displayNumber } : {})
    });
    const ready = await waitForChatGptLoginReady(stderr, {
      port: opened.port,
      timeoutMs: 120_000,
      windowMode,
      headedLoginCommand: formatHeadedBrowserLoginCommand(undefined, {
        profileDir: opened.profileDir,
        port: opened.port
      }),
      headlessRecoveryCommand: formatVisibleAuthRecoveryCommand(undefined, { profileDir: opened.profileDir, port: opened.port })
    });
    if (!ready) return false;
    stderr("recover: browser READY - retrying the send...");
    options.notes?.push(browserRecoveredNote(wedged));
    return true;
  } catch (error) {
    stderr(`recover: failed - ${errorMessage(error)}`);
    return false;
  }
}

async function completeVisibleAuthRecovery(
  io: CliIO,
  options: {
    port: number; profileDir: string; sourceCli?: string; commandOptions: BrowserCommandOptions;
    shouldWait: boolean; timeoutMs: number;
  }
): Promise<number> {
  return withBrowserSendLock(options.timeoutMs, (detail) => io.stderr(`recovery: ${detail}`), async () => {
    const { closeBlockedHeadlessBrowserForVisibleAuth, getDedicatedBrowserHeadlessMode } = await import("./browser-handoff.js");
    io.stderr("recovery: verifying the blocked headless browser before graceful visible handoff...");
    let url: string;
    try {
      ({ url } = await closeBlockedHeadlessBrowserForVisibleAuth({ port: options.port, profileDir: options.profileDir }));
    } catch (error) {
      if (error instanceof ChatGptBrowserBlockerError) {
        throw new ChatGptBrowserBlockerError({
          ...error.blocker,
          next_step: `Resolve only the reported visible state, then retry \`${formatVisibleAuthRecoveryCommand(options.sourceCli, { ...options.commandOptions, profileDir: options.profileDir, port: options.port })}\`. No browser was force-killed or replaced.`
        });
      }
      throw error;
    }
    const opened = openChatGptBrowser({ port: options.port, profileDir: options.profileDir, headless: false, url });
    await assertBrowserLaunchStayedAlive(opened, options.commandOptions.launchTimeoutMs);
    if (getDedicatedBrowserHeadlessMode({ port: opened.port, profileDir: opened.profileDir })) {
      throw new Error("The replacement browser is still headless; visible recovery was not recorded.");
    }
    await recordBrowserLoginLaunch({ port: opened.port, profile_dir: opened.profileDir, headless: false, minimized: false, resume_headless: true });
    printBrowserLoginGuide(io.stdout, {
      opened: true, reusedProfile: true, loginUrl: url, profileDir: opened.profileDir, port: opened.port,
      sourceCli: options.sourceCli, commandOptions: options.commandOptions
    });
    io.stdout("recovery: visible browser opened with the same profile and page. Complete a manual step only if ChatGPT requests it; no prompt was sent.");
    io.stdout("recovery: this visible window is temporary. After the dedicated browser fully exits, the next launch remains headless. On macOS, closing its window alone may leave Chrome running; prodex will not reopen that temporary visible window automatically.");
    if (!options.shouldWait) return 0;
    const ready = await waitForChatGptLoginReady(io.stderr, {
      port: opened.port,
      timeoutMs: options.timeoutMs,
      windowMode: { headless: false, virtualDisplay: false, minimized: false },
      headedLoginCommand: formatHeadedBrowserLoginCommand(options.sourceCli, { ...options.commandOptions, profileDir: opened.profileDir, port: opened.port })
    });
    return ready ? 0 : 1;
  }, "--wait-timeout-ms");
}

/**
 * Why a headless handoff sat on Cloudflare's check, and the way out. Measured
 * 2026-10-20 on M3: headless Chrome reported "HeadlessChrome/155.0.0.0" and an
 * 800x600 screen and stayed on "Just a moment", right after a visible sign-in.
 * WSL works because its browser is ordinary Chrome on a virtual display.
 */
export function headlessCloudflareHint(code: string | undefined, platform: NodeJS.Platform): string | undefined {
  if (code !== "cloudflare_check") return undefined;
  const cause = "Cloudflare keeps headless Chrome on its check (it identifies itself as HeadlessChrome), so another login or handoff will not get past it.";
  return platform === "darwin"
    ? `${cause} macOS has no virtual display for Chrome; run the dedicated browser in the browser container instead (docs/container-browser.md), or keep a visible window open behind your other windows.`
    : `${cause} Run it on a virtual display instead, with no window on screen: \`prodex pro browser login --virtual-display\`.`;
}

async function completeBackgroundBrowserLogin(
  io: CliIO,
  options: { port: number; profileDir: string; timeoutMs: number; headedLoginCommand: string; headlessRecoveryCommand: string }
): Promise<number> {
  // An agent sending consults back to back left no 5 s gap (measured
  // 2026-10-20 on M3), so the handoff queues for its turn like a send does.
  return withBrowserSendLock(options.timeoutMs, (detail) => io.stderr(`background: ${detail}`), async () => {
    const { closeIdleChatGptBrowserForHandoff, getDedicatedBrowserHeadlessMode } = await import("./browser-handoff.js");
    io.stderr("background: checking the dedicated browser before graceful handoff...");
    const { url } = await closeIdleChatGptBrowserForHandoff({ port: options.port, profileDir: options.profileDir });
    const opened = openChatGptBrowser({ port: options.port, profileDir: options.profileDir, headless: true, url });
    await assertBrowserLaunchStayedAlive(opened);
    // This records the actual process, not a claim that authentication succeeded.
    const actualHeadless = getDedicatedBrowserHeadlessMode({ port: opened.port, profileDir: opened.profileDir });
    await recordBrowserLoginLaunch({ port: opened.port, profile_dir: opened.profileDir, headless: actualHeadless, minimized: false });
    if (!actualHeadless) throw new Error("The replacement browser is not actually headless; background readiness was not confirmed.");
    const ready = await waitForChatGptLoginReady(io.stderr, {
      port: opened.port,
      timeoutMs: options.timeoutMs,
      windowMode: { headless: true, virtualDisplay: false, minimized: false },
      verifiedHeadedHandoff: true,
      headedLoginCommand: options.headedLoginCommand,
      headlessRecoveryCommand: options.headlessRecoveryCommand
    });
    if (!ready) {
      const status = await getChatGptBrowserStatus({ port: opened.port, timeoutMs: 5_000 }).catch(() => undefined);
      io.stderr(`background: NOT READY (${status?.blocker?.code ?? "not_ready"}). The same profile was kept; this is not proof that your saved login was lost. No prompt was sent.`);
      const hint = headlessCloudflareHint(status?.blocker?.code, process.platform);
      if (hint) io.stderr(`background: ${hint}`);
      return 1;
    }
    if (!getDedicatedBrowserHeadlessMode({ port: opened.port, profileDir: opened.profileDir })) throw new Error("The replacement browser is not actually headless; background readiness was not confirmed.");
    io.stdout("background: READY - the saved login works headless, with no visible window. You may close this terminal; later consults reuse this mode.");
    return 0;
  }, "--wait-timeout-ms");
}

export interface LoginWaitDeps {
  statusFn?: typeof getChatGptBrowserStatus;
  sleepFn?: (ms: number) => Promise<void>;
  now?: () => number;
  openTabFn?: (port: number) => Promise<unknown>;
}

function needsVisibleAuthRecovery(code?: string): boolean {
  return code !== undefined && ["login_required", "cloudflare_check", "captcha_required", "permission_required"].includes(code);
}

function manualVisibleInspectionStep(headedLoginCommand: string): string {
  return `For visible inspection, close the dedicated browser yourself only when no work is active, then run \`${headedLoginCommand}\`.`;
}

/**
 * Guided login: poll the visible browser until a logged-in ChatGPT tab with a
 * usable composer appears, narrating each state change so the user knows what
 * manual step (login, challenge, opening a chat) is still missing.
 */
export async function waitForChatGptLoginReady(
  stderr: (line: string) => void,
  options: {
    port: number;
    timeoutMs?: number;
    pollMs?: number;
    windowMode?: BrowserWindowMode;
    /** Set only after the same profile passed the signed-in headed handoff guard. */
    verifiedHeadedHandoff?: boolean;
    headedLoginCommand?: string;
    headlessRecoveryCommand?: string;
  },
  deps: LoginWaitDeps = {}
): Promise<boolean> {
  const statusFn = deps.statusFn ?? getChatGptBrowserStatus;
  const sleepFn = deps.sleepFn ?? sleep;
  const now = deps.now ?? Date.now;
  const openTabFn = deps.openTabFn ?? openChatGptTab;
  const timeoutMs = options.timeoutMs ?? 300_000;
  const pollMs = options.pollMs ?? 2_000;
  const hasInteractiveWindow = options.windowMode?.headless !== true && options.windowMode?.virtualDisplay !== true;
  const headedLoginCommand = options.headedLoginCommand ?? "prodex pro browser login --headed";
  const manualInspection = manualVisibleInspectionStep(headedLoginCommand);
  const startedAt = now();
  stderr(
    hasInteractiveWindow
      ? "login: waiting for ChatGPT readiness in the dedicated Chrome browser (complete any visible step it requests; Ctrl+C stops waiting)..."
      : "login: waiting for ChatGPT readiness (no interactive window; the observed blocker determines the next step; Ctrl+C stops waiting)..."
  );
  let lastState = "";
  let lastStatus: Awaited<ReturnType<typeof getChatGptBrowserStatus>> | undefined;
  let openMissingTabAttempts = 0;
  while (now() - startedAt < timeoutMs) {
    const status = await statusFn({ port: options.port, timeoutMs: 1_500 });
    lastStatus = status;
    // A running Chrome with no chatgpt.com tab leaves the user nothing to log
    // into, so prodex opens one. Keep trying while the tab is still missing:
    // one silent attempt that fails looks exactly like no attempt, which is how
    // a real machine sat for a minute reporting the missing tab and ended
    // not-ready with nothing to go on.
    if (status.reachable && status.blocker?.code === "chatgpt_page_missing") {
      const attempt = openMissingTabAttempts + 1;
      openMissingTabAttempts = attempt;
      stderr(
        attempt === 1
          ? "login: the running Chrome had no ChatGPT tab - opening a ChatGPT tab in it..."
          : `login: still no ChatGPT tab - opening one again (attempt ${attempt})...`
      );
      const opened = await openTabFn(options.port);
      if (opened === false) {
        stderr(
          hasInteractiveWindow
            ? "login: could not open a ChatGPT tab through the debug port; open https://chatgpt.com/ in that browser."
            : `login: could not open a ChatGPT tab through the debug port. ${manualInspection}`
        );
      }
      await sleepFn(pollMs);
      continue;
    }
    const blocker = status.blocker;
    const blockerNextStep = blocker?.next_step ? ` Next: ${blocker.next_step}` : "";
    if (!hasInteractiveWindow && blocker && needsVisibleAuthRecovery(blocker.code)) {
      if (options.verifiedHeadedHandoff) {
        stderr(`login: blocked - ${blocker.message}`);
        stderr(`login: NOT READY - ${blocker.code}. Sign-in was verified before the headless handoff, but the same profile is not ready headlessly.`);
        stderr("login: Another login is not a demonstrated fix. Stop automatic recovery and inspect this headless failure before another login or mode change. No further window will be opened automatically.");
        return false;
      }
      const visibleStep = options.windowMode?.headless === true && options.headlessRecoveryCommand
        ? `run \`${options.headlessRecoveryCommand}\` to handle it visibly.`
        : `${manualInspection} Handle the reported step visibly.`;
      stderr(`login: blocked - ${blocker.message}${blockerNextStep}`);
      stderr(
        `login: NOT READY - ${blocker.code} requires visible manual handling. No interactive window is available; ${visibleStep}`
      );
      return false;
    }
    const state = !status.reachable
      ? "login: browser starting..."
      : status.blocker
        ? `login: blocked - ${status.blocker.message}${blockerNextStep}`
        : !status.loggedInLikely
          ? hasInteractiveWindow
            ? "login: ChatGPT is reachable, but login readiness is not yet confirmed; review any visible browser prompt..."
            : "login: ChatGPT is reachable, but login readiness is not yet confirmed; waiting for page readiness evidence..."
          : !status.hasComposer
            ? hasInteractiveWindow
              ? "login: login looks active; open a chat so the prompt composer is visible..."
              : "login: login looks active, but no prompt composer is ready; waiting for a usable chat..."
            : "";
    if (state === "") {
      stderr(`login: READY - logged-in ChatGPT tab with composer detected (${Math.round((now() - startedAt) / 1000)}s).`);
      return true;
    }
    if (state !== lastState) {
      lastState = state;
      stderr(state);
    }
    const remainingMs = timeoutMs - (now() - startedAt);
    if (remainingMs <= 0) break;
    await sleepFn(Math.min(pollMs, Math.max(1, remainingMs)));
  }
  const timeoutPrefix = `login: not ready after ${Math.round(timeoutMs / 1000)}s`;
  if (lastStatus?.blocker) {
    const nextStep = lastStatus.blocker.next_step ? ` Next: ${lastStatus.blocker.next_step}` : "";
    stderr(`${timeoutPrefix}; last blocker ${lastStatus.blocker.code}: ${lastStatus.blocker.message}${nextStep}`);
  } else if (!lastStatus?.reachable) {
    stderr(
      hasInteractiveWindow
        ? `${timeoutPrefix}; browser startup was not confirmed. Check the dedicated Chrome browser, then verify with \`prodex pro browser check\`.`
        : `${timeoutPrefix}; browser startup was not confirmed. ${manualInspection}`
    );
  } else if (lastStatus.loggedInLikely && !lastStatus.hasComposer) {
    stderr(
      hasInteractiveWindow
        ? `${timeoutPrefix}; login looked active, but the prompt composer was not detected. Open a normal ChatGPT chat or Project thread, then verify with \`prodex pro browser check\`.`
        : `${timeoutPrefix}; login looked active, but the prompt composer was not detected. ${manualInspection}`
    );
  } else {
    stderr(
      hasInteractiveWindow
        ? `${timeoutPrefix}; ChatGPT was reachable, but login readiness was not yet confirmed. Review the dedicated Chrome browser, then verify with \`prodex pro browser check\`.`
        : `${timeoutPrefix}; ChatGPT was reachable, but login readiness was not yet confirmed. ${manualInspection}`
    );
  }
  return false;
}

export async function assertBrowserLaunchStayedAlive(opened: ChatGptBrowserLaunch, timeoutMs?: number): Promise<void> {
  const outcome = await waitForBrowserLaunchReady(opened, timeoutMs);
  if (outcome.reachable) return;
  if (outcome.earlyExit) {
    const detail = formatBrowserEarlyExit(outcome.earlyExit);
    throw new Error(
      `Chrome/Chromium exited before DevTools became reachable (${detail}). Check the visible browser environment, profile lock, display access, or PRODEX_CHROME, then retry.`
    );
  }
  // A browser prodex cannot reach is of no use to it, and left running it
  // made every later attempt refuse it as wedged (measured 2026-10-19).
  await endLaunchedBrowser(opened.processId);
  if (!(await canBindLoopbackPort(opened.port))) {
    throw new Error(
      `Chrome started, but its DevTools control port ${opened.port} on 127.0.0.1 is already taken, so prodex cannot reach it. ` +
        `On WSL with networkingMode=mirrored, Windows reserves port ranges at boot and they apply inside WSL too ` +
        `(measured 2026-10-19: 9240-9339 reserved, covering 9333); list them with \`netsh interface ipv4 show excludedportrange protocol=tcp\`. ` +
        `Free the port (as administrator: \`net stop winnat\` then \`net start winnat\`; a Windows dynamic port range starting at 49152 keeps it from coming back), ` +
        `or use another port with --port or PRODEX_CDP_PORT. The browser prodex started was closed.`
    );
  }
  throw new Error(
    `Chrome/Chromium did not expose a reachable DevTools endpoint after launch. Check the visible browser environment, profile lock, display access, or PRODEX_CHROME, then retry. The browser prodex started was closed.`
  );
}

async function endLaunchedBrowser(processId: number | undefined): Promise<void> {
  if (!processId) return;
  const alive = () => {
    try {
      process.kill(processId, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    process.kill(processId, "SIGTERM");
  } catch {
    return;
  }
  for (let waited = 0; waited < 5_000 && alive(); waited += 100) await sleep(100);
  if (alive()) {
    try {
      process.kill(processId, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

/** Whether anything already holds this loopback port, a Windows reservation included. */
function canBindLoopbackPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createNetServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

/** Whether a send asked for ChatGPT's Pro step, on either axis that can name it. */
export function isProSelection(selection: { model?: string; effort?: string; proMode?: string }): boolean {
  if (selection.proMode !== undefined) return true;
  return namesPro(selection.model) || namesPro(selection.effort);
}

/**
 * Whether a Pro request was actually answered by Pro, per ChatGPT's own tag on
 * the message. Undefined when Pro was not asked for, or when no tag came back
 * to check against - there is nothing to certify in either case.
 *
 * The receipt already carried the request and the answering model separately,
 * leaving the comparison to whoever read it later. The question a caller has
 * is "can I count this as a Pro review?", and a consult that asked for Pro and
 * was answered by gpt-5-6-thinking was recorded as a clean success.
 */
export function proSelectionVerified(selection: {
  model?: string;
  effort?: string;
  proMode?: string;
  modelSlug?: string;
}): boolean | undefined {
  if (!isProSelection(selection)) return undefined;
  if (!selection.modelSlug) return undefined;
  return /pro/i.test(selection.modelSlug);
}

/**
 * Why model_used is "unknown" and pro_verified is missing. ChatGPT stopped
 * tagging answers with the model that wrote them (measured 2026-11-17: no
 * data-message-model-slug anywhere on the page, and nothing else on screen
 * names it), and prodex reads rendered page content only. Leaving both fields
 * out without a word read as "not checked" rather than "cannot be checked".
 * Since that is every consult now, it is one line, not a warning: a
 * model_unverified warning on each answer only taught callers to repeat it.
 */
export function modelUsedLine(modelSlug: string | undefined): string {
  return modelSlug ? `model_used: ${modelSlug}` : "model_used: unknown (the ChatGPT page does not name the answering model)";
}

/**
 * A temporary chat is not saved; a project chat is. Entering a project leaves
 * temporary mode, so asking for both is asking for two different things, and
 * prodex used to attempt both and die inside the project step with "composer
 * did not rebind". A pinned default project is suppressed instead of refused:
 * the per-call flag is the more specific instruction.
 */
export function temporaryProjectConflict(input: { temporary: boolean; explicitProject?: string }): string | undefined {
  if (!input.temporary || input.explicitProject === undefined) return undefined;
  return (
    `--temporary and --project cannot be combined: a temporary chat is never saved, and a chat inside a project is. ` +
    `Drop --temporary to send into "${input.explicitProject}", or drop --project to send a throwaway chat.`
  );
}

/**
 * What a send actually selects, given the per-ask flags and the persisted
 * defaults.
 *
 * Explicit flags beat persisted defaults - except that a saved effort used to
 * beat an explicit `--model Pro`, because Pro IS the top step of the effort
 * slider: setting any other step deselects it. So the send ran at the saved
 * effort, the answer came from a lesser model, and the warning about it told
 * the caller to clear a saved MODEL default, which was not what overrode
 * anything. Asking for Pro on the model axis now suppresses a saved effort
 * exactly as `--effort` suppresses a saved model. A saved pro_mode survives:
 * it only refines Pro.
 *
 * Combining an explicit model with an explicit effort is left alone - that is
 * the caller saying both out loud, and the picker warns about it.
 */
export function resolveSelectionAxes<M extends string, P extends string, E extends string>(input: {
  explicit: { model?: M; proMode?: P; effort?: E };
  defaults?: { model?: M; pro_mode?: P; effort?: E };
}): { model?: M; proMode?: P; effort?: E } {
  const { explicit } = input;
  const defaults = input.defaults;
  const reasoningAxisChosen = explicit.proMode !== undefined || explicit.effort !== undefined;
  // Pro, and any other Chat step given as a model, is a position of the same
  // slider a saved effort sets, so asking for it answers the effort question.
  const explicitlyPro = explicit.model !== undefined && (namesPro(explicit.model) || chatStepNamedAsModel(explicit.model) !== undefined);
  const model = explicit.model ?? (explicit.effort !== undefined ? undefined : defaults?.model);
  const proMode = explicit.proMode ?? (reasoningAxisChosen ? undefined : defaults?.pro_mode);
  const effort = explicit.effort ?? (reasoningAxisChosen || explicitlyPro ? undefined : defaults?.effort);
  return {
    ...(model !== undefined ? { model } : {}),
    ...(proMode !== undefined ? { proMode } : {}),
    ...(effort !== undefined ? { effort } : {})
  };
}

/**
 * A blank project here can only be the repo's saved default: explicit flags are
 * refused as blank before this. setup accepted one until 0.40.43, and a send
 * then searched the shared browser's sidebar for a project with no name before
 * failing as project_not_found (measured 2026-10-28).
 */
function assertSavedProjectNotBlank(project: string | undefined): void {
  if (project !== undefined && !project.trim()) {
    throw new Error(
      "The default project saved for this repo in .bridge/config.local.json is blank, so there is no project to send into. " +
        'Clear it with `prodex setup --clear-project` (or pin one with `prodex setup --project "name"`), or pass --project or --no-project for this send.'
    );
  }
}

/**
 * Scrub project names out of text that gets persisted.
 *
 * Both names count. A send that CREATES its project names it in exactly the
 * same failures - the binding refusal, the composer that never appeared, the
 * sidebar click that missed - and only the requested name was ever scrubbed,
 * so those records kept a real project name while the equivalent record for an
 * existing project did not.
 */
export function redactProjectNames(text: string, names: readonly (string | undefined)[]): string {
  let redacted = text;
  // Longest first: a project named "Notes" inside "Notes Archive" would
  // otherwise leave "<project> Archive" behind. A blank name names nothing;
  // replacing it turned every space of a record into "<project>".
  for (const name of [...names].filter((name): name is string => Boolean(name?.trim())).sort((a, b) => b.length - a.length)) {
    // As a word: a plain substring replacement read "Go" inside "Google". The
    // boundary applies only at an ASCII word character, since a name in a
    // script like Korean takes its particles directly ("회의록에서").
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const before = /^[A-Za-z0-9_]/.test(name) ? "(?<![A-Za-z0-9_])" : "";
    const after = /[A-Za-z0-9_]$/.test(name) ? "(?![A-Za-z0-9_])" : "";
    redacted = redacted.replace(new RegExp(`${before}${escaped}${after}`, "g"), "<project>");
  }
  return redacted;
}

/** The project name is scrubbed in records; the rest of a selection is not. */
export function redactSelectionForRecord(
  selection: Record<string, string>,
  redact: (text: string) => string
): Record<string, string> {
  const recorded: Record<string, string> = {};
  for (const [key, value] of Object.entries(selection)) {
    recorded[key] = key === "project" || key === "project_new" ? redact(value) : value;
  }
  return recorded;
}

/** The redactor a record needs when it has only the selection to go on. */
function redactProjectNamesForRecord(selection: Record<string, string>): (text: string) => string {
  return (text: string) => redactProjectNames(text, [selection.project, selection.project_new]);
}

/**
 * A recorded blocker, read with what the classifier knows NOW.
 *
 * Records keep the code they were written with. Most of the failures that
 * recur were the catch-all when they were recorded - 178 of 296 in this
 * machine's ledger - and only got their own codes afterwards, so a report
 * grouped by the recorded code kept showing "browser_send_failed: ..." rows
 * for causes that have names. Re-reading the message through the classifier
 * names them; a message it still cannot place keeps its recorded code, and a
 * record that was never the catch-all is left exactly as written.
 */
export function reclassifyRecordedBlocker(recorded: { code: string; message: string }): { code: string; message: string } {
  if (!CATCH_ALL_CODES.has(recorded.code)) return { code: recorded.code, message: recorded.message };
  const live = browserSendBlockerFromError(new Error(recorded.message));
  return { code: CATCH_ALL_CODES.has(live.code) ? recorded.code : live.code, message: recorded.message };
}

export function browserSendBlockerFromError(error: unknown): { code: string; message: string; retryable: boolean; next_step?: string; thread?: string } {
  const blocker = typeof error === "object" && error !== null && "blocker" in error ? (error as { blocker?: unknown }).blocker : undefined;
  if (
    typeof blocker === "object" &&
    blocker !== null &&
    "code" in blocker &&
    "message" in blocker &&
    "retryable" in blocker &&
    typeof blocker.code === "string" &&
    typeof blocker.message === "string" &&
    typeof blocker.retryable === "boolean"
  ) {
    return {
      code: blocker.code,
      message: blocker.message,
      retryable: blocker.retryable,
      ...("next_step" in blocker && typeof blocker.next_step === "string" ? { next_step: blocker.next_step } : {}),
      // A blocker that knows which thread the prompt landed in is the only
      // place that URL exists - keep it so callers get a link, not prose.
      ...("thread" in blocker && typeof blocker.thread === "string" ? { thread: blocker.thread } : {})
    };
  }
  const message = errorMessage(error);
  if (/ChatGPT web UI may have changed/.test(message)) {
    return {
      code: "send_ui_changed",
      message,
      retryable: true,
      next_step: "Update prodex (npm i -g @youdie006/prodex@latest); if it persists, report it at https://github.com/youdie006/prodex/issues or paste the prompt manually in the visible browser."
    };
  }
  // Match the raw ms whether the message uses the old "after 90000ms" form or
  // the newer human-readable "after 20 min (1200000ms)" form.
  const thread =
    typeof error === "object" && error !== null && "thread" in error && typeof (error as { thread?: unknown }).thread === "string"
      ? ((error as { thread: string }).thread)
      : undefined;
  const requestId =
    typeof error === "object" &&
    error !== null &&
    "requestId" in error &&
    typeof (error as { requestId?: unknown }).requestId === "string" &&
    ProdexRequestIdSchema.safeParse((error as { requestId: string }).requestId).success
      ? (error as { requestId: string }).requestId
      : undefined;
  const timedOut = message.match(/Timed out after [\s\S]*?(\d+)\s*ms/);
  if (timedOut) {
    // Marked sends recover the exact request. Legacy timeout errors retain a
    // concrete doubled budget so the user need not guess one.
    const usedMs = Number(timedOut[1]);
    const suggestedMs = Number.isFinite(usedMs) && usedMs > 0 ? usedMs * 2 : 600_000;
    return {
      code: "send_timeout",
      message,
      // A marked request in a thread was posted: resending puts the question in
      // a second conversation, which next_step already says not to do. The
      // flag said the opposite (measured 2026-10-07).
      retryable: !(thread && requestId),
      ...(thread ? { thread } : {}),
      next_step:
        thread && requestId
          ? `Do not resend automatically. ChatGPT often finishes after prodex gives up; recover that exact request instead: \`prodex pro browser recover --target-url ${thread} --request-id ${requestId}\`.`
          : `Rerun with a bigger budget (${formatDurationMs(suggestedMs)}): \`prodex pro browser ask --timeout-ms ${suggestedMs} "<same prompt>"\`.` +
            (thread
              ? ` ChatGPT often finishes after prodex gives up - fetch that answer instead of re-asking: \`prodex pro browser recover --target-url ${thread}\`.`
              : "")
    };
  }
  // A CDP command timeout means the page's renderer stalled, which in the
  // field means a very long thread (or a long prompt landing on one). Generic
  // "resolve the browser issue manually" advice gave the caller nothing to do.
  // The browser lock refusing is not a browser issue: another prodex send owns
  // the window. Sending people to "resolve the visible browser issue" for it
  // pointed at a problem that did not exist.
  if (/Another prodex browser send is in progress/.test(message)) {
    return {
      code: "browser_busy",
      message,
      retryable: true,
      next_step:
        "Another prodex send holds the browser. Wait for it to finish and retry, or pass a longer --timeout-ms, which is also the queue budget."
    };
  }
  // The composer would have posted somewhere other than the project that was
  // asked for, so nothing was sent. A prompt that lands in another project is
  // worse than a blocker: the receipt records the project the caller asked for,
  // and the answer is somewhere nobody is looking.
  if (/composer did not bind to project/.test(message)) {
    return {
      code: "project_not_bound",
      message,
      retryable: true,
      next_step:
        "Nothing was sent, so nothing landed in the wrong project. Retry - the composer normally binds on the next navigation - or open the project once in the visible browser and send again."
    };
  }
  // Everything below came out of the ledger rather than out of the code: 178
  // of 296 recorded blockers were the catch-all, and replaying their messages
  // through this function showed 109 still landing there - each one told to
  // "resolve the visible browser issue manually", which is advice for a
  // problem nobody has. These are the recurring ones that are still reachable,
  // in the order they actually happen.
  //
  // All of them fail BEFORE the prompt is submitted: the selection steps and
  // the post-insertion check all run ahead of the send, so "nothing was sent"
  // is a fact here and not a hope.
  if (/Refusing to click/.test(message)) {
    return {
      code: "click_blocked",
      message,
      retryable: true,
      next_step:
        "Something on the page was sitting over the control prodex needed, so nothing was sent. Retry - these covers are " +
        "usually a banner or a menu that goes away on its own - or clear it in the visible browser."
    };
  }
  if (/Composer text did not match the prompt after insertion|Composer stayed empty after text insertion/.test(message)) {
    return {
      code: "composer_text_mismatch",
      message,
      retryable: true,
      next_step:
        "The composer did not end up holding the prompt, so nothing was sent. Clear whatever is in it in the visible " +
        "browser and retry, or send into a fresh chat with --new-chat."
    };
  }
  if (/did not finish accepting .* within the upload budget/.test(message)) {
    return {
      code: "attachment_upload_timeout",
      message,
      retryable: true,
      next_step:
        "ChatGPT was still ingesting the attachment when the budget ran out, so nothing was sent. Retry with a longer " +
        "--timeout-ms, or inline a text file with --file instead of uploading it."
    };
  }
  if (/composer tools menu has no "/.test(message)) {
    return {
      code: "tool_not_offered",
      message,
      // The menu was read and the tool is not in it; asking again reads the
      // same menu.
      retryable: false,
      next_step: "Nothing was sent. This account's composer does not offer that tool - drop --tool and ask for the same thing in the prompt."
    };
  }
  if (/model selector button not found|did not expose its power slider|Could not open the ChatGPT model selector|model menu is not open|power slider not found/.test(message)) {
    return {
      code: "composer_not_ready",
      message,
      retryable: true,
      next_step:
        "The composer had not finished rendering its picker, so nothing was sent. Retry - it is usually a moment behind " +
        "a page that has just navigated, and a send right after another one lands on it mid-render."
    };
  }
  if (/but the composer never showed it as active/.test(message)) {
    return {
      code: "tool_not_applied",
      message,
      retryable: true,
      next_step:
        "The composer tool was chosen but never turned on, so nothing was sent. Retry, or drop --tool and ask for the " +
        "same thing in the prompt."
    };
  }
  // Zero projects on screen is not a missing name; it is a sidebar prodex could
  // not read. Measured 2026-09-29: ChatGPT renamed the row controls, every
  // project send said "0 projects visible" with nine projects on screen, and
  // calling that "not found, do not retry" sent the caller away from the one
  // thing worth doing - checking the browser and retrying once it reads again.
  if (/ChatGPT project not found in sidebar/.test(message) && /no sidebar projects could be read|\(0 projects visible/.test(message)) {
    return {
      code: "sidebar_projects_unreadable",
      message,
      retryable: true,
      next_step:
        "Nothing was sent. prodex could not read any project in the sidebar - it may not have rendered yet, or ChatGPT " +
        "changed how it lists projects. Run `prodex pro browser projects`: if it lists none while the sidebar shows " +
        "them, update prodex; otherwise retry."
    };
  }
  if (/ChatGPT project not found in sidebar/.test(message)) {
    return {
      code: "project_not_found",
      message,
      // prodex already waits for the sidebar to hydrate before saying this, so
      // the name is genuinely not there; asking again asks the same sidebar.
      retryable: false,
      next_step:
        "Nothing was sent. The sidebar has no project by that name - list the exact spellings with " +
        "`prodex pro browser projects`, then pass one of those, or send without --project."
    };
  }
  if (/Clicking project "[^"]*" did not navigate/.test(message)) {
    return {
      code: "project_navigation_failed",
      message,
      retryable: true,
      next_step:
        "The sidebar click did not move the tab into the project, so nothing was sent. Retry, or open the project once " +
        "in the visible browser and send again."
    };
  }
  if (/Pro option not found in the model menu/.test(message)) {
    return {
      code: "selection_not_applied",
      message,
      retryable: false,
      next_step:
        "Nothing was sent. This account's picker does not offer Pro as a menu option - ask for it on the effort axis " +
        "with `--effort Pro`, or send without a model and check `model_used` in the answer."
    };
  }
  // The picker could not provide the step that was asked for. Retrying asks
  // the same picker the same question, so this is not retryable; the caller
  // either picks a step it offers or opts into whatever the slider is on.
  if (/has no "[^"]*" step/.test(message)) {
    return {
      code: "selection_not_applied",
      message,
      retryable: false,
      next_step:
        "ChatGPT's picker could not provide the model or effort that was asked for, so nothing was sent. Run `prodex pro browser models` to see the steps this account offers and ask for one of those, or pass --allow-model-fallback to send at whatever the picker is currently set to."
    };
  }
  // The picker's slider took focus before its key handler was attached and
  // ignored every press. Retrying is the cure; nothing in the browser is
  // broken, so the generic "resolve it manually" pointed at nothing.
  if (/power slider did not respond to arrow keys/.test(message)) {
    return {
      code: "picker_not_responding",
      message,
      retryable: true,
      next_step:
        "ChatGPT's picker had not finished loading when prodex tried to move its slider, so the requested step was never reached and nothing was sent. Retry the send. If it repeats on a page that has been open for a while, open the picker once in the visible browser and move the slider by hand, then retry."
    };
  }
  // The tab's DevTools connection went away mid-send with no timeout behind
  // it: the tab was closed, navigated from outside, or the browser exited.
  if (/Chrome DevTools websocket (closed|is not open)/.test(message)) {
    return {
      code: "browser_connection_lost",
      message,
      retryable: true,
      next_step:
        "The connection to the ChatGPT tab closed while prodex was using it - the tab was closed or navigated by someone else, or the browser exited. Check the visible window and retry; `prodex pro browser login` reopens it."
    };
  }
  const cdpTimeout = message.match(/Chrome DevTools command timed out: (\S+)/);
  if (cdpTimeout) {
    return {
      code: "browser_cdp_timeout",
      message,
      retryable: true,
      next_step:
        "The ChatGPT tab stopped responding; a timeout alone does not prove it crashed. A long thread or an open JavaScript dialog can also stall it. " +
        "Inspect the visible tab: if Chrome shows 'Aw, Snap!', reload only that tab at the same address. Close an ordinary dialog manually; login, verification, and permission prompts require your action. " +
        "If the browser is gone, reopen it with `prodex pro browser login`. Do not resend automatically when the prompt may already have posted; recover its original thread and request ID. Use `--new-chat` only for a new request after the original is accounted for."
    };
  }
  return {
    code: "browser_send_failed",
    message,
    retryable: true,
    next_step: "Resolve the visible browser issue manually, then rerun the consult if needed."
  };
}

/**
 * The same answer as `formatProAnswer`, shaped for a program.
 *
 * Every other read path is JSON; these two printed only the human rendering,
 * so an agent after the thread or the model that produced an answer had to
 * scrape prose.
 */
export function formatProAnswerJson(
  consult: ConsultRecord,
  sourceCli?: string,
  options: BrowserCommandOptions = {},
  extras: { modelUsed?: string } = {}
): string {
  const blocker = sourceAwareProAnswerBlocker(consult, sourceCli, options);
  return JSON.stringify(
    {
      task_id: consult.task.id,
      status: consult.result.status,
      thread: consult.task.provenance.thread ?? null,
      created_at: consult.result.created_at,
      answer: consult.result.summary,
      ...(extras.modelUsed ? { model_used: extras.modelUsed } : {}),
      warnings: consult.result.warnings ?? [],
      ...(blocker ? { blocker } : {})
    },
    null,
    2
  );
}

/**
 * Which model actually answered, from the receipt that recorded the answer.
 * It lives there rather than on the task because it is what ChatGPT tagged the
 * message with, not what prodex asked for.
 */
async function recordedModelUsed(store: BridgeStore, taskId: string): Promise<string | undefined> {
  try {
    const receipts = await store.listReceiptsReadOnly({ kind: "consult_answer_saved", task_id: taskId });
    const value = receipts[0]?.metadata?.model_used;
    return typeof value === "string" ? value : undefined;
  } catch {
    // A missing or unreadable receipt just means the field is unknown.
    return undefined;
  }
}

/** One line naming the model, effort and project a send asked for, or nothing. */
export function formatAskedFor(selection: Record<string, string> | undefined): string | undefined {
  if (!selection) return undefined;
  const parts = ["model", "pro_mode", "effort", "project", "project_new"]
    .filter((key) => selection[key])
    .map((key) => `${key}=${selection[key]}`);
  return parts.length > 0 ? `asked_for: ${parts.join(" ")}` : undefined;
}

export function formatProAnswer(consult: ConsultRecord, sourceCli?: string, options: BrowserCommandOptions = {}): string {
  const blocker = sourceAwareProAnswerBlocker(consult, sourceCli, options);
  const summary = sourceAwareProAnswerSummary(consult.result.summary, consult.result.blocker, blocker);
  const lines = [
    `task_id: ${consult.task.id}`,
    `status: ${consult.result.status}`,
    consult.task.provenance.thread ? `thread: ${consult.task.provenance.thread}` : undefined,
    // What the send asked for. Recorded on failures as well as answers now,
    // and a person reading a timeout needs it on the same screen as the
    // budget it used up.
    formatAskedFor(consult.task.provenance.selection),
    `created_at: ${consult.result.created_at}`,
    "",
    summary
  ].filter((line): line is string => line !== undefined);
  if (blocker) {
    lines.push("", "blocker:", `- code: ${blocker.code}`, `- retryable: ${blocker.retryable}`);
    if (blocker.next_step) lines.push(`- next_step: ${blocker.next_step}`);
  }
  if (consult.result.warnings.length > 0) {
    lines.push("", "warnings:");
    for (const warning of consult.result.warnings) lines.push(`- ${warning}`);
  }
  return lines.join("\n");
}

export function formatProConsultArtifact(consult: Awaited<ReturnType<typeof sendChatGptPrompt>>): string {
  const lines = [`# ChatGPT Pro Consult`, "", `Thread: ${consult.url}`, `Title: ${consult.title}`, ""];
  // Filtered again on the way to disk: a saved answer must not carry page text
  // such as sidebar project names or the request marker.
  const savedHints = consult.modelHints.filter((hint) => MODEL_HINT_PATTERN.test(hint) && hint.length <= 80 && !hint.includes("prodex-request:"));
  if (savedHints.length > 0) {
    lines.push("Model hints:", ...savedHints.map((hint) => `- ${hint}`), "");
  }
  if (consult.warnings.length > 0) {
    lines.push("Warnings:", ...consult.warnings.map((warning) => `- ${warning}`), "");
  }
  lines.push("## Answer", "", consult.answer.trim(), "");
  return lines.join("\n");
}

/**
 * `--since 7d`, `--since 24h`, or a plain date. A window is how you ask whether
 * a fix landed, so it has to be quick to type.
 */
export function readSinceFlag(args: string[]): string | undefined {
  const raw = readFlag(args, "--since");
  if (raw === undefined) return undefined;
  const relative = /^(\d+)\s*([dh])$/i.exec(raw.trim());
  if (relative) {
    const amount = Number(relative[1]);
    const hours = relative[2]?.toLowerCase() === "d" ? amount * 24 : amount;
    const since = new Date(Date.now() - hours * 3_600_000);
    if (!Number.isFinite(since.getTime())) {
      throw new Error(`--since ${raw} reaches too far back to be a date; use an age like 365d or a date like 2026-01-01.`);
    }
    return since.toISOString();
  }
  // Only a calendar date: Date.parse also reads a bare "7" as 2001-07-01, so a
  // forgotten unit silently widened the report to every consult ever recorded.
  const parsed = /^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(raw.trim()) ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(parsed)) {
    throw new Error(`--since expects a date or an age like 7d or 24h, not "${raw}".`);
  }
  // Date.parse rolls a day the month lacks into the next month: 2026-02-30
  // was read as 2026-03-02 (found 2026-11-09).
  const [year, month, day] = raw.trim().slice(0, 10).split("-").map(Number) as [number, number, number];
  const calendarDay = new Date(0);
  calendarDay.setUTCFullYear(year, month - 1, day);
  if (calendarDay.getUTCFullYear() !== year || calendarDay.getUTCMonth() !== month - 1 || calendarDay.getUTCDate() !== day) {
    throw new Error(`--since ${raw} names a day that does not exist; use a date like 2026-01-01 or an age like 7d or 24h.`);
  }
  return new Date(parsed).toISOString();
}

/** The ranked report as a table, widest column first so the counts line up. */
export function formatBlockerReport(
  report: { totalConsults: number; blocked: number; roots: number; groups: readonly { code: string; count: number; share: number; lastSeen: string; example: string; repos: readonly string[] }[] },
  options: { since?: string; scopedToOneRepo?: boolean } = {}
): string {
  const scope = options.scopedToOneRepo ? "this repo" : `${report.roots} bridge root${report.roots === 1 ? "" : "s"}`;
  const window = options.since ? ` since ${options.since.slice(0, 10)}` : "";
  if (report.totalConsults === 0) {
    return `No consults recorded in ${scope}${window}.`;
  }
  const share = report.totalConsults > 0 ? Math.round((report.blocked / report.totalConsults) * 100) : 0;
  const head = `Consult blockers: ${report.blocked} of ${report.totalConsults} consults (${share}%) across ${scope}${window}`;
  if (report.groups.length === 0) return `${head}\n\nNothing was blocked.`;
  // A split catch-all carries the first sentence in its own name, so the
  // example would repeat it; only a bare code needs one.
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}\u2026` : text);
  const rows = report.groups.map((group) => {
    const example = group.example.replace(/\s+/g, " ").trim();
    // Compare through the same normalisation the cause went through: the code
    // says `has no "..." step` where the message says `has no "Pro" step`.
    const causePart = group.code.includes(": ") ? group.code.split(": ").slice(1).join(": ") : undefined;
    const redundant = causePart !== undefined && blockerCause(example) === causePart;
    return {
      count: String(group.count),
      share: `${Math.round(group.share * 100)}%`,
      code: clip(group.code, 58),
      lastSeen: group.lastSeen ? group.lastSeen.slice(0, 10) : "-",
      example: redundant ? "" : clip(example, 58)
    };
  });
  const width = (pick: (row: (typeof rows)[number]) => string, header: string) =>
    Math.max(header.length, ...rows.map((row) => pick(row).length));
  const wCount = width((r) => r.count, "COUNT");
  const wShare = width((r) => r.share, "SHARE");
  const wCode = width((r) => r.code, "CAUSE");
  const wLast = width((r) => r.lastSeen, "LAST SEEN");
  const line = (count: string, sharePct: string, code: string, lastSeen: string, example: string) =>
    `  ${count.padStart(wCount)}  ${sharePct.padStart(wShare)}  ${code.padEnd(wCode)}  ${lastSeen.padEnd(wLast)}  ${example}`;
  const body = rows.map((row) => line(row.count, row.share, row.code, row.lastSeen, row.example).trimEnd());
  return [head, "", line("COUNT", "SHARE", "CAUSE", "LAST SEEN", "EXAMPLE"), ...body].join("\n");
}

export function formatProListSummary(consult: ConsultRecord, sourceCli?: string, options: BrowserCommandOptions = {}): string {
  const blocker = sourceAwareProAnswerBlocker(consult, sourceCli, options);
  return firstLine(sourceAwareProAnswerSummary(consult.result.summary, consult.result.blocker, blocker));
}

export async function getConsult(store: BridgeStore, taskId: string, options: { readOnly?: boolean } = {}): Promise<ConsultRecord | undefined> {
  let task: Awaited<ReturnType<BridgeStore["getTask"]>>;
  try {
    task = options.readOnly ? await store.getTaskReadOnly(taskId) : await store.getTask(taskId);
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
  if (!isConsultTask(task)) return undefined;
  let result: Awaited<ReturnType<BridgeStore["getResult"]>>;
  try {
    result = await store.getFinalizedResultReadOnly(taskId);
  } catch (error) {
    if (isMissingFileError(error)) {
      if (isTerminalTask(task) && isConsultTask(task)) throw missingConsultResultError(task);
      return undefined;
    }
    throw error;
  }
  if (!task || !result) return undefined;
  const record = { task, result };
  return isConsultRecord(record) ? record : undefined;
}

export async function latestTrustedConsult(store: BridgeStore, options: { readOnly?: boolean } = { readOnly: true }): Promise<ConsultRecord | undefined> {
  // Verify lazily, newest first, and stop at the first trusted consult.
  // Verifying the whole history to report ONE record made `pro browser check`
  // spend 42 of its 46 seconds in latest_pro on a repo with real history
  // (measured live) - each record is a full receipt scan - and agents read
  // that silence as a hung bridge.
  const records = await listConsultRecordsNewestFirst(store, options);
  let firstUntrusted: unknown;
  for (const record of records) {
    try {
      return { ...record, result: await store.getFinalizedResultReadOnly(record.result.task_id) };
    } catch (error) {
      if (isUntrustedResultError(error)) {
        firstUntrusted ??= error;
        continue;
      }
      throw error;
    }
  }
  if (firstUntrusted) throw firstUntrusted;
  return undefined;
}

/**
 * The newest consult that FAILED, which is what a bug report is about.
 *
 * latestTrustedConsult deliberately walks past blocked records looking for an
 * answer; a report wants the opposite.
 */
export async function latestBlockedConsult(store: BridgeStore): Promise<ConsultRecord | undefined> {
  const records = await listConsultRecordsNewestFirst(store);
  return records.find((record) => record.result.status === "blocked");
}

export function legacyChatGptNamespaceError(subcommand?: string): Error {
  const prefix = subcommand ? `Unknown legacy chatgpt subcommand: ${subcommand}.` : "The legacy `chatgpt` namespace is hidden.";
  return new Error(`${prefix} Use \`prodex pro browser help\` for visible-browser commands.`);
}

// Consult records (unverified) newest first, with the ledger-integrity checks
// that must run regardless of how many records the caller ends up verifying.
async function listConsultRecordsNewestFirst(
  store: BridgeStore,
  options: { readOnly?: boolean } = { readOnly: true }
): Promise<ConsultRecord[]> {
  const [tasks, results] = options.readOnly === false
    ? await Promise.all([store.listTasks(), store.listResults()])
    : await Promise.all([listTasksForInspection(store), listRawResultsForInspection(store)]);
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  assertNoMissingTerminalConsultResults(tasks, results);
  assertNoOrphanConsultResults(tasksById, results);
  return results
    .map((result) => {
      const task = tasksById.get(result.task_id);
      return task ? { task, result } : undefined;
    })
    .filter((record): record is ConsultRecord => Boolean(record && isConsultRecord(record)))
    .sort((a, b) => b.result.created_at.localeCompare(a.result.created_at));
}

export async function listConsultListEntries(store: BridgeStore, options: { readOnly?: boolean } = { readOnly: true }): Promise<ConsultListEntry[]> {
  const records = await listConsultRecordsNewestFirst(store, options);
  // One pass over the receipts for the whole list (see getFinalizedResultsReadOnly).
  const finalized = await store.getFinalizedResultsReadOnly(records.map((record) => record.result.task_id));
  const entries: ConsultListEntry[] = [];
  for (const record of records) {
    const outcome = finalized.get(record.result.task_id);
    if (outcome instanceof Error || !outcome) {
      if (isUntrustedResultError(outcome)) {
        entries.push({ kind: "untrusted", task: record.task, result: record.result, error: outcome });
        continue;
      }
      throw outcome ?? new Error(`No finalized result was read for ${record.result.task_id}`);
    }
    entries.push({ kind: "trusted", consult: { ...record, result: outcome as Awaited<ReturnType<BridgeStore["getFinalizedResultReadOnly"]>> } });
  }
  return entries;
}

/** Blockers whose only remedy is a person acting inside the browser window. */
const MANUAL_BROWSER_STEP_CODES = new Set(["login_required", "captcha_required", "cloudflare_check"]);

/**
 * Rewrite a "do it in the visible browser" next step for a browser that has no
 * window to do it in.
 *
 * Measured with a signed-out profile on a virtual display: `pro browser check`
 * and every send reported `login_required` with "Log in manually in the
 * visible browser." - on a browser prodex had itself started with no visible
 * window. The login command already knew the way out (close that browser, log
 * in through a headed one), but the blocker a send or a check prints did not.
 * A session that expires under a no-window setup is exactly this case, and the
 * advice it got could not be followed.
 *
 * Only the manual-step codes are rewritten, and only when the saved launch
 * belongs to the port in use, so a stale record for another browser cannot
 * change the advice for this one.
 */
export function manualBrowserStepForWindowMode<T extends { code: string; next_step?: string }>(
  blocker: T,
  launch: { port?: number; headless?: boolean; virtual_display?: number; profile_dir?: string } | undefined,
  port: number,
  commands: { headedLogin: string; visibleRecovery: string }
): T {
  if (!MANUAL_BROWSER_STEP_CODES.has(blocker.code)) return blocker;
  if (!launch || launch.port !== port) return blocker;
  // A prompt that was already sent is collected afterwards, not sent again.
  const submitted = /Do not automatically resend\.[\s\S]*$/.exec(blocker.next_step ?? "")?.[0];
  const then = submitted ? `. ${submitted}` : ", then retry.";
  if (launch.headless === true) {
    return {
      ...blocker,
      next_step:
        `The dedicated browser runs headless, with no window to do this in. Run \`${commands.visibleRecovery}\` ` +
        `to switch it to a visible window through the guarded path, and complete the step there${then}`
    };
  }
  if (launch.virtual_display !== undefined) {
    return {
      ...blocker,
      next_step:
        "The dedicated browser runs on a virtual display, with no window to do this in. Close it yourself when no " +
        `consult is running, then run \`${commands.headedLogin}\` to complete the step in a visible window${then}`
    };
  }
  return blocker;
}

/** The same rewrite, with the saved launch record and the commands resolved for this call. */
async function withManualStepForWindowMode<T extends { code: string; next_step?: string }>(
  blocker: T,
  port: number,
  sourceCli: string | undefined,
  commandOptions: BrowserCommandOptions
): Promise<T> {
  if (!MANUAL_BROWSER_STEP_CODES.has(blocker.code)) return blocker;
  const launch = await readLastBrowserLoginLaunch().catch(() => undefined);
  const options = {
    ...commandOptions,
    port,
    ...(launch?.profile_dir ? { profileDir: launch.profile_dir } : {})
  };
  return manualBrowserStepForWindowMode(blocker, launch, port, {
    headedLogin: formatHeadedBrowserLoginCommand(sourceCli, options),
    visibleRecovery: formatVisibleAuthRecoveryCommand(sourceCli, options)
  });
}

function formatHeadedBrowserLoginCommand(sourceCli?: string, options: BrowserCommandOptions = {}): string {
  return `${formatBrowserLoginCommand(sourceCli, options)} --headed`;
}

function formatVisibleAuthRecoveryCommand(sourceCli?: string, options: BrowserCommandOptions = {}): string {
  return `${formatBrowserLoginCommand(sourceCli, options)} --headed --recover-visible`;
}

export function printBrowserLoginGuide(
  stdout: (line: string) => void,
  input: {
    opened: boolean;
    reused?: boolean;
    reusedProfile?: boolean;
    headless?: boolean;
    virtualDisplay?: boolean;
    loginUrl: string;
    profileDir: string;
    port: number;
    sourceCli?: string;
    commandOptions?: BrowserCommandOptions;
  }
): void {
  const noInteractiveWindow = input.headless === true || input.virtualDisplay === true;
  const windowAvailable = (input.opened || input.reused === true) && !noInteractiveWindow;
  const loginCommand = formatBrowserLoginCommand(input.sourceCli, input.commandOptions);
  const headedLoginCommand = formatHeadedBrowserLoginCommand(input.sourceCli, input.commandOptions);
  const visibleRecoveryCommand = formatVisibleAuthRecoveryCommand(input.sourceCli, {
    ...input.commandOptions,
    profileDir: input.profileDir,
    port: input.port
  });
  const runtimeCommandOptions = {
    ...(input.commandOptions?.cwd ? { cwd: input.commandOptions.cwd } : {}),
    ...(input.commandOptions?.port ? { port: input.commandOptions.port } : {})
  };
  const checkCommand = formatBrowserCheckCommand(input.sourceCli, runtimeCommandOptions);
  const smokeCommand = formatBrowserSmokeCommand(input.sourceCli, runtimeCommandOptions);
  stdout("ChatGPT Pro browser login");
  stdout(
    input.headless && (input.opened || input.reused)
      ? input.reused
        ? "Headless ChatGPT browser is already running - reusing it (no window)."
        : "Started the dedicated ChatGPT browser headless (no window). It reuses the profile you signed in with."
      : input.virtualDisplay && (input.opened || input.reused)
        ? input.reused
          ? "ChatGPT browser is already running on its saved virtual display - reusing it (no visible window)."
          : "Started the dedicated ChatGPT browser on a virtual display (no visible window)."
      : input.reused
        ? "Chrome is already running for ChatGPT - reusing it (no new window opened)."
        : input.opened
          ? "Opened the dedicated Chrome window for ChatGPT."
          : "Dry run: no browser was opened."
  );
  if (noInteractiveWindow && !input.opened && !input.reused) {
    const previewCommand = formatBrowserLoginCommand(input.sourceCli, {
      ...input.commandOptions,
      profileDir: input.profileDir,
      port: input.port
    });
    const modeFlag = input.headless ? "--headless" : "--virtual-display";
    stdout("");
    stdout(`Next: run \`${previewCommand} ${modeFlag}\` without \`--dry-run\` to start or reuse Chrome with no visible window.`);
    stdout("Readiness was not checked. A real launch reuses this profile and reports any login or protection blocker; it does not switch to a visible window automatically.");
    stdout("");
    stdout(`Profile: ${input.profileDir}`);
    stdout(`Debug: http://127.0.0.1:${input.port}`);
    return;
  }
  if (noInteractiveWindow && (input.opened || input.reused)) {
    stdout("");
    stdout(
      input.headless
        ? `If ChatGPT needs login, captcha, or human verification, run \`${visibleRecoveryCommand}\` to perform the explicit guarded switch to a visible window.`
        : `If ChatGPT needs login, captcha, or human verification, close the virtual-display browser yourself, then run \`${headedLoginCommand}\` to handle it in a visible window.`
    );
    stdout(`Next: run \`${checkCommand}\` to confirm the session, then consult as usual.`);
    return;
  }
  stdout("");
  stdout("Chrome account connection is separate from ChatGPT sign-in. If Chrome asks, choose whether to connect the browser account yourself.");
  stdout("'Use Chrome without an account' declines that browser connection, not your ChatGPT login. Keep the ChatGPT tab open after making that choice.");
  stdout("");
  stdout("Steps:");
  if (windowAvailable) {
    stdout(
      input.reusedProfile || input.reused === true
        ? `1. The existing profile is open at ${input.loginUrl}; log in manually only if ChatGPT requests it.`
        : `1. Log in manually at ${input.loginUrl} in the dedicated Chrome window.`
    );
    stdout("2. If ChatGPT asks for captcha, Cloudflare/human verification, permission, or account verification, complete it in the browser.");
    stdout("3. For usage limit, message limit, model limit, or rate limit, wait for the reset or choose an available model in the browser.");
    stdout("4. Open a normal ChatGPT chat or the intended Project/thread so the prompt composer is visible.");
    stdout("5. Select the Pro/Thinking model you want in the ChatGPT UI.");
    stdout(`6. Run \`${checkCommand}\` to confirm the session is reachable.`);
    stdout(`7. Run \`${smokeCommand}\` to verify a real Pro response path.`);
  } else {
    stdout(
      noInteractiveWindow
        ? input.headless
          ? `1. Run \`${visibleRecoveryCommand}\` to perform the guarded switch to a visible dedicated Chrome window.`
          : `1. Close the virtual-display browser yourself, then run \`${headedLoginCommand}\` to open a visible dedicated Chrome window.`
        : `1. Run \`${loginCommand}\` without \`--dry-run\` to open the dedicated Chrome window.`
    );
    stdout(
      input.reusedProfile
        ? `2. Log in manually only if ChatGPT requests it at ${input.loginUrl}.`
        : `2. Log in manually at ${input.loginUrl} in that Chrome window.`
    );
    stdout("3. If ChatGPT asks for captcha, Cloudflare/human verification, permission, or account verification, complete it in the browser.");
    stdout("4. For usage limit, message limit, model limit, or rate limit, wait for the reset or choose an available model in the browser.");
    stdout("5. Open a normal ChatGPT chat or the intended Project/thread so the prompt composer is visible.");
    stdout("6. Select the Pro/Thinking model you want in the ChatGPT UI.");
    stdout(`7. Run \`${checkCommand}\` to confirm the session is reachable.`);
    stdout(`8. Run \`${smokeCommand}\` to verify a real Pro response path.`);
  }
  stdout("");
  stdout(`Profile: ${input.profileDir}`);
  stdout(`Debug: http://127.0.0.1:${input.port}`);
  if (windowAvailable) {
    stdout("Closing this Chrome window does not switch it to headless mode. Keep it open for headed consults; closing the terminal is different from closing the browser.");
    stdout(`For a one-time login followed by a verified no-window handoff, run \`${loginCommand} --background\`. The same profile is reused; a closed tab alone does not mean you logged out.`);
  } else {
    stdout("The dedicated profile path above will be reused by the real login command.");
  }
}

export function printProBrowserHelpIfRequested(args: string[], command: string, io: CliIO, options: HelpRequestOptions): boolean {
  const helpIndex = options.promptWords ? findHelpRequestIndex(args, options) : findHelpFlagIndexBeforePromptDelimiter(args);
  if (helpIndex === -1) return false;
  assertHelpRequestArgs(args, command, options);
  printProBrowserHelp(io.stdout, resolveOptionalFileFlag(io.cwd, args, "--source-cli"));
  return true;
}

export async function printProductCheck(store: BridgeStore, io: CliIO, args: string[], configCwd = io.cwd): Promise<boolean> {
  const sourceCli = resolveOptionalFileFlag(io.cwd, args, "--source-cli");
  const setupHintCwd = readFlag(args, "--cwd") ? configCwd : undefined;
  io.stdout("prodex product check");
  let bridgeReady = false;
  try {
    bridgeReady = await store.hasReadyBridgeStorageReadOnly();
    io.stdout(
      bridgeReady
        ? "bridge: ok (.bridge)"
        : `bridge: missing (.bridge) - run \`${formatInitCommand(sourceCli, { cwd: setupHintCwd })}\` when you need local task/result storage`
    );
  } catch (error) {
    io.stdout(`bridge: blocked - ${errorMessage(error)}`);
  }

  let configReady = false;
  try {
    const config = await loadLocalConfig(configCwd);
    const tokenStatus = getTokenExpiryStatus(config);
    if (tokenStatus.status === "expired") {
      io.stdout(`config: expired - run \`${formatSetupCommand(sourceCli, { cwd: setupHintCwd })}\``);
    } else {
      io.stdout(`config: ok ${redactServerUrl(config.server_url)} token_status=${tokenStatus.status}`);
      const warningLine = formatConfigWarningLine(tokenStatus, sourceCli, setupHintCwd);
      if (warningLine) io.stdout(warningLine);
      configReady = true;
    }
  } catch (error) {
    if (isMissingFileError(error)) {
      // Name it optional: browser consults need no config at all, but agents
      // reading "config: missing" in an otherwise healthy check concluded
      // prodex was unconfigured and went chasing `setup` (field sessions).
      io.stdout(
        `config: missing - run \`${formatSetupCommand(sourceCli, { cwd: setupHintCwd })}\` (optional - only the HTTP MCP surface needs it; browser consults work without it)`
      );
    } else {
      io.stdout(`config: failed ${sourceAwareSetupMessage(errorMessage(error), sourceCli, { cwd: setupHintCwd })}`);
    }
  }

  // Resolve the saved defaults a browser send reads (repo config, then
  // PRODEX_DEFAULT_*). The built-in Pro a send falls back to is not verified
  // here: nobody saved it, and checking it would open the picker on every
  // check. A failed read is selection state we cannot prove, not evidence that
  // no defaults exist.
  let savedDefaults: Awaited<ReturnType<typeof loadSavedBrowserDefaults>>;
  let browserDefaultsLoadError: unknown;
  try {
    savedDefaults = await loadSavedBrowserDefaults(configCwd);
    if (savedDefaults) io.stdout(`browser_defaults: ${formatBrowserDefaults(savedDefaults)}`);
  } catch (error) {
    browserDefaultsLoadError = error;
    io.stdout(
      `browser_defaults: unavailable - ${firstLine(sourceAwareSetupMessage(errorMessage(error), sourceCli, { cwd: setupHintCwd }))}`
    );
  }

  const configuredSelection = savedDefaults
    ? {
        ...(savedDefaults.model !== undefined ? { model: savedDefaults.model } : {}),
        ...(savedDefaults.pro_mode !== undefined ? { proMode: savedDefaults.pro_mode } : {}),
        ...(savedDefaults.effort !== undefined ? { effort: savedDefaults.effort } : {}),
        ...(savedDefaults.project !== undefined ? { project: savedDefaults.project } : {})
      }
    : {};
  const configuredFields = (["model", "proMode", "effort", "project"] as const).filter(
    (field) => configuredSelection[field] !== undefined
  );
  type SelectorField = (typeof configuredFields)[number];
  type NormalizedSelectorCheck = {
    state: "VERIFIED" | "MISSING" | "UNVERIFIED";
    requested: string;
    observed?: string[];
    reason?: string;
  };
  const fieldLabel: Record<SelectorField, string> = {
    model: "model",
    proMode: "pro-mode",
    effort: "effort",
    project: "project"
  };
  const safeSelectorText = (value: string): string => value.replace(/\s+/g, " ").trim();
  const formatSelectorCheck = (field: SelectorField, check: NormalizedSelectorCheck): string => {
    const details = [
      `requested=${safeSelectorText(check.requested)}`,
      ...(check.observed?.length ? [`observed=${check.observed.map(safeSelectorText).join("|")}`] : []),
      ...(check.reason ? [`reason=${safeSelectorText(check.reason)}`] : [])
    ];
    return `${fieldLabel[field]}=${check.state}(${details.join(",")})`;
  };
  const unverifiedConfiguredChecks = (reason: string): Partial<Record<SelectorField, NormalizedSelectorCheck>> =>
    Object.fromEntries(
      configuredFields.map((field) => [
        field,
        { state: "UNVERIFIED", requested: configuredSelection[field] as string, reason }
      ])
    );
  const configuredSelectorsVerified = (
    checks: Partial<Record<SelectorField, NormalizedSelectorCheck>>,
    modelMenu: "OPENED" | "UNVERIFIED" | undefined
  ): boolean =>
    configuredFields.every((field) => checks[field]?.state === "VERIFIED") &&
    (!configuredFields.some((field) => field !== "project") || modelMenu === "OPENED");
  const printConfiguredSelectorSummary = (
    checks: Partial<Record<SelectorField, NormalizedSelectorCheck>>,
    input: { modelMenu?: "OPENED" | "UNVERIFIED"; reason?: string }
  ): void => {
    const fields = configuredFields.map((field) => formatSelectorCheck(field, checks[field] as NormalizedSelectorCheck));
    const readiness = configuredSelectorsVerified(checks, input.modelMenu) ? "VERIFIED" : "UNVERIFIED";
    io.stdout(
      [
        `browser_selectors: readiness=${readiness}`,
        "scope=configured-selection",
        `model-menu=${input.modelMenu ?? "UNVERIFIED"}`,
        ...fields,
        ...(input.reason ? [`reason=${safeSelectorText(input.reason)}`] : [])
      ].join(" ")
    );
  };

  // Parse flags OUTSIDE the probe guard: an invalid --port / PRODEX_CDP_PORT /
  // --timeout-ms is a usage or config error, not a browser-check failure.
  const checkPort = resolveCdpPort(readPortFlag(args, "--port"));
  const explicitCheckTimeoutMs = readPositiveIntegerFlag(args, "--timeout-ms");
  const checkTimeoutMs = explicitCheckTimeoutMs ?? 1500;
  const selectorTimeoutMs = explicitCheckTimeoutMs ?? 15_000;
  const browserCommandOptions = {
    cwd: setupHintCwd,
    port: checkPort !== DEFAULT_CDP_PORT ? checkPort : undefined
  };
  let browserStatus: Awaited<ReturnType<typeof getChatGptBrowserStatus>> | undefined;
  try {
    browserStatus = await getChatGptBrowserStatus({ port: checkPort, timeoutMs: checkTimeoutMs });
  } catch (error) {
    // A reachable-but-broken page (e.g. a failing in-page evaluate) must show
    // as a check failure like doctor does, not crash the whole check with an
    // internal error - and the rest of the check (latest_pro) still runs.
    io.stdout(`chatgpt: check failed - ${errorMessage(error)}`);
    const failedNext = productCheckBrowserNextStep(
      "Reload the ChatGPT tab in the dedicated browser (or rerun `prodex pro browser login`), then retry.",
      sourceCli,
      browserCommandOptions
    );
    if (failedNext) io.stdout(`next: ${failedNext}`);
  }
  let chatgptReady = false;
  let baseIdleReady = false;
  let responseInProgress = false;
  if (browserStatus) {
  const visibilityBlocker = chatGptVisibilityBlocker(browserStatus.visibilityState, browserStatus.url);
  if (!browserStatus.reachable) {
    // An unreachable port has two very different causes, and prodex used to
    // report both as "not running": the browser really is gone, or it is still
    // there and has stopped answering. The second keeps burning CPU until
    // somebody notices, and nobody notices a message that says it is absent.
    let blocker = browserStatus.blocker;
    if (statusMeansBrowserDead(browserStatus)) {
      try {
        const wedged = findWedgedBrowser({ ...(browserCommandOptions.port !== undefined ? { port: browserCommandOptions.port } : {}) });
        if (wedged.length > 0) blocker = wedgedBrowserBlocker(wedged, browserCommandOptions.port ?? DEFAULT_CDP_PORT);
      } catch (error) {
        if (!(error instanceof BrowserProcessInspectionError)) throw error;
        blocker = {
          code: "browser_process_unverified",
          message: "The operating system could not verify browser process identity.",
          retryable: false,
          next_step: `Leave the existing browser unchanged. Check OS process-inspection permissions, then run \`${formatBrowserCheckCommand(sourceCli, browserCommandOptions)}\`.`
        };
      }
    }
    io.stdout(`chatgpt: ${blocker?.code ?? "unreachable"} - ${blocker?.message ?? "browser is not reachable"}`);
    const nextStep = productCheckBrowserNextStep(blocker?.next_step, sourceCli, browserCommandOptions);
    if (nextStep) io.stdout(`next: ${nextStep}`);
  } else if (browserStatus.blocker?.code === "response_in_progress") {
    // Busy is not broken: the session is healthy and answering, and sends
    // queue behind it automatically. Reporting it as "blocked" made agents
    // conclude the browser was down and start relaunching/logging in (field
    // failure, observed across several repos).
    io.stdout(`chatgpt: busy ${browserStatus.blocker.code} - ${browserStatus.blocker.message}`);
    io.stdout("next: No action needed - a send queues behind it automatically (--busy-wait-ms 0 fails fast instead).");
    responseInProgress = true;
  } else if (browserStatus.blocker) {
    const visibilityText =
      browserStatus.blocker.code === "tab_not_visible" ? ` visibility=${browserStatus.visibilityState ?? "unknown"}` : "";
    io.stdout(`chatgpt: blocked ${browserStatus.blocker.code}${visibilityText} - ${browserStatus.blocker.message}`);
    const modeAware = await withManualStepForWindowMode(browserStatus.blocker, checkPort, sourceCli, browserCommandOptions);
    // A rewritten step already carries fully formed commands; running it back
    // through the product-check rewrite would only re-derive them.
    const nextStep =
      modeAware === browserStatus.blocker
        ? productCheckBrowserNextStep(browserStatus.blocker.next_step, sourceCli, browserCommandOptions)
        : modeAware.next_step;
    if (nextStep) io.stdout(`next: ${nextStep}`);
  } else if (visibilityBlocker) {
    io.stdout(`chatgpt: blocked ${visibilityBlocker.code} visibility=${browserStatus.visibilityState ?? "unknown"} - ${visibilityBlocker.message}`);
    const nextStep = productCheckBrowserNextStep(visibilityBlocker.next_step, sourceCli, browserCommandOptions);
    if (nextStep) io.stdout(`next: ${nextStep}`);
  } else if (browserStatus.loggedInLikely && browserStatus.hasComposer) {
    baseIdleReady = true;
  } else {
    io.stdout(`chatgpt: blocked logged_in=${browserStatus.loggedInLikely} composer=${browserStatus.hasComposer}`);
    const nextStep = productCheckBrowserNextStep(browserReadinessNextStep(browserStatus), sourceCli, browserCommandOptions);
    io.stdout(`next: ${nextStep}`);
  }
  const modelHints = formatBrowserModelHints(browserStatus.modelHints);
  if (modelHints) io.stdout(`model_hints: ${modelHints}`);
  }

  if (browserDefaultsLoadError !== undefined) {
    io.stdout("browser_selectors: readiness=UNVERIFIED scope=defaults-unavailable reason=browser_defaults_load_failed");
    if (baseIdleReady) {
      io.stdout(
        `chatgpt: unverified logged_in=true composer=true${browserStatus?.url ? ` url=${browserStatus.url}` : ""} scope=defaults-unavailable`
      );
    }
  } else if (configuredFields.length === 0) {
    io.stdout("browser_selectors: readiness=SKIPPED scope=session-only reason=none_configured");
    if (baseIdleReady) {
      io.stdout(
        `chatgpt: ok logged_in=true composer=true${browserStatus?.url ? ` url=${browserStatus.url}` : ""} scope=session-only`
      );
      chatgptReady = true;
    } else if (responseInProgress) {
      chatgptReady = true;
    }
  } else if (!baseIdleReady) {
    const reason = responseInProgress ? "response_in_progress" : browserStatus ? "base_not_ready" : "base_check_failed";
    printConfiguredSelectorSummary(unverifiedConfiguredChecks(reason), { reason });
  } else {
    let rawSelectorProbe: Awaited<ReturnType<typeof inspectConfiguredBrowserSelectors>> | undefined;
    let probeStarted = false;
    let probeFailureReason: string | undefined;
    try {
      rawSelectorProbe = await withBrowserSendLock(0, () => {}, async () => {
        probeStarted = true;
        return inspectConfiguredBrowserSelectors({
          port: checkPort,
          timeoutMs: selectorTimeoutMs,
          selection: configuredSelection
        });
      });
      if (!probeStarted) probeFailureReason = "browser_send_lock_busy";
      else if (!rawSelectorProbe || typeof rawSelectorProbe !== "object") probeFailureReason = "empty_probe_result";
    } catch (error) {
      probeFailureReason = probeStarted ? `selector_probe_failed:${firstLine(errorMessage(error))}` : "browser_send_lock_busy";
    }

    if (probeFailureReason) {
      printConfiguredSelectorSummary(unverifiedConfiguredChecks(probeFailureReason), { reason: probeFailureReason });
      io.stdout(
        `chatgpt: unverified logged_in=true composer=true${browserStatus?.url ? ` url=${browserStatus.url}` : ""} scope=configured-selection`
      );
    } else {
      const normalizedChecks: Partial<Record<SelectorField, NormalizedSelectorCheck>> = {};
      for (const field of configuredFields) {
        const requested = configuredSelection[field] as string;
        const candidate = rawSelectorProbe?.[field];
        if (!candidate || typeof candidate !== "object") {
          normalizedChecks[field] = { state: "UNVERIFIED", requested, reason: "missing_probe_result" };
          continue;
        }
        if (candidate.requested !== requested) {
          normalizedChecks[field] = { state: "UNVERIFIED", requested, reason: "probe_request_mismatch" };
          continue;
        }
        if (!(candidate.state === "VERIFIED" || candidate.state === "MISSING" || candidate.state === "UNVERIFIED")) {
          normalizedChecks[field] = { state: "UNVERIFIED", requested, reason: "invalid_probe_result" };
          continue;
        }
        normalizedChecks[field] = {
          state: candidate.state,
          requested,
          ...(Array.isArray(candidate.observed)
            ? { observed: candidate.observed.filter((value): value is string => typeof value === "string") }
            : {}),
          ...(typeof candidate.reason === "string" ? { reason: candidate.reason } : {})
        };
      }
      printConfiguredSelectorSummary(normalizedChecks, { modelMenu: rawSelectorProbe?.modelMenu });
      if (configuredSelectorsVerified(normalizedChecks, rawSelectorProbe?.modelMenu)) {
        io.stdout(
          `chatgpt: ok logged_in=true composer=true${browserStatus?.url ? ` url=${browserStatus.url}` : ""} scope=configured-selection`
        );
        chatgptReady = true;
      } else {
        io.stdout(
          `chatgpt: unverified logged_in=true composer=true${browserStatus?.url ? ` url=${browserStatus.url}` : ""} scope=configured-selection`
        );
      }
    }
  }

  if (bridgeReady) {
    try {
      const latest = await latestTrustedConsult(store, { readOnly: false });
      if (latest) {
        for (const line of formatProductCheckLatestProLines(latest, sourceCli, browserCommandOptions)) io.stdout(line);
      } else {
        io.stdout("latest_pro: missing");
      }
    } catch (error) {
      if (isUntrustedResultError(error)) {
        io.stdout(`latest_pro: untrusted ${error.taskId} ${sourceAwareResultMessage(errorMessage(error), sourceCli, browserCommandOptions)}`);
      } else {
        io.stdout(`latest_pro: unavailable ${firstLine(errorMessage(error))}`);
      }
    }
  } else {
    io.stdout("latest_pro: missing");
  }
  return bridgeReady && configReady && chatgptReady;
}

export function readChatGptBrowserUrlFlag(args: string[]): string {
  return normalizeChatGptTargetUrl(readFlag(args, "--url") ?? "https://chatgpt.com/");
}

export async function writeSessionBeforeBrowserSend(store: BridgeStore, input: Parameters<BridgeStore["writeSession"]>[0]): Promise<void> {
  try {
    await store.writeSession(input);
  } catch (error) {
    throw new Error(`failed to record running consult session before browser send: ${errorMessage(error)}`);
  }
}

export async function writeSessionBestEffort(
  store: BridgeStore,
  input: Parameters<BridgeStore["writeSession"]>[0],
  io: CliIO
): Promise<void> {
  try {
    await store.writeSession(input);
  } catch (error) {
    io.stderr(`session_record_warning: ${errorMessage(error)}`);
  }
}

export type ConsultListEntry =
  | { kind: "trusted"; consult: ConsultRecord }
  | {
      kind: "untrusted";
      task: ConsultRecord["task"];
      result: ConsultRecord["result"];
      error: Error & { code: "EUNTRUSTED_RESULT"; taskId: string };
    };

export type ConsultRecord = {
  task: Awaited<ReturnType<BridgeStore["listTasks"]>>[number];
  result: Awaited<ReturnType<BridgeStore["listResults"]>>[number];
};

export function assertNoMissingTerminalConsultResults(
  tasks: Awaited<ReturnType<BridgeStore["listTasks"]>>,
  results: Awaited<ReturnType<BridgeStore["listResults"]>>
): void {
  const resultTaskIds = new Set(results.map((result) => result.task_id));
  const missing = tasks
    .filter((task) => isTerminalTask(task) && isConsultTask(task) && !resultTaskIds.has(task.id))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id))[0];
  if (missing) throw missingConsultResultError(missing);
}

export function assertNoOrphanConsultResults(
  tasksById: Map<string, Awaited<ReturnType<BridgeStore["listTasks"]>>[number]>,
  results: Awaited<ReturnType<BridgeStore["listResults"]>>
): void {
  const orphan = results
    .filter((result) => !tasksById.has(result.task_id) && isConsultResult(result))
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.task_id.localeCompare(a.task_id))[0];
  if (orphan) throw orphanConsultResultError(orphan.task_id);
}

export function browserReadinessNextStep(input: { loggedInLikely: boolean; hasComposer: boolean }): string {
  if (!input.loggedInLikely) {
    return "ChatGPT login readiness is not yet confirmed. Review the visible ChatGPT browser state, then retry.";
  }
  if (!input.hasComposer) {
    return "Open a normal ChatGPT chat or Project thread, select the Pro/Thinking model, and retry.";
  }
  return "Review the visible ChatGPT browser state, then retry.";
}

export function formatBrowserEarlyExit(exit: Awaited<ReturnType<ChatGptBrowserLaunch["waitForEarlyExit"]>>): string {
  if (!exit) return "no exit details";
  return exit.error ?? `exit code ${exit.code ?? "null"}${exit.signal ? ` signal ${exit.signal}` : ""}`;
}

const MODEL_HINT_PATTERN = /\b(?:ChatGPT|GPT(?:-[\w.]+)?|Pro|Plus|Team|Enterprise|Thinking|Instant|Extra High|High|Medium|Auto|Latest)\b/i;

export function formatBrowserModelHints(modelHints: string[]): string | undefined {
  const hints = [...new Set(modelHints.map((hint) => hint.trim()).filter((hint) => MODEL_HINT_PATTERN.test(hint)))]
    .map((hint) => (hint.length > 80 ? `${hint.slice(0, 77)}...` : hint))
    .slice(0, 6);
  return hints.length > 0 ? hints.join(" | ") : undefined;
}

export function formatConfigWarningLine(tokenStatus: { warning?: string }, sourceCli?: string, setupHintCwd?: string): string | undefined {
  return tokenStatus.warning ? `config_warning: ${sourceAwareSetupMessage(tokenStatus.warning, sourceCli, { cwd: setupHintCwd })}` : undefined;
}

export function formatProductCheckLatestProLines(consult: ConsultRecord, sourceCli?: string, options: BrowserCommandOptions = {}): string[] {
  if (consult.result.status === "blocked") {
    const blocker = sourceAwareProAnswerBlocker(consult, sourceCli, options);
    const code = blocker?.code ?? "unknown";
    const retryable = blocker?.retryable ?? false;
    const lines = [`latest_pro: blocked ${consult.task.id} code=${code} retryable=${retryable} ${consult.result.created_at}`];
    if (blocker?.next_step) lines.push(`latest_pro_next: ${blocker.next_step}`);
    return lines;
  }
  return [`latest_pro: ok ${consult.task.id} ${consult.result.status} ${consult.result.created_at}`];
}

export function isConsultRecord(record: ConsultRecord): boolean {
  return isConsultTask(record.task);
}

export function isConsultTask(task: Awaited<ReturnType<BridgeStore["listTasks"]>>[number]): boolean {
  return task.provenance.adapter === "chatgpt-control";
}

export function isTerminalTask(task: Awaited<ReturnType<BridgeStore["listTasks"]>>[number]): boolean {
  return task.status === "done" || task.status === "blocked";
}

export function missingConsultResultError(task: Awaited<ReturnType<BridgeStore["listTasks"]>>[number]): Error {
  return new Error(
    `GPT Pro answer is corrupt: task ${task.id} is ${task.status} but .bridge/results/${task.id}.json is missing. Restore the result file, retry the completion path, or move the task record aside, then retry.`
  );
}

export function productCheckBrowserNextStep(nextStep: string | undefined, sourceCli?: string, options: BrowserCommandOptions = {}): string | undefined {
  const sourceAware = sourceAwareBrowserNextStep(nextStep, sourceCli, options);
  if (!sourceAware) return sourceAware;
  if (sourceAware.includes("`")) return sourceAware;
  if (sourceAware.includes("pass --target-url with --confirm-target")) {
    return sourceAware.replace("pass --target-url with --confirm-target", `run \`${formatBrowserTargetAskCommand(sourceCli, options)}\``);
  }
  return sourceAware.replace(/(?:and|then) retry\.$/, `then run \`${formatBrowserSmokeCommand(sourceCli, options)}\`.`);
}

export function sourceAwareProAnswerBlocker(
  consult: ConsultRecord,
  sourceCli?: string,
  options: BrowserCommandOptions = {}
): ConsultRecord["result"]["blocker"] {
  if (!consult.result.blocker) return undefined;
  const browserAware = sourceAwareBrowserBlocker(consult.result.blocker, sourceCli, options);
  if ((!sourceCli && !options.cwd && !options.port) || !isSmokeConsultRecord(consult) || !browserAware.next_step) return browserAware;
  const nextStep = productCheckBrowserNextStep(browserAware.next_step, sourceCli, options);
  return nextStep === browserAware.next_step ? browserAware : { ...browserAware, next_step: nextStep };
}

export function sourceAwareProAnswerSummary(
  summary: string,
  originalBlocker: ConsultRecord["result"]["blocker"],
  displayedBlocker: ConsultRecord["result"]["blocker"]
): string {
  const originalNextStep = originalBlocker?.next_step;
  const displayedNextStep = displayedBlocker?.next_step;
  if (!originalNextStep || !displayedNextStep || originalNextStep === displayedNextStep) return summary;
  return summary.replaceAll(originalNextStep, displayedNextStep);
}

export async function waitForBrowserLaunchReady(
  opened: ChatGptBrowserLaunch,
  timeoutMs = 5_000
): Promise<{ reachable: true } | { reachable: false; earlyExit?: Awaited<ReturnType<ChatGptBrowserLaunch["waitForEarlyExit"]>> }> {
  const deadline = Date.now() + timeoutMs;
  let earlyExit: Awaited<ReturnType<ChatGptBrowserLaunch["waitForEarlyExit"]>>;
  while (Date.now() <= deadline) {
    const remainingMs = Math.max(1, deadline - Date.now());
    const status = await getChatGptBrowserStatus({ port: opened.port, timeoutMs: Math.min(250, remainingMs) });
    if (status.reachable) return { reachable: true };
    earlyExit ??= await opened.waitForEarlyExit(1);
    if (earlyExit && (earlyExit.code !== 0 || earlyExit.signal || earlyExit.error)) {
      return { reachable: false, earlyExit };
    }
    if (Date.now() >= deadline) break;
    await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
  }
  return { reachable: false, ...(earlyExit ? { earlyExit } : {}) };
}

export function isConsultResult(result: Awaited<ReturnType<BridgeStore["listResults"]>>[number]): boolean {
  return result.commands.some((command) => /chatgpt|gpt pro|visible ChatGPT/i.test(command));
}

export function isSmokeConsultRecord(consult: ConsultRecord): boolean {
  return consult.task.title === "GPT Pro smoke" || consult.result.commands.includes("visible ChatGPT browser smoke");
}

export function orphanConsultResultError(taskId: string): Error {
  return new Error(
    `GPT Pro answer is corrupt: result .bridge/results/${taskId}.json exists but .bridge/tasks/${taskId}.json is missing. Restore the task file or move the orphan result record aside, then retry.`
  );
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

