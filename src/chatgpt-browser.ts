import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import WsWebSocket from "ws";

import { captureBrowserDiagnostics, diagnosticsEnabled, diagnosticsNote } from "./browser-diagnostics.js";
import { withCrossProcessFileLock, writeVerifiedUtf8File } from "./safe-file.js";
import { findBrowserProcessesByPort, findMatchingBrowserProcesses, inspectBrowserProcesses, parsePosixProcessList } from "./browser-process.js";
import os from "node:os";

import {
  answeredDialogWarning,
  chatSurfaceState,
  effortNeedsWorkSurface,
  javascriptDialogResponse,
  menuKeyboardStep,
  readPowerSliderSelection,
  sliderRestoreStep,
  surfaceFromProbe,
  sliderPressOutcome,
  sliderDidNotRespond
} from "./picker-interaction.js";
import { projectsWithIdsExpression, recentConversationTitlesExpression } from "./tui.js";

export interface ChatGptBrowserOptions {
  port?: number;
  profileDir?: string;
  url?: string;
  /**
   * Run the dedicated browser with no visible window. Requires a profile that
   * is ALREADY logged in (sign-in itself needs a real window), and the same
   * profile cannot be driven by a headed instance at the same time.
   *
   * Login and protective prompts still require manual action.
   */
  headless?: boolean;
  /**
   * Run a REAL headed browser on a virtual X display, so no window appears
   * anywhere. This does not bypass login or protective prompts.
   */
  virtualDisplay?: { displayNumber: number; xauthority: string };
}

export interface ChatGptBrowserLaunch {
  command: string;
  args: string[];
  processId?: number;
  profileDir: string;
  port: number;
  waitForEarlyExit: (timeoutMs?: number) => Promise<ChatGptBrowserEarlyExit | undefined>;
}

export interface ChatGptBrowserEarlyExit {
  code?: number | null;
  signal?: NodeJS.Signals | null;
  error?: string;
}

export interface ChatGptBrowserStatus {
  reachable: boolean;
  loggedInLikely: boolean;
  hasComposer: boolean;
  visibilityState?: string;
  url?: string;
  title?: string;
  modelHints: string[];
  blocker?: {
    code: string;
    message: string;
    retryable: boolean;
    next_step?: string;
    /** Thread the prompt landed in, when the blocker has one to hand back. */
    thread?: string;
  };
}

export class ChatGptBrowserBlockerError extends Error {
  readonly blocker: NonNullable<ChatGptBrowserStatus["blocker"]>;

  constructor(blocker: NonNullable<ChatGptBrowserStatus["blocker"]>) {
    super(formatBlockerError(blocker) ?? blocker.message);
    this.name = "ChatGptBrowserBlockerError";
    this.blocker = blocker;
  }
}

function crashedTabBlocker(thread?: string, requestId?: string): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "browser_tab_crashed",
    message: "Chrome reported that this ChatGPT tab's renderer crashed. The browser itself may still be running.",
    retryable: false,
    next_step: requestId
      ? `Do not resend automatically. Reload the crashed tab at the same address, then ${thread
        ? `collect the original answer with \`prodex pro browser recover --target-url ${thread} --request-id ${requestId}\`.`
        : `find [prodex-request:${requestId}] in the original conversation before recovering its answer; its thread URL was not captured.`}`
      : "Before typing, prodex can reload a confirmed crashed tab once at the same address. If it crashes again, inspect Chrome's error screen; do not restart other tabs or resend an uncertain request.",
    ...(thread ? { thread } : {})
  };
}

function isCrashedTabError(error: unknown): error is ChatGptBrowserBlockerError {
  return error instanceof ChatGptBrowserBlockerError && error.blocker.code === "browser_tab_crashed";
}

function unsupportedChatGptOperationError(operation: string, nextStep: string): ChatGptBrowserBlockerError {
  return new ChatGptBrowserBlockerError({
    code: "unsupported_chatgpt_operation",
    message: `${operation} is disabled because prodex cannot complete it through bounded, visible browser controls.`,
    retryable: false,
    next_step: nextStep
  });
}

export type ChatGptReasoningEffort = "즉시" | "중간" | "높음" | "매우 높음" | "Max" | "Ultra" | "Pro";
export type ChatGptProMode = "기본" | "확장";

/** ~10s: measured, the surface took seconds to re-render after switching. */
const CHAT_SURFACE_SETTLE_ATTEMPTS = 14;
/** A full trip round the menu is far more than any real picker needs. */
const MENU_KEYBOARD_WALK_LIMIT = 16;
/** Enough presses to cross any slider this code accepts, twice over. */
const POWER_SLIDER_RESTORE_ATTEMPTS = 26;

// The vocabulary spans both of ChatGPT's surfaces, because prodex has met both.
// Chat's slider is five steps and its top is Pro - measured at either end,
// position 0 of 4 reads "Instant, 1 of 5" and position 4 reads "Pro, 5 of 5",
// so Pro is a STEP of the control and not a model. Work's is six, and its top
// two, Max and Ultra, have no counterpart on Chat. A send asking for one of
// those stays on Work; everything else is sent on Chat.
const REASONING_EFFORTS: readonly ChatGptReasoningEffort[] = ["즉시", "중간", "높음", "매우 높음", "Max", "Ultra", "Pro"];
const PRO_MODES: readonly ChatGptProMode[] = ["기본", "확장"];

// Aliases map friendly CLI input onto the exact Korean menu labels the picker
// clicks by text. Keys are lowercased and space-stripped before lookup.
const REASONING_EFFORT_ALIASES: Record<string, ChatGptReasoningEffort> = {
  "매우높음": "매우 높음",
  instant: "즉시",
  medium: "중간",
  high: "높음",
  extrahigh: "매우 높음",
  max: "매우 높음",
  light: "즉시",
  "가벼움": "즉시",
  "최대": "Max",
  ultra: "Ultra",
  "울트라": "Ultra",
  pro: "Pro",
  "프로": "Pro"
};

// Menu labels per canonical value, verified live in both the Korean and the
// English (US) ChatGPT UI. Matching tries every candidate so either UI works.
const EFFORT_MENU_LABELS: Record<ChatGptReasoningEffort, readonly string[]> = {
  "즉시": ["즉시", "Instant", "Light"],
  "중간": ["중간", "Medium"],
  "높음": ["높음", "High"],
  "매우 높음": ["매우 높음", "Extra High"],
  Max: ["Max", "최대"],
  Ultra: ["Ultra", "울트라"],
  Pro: ["Pro", "프로", "6-pro", "GPT-6 Pro", "6 Pro"]
};

const PRO_MODE_SUBMENU_LABELS: Record<ChatGptProMode, readonly string[]> = {
  "기본": ["Pro 기본", "Pro Standard", "Standard", "기본"],
  "확장": ["Pro 확장", "Pro Extended", "Extended", "확장"]
};

const PRO_MODE_ALIASES: Record<string, ChatGptProMode> = {
  standard: "기본",
  extended: "확장"
};

/** Normalize a CLI reasoning-effort value onto the exact ChatGPT menu label. */
export function parseReasoningEffort(raw: string): ChatGptReasoningEffort {
  const trimmed = raw.trim();
  const match = REASONING_EFFORTS.find((effort) => effort === trimmed);
  if (match) return match;
  const alias = REASONING_EFFORT_ALIASES[trimmed.toLowerCase().replace(/\s+/g, "")];
  if (alias) return alias;
  // "Max" as written is the Work rung and every other spelling of max is
  // Extra High, so the list says which is which (found 2026-11-09).
  throw new Error(
    `--effort must be one of ${REASONING_EFFORTS.join(", ")} (English aliases: instant/light, medium, high, extrahigh, ultra, pro; ` +
      'max in any letter case but "Max" means 매우 높음, while "Max" is Work\'s Max rung)'
  );
}

/** Normalize a CLI Pro sub-mode value onto the exact ChatGPT menu label. */
export function parseProMode(raw: string): ChatGptProMode {
  const trimmed = raw.trim();
  const match = PRO_MODES.find((mode) => mode === trimmed);
  if (match) return match;
  const alias = PRO_MODE_ALIASES[trimmed.toLowerCase().replace(/\s+/g, "")];
  if (alias) return alias;
  throw new Error(`--pro-mode must be one of ${PRO_MODES.join(", ")} (English aliases: standard, extended)`);
}

export const DEFAULT_CDP_PORT = 9333;

// The ChatGPT streaming caret renders as a literal text character at the end
// of the growing assistant message (a plain "_" in the current UI; "▍" and
// friends historically). Measured live 2026-07-06: the caret can stay in
// innerText for a beat AFTER the stop button disappears, so a short answer can
// look stable and non-generating while still carrying the caret.
const TRAILING_CARET_SUSPECT = /[_▍▌█▊▋]$/;

/**
 * Stability policy for the answer poll loop. Returns true once the observed
 * (answer, generating) stream should be accepted as final:
 * - normal answers: two consecutive identical, non-generating polls;
 * - answers whose tail looks like the streaming caret: six additional
 *   confirmations (~6s at the 1s poll cadence), so a lingering caret gets
 *   dropped by ChatGPT's finalization re-render first, while an answer that
 *   genuinely ends with an underscore is still accepted after the extra wait.
 */
export function createChatGptAnswerStabilityTracker(): (answer: string, generating: boolean) => boolean {
  let stableAnswer: string | undefined;
  let confirmations = 0;
  return (answer, generating) => {
    if (generating) {
      // A generating poll invalidates any baseline: the text may still grow.
      stableAnswer = undefined;
      confirmations = 0;
      return false;
    }
    if (answer !== stableAnswer) {
      stableAnswer = answer;
      confirmations = 0;
      return false;
    }
    confirmations += 1;
    // Trim before the caret check: the caller trims the returned answer, so a
    // caret followed by trailing whitespace must count as suspect too.
    const required = TRAILING_CARET_SUSPECT.test(answer.trimEnd()) ? 8 : 2;
    return confirmations >= required;
  };
}

/**
 * Resolve the Chrome DevTools port: explicit flag > PRODEX_CDP_PORT env >
 * default 9333. The env var exists so a non-default port picked at login does
 * not have to be repeated as --port on every later command.
 */
export function resolveCdpPort(explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const fromEnv = process.env.PRODEX_CDP_PORT;
  if (fromEnv !== undefined && fromEnv !== "") {
    const parsed = Number(fromEnv);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) {
      throw new Error(`PRODEX_CDP_PORT must be an integer between 1 and 65535, got: ${fromEnv}`);
    }
    return parsed;
  }
  return DEFAULT_CDP_PORT;
}

export type SendChatGptProgressPhase = "connecting" | "tab_ready" | "selecting" | "sent" | "waiting" | "answered";

export interface SendChatGptProgressEvent {
  phase: SendChatGptProgressPhase;
  elapsedMs: number;
  detail?: string;
}

export interface SendChatGptPromptOptions {
  port?: number;
  prompt: string;
  targetUrl?: string;
  /**
   * Navigate the visible tab to targetUrl instead of requiring a tab already
   * sitting on it.
   *
   * `--target-url` means "the human looked at this tab and confirmed it", so
   * moving the browser would defeat the confirmation. A thread prodex resolved
   * from its OWN records is the opposite: nobody is looking, and requiring the
   * tab to happen to be there is the shared-tab guesswork the continuation
   * exists to remove - measured, a follow-up refused with "no open ChatGPT tab
   * matches" purely because the tab had moved on.
   */
  navigateToTargetUrl?: boolean;
  timeoutMs?: number;
  /** Switch into this sidebar project (by visible name) before sending. */
  project?: string;
  /** Create a new project with this name before sending. */
  projectNew?: string;
  /**
   * Absolute paths to UPLOAD into the composer (pdf, pptx, images, ...), as
   * opposed to inlining their text into the prompt. The browser process reads
   * these paths, so they must exist on the machine running the browser.
   */
  attachments?: string[];
  /**
   * Composer tools to enable before sending ("Deep research", "Web search",
   * "Create image", or any label the menu shows). Enabled AFTER the composer
   * is cleared, because the tool is a token inside the composer and clearing
   * removes it.
   */
  tools?: string[];
  /** Model to select in the composer picker, e.g. "Pro". */
  model?: string;
  /** Pro sub-mode, used when model is Pro. */
  proMode?: ChatGptProMode;
  /** Reasoning effort, used for non-Pro models. */
  effort?: ChatGptReasoningEffort;
  /**
   * Navigate the tab to a fresh chat (chatgpt.com root) before sending. Long
   * accumulated threads eventually break prompt-acceptance detection
   * (measured live), so agent loops and debates should send each consult
   * into a fresh chat. Incompatible with targetUrl.
   */
  newChat?: boolean;
  /** When the tab is busy with another response, wait up to this long for it
   * to finish instead of failing immediately (0/omitted = fail fast). */
  busyWaitMs?: number;
  /**
   * Send into a ChatGPT Temporary Chat, which is not saved to the account's
   * history. Nothing about the consult can be fetched again afterwards.
   */
  temporary?: boolean;
  /** Where a diagnostics capture is written when PRODEX_BROWSER_DIAGNOSTICS is set. */
  diagnosticsCwd?: string;
  /** Progress callback so long sends can report phase + elapsed instead of staying silent. */
  onProgress?: (event: SendChatGptProgressEvent) => void;
  /**
   * Runs once the prompt is typed and checked, right before it is submitted.
   * Throwing stops the send with nothing submitted; the typed prompt stays in
   * the composer, and the next send clears it. The MCP follow-up budget is
   * spent here, so a send refused earlier does not use it up, and a cancelled
   * MCP call stops here.
   */
  beforePromptSubmit?: () => Promise<void>;
  /**
   * Send even when the requested model/effort could not be applied. Off by
   * default: an answer from a step nobody asked for is not a lesser version of
   * the request, it is one the caller usually throws away.
   */
  allowSelectionFallback?: boolean;
}

export interface SendChatGptPromptResult {
  url: string;
  title: string;
  answer: string;
  modelHints: string[];
  /** The model ChatGPT says produced the answer, e.g. "gpt-5-6-pro". */
  modelSlug?: string;
  /**
   * The step the picker's effort slider read once prodex had moved it, before
   * the prompt was typed. Evidence of what was selected, not of what answered.
   */
  pickerEffort?: string;
  /**
   * The project id the composer was confirmed bound to before typing, so the
   * caller can check the answered thread against where the prompt was aimed
   * rather than recording the requested name as if it were proof.
   */
  boundProjectId?: string;
  requestId?: string;
  requestVerified?: boolean;
  warnings: string[];
}

interface ChatGptAnswerState {
  title: string;
  url: string;
  answer: string;
  modelHints: string[];
  generating: boolean;
  /** ChatGPT is asking which of two answers is preferred, so the thread is parked. */
  awaitingResponseChoice?: boolean;
  assistantMessageCount: number;
  userMessageCount: number;
  /** A generated image follows the last user turn and no assistant turn does. */
  nonTextAnswer?: boolean;
  /** The page could not draw the answer and shows its own error in its place. */
  answerRenderFailed?: boolean;
  /** The user turn immediately preceding the candidate answer. */
  lastUserText?: string;
  /** That turn was collapsed and has just been expanded; its text is read on the next poll. */
  lastUserCollapsed?: boolean;
  /** ChatGPT's own tag for the model that produced the last answer. */
  modelSlug?: string;
  textSample: string;
  blockerTextSample: string;
  blockerScanTextSample?: string;
  visibleButtonLabels: string[];
  blockerButtonLabels?: string[];
}

export interface ChatGptPageTextState {
  textSample: string;
  blockerTextSample?: string;
  blockerScanTextSample?: string;
  visibleButtonLabels: string[];
  blockerButtonLabels?: string[];
}

interface ChatGptPageStatus extends ChatGptPageTextState {
  title: string;
  hasComposer: boolean;
  generating: boolean;
  /** ChatGPT is asking which of two answers is preferred, so the thread is parked. */
  awaitingResponseChoice?: boolean;
  modelHints: string[];
  url: string;
  visibilityState: string;
  // Text of an open [role="dialog"] (e.g. a marketing/onboarding modal), which
  // hides the composer behind aria-hidden and must be dismissed before use.
  openDialogText?: string;
}

// Text/buttons for login and status detection: exclude message bodies and the
// composer, but KEEP the sidebar/nav - the logged-in signals ("New chat",
// "Projects", the profile button, the plan hint) live there.
// A unit key is "fallback-turn-<n>:<position>:<role>" or, measured 2026-11-17,
// "<turn uuid>:<position>:<role>"; the page script checks the exact shape.
export const CHATGPT_FALLBACK_TRANSCRIPT_MESSAGE_SELECTOR =
  '[data-content-search-unit-key$=":user"],[data-content-search-unit-key$=":assistant"]';
export const CHATGPT_TRANSCRIPT_MESSAGE_SELECTOR =
  `[data-message-author-role],${CHATGPT_FALLBACK_TRANSCRIPT_MESSAGE_SELECTOR}`;
export const CHATGPT_USER_MESSAGE_BUBBLE_SELECTOR = '[data-user-message-bubble="true"]';
// Also excluded: what the model writes while an answer is in progress. Measured
// 2026-11-24, ChatGPT shows an answer's progress lines in its turn but outside
// the message unit, as markdown in an activity stack, until the answer is
// complete. A progress line containing "model limit" stopped a Pro send as
// usage_limit; whatever the model writes is not a page blocker. (The spacing
// attribute was gone from the page by 2026-12-24.)
// The whole turn unit is left out, not only the message in it: the names of the
// files attached to a sent message sit beside the message (2026-12-24).
export const CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS =
  `[data-message-author-role],[data-chatgpt-search-unit-key],${CHATGPT_USER_MESSAGE_BUBBLE_SELECTOR},[data-markdown-text-style],[data-spacing="activity"],script,style,noscript,[aria-hidden="true"],div[role="textbox"],textarea,[contenteditable="true"]`;
// Text scanned for PAGE BLOCKERS (captcha/usage-limit/cloudflare/...) also
// excludes the sidebar/nav: a past-chat title like "usage limit reset" or
// "verify human" in the history list must not be matched as a live blocker.
// For the same reason it excludes links to conversations, projects and GPTs
// wherever they are listed: a project's home page lists its conversations in
// the page body (measured 2026-11-23), and those titles are the user's words.
// The same goes for every other place that shows what the user or the model
// wrote, all read from live pages on 2026-12-24 (the title, as a button in a
// saved chat, is the whole sent prompt for the first seconds and stopped that
// send as permission_required on 2026-12-21):
export const CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS = [
  CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS,
  'nav,aside,[role="navigation"],a[href*="/c/"],a[href^="/g/"],a[href*="chatgpt.com/g/"]',
  // The conversation title, plain or as a menu button.
  'header[data-app-shell-titlebar],[data-chat-title-menu]',
  // A project's name on its home page.
  "h1 button",
  // Suggestion cards on the home page, titled after the user's mail and issues.
  "[data-dismissible][data-composer-mode]",
  // The names of the files waiting in the composer.
  "[data-composer-attachments]",
  // The running step's title in both of its layouts, the header over the
  // finished steps, and the screen-reader copy of the answer ("Response
  // complete: ...").
  "[data-activity-text-slot],[data-live-response-surface],[data-turn-disclosure-button],[data-thread-find-skip][aria-live]"
].join(",");
// Messages no longer carry data-message-author-role; a turn is a search unit
// (both attributes measured 2026-11-03). Without them an open "Edit message"
// editor, a form with a Send button inside the turn, counted as a second
// composer: model selection refused every follow-up as composer_not_ready, and
// a send with nothing to select typed into that editor.
export const CHATGPT_COMPOSER_CANDIDATE_EXCLUDED_ANCESTORS =
  '[data-message-author-role],[data-content-search-unit-key],[data-chatgpt-search-unit-key],script,style,noscript,[aria-hidden="true"]';
export const PRODEX_ACTIVE_COMPOSER_ATTRIBUTE = "data-prodex-active-composer";

export interface DevtoolsPage {
  id?: string;
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl: string;
}

interface CdpResponse {
  id?: number;
  result?: {
    result?: {
      value?: unknown;
    };
    exceptionDetails?: unknown;
  };
  error?: {
    message?: string;
  };
}

const MAX_PAGE_DISCOVERY_TIMEOUT_MS = 5_000;
const PAGE_VISIBILITY_PROBE_TIMEOUT_MS = 1_000;
const CHATGPT_GENERATING_CONTROL_PATTERN = /\bstop\s+(?:generating|responding|response)\b|응답\s*중지|생성\s*중지/i;
// While ChatGPT streams a response the composer's send control becomes an
// icon-only stop button (data-testid="stop-button", measured live) and the
// active assistant message carries aria-busy="true". These structural signals
// are more reliable than the button label text, which the pattern above can
// miss on an icon-only/relabeled control - a miss would let a mid-stream pause
// be accepted as the final answer, silently truncating it.
export const CHATGPT_STREAMING_SELECTOR =
  '[data-testid="stop-button"],form button[aria-label="Stop"],form button[aria-label="중지"],[data-message-author-role="assistant"][aria-busy="true"],[data-message-author-role="assistant"] [aria-busy="true"]';

/**
 * Whether a streaming signal is actually on screen. Measured 2026-10-20: after
 * a Pro answer finished, the composer kept a zero-size, undisplayed "Stop"
 * button, and its mere presence held a finished answer as "generating" for
 * the whole budget. A message drawn through display: contents has no box of
 * its own, so its children decide.
 */
export const CHATGPT_STREAMING_SIGNAL_JS = `
    const streamingSignalVisible = () =>
      [...document.querySelectorAll(${JSON.stringify(CHATGPT_STREAMING_SELECTOR)})].some((node) =>
        node.getClientRects().length > 0 || [...(node.children || [])].some((child) => child.getClientRects().length > 0));`;

export function defaultChatGptProfileDir(): string {
  return path.join(os.homedir(), ".local", "share", "prodex", "chrome-chatgpt-pro");
}

export interface BrowserLoginLaunchRecord {
  profile_dir: string;
  port: number;
  /** Whether that launch was headless; absent means headed (older records). */
  headless?: boolean;
  /** Whether the window was minimized out of the way after launching. */
  minimized?: boolean;
  /** A visible authentication window is temporary; reopen headless after it closes. */
  resume_headless?: boolean;
  /** X display number when the browser runs on a prodex virtual display. */
  virtual_display?: number;
}

function lastBrowserLoginPath(): string {
  const override = process.env.PRODEX_LAST_LOGIN_FILE;
  if (override && override.length > 0) return override;
  return path.join(os.homedir(), ".local", "share", "prodex", "last-login.json");
}

/**
 * Remember how the last login launched the browser (profile dir + port) so
 * auto-recovery relaunches the SAME profile instead of the default one - a
 * custom-profile user must never be silently sent to a different account.
 * Best-effort: failures never break the login.
 */
export async function recordBrowserLoginLaunch(record: BrowserLoginLaunchRecord): Promise<void> {
  try {
    const file = lastBrowserLoginPath();
    await mkdir(path.dirname(file), { recursive: true });
    await writeVerifiedUtf8File(file, `${JSON.stringify(record, null, 2)}\n`, async () => {}, { mode: 0o600 });
  } catch {
    // Advisory record only.
  }
}

export async function readLastBrowserLoginLaunch(): Promise<Partial<BrowserLoginLaunchRecord> | undefined> {
  try {
    const parsed = JSON.parse(await readFile(lastBrowserLoginPath(), "utf8")) as Partial<BrowserLoginLaunchRecord>;
    return {
      ...(typeof parsed.profile_dir === "string" && parsed.profile_dir.length > 0 ? { profile_dir: parsed.profile_dir } : {}),
      ...(typeof parsed.port === "number" && Number.isInteger(parsed.port) ? { port: parsed.port } : {}),
      ...(typeof parsed.headless === "boolean" ? { headless: parsed.headless } : {}),
      ...(typeof parsed.minimized === "boolean" ? { minimized: parsed.minimized } : {}),
      ...(typeof parsed.resume_headless === "boolean" ? { resume_headless: parsed.resume_headless } : {}),
      ...(typeof parsed.virtual_display === "number" && Number.isInteger(parsed.virtual_display)
        ? { virtual_display: parsed.virtual_display }
        : {})
    };
  } catch {
    return undefined;
  }
}

// Headless Chrome defaults to an 800x600 viewport, at which ChatGPT collapses
// the sidebar - and the sidebar carries the logged-in signals that
// inferLoggedInLikely reads ("New chat"/"Projects"). Pin a desktop width so a
// headless session is not misread as logged out.
const HEADLESS_WINDOW_SIZE = "1440,900";

export function buildChromeLaunchArgs(options: {
  port: number;
  profileDir: string;
  url: string;
  headless?: boolean;
}): string[] {
  return [
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${options.port}`,
    `--user-data-dir=${options.profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    // Keep the renderer running at full speed when the window is not on top.
    // Chrome backgrounds occluded and minimized windows, and prodex's own
    // advice is to leave the dedicated window behind your editor (or
    // minimized) - a throttled renderer makes ChatGPT stream slowly or stall,
    // which reaches the user as an unexplained send timeout.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    ...(options.headless ? ["--headless=new", `--window-size=${HEADLESS_WINDOW_SIZE}`] : ["--new-window"]),
    options.url
  ];
}

/**
 * Minimize the dedicated browser window and report whether the tab is still
 * readable afterwards.
 *
 * Measured live under WSLg: a minimized Chrome keeps reporting
 * visibilityState "visible", so the window can be out of the way while the
 * send path (which refuses hidden tabs) still works - and unlike headless,
 * it is a real headed browser, which is what Cloudflare admits. A normal
 * Linux desktop instead marks minimized windows hidden; the caller restores
 * the window in that case rather than leaving a browser prodex cannot use.
 */
export async function minimizeChatGptWindow(options: { port?: number; timeoutMs?: number } = {}): Promise<{
  minimized: boolean;
  visibilityState: string;
}> {
  const port = resolveCdpPort(options.port);
  const found = await findChatGptPage(port, options.timeoutMs ?? 5_000);
  if (!found.ok || !found.page) throw new ChatGptBrowserBlockerError(found.blocker ?? chatGptPageMissingBlocker());
  const cdp = await connectCdp(found.page.webSocketDebuggerUrl, options.timeoutMs);
  try {
    const window = await cdp.send("Browser.getWindowForTarget");
    const windowId = (window.result as { windowId?: number } | undefined)?.windowId;
    if (windowId === undefined) return { minimized: false, visibilityState: "unknown" };
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
    await sleep(1_500);
    const state = await cdp.evaluate<string>("document.visibilityState");
    if (state === "visible") return { minimized: true, visibilityState: state };
    // Hidden means the send path would refuse this browser - undo it.
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    return { minimized: false, visibilityState: state ?? "unknown" };
  } finally {
    cdp.close();
  }
}

// ---------------------------------------------------------------------------
// Virtual display (Xvfb)
//
// The way to run with NO window that ChatGPT actually accepts. Headless Chrome
// is rejected by Cloudflare by design (their docs list it as unsupported, and
// a live test sat on "Just a moment..." past 60s even with a signed-in
// profile). A real headed Chrome on a virtual display is an ordinary browser
// to Cloudflare - verified live: a cookie-less profile loaded chatgpt.com with
// no challenge - while nothing appears on the desktop.
// ---------------------------------------------------------------------------

const VIRTUAL_DISPLAY_SCREEN = "1440x900x24";

/**
 * X server arguments. Linux still creates its abstract X11 socket when the
 * filesystem Unix transport is disabled, which works with WSLg's read-only
 * /tmp/.X11-unix mount without exposing the display over TCP. An xauth cookie
 * (never -ac) keeps other local processes off the signed-in browser display.
 */
export function virtualDisplayServerArgs(displayNumber: number, xauthority: string): string[] {
  return [
    `:${displayNumber}`,
    "-screen",
    "0",
    VIRTUAL_DISPLAY_SCREEN,
    "-nolisten",
    "tcp",
    "-nolisten",
    "unix",
    "-auth",
    xauthority,
    "-pn"
  ];
}

export function virtualDisplayEnv(
  displayNumber: number,
  xauthority: string,
  env: Record<string, string | undefined> = process.env
): Record<string, string | undefined> {
  return { ...env, DISPLAY: `:${displayNumber}`, XAUTHORITY: xauthority };
}

export function resolveVirtualDisplayPreference(
  explicit?: boolean,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (typeof explicit === "boolean") return explicit;
  return browserModeSettingValue(env.PRODEX_VIRTUAL_DISPLAY);
}

export function assertVirtualDisplayToolingAvailable(hasCommand: (command: string) => boolean = isCommandOnPath): void {
  const missing = ["Xvfb", "xauth"].filter((command) => !hasCommand(command));
  if (missing.length === 0) return;
  throw new Error(
    `Virtual display needs ${missing.join(" and ")}, which ${missing.length > 1 ? "are" : "is"} not installed. Install with \`sudo apt install -y xvfb x11-xkb-utils xauth\` (or your distro's equivalent), then retry. Without it, use --minimized to keep the window off your screen.`
  );
}

export interface VirtualDisplayHandle {
  displayNumber: number;
  xauthority: string;
  startedNow: boolean;
}

function virtualDisplayStateDir(): string {
  return path.join(os.homedir(), ".local", "share", "prodex", "xvfb");
}

async function socketAccepts(connect: () => net.Socket, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    let socket: net.Socket;
    try {
      socket = connect();
    } catch {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function tcpPortAccepts(port: number, timeoutMs = 500): Promise<boolean> {
  return socketAccepts(() => net.connect({ host: "127.0.0.1", port }), timeoutMs);
}

function virtualDisplayAbstractSocket(displayNumber: number): string {
  return `\0/tmp/.X11-unix/X${displayNumber}`;
}

async function virtualDisplaySocketAccepts(displayNumber: number, timeoutMs = 500): Promise<boolean> {
  return socketAccepts(() => net.connect({ path: virtualDisplayAbstractSocket(displayNumber) }), timeoutMs);
}

/**
 * Start (or reuse) the prodex virtual display and return how to reach it.
 * The X server outlives the CLI process on purpose: the dedicated browser runs
 * on it, so tearing it down at exit would kill the browser.
 */
export async function ensureVirtualDisplay(options: { displayNumber?: number } = {}): Promise<VirtualDisplayHandle> {
  if (process.platform !== "linux") {
    throw new Error(`Virtual display abstract Unix sockets are supported on Linux/WSL only (current platform: ${process.platform}).`);
  }
  assertVirtualDisplayToolingAvailable();
  const stateDir = virtualDisplayStateDir();
  const allocationLock = path.join(stateDir, "allocation.lock");
  return withCrossProcessFileLock(
    allocationLock,
    {
      waitMs: 30_000,
      privateParent: true,
      busyError: () => new Error("Another prodex command is starting a virtual display. Wait for it to finish, then retry."),
      unavailableError: () => new Error(
        `Virtual display allocation lock at ${allocationLock} is unavailable. Stop all prodex startups before removing that lock and its matching .reap claim, then retry.`
      )
    },
    () => ensureVirtualDisplayUnlocked(stateDir, options)
  );
}

async function ensureVirtualDisplayUnlocked(
  stateDir: string,
  options: { displayNumber?: number }
): Promise<VirtualDisplayHandle> {
  const requested = options.displayNumber ?? Number(process.env.PRODEX_VIRTUAL_DISPLAY_NUM ?? 99);
  const first = Number.isInteger(requested) && requested > 0 && requested < 1000 ? requested : 99;
  // Walk display numbers. Any legacy TCP listener reserves its number even if
  // our old auth file still exists: never migrate, kill, or overwrite it. An
  // abstract-only display is reusable when our cookie for it exists; otherwise
  // it belongs to something else and cannot be authenticated. A number with
  // neither transport gets a fresh server.
  for (let displayNumber = first; displayNumber < first + 10; displayNumber += 1) {
    const xauthority = path.join(stateDir, `Xauthority-${displayNumber}`);
    if (await tcpPortAccepts(6000 + displayNumber)) continue;
    if (await virtualDisplaySocketAccepts(displayNumber)) {
      let ours = false;
      try {
        ours = (await readFile(xauthority)).length > 0;
      } catch {
        ours = false;
      }
      if (ours) return { displayNumber, xauthority, startedNow: false };
      continue;
    }
    const cookie = randomBytes(16).toString("hex");
    await writeFile(xauthority, "", { mode: 0o600 });
    await chmod(xauthority, 0o600);
    const auth = spawnSync("xauth", ["-f", xauthority, "add", `:${displayNumber}`, ".", cookie], {
      encoding: "utf8",
      timeout: 10_000
    });
    if (auth.status !== 0) {
      throw new Error(`Could not create the X authority cookie: ${(auth.stderr || auth.stdout || "xauth failed").trim()}`);
    }
    await chmod(xauthority, 0o600);
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn("Xvfb", virtualDisplayServerArgs(displayNumber, xauthority), {
        detached: true,
        stdio: "ignore",
        env: process.env
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not start Xvfb for display :${displayNumber}: ${message}`);
    }

    let rejectStartup!: (error: Error) => void;
    const startupFailed = new Promise<never>((_resolve, reject) => {
      rejectStartup = reject;
    });
    child.on("error", (error) => {
      rejectStartup(new Error(`Could not start Xvfb for display :${displayNumber}: ${error.message}`));
    });
    child.once("exit", (code, signal) => {
      rejectStartup(
        new Error(
          `Xvfb for display :${displayNumber} exited before its abstract socket was ready (code ${code ?? "null"}, signal ${signal ?? "none"}).`
        )
      );
    });
    child.unref();
    try {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (await Promise.race([virtualDisplaySocketAccepts(displayNumber), startupFailed])) {
          return { displayNumber, xauthority, startedNow: true };
        }
        await Promise.race([sleep(250), startupFailed]);
      }
      throw new Error(`Xvfb did not open its abstract socket for display :${displayNumber} within 10s.`);
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGTERM");
        } catch {
          // The exact child may already have disappeared between the state
          // check and kill; never broaden cleanup beyond this invocation.
        }
      }
      throw error;
    }
  }
  throw new Error(`No free X display between :${first} and :${first + 9}. Set PRODEX_VIRTUAL_DISPLAY_NUM to a free number.`);
}

export interface BrowserWindowMode {
  headless: boolean;
  virtualDisplay: boolean;
  minimized: boolean;
}

function browserModeSettingValue(raw: string | undefined): boolean {
  const normalized = (raw ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function assertSingleBrowserWindowMode(
  modes: readonly { enabled: boolean; label: string }[]
): void {
  const enabled = modes.filter((mode) => mode.enabled).map((mode) => mode.label);
  if (enabled.length > 1) {
    throw new Error(`Browser window mode settings cannot combine ${enabled.join(" and ")}; choose exactly one.`);
  }
}

/**
 * How should the dedicated browser be opened?
 *
 * An explicitly supplied flag group wins; otherwise any non-empty environment
 * mode group wins, including false values. With neither, reopen it the way it
 * was last opened. Without the saved fallback, `pro browser login` - the exact
 * command every `browser_unreachable` blocker tells people to run - put a
 * VISIBLE window back on the desktop of someone who had set up a virtual
 * display, which is the surprise window they went to that trouble to avoid.
 *
 * Choosing a mode explicitly replaces the saved one wholesale rather than
 * merging with it: asking for headless must not also rejoin an old virtual
 * display.
 */
export function resolveBrowserWindowMode(args: {
  flags?: { headed?: boolean; headless?: boolean; virtualDisplay?: boolean; minimized?: boolean };
  env?: Record<string, string | undefined>;
  lastLogin?: { headless?: boolean; minimized?: boolean; virtual_display?: number; resume_headless?: boolean };
  forRelaunch?: boolean;
}): BrowserWindowMode {
  const env = args.env ?? process.env;
  const flags = args.flags ?? {};
  const flagGroupSupplied = Object.values(flags).some((value) => typeof value === "boolean");
  if (flagGroupSupplied) {
    assertSingleBrowserWindowMode([
      { enabled: flags.headless === true, label: "--headless" },
      { enabled: flags.virtualDisplay === true, label: "--virtual-display" },
      { enabled: flags.minimized === true, label: "--minimized" },
      { enabled: flags.headed === true, label: "--headed" }
    ]);
    return {
      headless: flags.headless === true,
      virtualDisplay: flags.virtualDisplay === true,
      minimized: flags.minimized === true
    };
  }

  const envModes = [
    { key: "PRODEX_HEADLESS", mode: "headless" as const },
    { key: "PRODEX_VIRTUAL_DISPLAY", mode: "virtualDisplay" as const },
    { key: "PRODEX_MINIMIZE_WINDOW", mode: "minimized" as const }
  ];
  const envGroupSupplied = envModes.some(({ key }) => (env[key] ?? "").trim() !== "");
  if (envGroupSupplied) {
    const selected = Object.fromEntries(
      envModes.map(({ key, mode }) => [mode, browserModeSettingValue(env[key])])
    ) as Record<(typeof envModes)[number]["mode"], boolean>;
    assertSingleBrowserWindowMode(envModes.map(({ key, mode }) => ({ enabled: selected[mode], label: key })));
    return selected;
  }

  const saved = args.lastLogin;
  if (args.forRelaunch && saved?.resume_headless === true) {
    return { headless: true, virtualDisplay: false, minimized: false };
  }
  const selected = {
    headless: saved?.headless === true,
    virtualDisplay: saved?.virtual_display !== undefined,
    minimized: saved?.minimized === true
  };
  assertSingleBrowserWindowMode([
    { enabled: selected.headless, label: "saved headless mode" },
    { enabled: selected.virtualDisplay, label: "saved virtual-display mode" },
    { enabled: selected.minimized, label: "saved minimized mode" }
  ]);
  return selected;
}

/**
 * Resolve only the low-level headless toggle for direct browser-boundary
 * callers. Login and recovery use resolveBrowserWindowMode so all primary
 * modes share one precedence and conflict policy.
 */
export function resolveHeadlessPreference(
  explicit?: boolean,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (typeof explicit === "boolean") return explicit;
  return browserModeSettingValue(env.PRODEX_HEADLESS);
}

/**
 * The two verdicts read different text on purpose.
 *
 * `text` answers "is this a login screen": it has to be the sample with chat
 * MESSAGES excluded, or an old conversation quoting a signup page reports the
 * session as logged out.
 *
 * `loggedInSignalText` answers "is the app here": the sidebar furniture, which
 * survives in whichever sample happened to keep it. Measured live, that is not
 * always the filtered one - on a project home the filter left 111 characters
 * of a banner while document.body.innerText held the whole sidebar.
 */
export function inferLoggedInLikely(
  text: string,
  visibleButtonLabels: string[] = [],
  loggedInSignalText: string = text
): boolean {
  // Only sign-up prompts and explicit login/sign-up buttons count as logged-out signals. Bare
  // "Log in"/"로그인" substrings appear in the menus and footers of a logged-in page, so matching
  // them against the full page text falsely reported logged-in Pro users as logged out.
  const hasLoginPrompt =
    text.includes("Sign up for free") ||
    text.includes("무료로 가입") ||
    visibleButtonLabels.some(isChatGptAuthControlLabel);
  const hasNewChat = loggedInSignalText.includes("New chat") || loggedInSignalText.includes("새 채팅");
  const hasProjectNav = loggedInSignalText.includes("Projects") || loggedInSignalText.includes("프로젝트");
  const hasProfileButton = visibleButtonLabels.some((label) => /profile|account|프로필|계정/i.test(label));
  const hasPlanHint = /\bPro\b|Plus|Team|Enterprise|매우 높음|Extra High/i.test(loggedInSignalText);
  return !hasLoginPrompt && hasNewChat && (hasProfileButton || hasProjectNav || hasPlanHint);
}

function isChatGptAuthControlLabel(label: string): boolean {
  return /^(?:log in|sign up(?: for free)?|로그인|(?:무료로?\s*)?회원\s*가입|무료로 가입)$/i.test(label.trim());
}

export function isUsableChatGptAnswer(answer: string): boolean {
  const normalized = answer.trim();
  if (!normalized) return false;
  const stripped = normalized.replace(/\.+$/, "");
  const lineCount = normalized.split(/\r?\n/).filter(Boolean).length;
  const firstLine = stripped.split(/\r?\n/)[0].trim();
  // A reasoning/thinking header ("Thinking", "Thought for 5s", "9s 동안 생각함")
  // is a placeholder ONLY when it is the ENTIRE content (a single line that is
  // just the header). A substantive answer that merely starts with "Thinking"
  // (e.g. "Thinking about it, yes.") or has real text after the header (more
  // lines) is a real answer, not a placeholder.
  if (lineCount <= 1) {
    const headerOnly =
      /^(생각\s*중|thinking)$/i.test(firstLine) ||
      /^thought (for|about)\b.*$/i.test(firstLine) ||
      /\d+\s*s\s*동안\s*생각함$/.test(firstLine) ||
      /(^|\s)(생각\s*중|thinking)$/i.test(firstLine);
    if (headerOnly) return false;
  }
  // A composer tool renders its own progress panel into the assistant turn
  // before any text exists. Measured on a --tool web-search send: "Searching
  // the web" over an "Answer now" button, which the page reports as a settled
  // two-line answer. Only treat it as a placeholder when it is the WHOLE
  // content, so an answer that discusses searching still counts.
  if (lineCount <= 2) {
    const toolPanelOnly = normalized
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .every((line) => /^(searching the web|웹\s*검색\s*중|answer now|지금\s*답변|검색\s*중)$/i.test(line));
    if (toolPanelOnly) return false;
  }
  // ChatGPT's own interruption notice, which is what a thread shows after the
  // browser dies mid-stream. Measured: recover saved "Pro thinking / Connection
  // interrupted. Waiting for the complete answer" as a recovered answer.
  if (/connection interrupted|연결이\s*중단/i.test(normalized) && normalized.length < 200) return false;
  return true;
}

/**
 * What comes back when the turn finished and wrote no text.
 *
 * Measured with `--tool create-image`: the image was generated and rendered,
 * the assistant message in the transcript came back finished with an empty
 * part (the image lives in a separate tool message), and prodex waited out the
 * whole budget before reporting a timeout for a result that was already there.
 * The thread URL travels with every answer, so saying so and pointing at it
 * beats six minutes of silence.
 */
export const CHATGPT_NON_TEXT_ANSWER_NOTE =
  "[no text answer] ChatGPT finished this turn without writing any text - an image or another non-text result. Open the thread to see it.";

export type TranscriptReadClassification = "answer" | "pending" | "no_text" | "unavailable";

/**
 * Who decides the answer is finished: the transcript, when it can be read.
 *
 * The page only guesses - a tool's progress panel looks exactly like a settled
 * two-line answer, and a consult once returned "Searching the web / Answer now"
 * as its result. When the transcript is reachable AND belongs to this consult,
 * its state is authoritative: "pending" keeps the wait alive even if the page
 * looks done. "unavailable" (unreachable, or a different conversation) is the
 * only case that falls back to reading the page.
 */
export function classifyTranscriptRead(
  state: { ok: boolean; reason: string; status: string; userText: string } | undefined,
  sentPrompt: string
): TranscriptReadClassification {
  if (!state) return "unavailable";
  if (!transcriptMatchesSentPrompt(state.userText, sentPrompt)) return "unavailable";
  if (state.ok) return "answer";
  // A turn that FINISHED with no text is not a turn still being written. The
  // transcript only reports answer_empty after checking the turn ended, and
  // calling it "pending" is what made an image request wait out its whole
  // budget: measured, `--tool create-image` produced the image, its assistant
  // message came back finished with an empty part, and the send spent six and
  // a half minutes "stabilizing" before reporting a timeout for an answer that
  // was sitting in the thread.
  if (state.reason === "answer_empty") return "no_text";
  return state.reason === "answer_not_finished" || state.reason === "no_assistant_message" ? "pending" : "unavailable";
}

/**
 * Should prodex drag the tab back to the thread it pinned?
 *
 * Only when the pin is a real conversation, and only when the page is the only
 * way left to read the answer. Pinning a project or new-chat page (the url a
 * send starts on, before ChatGPT rewrites it to /c/<id>) made prodex treat its
 * OWN conversation as a stray tab and navigate away from the answer it was
 * waiting for. And while the transcript can answer, moving someone else's tab
 * back buys nothing.
 */
export function shouldRecoverThreadNavigation(args: {
  pinnedThreadUrl?: string;
  currentUrl?: string;
  lastTranscriptClassification?: TranscriptReadClassification;
}): boolean {
  const { pinnedThreadUrl, currentUrl, lastTranscriptClassification } = args;
  if (!pinnedThreadUrl || !currentUrl) return false;
  if (!conversationIdFromThreadUrl(pinnedThreadUrl)) return false;
  if (
    lastTranscriptClassification === "pending" ||
    lastTranscriptClassification === "answer" ||
    lastTranscriptClassification === "no_text"
  ) {
    return false;
  }
  return !chatGptUrlsReferToSameTarget(currentUrl, pinnedThreadUrl);
}

/**
 * The answer to this request is finished. `state` must be a read whose last
 * user turn is this request: the page pairs `answer` with that turn only, so it
 * cannot be an earlier reply.
 *
 * This used to also require more assistant messages than before the send. In a
 * conversation with three or more turns ChatGPT unmounts the oldest turn after
 * submit, so the count never rose above the baseline: follow-ups missed their
 * finished answer and held the browser for their whole budget (measured
 * 2026-12-04 and 2026-12-07 on WSL).
 */
export function hasFreshChatGptAnswer(
  state: Pick<ChatGptAnswerState, "answer" | "generating" | "answerRenderFailed">
): boolean {
  return isUsableChatGptAnswer(state.answer) && !state.generating && state.answerRenderFailed !== true;
}

export interface AcceptanceTimeoutContext {
  requestId?: string;
  timeoutMs: number;
  // The composer still held text after submission; acceptance remains unknown.
  composerStillHasText: boolean;
  // submitExpression located an enabled send button to click.
  submitButtonFound: boolean;
}

// The acceptance phase waits for the prompt to POST (a new user/assistant
// message), not for the answer. So a timeout here almost never means "slow
// model" — it means the submit did not register, which is the signature of a
// changed ChatGPT UI (moved/renamed composer or send control). Distinguish that
// from a genuinely clean-but-slow submit and point the user at an update/report
// instead of a misleading "raise --timeout-ms".
// Render a millisecond duration as a human-readable span for timeout guidance:
// 45000 -> "45s", 90000 -> "1m 30s", 1200000 -> "20 min". Messages keep the raw
// ms alongside ("20 min (1200000ms)") so the send_timeout blocker can still
// parse a budget to double.
export function formatDurationMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes} min`;
}

export function acceptanceTimeoutError(ctx: AcceptanceTimeoutContext): Error {
  const uiLikelyChanged = ctx.composerStillHasText || !ctx.submitButtonFound;
  const took = `${formatDurationMs(ctx.timeoutMs)} (${ctx.timeoutMs}ms)`;
  const inspect = `Do not resend automatically: submission was attempted but acceptance is unconfirmed. Inspect the original conversation${ctx.requestId ? ` for [prodex-request:${ctx.requestId}]` : ""} before another request.`;
  if (uiLikelyChanged) {
    const detail = [
      ctx.composerStillHasText ? "the composer still holds the prompt" : undefined,
      !ctx.submitButtonFound ? "no send button was found" : undefined
    ]
      .filter(Boolean)
      .join(" and ");
    return new ChatGptBrowserBlockerError({
      code: "send_ui_changed", retryable: false,
      message: `Timed out after ${took} without confirming prompt acceptance (${detail}). The ChatGPT web UI may have changed.`,
      next_step: `${inspect} Update prodex (npm i -g @youdie006/prodex@latest); if it persists, report it at https://github.com/youdie006/prodex/issues.`
    });
  }
  return new ChatGptBrowserBlockerError({
    code: "prompt_acceptance_unconfirmed", retryable: false,
    message: `Timed out after ${took} waiting for ChatGPT to accept the prompt.`, next_step: inspect
  });
}

// Like hasFreshChatGptAnswer, for the same request-matched reads, but WITHOUT
// requiring generation to have finished: usable text that is still streaming.
// Used to salvage the partial answer on a timeout instead of discarding minutes
// of Pro reasoning.
export function hasPartialChatGptAnswer(
  state: Pick<ChatGptAnswerState, "answer" | "answerRenderFailed">
): boolean {
  return isUsableChatGptAnswer(state.answer) && state.answerRenderFailed !== true;
}

/**
 * True when the tab is on a fresh, empty ChatGPT chat: the root URL (not a
 * /c/<id> conversation) with zero messages. Used after a --new-chat navigation
 * to confirm the page actually reached the fresh chat before the answer-count
 * baseline is captured - a lingering old thread (slow navigation) has a /c/ URL
 * or non-zero counts and would poison the baseline.
 */
export function isFreshChatGptPage(state: {
  url: string;
  assistantMessageCount: number;
  userMessageCount: number;
}): boolean {
  const onRoot = /^https:\/\/chatgpt\.com\/?(?:[?#].*)?$/.test(state.url);
  return onRoot && state.assistantMessageCount === 0 && state.userMessageCount === 0;
}

/** Check and navigate in one renderer task, so a late stop control prevents the move. */
export function idleChatGptNavigationExpression(url: string): string {
  return `(() => {
    const status = ${statusExpression()};
    if (status.generating && !status.awaitingResponseChoice) return false;
    location.assign(${JSON.stringify(url)});
    return true;
  })()`;
}

/** Poll until the document marked before a navigation has been replaced and the new one has a composer. */
async function waitForReloadedDocument(page: DevtoolsPage, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    try {
      if (await evaluateOnPage<boolean>(page, reloadedDocumentReadyExpression()) === true) return true;
    } catch (error) {
      if (!/execution context|cannot find context|Runtime\.evaluate failed/i.test(String(error))) throw error;
    }
    await sleep(300);
  }
  return false;
}

async function navigateIdleChatGptPage(page: DevtoolsPage, url: string): Promise<void> {
  if (await evaluateOnPage(page, idleChatGptNavigationExpression(url)) !== true) {
    throw new ChatGptBrowserBlockerError({
      code: "response_in_progress",
      message: "The shared ChatGPT tab became busy before navigation. Nothing was sent or moved.",
      retryable: true,
      next_step: "Wait for the current response to finish before retrying this operation."
    });
  }
}

/**
 * Poll until the tab settles on a fresh empty chat (or the timeout elapses).
 * Deterministically replaces a fixed post-navigation sleep so a slow SPA
 * navigation cannot leave the old thread's state in place. A false result
 * must not be used as permission to send into stale content.
 */
async function waitForFreshChatGptPage(page: DevtoolsPage, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (!await evaluateOnPage<boolean>(page, freshChatGptHomeReadyExpression())) {
        await sleep(300);
        continue;
      }
      const state = await evaluateOnPage<ChatGptAnswerState>(page, answerExpression());
      if (isFreshChatGptPage(state)) return true;
    } catch (error) {
      if (!/execution context|cannot find context|Runtime\.evaluate failed/i.test(String(error))) throw error;
    }
    await sleep(300);
  }
  return false;
}

export function hasChatGptPromptAcceptance(
  previous: Pick<ChatGptAnswerState, "assistantMessageCount" | "userMessageCount">,
  state: Pick<ChatGptAnswerState, "assistantMessageCount" | "generating" | "userMessageCount">
): boolean {
  return state.userMessageCount > previous.userMessageCount || state.assistantMessageCount > previous.assistantMessageCount;
}

/**
 * Compare the model that was ASKED for against the model that actually
 * produced the answer (ChatGPT tags each message with data-message-model-slug).
 * prodex used to record only the request, so a model click that silently did
 * not take - or no model pinned at all - was invisible, and the user believed
 * they were getting Pro reasoning when they were not.
 */
export function modelSelectionWarning(requestedModel: string | undefined, modelSlug: string | undefined): string | undefined {
  return selectionMismatchWarning({
    ...(requestedModel !== undefined ? { model: requestedModel } : {}),
    ...(modelSlug !== undefined ? { modelSlug } : {})
  });
}

/** Whether a requested label names ChatGPT's Pro step, in either locale. */
export function namesPro(label: string | undefined): boolean {
  if (!label) return false;
  return /\bpro\b/i.test(label) || label.includes("프로");
}

/**
 * Compare what was asked for against the model that actually answered.
 *
 * Pro can be asked for on either axis - `--model Pro` or `--effort Pro` - and
 * this only ever looked at the model, so an effort-shaped Pro request answered
 * by a lesser model passed without a word. Measured: a consult asking for Pro
 * came back from gpt-5-6-thinking and was recorded as a clean success.
 */
export function selectionMismatchWarning(input: {
  model?: string;
  effort?: string;
  modelSlug?: string;
}): string | undefined {
  const asked = namesPro(input.model) ? input.model : namesPro(input.effort) ? input.effort : undefined;
  if (!asked || !input.modelSlug) return undefined;
  if (/pro/i.test(input.modelSlug)) return undefined;
  return `model_mismatch: you asked for ${asked}, but the answer came from "${input.modelSlug}". Check the model picker in the browser; the selection did not take.`;
}

/**
 * The panel ChatGPT raises to ask which of two answers you prefer.
 *
 * Recognized by its testids rather than its wording, so a UI in any language
 * still matches. Read off the live page: the title is `paragen-feedback-title`
 * and both choices are `paragen-prefer-response-button`.
 */
export const CHATGPT_RESPONSE_CHOICE_SELECTOR =
  '[data-testid="paragen-feedback-title"],[data-testid="paragen-prefer-response-button"]';

/**
 * A thread parked on that question, which no amount of waiting will clear.
 *
 * Measured live: both candidate answers had finished, the page had not changed
 * in twenty seconds, and the composer's submit control was still
 * `data-testid="stop-button"` - which prodex read as "generating". Every send
 * afterwards waited out its whole budget and then advised waiting some more.
 */
export function chatGptResponseChoiceBlocker(awaitingResponseChoice: boolean): ChatGptBrowserStatus["blocker"] | undefined {
  if (!awaitingResponseChoice) return undefined;
  return {
    code: "response_choice_pending",
    message: "ChatGPT is asking which of two answers you prefer, and this thread stays locked until one is picked.",
    retryable: true,
    next_step:
      "Pick one in the browser (the two \"I prefer this response\" buttons), " +
      "or leave the thread alone and send into a new chat (`--new-chat`)."
  };
}

/**
 * Whether that question stands in the way of THIS send. A send that navigates
 * away - a fresh chat, or a project home - never touches the parked thread.
 */
export function responseChoiceBlocksThisSend(input: {
  awaitingResponseChoice: boolean;
  newChat?: boolean;
  project?: string;
  projectNew?: string;
}): boolean {
  if (!input.awaitingResponseChoice) return false;
  return !input.newChat && input.project === undefined && input.projectNew === undefined;
}

/**
 * Why a requested Pro sub-mode did not make it onto a power-slider picker.
 *
 * The current picker is one five-step slider whose top step IS Pro, and it has
 * no 기본/확장 anywhere - measured: `{ok:true, position:4, max:4, model:"GPT-5.6
 * Sol", effort:"Pro"}`. The send takes that branch and returns, reading
 * `effort ?? model`, so a sub-mode request was dropped on the way past. A run
 * with `--model Pro --pro-mode 확장` finished clean and recorded no warning at
 * all, having never applied 확장. The older picker refuses the same request
 * out loud; silence on one machine and an error on another, for one command,
 * is the half worth fixing. The send is still a correct Pro send, so this is a
 * warning and not a refusal.
 */
export function proModeNotAppliedWarning(proMode: string | undefined, sliderEffort: string | undefined): string | undefined {
  if (!proMode) return undefined;
  const step = sliderEffort ? `the slider's "${sliderEffort}" step` : "the slider's current step";
  return (
    `pro_mode_not_applied: this ChatGPT picker is a power slider with no "Pro ${proMode}" step, ` +
    `so --pro-mode ${proMode} was not applied and the send used ${step}. ` +
    "Drop --pro-mode here, or clear a saved default with `prodex setup --clear-pro-mode`."
  );
}

export interface PickerSelectionPlan {
  /** Label to drive the power slider to, when an effort was asked for. */
  sliderLabel?: string;
  /** Model radio to click, when a model was asked for. */
  modelLabel?: string;
  warning?: string;
}

/**
 * Which control each request belongs to.
 *
 * The picker holds two of them: a `role="slider"` for effort (Instant..Pro) and
 * `menuitemradio` rows for the models. Selection used to send both through the
 * slider (`effort ?? model`), so a model name walked the slider looking for a
 * step it could never be - and the refusal quoted the slider's TEXT, which
 * contains the model names, so the message read as "it is right there in the
 * list". `--model Pro` only ever worked when the slider happened to sit on its
 * top step; once it moved to Instant the same command failed.
 *
 * Pro stopped being a model and became that top step, but it is the pinned
 * default in every repo configured before the change, and prodex's own default
 * since 2026-12-16, so it is honoured where it now lives without a warning: the
 * request lands where it was meant. Any other step named as a model, and Pro
 * overridden by an explicit effort, still say so.
 */
export function pickerSelectionPlan(input: { model?: string; effort?: string }): PickerSelectionPlan {
  const plan: PickerSelectionPlan = {};
  const modelAsEffort = input.model !== undefined ? chatStepNamedAsModel(input.model) : undefined;
  if (input.effort !== undefined) plan.sliderLabel = input.effort;
  else if (modelAsEffort !== undefined) plan.sliderLabel = modelAsEffort;
  if (input.model !== undefined && modelAsEffort === undefined) plan.modelLabel = input.model;
  if (modelAsEffort !== undefined && !(modelAsEffort === "Pro" && input.effort === undefined)) {
    plan.warning =
      `model_is_now_an_effort: ChatGPT's picker lists ${input.model!.trim()} as an effort step, not a model, so --model ${input.model} was ` +
      (input.effort === undefined
        ? `applied to the effort slider instead. Say --effort ${input.model!.trim()} to be explicit`
        : `ignored in favour of --effort ${input.effort}`) +
      ", or clear a saved default with `prodex setup --clear-model`.";
  }
  return plan;
}

/**
 * The Chat slider step a --model value names, if it names one.
 *
 * Pro was the first model to become a step, but Instant through Extra High sit
 * on the same slider: `--model Instant` warned "does not offer" and went out on
 * whatever step was saved, so a request for a fast answer waited on Pro
 * reasoning (measured 2026-10-22). Max and Ultra are Work-only rungs that a
 * model name does not reach, so they stay model names.
 */
export function chatStepNamedAsModel(model: string): ChatGptReasoningEffort | undefined {
  let step: ChatGptReasoningEffort;
  try {
    step = parseReasoningEffort(model);
  } catch {
    return undefined;
  }
  if (step === "Max" || step === "Ultra") return undefined;
  // "max" is an alias of 매우 높음 for --effort, but a model called Max is
  // asking for the Work rung, not for Extra High.
  if (/^\s*max\s*$/i.test(model)) return undefined;
  return step;
}

export function chatGptBusyBlocker(state: {
  generating: boolean;
  awaitingResponseChoice?: boolean;
  url?: string;
}): ChatGptBrowserStatus["blocker"] | undefined {
  // Waiting for a choice is not generating. Conflating them turned a click
  // away from ready into a full send budget spent on "still generating".
  if (!state.generating || state.awaitingResponseChoice === true) return undefined;
  // The thread on screen is the one generating. It goes into the advice only:
  // `thread` on a blocker means where THIS send's prompt landed, and it landed
  // nowhere.
  let generatingThread = "<thread-url>";
  try {
    if (state.url) generatingThread = normalizeChatGptThreadUrl(state.url);
  } catch {
    // Not a conversation page; keep the placeholder.
  }
  return {
    code: "response_in_progress",
    message: "ChatGPT is still generating a previous response in this thread.",
    retryable: true,
    // It used to end "A new topic can go to a new chat instead", which a send
    // already started with --new-chat had just done: every send waits for the
    // shared tab, since leaving a thread mid-answer could lose that answer.
    next_step:
      "Wait for it to finish and retry (pass --busy-wait-ms to queue behind it longer). " +
      "A new chat waits as well: the browser tab is shared, and leaving a thread mid-answer could lose that answer. " +
      `If that in-flight answer is the one you need, fetch it once it settles: \`prodex pro browser recover --target-url ${generatingThread}\`.`
  };
}

/**
 * The busy verdict, re-decided against the transcript.
 *
 * Measured on the real page: an ordinary conversation whose answer was complete
 * kept `data-testid="stop-button"` (aria-label "Stop answering") unchanged over
 * thirty seconds, while the transcript for that same conversation reported
 * finished_successfully with end_turn set. The page control is decoration once
 * the turn is over; the transcript is the record. Only a transcript that can be
 * read AND says the turn finished clears the blocker - an unreadable one is no
 * evidence of anything, and typing into a live generation corrupts the thread.
 */
export function busyBlockerAfterTranscriptCheck(
  busyBlocker: ChatGptBrowserStatus["blocker"] | undefined,
  transcript: { ok: boolean; isComplete?: boolean } | undefined
): ChatGptBrowserStatus["blocker"] | undefined {
  if (!busyBlocker) return undefined;
  return transcript?.ok === true && transcript.isComplete === true ? undefined : busyBlocker;
}

export function isLikelyChatGptSubmitButton(label: string, dataTestId: string | null): boolean {
  const normalized = label.trim().toLowerCase();
  return dataTestId === "send-button" || /\b(send|submit)\b|보내기|전송/.test(normalized);
}

export function isLikelyChatGptGeneratingControl(label: string): boolean {
  return CHATGPT_GENERATING_CONTROL_PATTERN.test(label.trim());
}

export function detectChatGptBlocker(
  text: string,
  visibleButtonLabels: string[] = []
): ChatGptBrowserStatus["blocker"] | undefined {
  const haystack = `${text}\n${visibleButtonLabels.join("\n")}`.toLowerCase();
  // Match what the interstitial actually renders (measured live): the body
  // says "Verifying you are human." and "<site> needs to review the security
  // of your connection", while only the TITLE says "Just a moment...".
  if (
    /just a moment|checking if the site connection is secure|verif(?:y|ying) you are human|needs to review the security of your connection|잠시만 기다려|연결이 안전한지|사람인지 확인/i.test(
      haystack
    )
  ) {
    return {
      code: "cloudflare_check",
      message: "ChatGPT is showing a Cloudflare or human-verification interstitial.",
      retryable: true,
      next_step: "Cloudflare's check can clear by itself within a few minutes; if it stays, complete it in the visible browser."
    };
  }
  if (hasLikelyChatGptLoginPrompt(haystack)) {
    return {
      code: "login_required",
      message: "ChatGPT is asking you to log in.",
      retryable: true,
      next_step: "Log in manually in the visible browser."
    };
  }
  // Match real captcha / human-verification phrasing only. Bare words like "robot"/"로봇"/"자동화"
  // appear in ordinary chat titles and sidebar history, so matching them on the full page text
  // wrongly flagged logged-in users as captcha-blocked.
  if (/captcha|보안문자|i'?m not a robot|verify you are (?:not a robot|human)|로봇이 아닙니다|사람인지 확인|자동화된 트래픽/i.test(haystack)) {
    return {
      code: "captcha_required",
      message: "ChatGPT is asking for captcha or human verification.",
      retryable: true,
      next_step: "Solve it manually in the visible browser."
    };
  }
  if (/message limit|usage limit|model limit|rate limit|you.?ve reached|try again later|limit resets|사용 한도|메시지 한도|모델 한도|요금 제한|나중에 다시/i.test(withoutProUsageNotice(haystack))) {
    return {
      code: "usage_limit",
      message: "ChatGPT is reporting a usage, message, model, or rate limit.",
      retryable: true,
      next_step: "Wait for the limit to reset or choose an available model in the browser."
    };
  }
  // The bare word "권한" is ordinary vocabulary, also in ChatGPT's own Korean
  // interface; a prompt says what is asked of it.
  if (/additional verification|required verification|verify your account|permission required|account verification|권한(?:이|을|를)\s*(?:필요|없|허용|요청|거부|부여)|권한\s*(?:부여|허용|요청)(?:이|가)\s*필요|권한\s*필요|필요한\s*권한|허용할까요|추가 인증|계정 인증|인증 필요/i.test(haystack)) {
    return {
      code: "permission_required",
      message: "ChatGPT requires account verification or permission handling.",
      retryable: true,
      next_step: "Complete the visible account or permission prompt manually."
    };
  }
  return undefined;
}

// Measured 2026-12-15: with Pro selected, ChatGPT answered the first Enter with
// a modal, "Pro consumes usage faster" / "Pro thinks more to help with
// challenging tasks, so you may reach your usage limit sooner." with "Adjust
// effort" and "Got it", and held the prompt until it was acknowledged. It warns
// about a limit nobody has reached; its "usage limit" stopped a send as
// usage_limit. Only that measured wording is removed before the limit test, so
// a reached limit on the same page is still reported. A Korean-language ChatGPT
// shows it translated (measured on the MacBook M4, 2026-12-16): "Pro는 사용 한도를
// 더 빠르게 소진합니다" / "... 사용 한도에 더 빨리 도달할 수 있습니다." with
// "추론 수준 조정" and "알겠습니다".
const CHATGPT_PRO_USAGE_NOTICE_TEXT =
  /pro consumes usage faster|you may reach your usage limit sooner|사용\s*한도를\s*더\s*빠르게\s*소진(?:합니다)?|사용\s*한도에\s*더\s*빨리\s*도달할\s*수\s*있습니다/gi;

function withoutProUsageNotice(text: string): string {
  return text.replace(CHATGPT_PRO_USAGE_NOTICE_TEXT, " ");
}

/**
 * Presses "Got it" ("알겠습니다" in Korean) on the Pro usage notice when it is open, which is how
 * ChatGPT lets a held prompt go. Returns "acknowledged", "absent", or
 * "no_button". A synthetic click is enough here (measured 2026-12-15); the
 * submit button is different and needs a real mouse event.
 */
export function chatGptProUsageNoticeAcknowledgeExpression(): string {
  return `(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')]
      .find((node) => /pro consumes usage faster|사용\\s*한도를\\s*더\\s*빠르게\\s*소진/i.test(node.innerText || ""));
    if (!dialog) return "absent";
    const button = [...dialog.querySelectorAll("button")]
      .find((node) => /^(?:got it|알겠습니다)$/i.test((node.innerText || "").trim()));
    if (!button) return "no_button";
    button.click();
    return "acknowledged";
  })()`;
}

/** Presses "Got it" if the Pro usage notice is open; a failed read counts as not open. */
async function acknowledgeProUsageNotice(page: DevtoolsPage): Promise<boolean> {
  try {
    return (await evaluateOnPage<string>(page, chatGptProUsageNoticeAcknowledgeExpression())) === "acknowledged";
  } catch {
    return false;
  }
}

export const CHATGPT_PRO_USAGE_NOTICE_WARNING =
  'pro_usage_notice_acknowledged: ChatGPT held the prompt behind its "Pro consumes usage faster" notice; prodex pressed "Got it", which sent it. No usage limit was reported.';

function looksLikeObservedCloudflare502(text: string): boolean {
  const normalized = text.replace(/\s+/g, " ").trim();
  return (
    /\bbad gateway\b/i.test(normalized) &&
    /\berror code 502\b/i.test(normalized) &&
    /\bvisit cloudflare\.com for more information\b/i.test(normalized)
  );
}

function chatGptServiceErrorBlocker(): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "chatgpt_service_error",
    message: "ChatGPT rendered a Cloudflare 502 Bad Gateway service error. This is not evidence that the ChatGPT session expired.",
    retryable: true,
    next_step: "Wait for the ChatGPT service to recover, then check the original conversation before retrying."
  };
}

export function detectChatGptPageBlocker(state: ChatGptPageTextState & { title?: string; hasComposer?: boolean }): ChatGptBrowserStatus["blocker"] | undefined {
  // ChatGPT's error page says "Please try again later", which reads as a reached
  // limit. Reads for an answer do not look for the composer, but the whole page
  // has to consist of the error's words.
  if (state.hasComposer !== true && looksLikeChatGptErrorPage({ bodyText: state.textSample, hasComposer: false })) return chatGptErrorPageBlocker();
  // Blocker scan uses the nav-excluded sample so a sidebar chat title cannot
  // fake a blocker. Exact login/signup controls may live in nav, but other
  // navigation labels cannot supply challenge, captcha, or limit evidence.
  const blockerLabels = state.blockerButtonLabels ?? (state.blockerScanTextSample === undefined ? state.visibleButtonLabels : []);
  const authControlLabels = state.visibleButtonLabels.filter(isChatGptAuthControlLabel);
  const rendered = detectChatGptBlocker(
    state.blockerScanTextSample ?? state.blockerTextSample ?? state.textSample,
    [...blockerLabels, ...authControlLabels]
  );
  if (rendered) return rendered;
  // Cloudflare's 502 page is an upstream service failure, not a challenge or
  // evidence that the ChatGPT session expired. Match only the measured
  // template in message-excluded page text. A status read proves the composer
  // is absent; answer polling has no composer field, so its equally narrow
  // evidence is the dedicated nav-and-message-excluded blocker scan.
  const messageExcluded = state.blockerScanTextSample ?? state.blockerTextSample;
  if (state.hasComposer !== true && messageExcluded !== undefined && looksLikeObservedCloudflare502(messageExcluded)) {
    return chatGptServiceErrorBlocker();
  }
  // The interstitial can have an empty body. Never use a conversation title
  // alone when the composer exists or its state was not actually checked.
  if (state.hasComposer === false && /^(?:just a moment|잠시만 기다리십시오)(?:\.{0,3}|…)$/i.test(state.title?.trim() ?? "")) {
    return detectChatGptBlocker("Just a moment", []);
  }
  return undefined;
}

export function inferChatGptPageLoggedInLikely(state: ChatGptPageTextState): boolean {
  // The logged-in signals live in the sidebar - "New chat", "Projects", the
  // plan hint - so this needs the sample that HAS the sidebar in it. That was
  // meant to be blockerTextSample, and measured live on a project home it is
  // not: its text walk keeps only nodes whose own parent has a box, and what
  // survived there was 111 characters of a promotional banner while
  // document.body.innerText carried the whole sidebar. So a logged-in Pro
  // account on a working page was told to go and log in.
  //
  // The logged-OUT question keeps the message-excluded sample, so a chat
  // quoting a signup page cannot report the session as dead. The logged-IN
  // question reads both, because the sidebar turns up in whichever one kept
  // it - and being wrong in that direction is caught at once by the composer
  // check beside it, while being wrong the other way tells someone with a
  // working browser to go and log in.
  const messageExcluded = state.blockerTextSample ?? state.textSample;
  const anySample = [state.textSample, state.blockerTextSample].filter(Boolean).join(String.fromCharCode(10));
  return inferLoggedInLikely(messageExcluded, state.visibleButtonLabels, anySample);
}

function hasLikelyChatGptLoginPrompt(haystack: string): boolean {
  const hasSpecificSignup = /sign up for free|무료로 가입/i.test(haystack);
  const hasLogin = /\blog in\b|로그인/i.test(haystack);
  const hasSignup = /\bsign up\b|가입/i.test(haystack);
  const hasSessionPrompt = /log in to|login to|sign in to|session (?:has )?expired|logged out|다시 로그인|로그인이 필요/i.test(haystack);
  return hasSpecificSignup || (hasLogin && hasSignup) || hasSessionPrompt;
}

export function chatGptBlockerErrorFromAnswerState(state: {
  textSample: string;
  blockerTextSample?: string;
  blockerScanTextSample?: string;
  visibleButtonLabels: string[];
  blockerButtonLabels?: string[];
}):string | undefined {
  return formatBlockerError(chatGptBlockerFromAnswerState(state));
}

export function chatGptBlockerFromAnswerState(state: {
  textSample: string;
  blockerTextSample?: string;
  blockerScanTextSample?: string;
  visibleButtonLabels: string[];
  blockerButtonLabels?: string[];
}):ChatGptBrowserStatus["blocker"] | undefined {
  return detectChatGptPageBlocker(state);
}

// How long a match has to stand while ChatGPT is answering. A page that is
// answering is not blocked; a match read then was the sent prompt or a progress
// line each time (2026-11-23, 2026-11-24, 2026-12-21, 2026-12-24), shown in a
// place the scan did not know yet. A prompt that waits for the user, such as an
// approval card, is still there after this.
const BLOCKER_WHILE_ANSWERING_MS = 30_000;
// One gap between two reads counts for no more than this, so a machine that
// slept in between has not watched the match stand.
const BLOCKER_READ_GAP_MS = 5_000;

/** The blocker that ends a wait on a page that may be answering, judged over successive reads. */
function createRuntimeBlockerCheck(): (
  state: Parameters<typeof detectChatGptPageBlocker>[0] & { generating: boolean }
) => ChatGptBrowserStatus["blocker"] | undefined {
  let code: string | undefined;
  let stoodMs = 0;
  let readAt = 0;
  return (state) => {
    const blocker = detectChatGptPageBlocker(state);
    // A limit that stops an answer ends its generation, and a progress line can
    // stand until the answer is complete.
    if (!blocker || !state.generating || blocker.code === "usage_limit") {
      code = undefined;
      return state.generating ? undefined : blocker;
    }
    const now = Date.now();
    stoodMs = blocker.code === code ? stoodMs + Math.min(now - readAt, BLOCKER_READ_GAP_MS) : 0;
    code = blocker.code;
    readAt = now;
    return stoodMs >= BLOCKER_WHILE_ANSWERING_MS ? blocker : undefined;
  };
}

/**
 * Whether a blocker ends the wait. A limit or permission notice does not take
 * back an answer that is already complete, and the text may be the user's own.
 * The other blockers mean the session was interrupted, so what is on the page
 * may be cut short.
 */
function endsWait(
  blocker: ChatGptBrowserStatus["blocker"] | undefined,
  answered: boolean
): blocker is NonNullable<ChatGptBrowserStatus["blocker"]> {
  return blocker !== undefined && !(answered && (blocker.code === "usage_limit" || blocker.code === "permission_required"));
}

/** For an answer that is returned although the page also shows text that reads as a blocker. */
function pageTextBesideAnswerWarning(state: Parameters<typeof detectChatGptPageBlocker>[0]): string | undefined {
  const blocker = detectChatGptPageBlocker(state);
  return blocker
    ? `page_text_beside_answer: the page with this answer also shows text that reads as ${blocker.code}. If that is a real notice, the answer may be cut short or written by another model; check the conversation.`
    : undefined;
}

/** For a wait that ends, or a tab that is busy, while the page shows text that was not called a blocker. */
function pageTextNote(state: Parameters<typeof detectChatGptPageBlocker>[0] | undefined): string {
  const blocker = state && detectChatGptPageBlocker(state);
  return blocker ? ` The page also shows text that reads as ${blocker.code}; check it before waiting again.` : "";
}

/**
 * The answer exists, but the page shows "This response couldn’t load" in
 * its place. Measured 2026-10-30 in the browser container, where Chromium could
 * not start threads: the conversation held the finished answer, and loading
 * the thread again drew it.
 */
export function answerRenderFailedBlocker(thread?: string): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "answer_render_failed",
    message: "ChatGPT answered, but the page could not display the answer (it shows \"This response couldn’t load\"). No answer was returned.",
    retryable: false,
    next_step: "Recovery loads the conversation again and reads the answer.",
    ...(thread ? { thread } : {})
  };
}

function submittedRequestBlocker(
  blocker: NonNullable<ChatGptBrowserStatus["blocker"]>,
  requestId: string,
  thread?: string
): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    ...blocker,
    retryable: false,
    ...(thread ? { thread } : {}),
    next_step: `${blocker.next_step ?? "Inspect the visible browser."} Do not automatically resend. ` +
      (thread
        ? `Collect the original answer with \`prodex pro browser recover --target-url ${thread} --request-id ${requestId}\` after resolving the blocker.`
        : `Submission is unconfirmed; inspect the original conversation for [prodex-request:${requestId}] before another request.`)
  };
}

export function computePromptAcceptanceDeadline(timeoutMs: number, startedAt: number): number {
  return startedAt + Math.max(1, timeoutMs);
}

export function computePageDiscoveryTimeout(timeoutMs: number): number {
  return Math.max(1, Math.min(timeoutMs, MAX_PAGE_DISCOVERY_TIMEOUT_MS));
}

export function normalizeChatGptTargetUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Target URL must be a ChatGPT web URL.");
  }
  if (url.protocol !== "https:" || url.hostname !== "chatgpt.com") {
    throw new Error("Target URL must be a ChatGPT web URL.");
  }
  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.toString();
}

/**
 * A conversation URL, the only thing recovery can read an answer from.
 *
 * Recovery navigates the shared tab to its target. A URL that only passed the
 * host check (`/c/abc def`, the home page, a project page) took the send lock
 * and moved the tab somewhere no answer could be (measured 2026-10-26).
 */
export function normalizeChatGptThreadUrl(value: string): string {
  const describe = `It must be a ChatGPT conversation URL such as https://chatgpt.com/c/<id> (or https://chatgpt.com/g/<project>/c/<id>), not ${JSON.stringify(value)}.`;
  let url: string;
  try {
    url = normalizeChatGptTargetUrl(value);
  } catch {
    throw new Error(`Recovery target is not a ChatGPT URL. ${describe}`);
  }
  const pathname = new URL(url).pathname;
  if (!/^(?:\/g\/[A-Za-z0-9_-]+)?\/c\/[A-Za-z0-9][A-Za-z0-9_-]*$/.test(pathname)) {
    throw new Error(`Recovery target is not a conversation URL. ${describe}`);
  }
  return url;
}

export function chatGptUrlsReferToSameTarget(currentUrl: string, expectedUrl: string): boolean {
  try {
    return normalizeChatGptTargetUrl(currentUrl) === normalizeChatGptTargetUrl(expectedUrl);
  } catch {
    return false;
  }
}

export function selectChatGptPage(
  pages: DevtoolsPage[],
  targetUrl?: string,
  visibilityByPage = new Map<string, string>()
): DevtoolsPage | undefined {
  const chatGptPages = pages.filter((page) => page.type === "page" && isChatGptPageUrl(page.url));
  if (chatGptPageSelectionBlocker(pages, targetUrl, visibilityByPage)) return undefined;
  if (!targetUrl) {
    return (
      chatGptPages.find((page) => visibilityByPage.get(page.webSocketDebuggerUrl) === "visible") ??
      chatGptPages.find((page) => isVisibilityUnknown(page, visibilityByPage)) ??
      chatGptPages[0]
    );
  }
  const targetMatches = chatGptPages.filter((page) => chatGptUrlsReferToSameTarget(page.url, targetUrl));
  return (
    targetMatches.find((page) => visibilityByPage.get(page.webSocketDebuggerUrl) === "visible") ??
    targetMatches.find((page) => isVisibilityUnknown(page, visibilityByPage)) ??
    targetMatches[0]
  );
}

export function chatGptPageSelectionBlocker(
  pages: DevtoolsPage[],
  targetUrl?: string,
  visibilityByPage = new Map<string, string>()
): ChatGptBrowserStatus["blocker"] | undefined {
  if (targetUrl) return undefined;
  const hasChatGptPage = pages.some((page) => page.type === "page" && isChatGptPageUrl(page.url));
  const hasAuthRedirectPage = pages.some(
    (page) => page.type === "page" && isKnownChatGptAuthRedirectUrl(page.url)
  );
  if (!hasChatGptPage && hasAuthRedirectPage) {
    return {
      code: "login_required",
      message: "An authentication page is already open in the dedicated browser.",
      retryable: true,
      next_step: "Complete the existing sign-in manually in the visible browser and keep using the current dedicated profile; no additional ChatGPT tab is needed."
    };
  }
  const possiblyVisibleChatGptPages = pages.filter(
    (page) => page.type === "page" && isChatGptPageUrl(page.url) && isChatGptPagePossiblyVisible(page, visibilityByPage)
  );
  if (possiblyVisibleChatGptPages.length <= 1) return undefined;
  const urls = possiblyVisibleChatGptPages
    .map((page) => `${page.url} (${visibilityByPage.get(page.webSocketDebuggerUrl) ?? "unknown"})`)
    .slice(0, 5)
    .join(", ");
  return {
    code: "ambiguous_chatgpt_tabs",
    message: `Multiple visible or unverified ChatGPT tabs or windows are available: ${urls}.`,
    retryable: true,
    next_step: "Close extra ChatGPT windows, leave only the intended tab visible, or pass --target-url with --confirm-target."
  };
}

function isChatGptPagePossiblyVisible(page: DevtoolsPage, visibilityByPage: Map<string, string>): boolean {
  const visibility = visibilityByPage.get(page.webSocketDebuggerUrl);
  return visibility === "visible" || visibility === undefined;
}

function isVisibilityUnknown(page: DevtoolsPage, visibilityByPage: Map<string, string>): boolean {
  return visibilityByPage.get(page.webSocketDebuggerUrl) === undefined;
}

function isKnownChatGptAuthRedirectUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.port === "" &&
      (url.hostname === "auth.openai.com" || url.hostname === "accounts.google.com");
  } catch {
    return false;
  }
}

export function assertVisibleChatGptTab(visibilityState: string | undefined, url: string, targetUrl?: string): void {
  if (visibilityState === "visible") return;
  const blocker = chatGptVisibilityBlocker(visibilityState, targetUrl ?? url);
  if (blocker) throw new ChatGptBrowserBlockerError(blocker);
}

// Opt-in only: bringing the tab to the front steals OS focus, which is the
// widely-disliked bringToFront() anti-pattern and disrupts anyone running
// sends in the background. A non-minimized window (even behind other windows)
// already reports visibilityState "visible", so the default needs no
// activation; users who want the convenience set PRODEX_ACTIVATE_TAB=1.
export function isTabActivationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.PRODEX_ACTIVATE_TAB ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

async function activateChatGptPage(port: number, page: DevtoolsPage): Promise<void> {
  if (!page.id) return;
  try {
    await fetch(`http://127.0.0.1:${port}/json/activate/${page.id}`, { signal: AbortSignal.timeout(2000) });
  } catch {
    // best effort only; the visibility assert below reports the real state
  }
}

// Right after a project hop or model switch the SPA re-renders and the composer
// can momentarily read as absent. Poll a few times so a transient re-render is
// not misreported as "no logged-in session / no composer".
async function readSettledChatGptPageStatus(page: DevtoolsPage): Promise<ChatGptPageStatus> {
  let status = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression());
  for (let attempt = 0; attempt < 4 && !(status.hasComposer && inferChatGptPageLoggedInLikely(status)); attempt += 1) {
    await sleep(400);
    status = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression());
  }
  // An open modal dialog (e.g. the "ChatGPT for Work" onboarding promo shipped
  // with the 2026-07 update) puts the app behind aria-hidden, so the composer
  // and the logged-in signals are undetectable and every flow would report
  // "not ready". Escape dismisses such dialogs; try it (bounded) only when the
  // composer is actually blocked and a dialog is open.
  for (let attempt = 0; attempt < 2 && !status.hasComposer && (status.openDialogText ?? "").length > 0; attempt += 1) {
    // Never Escape a dialog that IS the evidence of a real blocker (usage
    // limit, verification, captcha): dismissing it would destroy the precise
    // diagnosis and let the send proceed into a generic failure. The blocker
    // scan sample includes the dialog text, so detection sees it.
    if (detectChatGptPageBlocker(status)) break;
    await dismissOpenDialogViaEscape(page);
    await sleep(500);
    status = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression());
  }
  return status;
}

async function dismissOpenDialogViaEscape(page: DevtoolsPage): Promise<void> {
  // Best effort throughout - including the connect itself: a browser that quit
  // between the status read and this dismiss must not abort the settle loop
  // with a raw websocket error (the loop just reports the not-ready state).
  let cdp: Awaited<ReturnType<typeof connectCdp>> | undefined;
  try {
    cdp = await connectCdp(page.webSocketDebuggerUrl);
    await cdp.send("Runtime.enable");
    await dispatchEscapeKey(cdp);
  } catch {
    // reported by the settle loop as the original not-ready state
  } finally {
    cdp?.close();
  }
}

async function ensureVisibleChatGptPage(port: number, page: DevtoolsPage, status: ChatGptPageStatus): Promise<ChatGptPageStatus> {
  if (status.visibilityState === "visible") return status;
  if (!isTabActivationEnabled()) return status; // default: never steal focus; let the visibility assert report the blocker
  await activateChatGptPage(port, page);
  const deadline = Date.now() + 3_000;
  let latest = status;
  while (Date.now() < deadline) {
    await sleep(300);
    latest = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression());
    if (latest.visibilityState === "visible") return latest;
  }
  return latest;
}

export function assertChatGptTargetUrlMatches(currentUrl: string, targetUrl: string): void {
  if (chatGptUrlsReferToSameTarget(currentUrl, targetUrl)) return;
  throw new ChatGptBrowserBlockerError({
    code: "target_url_mismatch",
    message: "ChatGPT tab is not at the confirmed target URL.",
    retryable: true,
    next_step: `Open ${targetUrl} in the visible browser and retry. Current: ${currentUrl}`
  });
}

export function assertChatGptTargetTabAvailable(targetUrl: string): void {
  throw new ChatGptBrowserBlockerError({
    code: "target_tab_missing",
    message: "No open ChatGPT tab matches the confirmed target URL.",
    retryable: true,
    next_step: `Open ${targetUrl} in the dedicated browser and retry.`
  });
}

export function assertChatGptPageAvailable(): never {
  throw new ChatGptBrowserBlockerError(chatGptPageMissingBlocker());
}

function chatGptPageMissingBlocker(): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "chatgpt_page_missing",
    message: "Chrome debug port is reachable, but no chatgpt.com tab is open.",
    retryable: true,
    next_step: "Open https://chatgpt.com/ in the dedicated Chrome profile, or run `prodex pro browser login` to reopen it."
  };
}

// Pre-send gate over a settled page status. Order matters: while ChatGPT
// streams a response the composer locks (hasComposer reads false), so a busy
// thread must be diagnosed as response_in_progress BEFORE the composer
// readiness assert - otherwise it is misreported as "missing a visible prompt
// composer" (measured live: continue-by-default consults landing on a thread
// still generating the previous prodex answer).
export function assertChatGptIdleAndReadyForPrompt(
  status: ChatGptPageTextState & { generating: boolean; hasComposer: boolean; openDialogText?: string },
  // The caller may have already weighed the page against the transcript and
  // found the stop control stale. Re-deriving the verdict from the DOM here
  // threw away that answer and failed the send the queue had just cleared.
  decidedBusyBlocker?: ChatGptBrowserStatus["blocker"] | undefined,
  busyVerdictDecided = false
): void {
  const busyBlocker = busyVerdictDecided ? decidedBusyBlocker : chatGptBusyBlocker(status);
  if (busyBlocker) throw new ChatGptBrowserBlockerError(busyBlocker);
  // ChatGPT's own error page carries no composer and none of the logged-in
  // furniture the login check reads, so the assert below calls a perfectly
  // good session logged out and sends the person looking for a login screen
  // that is not there. Measured live: a project home that failed to load left
  // the tab on that page, and the next send - the retry the project blocker
  // asks for - reported "missing a clear logged-in ChatGPT session".
  if (looksLikeChatGptErrorPage({ bodyText: status.textSample, hasComposer: status.hasComposer })) {
    throw new ChatGptBrowserBlockerError(chatGptErrorPageBlocker());
  }
  assertChatGptReadyForPrompt(inferChatGptPageLoggedInLikely(status), status.hasComposer, status.openDialogText);
}

/** The tab is on ChatGPT's error page: the page failed to load, and says nothing about the session. */
export function chatGptErrorPageBlocker(): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "chatgpt_error_page",
    message: "ChatGPT browser is reachable, but the tab is on ChatGPT's own error page, which has no prompt composer.",
    retryable: true,
    // Not "the session is fine": this page carries none of the furniture that
    // would show it either way. Not "reload it" either - measured, a project
    // home reloads straight back into this page, while the site root loads.
    next_step:
      "The page failed to load, which says nothing about the session. Open a normal chat in the visible browser before the next send."
  };
}

/**
 * Whether a page with no composer is worth one reload before giving up.
 *
 * A thread can be left rendered with no composer at all, and every retry then
 * lands on the same dead page with the same blocker. A reload cures that - but
 * a logged-out tab has no composer either, and a modal covering the composer
 * has its own message asking the person to close it.
 */
export function shouldReloadForMissingComposer(input: {
  hasComposer: boolean;
  loggedInLikely: boolean;
  hasBlocker: boolean;
  /**
   * The busy verdict AFTER the transcript check, not the page's raw generating
   * flag. A streaming thread hides its composer, and reloading it tears down
   * the answer being written - but a dead page can keep a stop button for
   * thirty seconds after its answer finished (measured), so the raw flag
   * refused the reload on exactly the page it was written for. The transcript
   * tells the two apart.
   */
  busy?: boolean;
  /** ChatGPT is showing two answers and waiting for a pick; the composer is hidden then too. */
  awaitingResponseChoice?: boolean;
  openDialogText?: string;
}): boolean {
  if (input.hasComposer || !input.loggedInLikely || input.hasBlocker) return false;
  if (input.busy || input.awaitingResponseChoice) return false;
  return (input.openDialogText ?? "").trim().length === 0;
}

export function assertChatGptReadyForPrompt(loggedInLikely: boolean, hasComposer: boolean, openDialogText?: string): void {
  if (loggedInLikely && hasComposer) return;
  const missing = [
    loggedInLikely ? undefined : "a clear logged-in ChatGPT session",
    hasComposer ? undefined : "a visible prompt composer"
  ].filter(Boolean);
  // A dialog that survived the Escape auto-dismiss is the actual cause - name
  // it so the user closes the modal instead of chasing the login advice.
  const dialogHead = (openDialogText ?? "").trim().split("\n")[0]?.slice(0, 80);
  if (!hasComposer && dialogHead) {
    throw new ChatGptBrowserBlockerError({
      code: "chatgpt_not_ready",
      message: `ChatGPT browser is reachable, but an open dialog ("${dialogHead}") is blocking the prompt composer.`,
      retryable: true,
      next_step: "Close the dialog in the visible browser (it did not respond to Escape), then retry."
    });
  }
  throw new ChatGptBrowserBlockerError({
    code: "chatgpt_not_ready",
    message: `ChatGPT browser is reachable, but it is missing ${missing.join(" and ")}.`,
    retryable: true,
    next_step: "Log in manually and open a normal chat or Project thread with the prompt composer visible, then retry."
  });
}

export function chatGptVisibilityBlocker(
  visibilityState: string | undefined,
  url: string | undefined
): ChatGptBrowserStatus["blocker"] | undefined {
  if (visibilityState === "visible") return undefined;
  const visibility = visibilityState ?? "unknown";
  return {
    code: "tab_not_visible",
    message: `Selected ChatGPT tab is ${visibility}, not the active visible tab.`,
    retryable: true,
    next_step: `Select ${url ?? "the ChatGPT tab"} in the dedicated browser, then retry.`
  };
}

/**
 * Environment for the browser spawn. On Linux shells without DISPLAY or
 * WAYLAND_DISPLAY (common in WSL where a non-login shell does not export
 * them), a present WSLg X socket means a desktop is actually available -
 * inject DISPLAY=:0 so Chrome does not exit immediately with code 1.
 */
export function browserLaunchEnv(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
  hasX0Socket: () => boolean = () => {
    try {
      statSync("/tmp/.X11-unix/X0");
      return true;
    } catch {
      return false;
    }
  }
): Record<string, string | undefined> {
  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY && hasX0Socket()) {
    return { ...env, DISPLAY: ":0" };
  }
  return env;
}

export function openChatGptBrowser(options: ChatGptBrowserOptions = {}): ChatGptBrowserLaunch {
  const command = resolveChromeCommand();
  const port = resolveCdpPort(options.port);
  const profileDir = options.profileDir ?? defaultChatGptProfileDir();
  const headless = resolveHeadlessPreference(options.headless);
  const args = buildChromeLaunchArgs({
    port,
    profileDir,
    url: options.url ?? "https://chatgpt.com/",
    ...(headless ? { headless } : {})
  });
  const launchEnv = options.virtualDisplay
    ? virtualDisplayEnv(options.virtualDisplay.displayNumber, options.virtualDisplay.xauthority)
    : browserLaunchEnv();
  const child = spawn(command, args, { detached: true, stdio: "ignore", env: launchEnv });
  let earlyExit: ChatGptBrowserEarlyExit | undefined;
  const earlyExitWaiters = new Set<(exit: ChatGptBrowserEarlyExit) => void>();
  const recordEarlyExit = (exit: ChatGptBrowserEarlyExit) => {
    if (earlyExit) return;
    earlyExit = exit;
    for (const waiter of earlyExitWaiters) waiter(exit);
    earlyExitWaiters.clear();
  };
  child.once("exit", (code, signal) => recordEarlyExit({ code, signal }));
  child.once("error", (error) => recordEarlyExit({ error: error.message }));
  child.unref();
  return {
    command,
    args,
    processId: child.pid,
    profileDir,
    port,
    waitForEarlyExit: (timeoutMs = 1000) => {
      if (earlyExit) return Promise.resolve(earlyExit);
      return new Promise((resolve) => {
        const resolveExit = (exit: ChatGptBrowserEarlyExit) => {
          clearTimeout(timer);
          resolve(exit);
        };
        const timer = setTimeout(() => {
          earlyExitWaiters.delete(resolveExit);
          resolve(undefined);
        }, timeoutMs);
        earlyExitWaiters.add(resolveExit);
      });
    }
  };
}

/**
 * Open a ChatGPT tab in the already-running dedicated Chrome.
 *
 * Reported from a live machine: Chrome was up but had no chatgpt.com tab, so
 * login reused it ("no new window opened"), told the user to finish logging in
 * "in the opened window", and then blocked forever on a tab that nobody was
 * going to create. Opening it is the whole fix.
 */
export async function openChatGptTab(port = DEFAULT_CDP_PORT, url = "https://chatgpt.com/"): Promise<boolean> {
  const endpoint = `http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`;
  // Chrome moved /json/new from GET to PUT; try the current verb first and fall
  // back so this keeps working on either.
  for (const method of ["PUT", "GET"] as const) {
    try {
      const response = await fetch(endpoint, { method, signal: AbortSignal.timeout(5_000) });
      if (response.ok) return true;
    } catch {
      // Try the next verb, then give up quietly: the caller keeps polling and
      // the user can still open the tab by hand.
    }
  }
  return false;
}

export async function getChatGptBrowserStatus(options: { port?: number; timeoutMs?: number } = {}): Promise<ChatGptBrowserStatus> {
  const port = resolveCdpPort(options.port);
  const page = await findChatGptPage(port, options.timeoutMs ?? 1500);
  if (!page.ok) {
    return {
      reachable: false,
      loggedInLikely: false,
      hasComposer: false,
      modelHints: [],
      blocker: page.blocker
    };
  }
  if (!page.page) {
    if (page.blocker) {
      return {
        reachable: true,
        loggedInLikely: false,
        hasComposer: false,
        modelHints: [],
        blocker: page.blocker
      };
    }
    return {
      reachable: true,
      loggedInLikely: false,
      hasComposer: false,
      modelHints: [],
      blocker: chatGptPageMissingBlocker()
    };
  }
  // Bound the status read by the CALLER's budget, not the 20s default CDP
  // command timeout: a very heavy ChatGPT thread answers slowly, and
  // `pro browser check --timeout-ms 5000` measured 65 seconds because every
  // evaluate silently used the default. Agents read that silence as a hung
  // bridge and start "recovering" a browser that is merely busy.
  let state: ChatGptPageStatus;
  try {
    state = await evaluateOnPage<ChatGptPageStatus>(page.page, statusExpression(), {
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      stopOnDialog: true
    });
  } catch (error) {
    if (!isCrashedTabError(error)) throw error;
    return { reachable: true, loggedInLikely: false, hasComposer: false, modelHints: [],
      url: page.page.url, blocker: crashedTabBlocker(page.page.url) };
  }
  const loggedInLikely = inferChatGptPageLoggedInLikely(state);
  // The busy verdict is checked against the transcript here too, so `check`
  // does not report a finished conversation as one still being written.
  const busyBlocker = chatGptBusyBlocker(state);
  const blocker =
    chatGptVisibilityBlocker(state.visibilityState, state.url) ??
    (busyBlocker && { ...busyBlocker, message: busyBlocker.message + pageTextNote(state) }) ??
    detectChatGptPageBlocker(state) ??
    chatGptResponseChoiceBlocker(state.awaitingResponseChoice === true);
  return {
    reachable: true,
    loggedInLikely,
    hasComposer: state.hasComposer,
    visibilityState: state.visibilityState,
    url: state.url,
    title: state.title,
    modelHints: state.modelHints,
    blocker
  };
}

type CdpConnection = Awaited<ReturnType<typeof connectCdp>>;

interface RectHit {
  ok: boolean;
  strict?: boolean;
  x?: number;
  y?: number;
  hover?: { x: number; y: number };
  reason?: string;
  available?: string[];
  role?: string | null;
  haspopup?: string | null;
  /** Visible label of the hit element, when the expression reports one. */
  label?: string;
}

// Plain real mouse click at a point (no hover-verify). Used for the send
// button, whose coordinates come from a fresh getBoundingClientRect. A real
// CDP click is required because ChatGPT's React send handler ignores a
// synthetic element.click().
async function dispatchMouseClickAt(cdp: CdpConnection, x: number, y: number): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}

// Retry a hover-verified click whose point is transiently covered (menu/modal
// open-close animations, project navigation settling): re-locate FRESH
// coordinates each attempt. Persistent covers still fail with the refusal.
async function verifiedClickWithRetry(
  cdp: CdpConnection,
  locate: () => Promise<RectHit>,
  label: string,
  deadlineMs = 5_000
): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  let hit = await locate();
  for (;;) {
    if (!hit.ok || hit.x === undefined || hit.y === undefined) {
      if (Date.now() >= deadline) {
        throw new Error(hit.reason ?? `${label} not found`);
      }
      await sleep(300);
      hit = await locate();
      continue;
    }
    try {
      await verifiedClickAt(cdp, hit.x, hit.y, label, hit.strict === true);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (Date.now() >= deadline || !/Refusing to click/.test(message)) throw error;
      await sleep(500);
      hit = await locate();
    }
  }
}

async function dispatchEscapeKey(cdp: CdpConnection): Promise<void> {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
}

/**
 * Open a fresh ChatGPT root document, and prove that is where the tab landed.
 *
 * The recovery for a composer bound to the wrong project: only a new document
 * sheds a stale binding, and the site root loads where a project home does
 * not. Checked rather than best-effort, because the caller clicks a sidebar
 * row on whatever page this leaves behind - and clicking it on the OLD
 * document walks straight back into the binding it is trying to shed. The
 * stamp is what proves the old document is gone; the URL alone can be read off
 * the very page we are trying to leave.
 */
/**
 * Put the tab on a specific conversation, for a thread prodex itself resolved.
 */
async function openChatGptThread(cdp: CdpConnection, url: string): Promise<void> {
  const conversationId = conversationIdFromThreadUrl(url);
  if (!conversationId) throw new Error(`Not a ChatGPT conversation URL: ${url}`);
  // A same-thread follow-up must not discard a ready composer and start a new load.
  if (await cdp.evaluate<boolean>(chatGptThreadReadyExpression(conversationId))) return;
  await cdp.evaluate(`location.assign(${JSON.stringify(url)})`);
  // A thread with many turns took 13.9 s to finish loading (2026-10-06), and
  // readiness waits for a loaded document, so the reload ceiling was too short.
  const deadline = Date.now() + COMPOSER_RENDER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(250);
    try {
      if (await cdp.evaluate<boolean>(chatGptThreadReadyExpression(conversationId))) return;
    } catch (error) {
      // Between documents the context is gone and the next poll lands on the
      // new one; a command timeout means the tab stopped answering.
      if (cdpCommandTimedOut(error)) throw error;
    }
  }
  const state = await cdp.evaluate<ChatGptPageStatus>(statusExpression());
  const blocker = detectChatGptPageBlocker(state);
  if (blocker) throw new ChatGptBrowserBlockerError({ ...blocker, thread: url });
  throw new ChatGptBrowserBlockerError(chatGptThreadUnavailableBlocker(url));
}

/**
 * The composer's model selector never rendered.
 *
 * Always transient in the field: the composer is still being built, which is
 * why the poll above exists at all. The catch-all it used to fall into said
 * "resolve the visible browser issue manually" - there is no issue to resolve,
 * and the next send usually works.
 */
export function chatGptComposerNotReadyBlocker(reason?: string): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "composer_not_ready",
    message: `ChatGPT's composer did not finish rendering its model selector${reason ? ` (${reason})` : ""}, so the model could not be chosen.`,
    retryable: true,
    next_step:
      "Nothing was sent. Retry - the composer is usually a moment behind a page that has just navigated, and a send right " +
      "after another one lands on it mid-render."
  };
}

export function chatGptThreadUnavailableBlocker(url: string): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "thread_not_ready",
    message: `ChatGPT did not finish opening the conversation to continue (${url}) within the readiness wait. Nothing was sent.`,
    retryable: true,
    next_step:
      "Wait for that conversation to finish loading and check its readiness before retrying the same --continue-task. " +
      "If it remains unavailable, inspect its access or project state; a loading timeout alone does not prove deletion.",
    thread: url
  };
}

async function openFreshChatGptHome(cdp: CdpConnection): Promise<void> {
  await cdp.evaluate(markDocumentForReloadExpression());
  await cdp.evaluate(`location.assign("https://chatgpt.com/")`);
  const deadline = Date.now() + RELOAD_SETTLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(250);
    try {
      if (await cdp.evaluate<boolean>(freshChatGptHomeReadyExpression())) return;
    } catch (error) {
      // The execution context is gone between documents; the next poll lands
      // on the new one. A command timeout is different: it closed the socket.
      if (cdpCommandTimedOut(error)) throw error;
    }
  }
  throw new Error("ChatGPT did not open a fresh home page with a composer");
}

// Poll a boolean page expression instead of sleeping a fixed duration, so slow
// renders wait longer and fast ones do not waste time.
async function waitForExpressionTrue(cdp: CdpConnection, expression: string, timeoutMs: number, intervalMs = 150): Promise<boolean> {
  const startedAt = Date.now();
  for (;;) {
    if (await cdp.evaluate<boolean>(expression)) return true;
    if (Date.now() - startedAt >= timeoutMs) return false;
    await sleep(intervalMs);
  }
}

const MENU_OPEN_TIMEOUT_MS = 5_000;
const MENU_SETTLE_TIMEOUT_MS = 5_000;
const PROJECT_NAVIGATION_TIMEOUT_MS = 8_000;
/**
 * How long the composer's own controls (model selector, tools button, file
 * input) may take to appear after the editor. Measured over 8 s for the model
 * selector on back-to-back sends with the host at load average 24-44
 * (2026-10-06). It is only a ceiling: a rendered control returns at once.
 */
const COMPOSER_RENDER_TIMEOUT_MS = 30_000;

function pickerMenuExpressionHelpers(): string {
  return `
    const findChatGptPickerMenu = () => {
      const legacy = document.querySelector('[data-testid="composer-intelligence-picker-content"]');
      const triggers = typeof document.querySelectorAll === "function" ?
        [...document.querySelectorAll('[data-codex-intelligence-trigger="true"][aria-haspopup="menu"],button[aria-label="Select ChatGPT model"][aria-haspopup="menu"]')]
          .filter((node) => node.offsetWidth || node.offsetHeight || node.getClientRects().length) : [];
      if (triggers.length === 0) return legacy;
      if (triggers.length !== 1) return null;
      const trigger = triggers[0];
      if (trigger.getAttribute("aria-expanded") !== "true" || !trigger.id) return null;
      const id = trigger.getAttribute("aria-controls");
      const menu = id ? document.getElementById(id) : null;
      if (!menu || menu.getAttribute("role") !== "menu" ||
          !(menu.getAttribute("aria-labelledby") || "").split(/\\s+/).includes(trigger.id)) return null;
      return menu;
    };
  `;
}

export function menuOpenExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()} return Boolean(findChatGptPickerMenu()); })()`;
}

export function menuClosedExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()} return !findChatGptPickerMenu(); })()`;
}

/** One visible model selector, marked closed, with no picker on the page. */
export function modelSelectorReadsClosedExpression(): string {
  return `(() => {
    const triggers = [...document.querySelectorAll('button[aria-label="Select ChatGPT model"][aria-haspopup="menu"],[data-codex-intelligence-trigger="true"][aria-haspopup="menu"]')].filter((el) => el.getClientRects().length > 0);
    return triggers.length === 1 && triggers[0].getAttribute("aria-expanded") === "false" && !${menuOpenExpression()};
  })()`;
}

function toLabelCandidates(label: string | readonly string[]): string[] {
  return typeof label === "string" ? [label] : [...label];
}

// A menu item matches a candidate label when its trimmed text equals the
// candidate OR its FIRST LINE equals it - ChatGPT can render a description/badge
// on a second line (e.g. "High\nBalanced speed and quality"), which would break
// an exact-text match. First-line (not startsWith) matching avoids "High"
// falsely matching "Extra High" or "Pro" matching "Pro Standard".
export function menuItemLabelMatches(text: string, candidates: readonly string[]): boolean {
  const trimmed = text.trim();
  if (candidates.includes(trimmed)) return true;
  return candidates.includes(trimmed.split("\n")[0].trim());
}

function menuLabelMatchPredicate(label: string | readonly string[]): string {
  const c = JSON.stringify(toLabelCandidates(label));
  // Prefer innerText over textContent: a badge rendered next to the label (e.g.
  // the "5.5" chip on "Instant") concatenates in textContent ("Instant5.5",
  // unmatchable) but keeps a line break in innerText ("Instant\n5.5"), which the
  // first-line match handles (measured live on the 2026-07 ChatGPT update).
  return `((r) => { const t = ((r.innerText || r.textContent || "")).trim(); return ${c}.includes(t) || ${c}.includes(t.split(String.fromCharCode(10))[0].trim()); })`;
}

export function menuItemPresentExpression(label: string | readonly string[]): string {
  return `[...document.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')].some(${menuLabelMatchPredicate(label)})`;
}

// Shared click-point resolver: scroll the target into view, tag it with a
// temporary attribute, and return its center. The coverage check happens later
// in verifiedClickAt AFTER the pointer hovers the point, because ChatGPT uses
// hover-revealed controls (e.g. the Pro sub-mode chevron) that only become
// hit-testable once the row is hovered.
const CLICK_POINT_SNIPPET = `
    const clickPoint = (el, yCap) => {
      document.querySelectorAll('[data-prodex-click]').forEach((n) => n.removeAttribute('data-prodex-click'));
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return { ok: false, reason: "target element has no visible area" };
      // An inert row cannot be clicked at ANY point, so say that instead of
      // blaming whatever hit-testing returns instead. Measured on the current
      // picker: the model rows carry pointer-events:none and sit outside the
      // menu's own box, so every coordinate on them resolves to the effort
      // control and the refusal read as "another element covers it".
      if (getComputedStyle(el).pointerEvents === "none") {
        return { ok: false, reason: "target element is not clickable (pointer-events: none)" };
      }
      el.setAttribute('data-prodex-click', '1');
      const x = Math.round(r.x + r.width / 2);
      const y = Math.round(r.y + (yCap ? Math.min(r.height / 2, yCap) : r.height / 2));
      return { ok: true, x, y };
    };`;

function hoverVerifyExpression(x: number, y: number, strict = false): string {
  return `(() => {
    const el = document.querySelector('[data-prodex-click]');
    const hit = document.elementFromPoint(${x}, ${y});
    const ok = Boolean(el && hit && (hit === el || el.contains(hit) ${strict ? "" : "|| hit.contains(el)"}));
    if (el) el.removeAttribute('data-prodex-click');
    return ok;
  })()`;
}

// Move the pointer first, give hover styles a beat to apply, then confirm the
// tagged target is what would actually receive the click before pressing.
// These clicks land in the user's real session, so a covered or scrolled-out
// target must fail loudly instead of clicking whatever sits at the point.
async function verifiedClickAt(cdp: CdpConnection, x: number, y: number, label: string, strict = false): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await sleep(150);
  const onTarget = await cdp.evaluate<boolean>(hoverVerifyExpression(x, y, strict));
  if (!onTarget) {
    throw new Error(
      `Refusing to click "${label}": another element covers its click point (overlay, scroll, or layout change). Retry, or interact manually in the visible browser.`
    );
  }
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
}


const MODEL_MENU_FIRST_PRESS_MS = 1_500;

/**
 * Waits for the model picker after the selector was pressed, pressing it once
 * more if the page ignored that press.
 *
 * Measured 2026-10-29 with the host under load: in two of every four sends
 * that started from a conversation, a trusted pointerdown and pointerup reached
 * the selector while it read closed and nothing happened - aria-expanded stayed
 * false and no menu was added - so the send failed as "model menu did not
 * open". A selector that still reads closed is pressed again; one that reads
 * open is left alone, since a press would shut it.
 */
export async function waitForModelMenu(cdp: CdpConnection): Promise<boolean> {
  if (await waitForExpressionTrue(cdp, menuOpenExpression(), MODEL_MENU_FIRST_PRESS_MS)) return true;
  if (await cdp.evaluate<boolean>(modelSelectorReadsClosedExpression())) {
    const again = await cdp.evaluate<RectHit>(modelButtonRectExpression());
    if (again.ok && again.x !== undefined && again.y !== undefined) await verifiedClickAt(cdp, again.x, again.y, "model selector");
  }
  return waitForExpressionTrue(cdp, menuOpenExpression(), MENU_OPEN_TIMEOUT_MS);
}

/**
 * Whether the model picker BUTTON already advertises the requested model, so
 * the menu never has to be opened. ChatGPT moved the models behind a "Model"
 * submenu (the top level is now Advanced / Model / Effort), which broke the
 * flat radio lookup with "Pro option not found in the model menu" - while the
 * button itself read "Pro, 5 of 5". Selecting what is already selected is
 * pointless work that a UI change can only break.
 */
export function modelButtonAlreadyShows(requestedModel: string | undefined, buttonLabel: string | undefined): boolean {
  if (!requestedModel || !buttonLabel) return false;
  const wanted = requestedModel.trim().toLowerCase();
  if (!wanted) return false;
  // The label carries decoration ("Pro, 5 of 5.", "GPT-5.6 Pro"), so match the
  // model name as a WORD inside it rather than by equality.
  const label = buttonLabel.trim().toLowerCase();
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A decimal continuation belongs to the model version, not its decoration.
  return new RegExp(`(^|[^a-z0-9])${escaped}(?![a-z0-9]|\\.\\d)`).test(label);
}


// ---------------------------------------------------------------------------
// Power slider (model + effort)
//
// ChatGPT replaced the model radio list with ONE slider. Measured live, its
// five positions render on GPT-5.6 Sol as:
//   0 Instant · 1 Medium · 2 High · 3 Extra High · 4 Pro
// so "Pro" is now the top EFFORT, not a model - which is exactly why looking
// for a "Pro" radio started failing. The slider takes focus and responds to
// Arrow keys, so selection is: focus, step toward the wanted label, stop.
// ---------------------------------------------------------------------------

const POWER_LABEL_SYNONYMS: ReadonlyArray<{ canonical: string; aliases: readonly string[] }> = [
  { canonical: "instant", aliases: ["instant", "즉시", "빠름", "fast"] },
  { canonical: "medium", aliases: ["medium", "중간", "보통"] },
  { canonical: "high", aliases: ["high", "높음"] },
  { canonical: "extra high", aliases: ["extra high", "extrahigh", "very high", "매우 높음", "매우높음"] },
  { canonical: "pro", aliases: ["pro", "프로"] }
];

function canonicalPowerLabel(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  const hit = POWER_LABEL_SYNONYMS.find((entry) => entry.aliases.includes(normalized));
  return hit ? hit.canonical : normalized;
}

/** Whether a requested model/effort names the same step the slider renders. */
export function powerLabelMatches(requested: string, rendered: string): boolean {
  if (!requested || !rendered) return false;
  return canonicalPowerLabel(requested) === canonicalPowerLabel(rendered);
}

/** Slider position plus the Model/Effort readout next to it. */
export function powerSliderStateExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()}
    const menu = findChatGptPickerMenu();
    const slider = menu && menu.querySelector('[role="slider"]');
    const lines = menu ? (menu.innerText || "").split(String.fromCharCode(10)).map((l) => l.trim()).filter(Boolean) : [];
    if (!slider) return { ok: false, reason: "power slider not found", lines };
    const readPowerSliderSelection = ${readPowerSliderSelection.toString()};
    const selection = readPowerSliderSelection({
      sliderValueText: slider.getAttribute("aria-valuetext"),
      items: menu ? [...menu.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')].map((item) => ({
        role: item.getAttribute("role"),
        text: item.innerText || item.textContent || "",
        checked: item.getAttribute("aria-checked") === "true",
        containsSlider: item.contains(slider)
      })) : []
    });
    return {
      ok: true,
      position: Number(slider.getAttribute("aria-valuenow")),
      min: Number(slider.getAttribute("aria-valuemin")),
      max: Number(slider.getAttribute("aria-valuemax")),
      model: selection.model,
      effort: selection.effort,
      lines
    };
  })()`;
}

export function activeMenuItemExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()}
    const a = document.activeElement;
    if (!a) return null;
    const menu = findChatGptPickerMenu();
    if (menu && !menu.contains(a)) return null;
    const label = ((a.innerText || a.textContent || "").trim().split(String.fromCharCode(10))[0] || "").trim();
    return { role: a.getAttribute("role"), label };
  })()`;
}

/** Which surface is live. Reads only - no scrolling, no attributes written. */
export function chatSurfaceProbeExpression(): string {
  return `(() => {
    const buttons = [...document.querySelectorAll('[role="radio"],[role="tab"]')].filter((el) => {
      const t = ((el.innerText || el.textContent || "").trim());
      return t === "Chat" || t === "Work";
    });
    const surfaces = buttons.map((el) => ({
      label: ((el.innerText || el.textContent || "").trim()),
      checked: el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true"
    }));
    return { surfaces };
  })()`;
}

/** Where to click to go back to Chat. Only asked once a switch is decided. */
export function chatSurfaceToggleRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    const chat = [...document.querySelectorAll('[role="radio"],[role="tab"]')].find(
      (el) => ((el.innerText || el.textContent || "").trim()) === "Chat"
    );
    return chat ? clickPoint(chat) : { ok: false, reason: "no Chat toggle" };
  })()`;
}

/**
 * Name of the stamp put on a document that is about to be reloaded. A stamp
 * cannot survive a navigation, so its absence is what tells the reloaded
 * document from the one it replaced. readyState is "complete" and the
 * composer is present on the OLD document for as long as the reload takes to
 * commit, so a poll of those alone confirmed the page being left.
 */
const RELOAD_MARK = "__prodexReloadMark";

export function markDocumentForReloadExpression(): string {
  return `(() => { window[${JSON.stringify(RELOAD_MARK)}] = true; return true; })()`;
}

export function reloadedDocumentReadyExpression(extraCondition = "true"): string {
  return `(() => {
    if (window[${JSON.stringify(RELOAD_MARK)}]) return false;
    if (document.readyState !== "complete") return false;
    if (!document.querySelector('#prompt-textarea,[contenteditable="true"],textarea')) return false;
    return Boolean(${extraCondition});
  })()`;
}

/**
 * True only on a NEWLY loaded chatgpt.com root that has rendered a composer.
 *
 * Every clause answers a way the old check could pass on the page we are
 * trying to leave: the stamp proves the document is not the one that asked
 * for the navigation, the route proves it is the root rather than the project
 * home that fails to load, and the composer candidate is the real editor
 * rather than the broad selector that also matches a hidden fallback.
 */
/**
 * True once the tab is on this conversation and has rendered a real composer.
 *
 * The id is compared rather than the whole URL because ChatGPT rewrites the
 * project part of it (measured: the same project appears with and without its
 * name), and the composer has to be the real editor rather than the hidden 0x0
 * fallback that the broad selector also matches.
 */
export function chatGptThreadReadyExpression(conversationId: string): string {
  return `(() => {${composerExpressionHelpers()}
    const current = new URL(location.href);
    const match = /\\/c\\/([0-9a-f-]{16,})\\/?$/i.exec(current.pathname);
    if (current.origin !== "https://chatgpt.com" || match?.[1].toLowerCase() !== ${JSON.stringify(conversationId.toLowerCase())}) return false;
    // A thread document that is still loading already has its URL and the
    // server-rendered editor, but no file inputs or messages yet (measured:
    // 0.6 s after navigating, complete at 6.7 s).
    if (document.readyState !== "complete") return false;
    return Boolean(findChatGptComposerCandidate());
  })()`;
}

export function freshChatGptHomeReadyExpression(): string {
  return reloadedDocumentReadyExpression(`/^https:\\/\\/chatgpt\\.com\\/?(?:[?#].*)?$/.test(location.href) && (() => {${composerExpressionHelpers()}
    return Boolean(findChatGptComposerCandidate());
  })()`);
}

/** Polled reloads return as soon as the new document has its composer; this only bounds a page that never gets there. */
const RELOAD_SETTLE_TIMEOUT_MS = 12_000;

/**
 * Reloads the page and resolves once the NEW document has rendered its
 * composer (and satisfies extraCondition, if given). Mid-navigation evaluates
 * fail rather than answer; those are retried until the deadline.
 */
async function reloadAndAwaitComposer(cdp: CdpConnection, timeoutMs: number, extraCondition?: string): Promise<boolean> {
  await cdp.evaluate(markDocumentForReloadExpression());
  const reply = await cdp.send("Page.reload", {});
  // A reload the browser refused would otherwise be polled for until the ceiling.
  if (reply.error?.message) throw new Error(`Page.reload failed: ${reply.error.message}`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(250);
    try {
      if (await cdp.evaluate<boolean>(reloadedDocumentReadyExpression(extraCondition))) return true;
    } catch (error) {
      // The execution context is gone between documents; the next poll lands
      // on the new one. A command timeout is different: it closed the socket.
      if (cdpCommandTimedOut(error)) throw error;
    }
  }
  return false;
}

/**
 * Reloads a page on a connection held open through the navigation, so a
 * beforeunload the page raises is answered on it. A throwaway connection that
 * closed right after asking for the reload left such a dialog to a later
 * client, which the browser will not let dismiss it. Returns the dialogs
 * answered, for the receipt.
 */
async function reloadPageAndAwaitComposer(page: DevtoolsPage): Promise<{ rendered: boolean; dialogsAnswered: string[] }> {
  const cdp = await connectCdp(page.webSocketDebuggerUrl);
  try {
    await cdp.send("Runtime.enable");
    const rendered = await reloadAndAwaitComposer(cdp, RELOAD_SETTLE_TIMEOUT_MS);
    return { rendered, dialogsAnswered: [...cdp.dialogsAnswered] };
  } finally {
    cdp.close();
  }
}

// Measured 2026-11-27 on WSL: prodex reloaded a crashed tab before a send,
// Cloudflare answered that load with its check (the address carried
// __cf_chl_rt_tk), and the check cleared by itself 125 s after the reload. The
// send had stopped 0.5 s in. Waiting only reads the page; it never touches the
// check.
const CLOUDFLARE_SELF_CLEAR_WAIT_MS = 180_000;

async function waitForCloudflareCheckToClear(
  page: DevtoolsPage,
  status: ChatGptPageStatus,
  budgetMs: number
): Promise<{ status: ChatGptPageStatus; waitedMs: number }> {
  const started = Date.now();
  while (Date.now() - started < budgetMs && detectChatGptPageBlocker(status)?.code === "cloudflare_check") {
    await sleep(3_000);
    try {
      status = await readSettledChatGptPageStatus(page);
    } catch (error) {
      if (isCrashedTabError(error)) throw error;
      // The check's own redirect replaces the document mid-read.
    }
  }
  return { status, waitedMs: Date.now() - started };
}

/** A crashed renderer cannot mark its document or enable Runtime before reload. */
async function recoverCrashedPageBeforeSend(port: number, page: DevtoolsPage): Promise<{ state: ChatGptPageStatus; reloaded: boolean }> {
  const cdp = await connectCdp(page.webSocketDebuggerUrl, 2_000);
  try {
    if (!cdp.crashed()) return { state: await readSettledChatGptPageStatus(page), reloaded: false };
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) throw new Error("Could not verify the crashed tab before reload");
    const pages = await response.json() as DevtoolsPage[];
    const current = pages.find((candidate) => candidate.webSocketDebuggerUrl === page.webSocketDebuggerUrl && candidate.id === page.id);
    if (!current) throw new Error("The crashed ChatGPT tab closed before recovery; nothing was reloaded");
    assertChatGptTargetUrlMatches(current.url, page.url);
    if (!cdp.crashed()) return { state: await readSettledChatGptPageStatus(page), reloaded: false };
    const reply = await cdp.send("Page.reload");
    if (reply.error?.message) throw new Error(`Page.reload failed: ${reply.error.message}`);
    const deadline = Date.now() + RELOAD_SETTLE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(250);
      try {
        const state = await cdp.evaluate<ChatGptPageStatus>(statusExpression());
        if (detectChatGptPageBlocker(state)) return { state, reloaded: true };
        assertChatGptTargetUrlMatches(state.url, page.url);
        if (state.hasComposer) return { state, reloaded: true };
      } catch (error) {
        if (!/execution context|cannot find context|Runtime\.evaluate failed/i.test(error instanceof Error ? error.message : String(error))) throw error;
      }
    }
    throw new ChatGptBrowserBlockerError(crashedTabBlocker(page.url));
  } finally {
    cdp.close();
  }
}

// Every alternative is wording measured on the error page itself, or, for "hit a
// snag", "to continue", "go to home" and the Korean ones, read in ChatGPT's own
// scripts on 2026-12-24; anchored so the whole body has to be made of them and
// nothing else. It may repeat one: the heading and the button carry the same
// words.
const CHATGPT_ERROR_PAGE_BODY =
  /^(?:(?:something went wrong|chatgpt hit a snag|go to home|please try again later|please try again|try again to continue|try again|chatgpt에 문제가 발생했습니다|문제가 (?:생겼|발생했)습니다|나중에 다시 시도하세요|계속하려면 다시 시도하세요|다시\s*시도|홈으로 이동)[.!]?(?:\s+|$))+$/i;

/**
 * ChatGPT's error page: a document whose whole body is a retry affordance.
 *
 * Measured live - a direct load of a project home came back with a body of
 * exactly "Try again", one button, and no composer, while the same route
 * reached by clicking the sidebar worked and the rest of ChatGPT loaded fine.
 * Reporting that as a missing composer describes a symptom and names nothing
 * to do about it.
 *
 * The body has to BE the error, not merely contain a retry word somewhere: a
 * positive now navigates the visible tab away, so "Retry settings" and a
 * transient "Retrying..." must not qualify. Wording decides, not length - the
 * old 40-character ceiling turned down "Something went wrong. Please try again
 * later." for being one sentence too long. An error page prodex does not
 * recognise stays a missing composer: a worse message, not a wrong action.
 */
export function looksLikeChatGptErrorPage(input: { bodyText: string; hasComposer: boolean }): boolean {
  if (input.hasComposer) return false;
  // The DOM read leaves the heading and the button separated by whitespace.
  const text = input.bodyText.replace(/\s+/g, " ").trim();
  if (!text) return false;
  // A backstop for the alternation below rather than a classifier of its own:
  // the longest body it can accept is well under this, so anything longer is a
  // page with content and is not worth matching against.
  if (text.length > 200) return false;
  return CHATGPT_ERROR_PAGE_BODY.test(text);
}

/**
 * Which project the composer will post into, read from its own placeholder.
 *
 * ChatGPT labels a project composer with the project it belongs to ("New chat
 * in <name>"), and measured live that label follows a sidebar navigation from
 * one project to another and back. That makes it the cheap answer to the
 * question the old hard reload tried to force: is this composer the project's,
 * or the one the tab arrived with.
 *
 * Only a recognised phrasing decides anything. A placeholder that merely
 * CONTAINS the name is not evidence - "New chat in Notes Archive" contains
 * "Notes" - and neither is an unrecognised one, which is why a locale this
 * cannot read comes back "unknown" rather than "bound". What "unknown" is
 * worth is the caller's to decide, not this function's.
 */
export function composerProjectBinding(input: {
  placeholder?: string;
  projectName: string;
}): "bound" | "elsewhere" | "unknown" {
  const placeholder = (input.placeholder ?? "").trim();
  if (!placeholder) return "unknown";
  const wanted = input.projectName.trim().toLowerCase();
  if (!wanted) return "unknown";
  // Equality where the phrasing is known, because sidebar rows are matched by
  // exact name: "Notes" and "Notes Archive" are two projects, and a composer
  // belonging to one must not pass for the other. The spacing of the template
  // is loose because that is the page's to choose; the NAME is compared as it
  // is, since two projects may differ by exactly the spacing in it.
  const named = /^new\s+chat\s+in\s+(.+)$/i.exec(placeholder)?.[1] ?? /^(.+?)\uc5d0\uc11c\s*\uc0c8\s*\ucc44\ud305$/.exec(placeholder)?.[1];
  if (named) return named.trim().toLowerCase() === wanted ? "bound" : "elsewhere";
  // The label a plain new chat carries: recognised, and it names no project, so
  // the composer belongs to none. Two wordings measured on the same live root -
  // the hidden fallback textarea says "Ask ChatGPT" while the editor prodex
  // actually reads says "Chat with ChatGPT" - and reading only the first left
  // the clearest case of "this composer is not the project's" reported as a
  // label that could not be read.
  if (/^(?:ask|chat with)\s+chatgpt$/i.test(placeholder)) return "elsewhere";
  return "unknown";
}

export function powerSliderPresentExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()} return Boolean(findChatGptPickerMenu()?.querySelector('[role="slider"]')); })()`;
}

export function pickerClosedExpression(): string {
  return menuClosedExpression();
}

export function focusPickerMenuExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()}
    const menu = findChatGptPickerMenu();
    if (!menu) return { ok: false, reason: "picker menu not open" };
    // Leave the focus the menu gave itself. It opens on the checked model row,
    // and ArrowDown from there walks the model list. Focusing the first item
    // instead lands on the label row above the slider, where ArrowDown only
    // cycles that row's own widgets - measured as four steps that repeat
    // forever and never reach a radio.
    if (menu.contains(document.activeElement)) return { ok: true };
    const radios = [...menu.querySelectorAll('[role="menuitemradio"]')];
    const target = radios.find((r) => r.getAttribute("aria-checked") === "true") || radios[0];
    if (target && typeof target.focus === "function") target.focus();
    return { ok: menu.contains(document.activeElement) };
  })()`;
}

export function focusPowerSliderExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()}
    const menu = findChatGptPickerMenu();
    const slider = menu && menu.querySelector('[role="slider"]');
    if (!slider) return { ok: false, reason: "power slider not found" };
    const owner = slider.getAttribute("aria-hidden") === "true" ? slider.closest('[data-reasoning-slider="true"]') : slider;
    if (!owner || !menu.contains(owner) || owner.closest?.('[inert],[aria-hidden="true"]')) {
      return { ok: false, reason: "power slider keyboard control is not available" };
    }
    owner.focus();
    return { ok: document.activeElement === owner };
  })()`;
}

export function modelButtonRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    ${composerExpressionHelpers()}
    const isRenderedComposer = (node) => {
      if (!isVisible(node) || node.closest('[inert],[aria-hidden="true"]')) return false;
      for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
      }
      return true;
    };
    const roots = [...new Set(
      [...document.querySelectorAll('textarea[data-testid="prompt-textarea"], div[role="textbox"], textarea, [contenteditable="true"]')]
        .filter(isEditableComposer)
        .filter(isRenderedComposer)
        .map(findChatGptComposerRoot)
        .filter((root) => root && isChatGptComposerRootEl(root) && isRenderedComposer(root))
    )];
    if (roots.length === 0) return { ok: false, reason: "model selector button not found: no rendered composer" };
    if (roots.length !== 1) return { ok: false, reason: "multiple rendered composer roots found" };
    const exactSelector = '[data-codex-intelligence-trigger="true"][aria-haspopup="menu"],button[aria-label="Select ChatGPT model"][aria-haspopup="menu"]';
    const matches = [...new Set([...roots[0].querySelectorAll(exactSelector)])];
    if (matches.length === 0) return { ok: false, reason: "model selector button not found" };
    if (matches.length !== 1) return { ok: false, reason: "multiple model selector buttons found" };
    const b = matches[0];
    const style = getComputedStyle(b);
    if (b.disabled || b.getAttribute("aria-disabled") === "true" || b.closest('[inert],[aria-hidden="true"]')) {
      return { ok: false, reason: "model selector button is disabled or inert" };
    }
    if (!isRenderedComposer(b) || style.pointerEvents === "none") {
      return { ok: false, reason: "model selector button is hidden or not clickable" };
    }
    // Return the label too: the caller compares it against the requested model
    // to skip opening the menu when it is already selected.
    const label = ((b.getAttribute("aria-label") || b.textContent || "").trim().split(String.fromCharCode(10))[0] || "").trim();
    const point = clickPoint(b);
    return point.ok ? { ...point, label, strict: true } : point;
  })()`;
}

export function menuItemRectExpression(label: string | readonly string[]): string {
  return `(() => {${CLICK_POINT_SNIPPET}${pickerMenuExpressionHelpers()}
    const m = findChatGptPickerMenu();
    if (!m) return { ok: false, reason: "reasoning/model menu did not open" };
    const items = [...m.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')];
    const it = items.find(${menuLabelMatchPredicate(label)});
    if (!it) return { ok: false, reason: "menu item not found", available: items.map((r) => ((r.innerText || r.textContent || "").trim().split(String.fromCharCode(10))[0] || "").trim()).filter((label) => label.length > 0).slice(0, 12) };
    const point = clickPoint(it);
    if (!point.ok) return point;
    return { ...point, role: it.getAttribute("role"), haspopup: it.getAttribute("aria-haspopup") };
  })()`;
}

/**
 * The picker's effort view covers its model rows: measured 2026-10-19, the
 * menu opens on a "Pro ›" label over the slider with GPT-6 and GPT-5.6 Sol
 * underneath, so a click on a model row hit the slider and was refused.
 * Clicking the label swaps in the model list. Reports whether that is needed
 * and where the label is; a row that can already be clicked needs nothing.
 */
export function pickerModelViewToggleExpression(label: string | readonly string[]): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    const m = document.querySelector('[data-testid="composer-intelligence-picker-content"],[role="menu"]:has([role="slider"])');
    if (!m) return { needed: false };
    const items = [...m.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')];
    const row = items.filter((item) => item.getAttribute("role") === "menuitemradio").find(${menuLabelMatchPredicate(label)});
    if (!row) return { needed: false };
    const r = row.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (hit && (hit === row || row.contains(hit))) return { needed: false };
    const toggle = items.find((item) =>
      item.getAttribute("role") === "menuitem" && item.getClientRects().length > 0 &&
      !item.querySelector('[role="slider"]') && (item.innerText || "").trim().length > 0);
    if (!toggle) return { needed: true, ok: false, reason: "the model rows are covered and no view label was found" };
    return { needed: true, ...clickPoint(toggle) };
  })()`;
}

export function submenuItemRectExpression(label: string | readonly string[]): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    const items = [...document.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')];
    const it = items.find(${menuLabelMatchPredicate(label)});
    if (!it) return { ok: false, reason: "submenu item not found" };
    return clickPoint(it);
  })()`;
}

// "Pro" itself is a plain radio; its sub-modes (Pro 기본 / Pro 확장) live behind an
// unlabeled aria-haspopup="menu" chevron sitting next to the Pro radio. Clicking
// that chevron (hovering does not work) opens the sub-mode submenu.
// The Pro radio's visible label reflects the active sub-mode ("Pro", "Pro 기본",
// or "Pro 확장"), so it must be matched by prefix, never by exact text.
const PRO_RADIO_FINDER_SNIPPET = `
    const findProRadio = (scope) =>
      [...scope.querySelectorAll('[role="menuitemradio"]')].find((r) => /^Pro( |$)/.test(((r.innerText || r.textContent || "").trim().split(String.fromCharCode(10))[0] || "").trim()));`;

export function proRadioRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}${PRO_RADIO_FINDER_SNIPPET}${pickerMenuExpressionHelpers()}
    const m = findChatGptPickerMenu();
    if (!m) return { ok: false, reason: "reasoning/model menu did not open" };
    const proRadio = findProRadio(m);
    if (!proRadio) return { ok: false, reason: "Pro option not found in the model menu" };
    return clickPoint(proRadio);
  })()`;
}

export function proSubmenuExpanderRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}${PRO_RADIO_FINDER_SNIPPET}${pickerMenuExpressionHelpers()}
    const m = findChatGptPickerMenu();
    if (!m) return { ok: false, reason: "model menu is not open" };
    const proRadio = findProRadio(m);
    if (!proRadio) return { ok: false, reason: "Pro option not found in the model menu" };
    const proTop = proRadio.getBoundingClientRect().top;
    const expanders = [...m.querySelectorAll('[role="menuitem"][aria-haspopup="menu"]')].filter((e) => {
      const t = (e.textContent || "").trim();
      return !/gpt|claude|gemini|o\\d|mini|thinking/i.test(t);
    });
    let best = null;
    let bestDy = Infinity;
    for (const e of expanders) {
      const dy = Math.abs(e.getBoundingClientRect().top - proTop);
      if (dy < bestDy) { best = e; bestDy = dy; }
    }
    if (!best || bestDy > 40) return { ok: false, reason: "Pro sub-mode expander not found next to Pro" };
    return clickPoint(best);
  })()`;
}

// The sidebar project option button's aria-label wraps the project name:
// English "Open project options for <name>", Korean "<name> 프로젝트 옵션 열기".
const LEGACY_PROJECT_OPTION_BUTTON_SELECTOR =
  '[aria-label^="Open project options for " i],[aria-label$=" 프로젝트 옵션 열기"]';
const CURRENT_PROJECT_ROW_SELECTOR =
  'div[role="button"][data-app-action-sidebar-project-row=""][data-app-action-sidebar-project-id^="g-p-"][data-app-action-sidebar-project-label]';
const CURRENT_PROJECT_NEW_CHAT_PREFIX = "New chat in ";

export function projectOptionButtonName(ariaLabel: string): string {
  return (ariaLabel || "")
    .replace(/^open project options for /i, "")
    .replace(/^project actions for /i, "")
    .replace(/\s*프로젝트 옵션 열기$/, "")
    .trim();
}

// Resolve which sidebar project button matches `wanted`, mirroring the in-page
// logic in projectItemRectExpression: exact name match first, then a unique
// case-insensitive match; ambiguity refuses rather than guessing. Matching by
// EQUALITY (not substring) is what keeps "Codex" from selecting "Codex Review".
// Returns the matched index, -1 when not found, or "ambiguous".
export function matchProjectOptionName(ariaLabels: readonly string[], wanted: string): number | "ambiguous" {
  const names = ariaLabels.map(projectOptionButtonName);
  const exact = names.flatMap((n, i) => (n === wanted ? [i] : []));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return "ambiguous";
  const ci = names.flatMap((n, i) => (n.toLowerCase() === wanted.toLowerCase() ? [i] : []));
  if (ci.length === 1) return ci[0];
  if (ci.length > 1) return "ambiguous";
  return -1;
}

export function projectItemRectExpression(name: string): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    // Korean: "<name> 프로젝트 옵션 열기"; English: "Open project options for <name>".
    const wanted = ${JSON.stringify(name)};
    const currentName = (row) => (row.getAttribute("data-app-action-sidebar-project-label") || "").trim();
    const currentRows = [...document.querySelectorAll(${JSON.stringify(CURRENT_PROJECT_ROW_SELECTOR)})];
    let currentRow = null;
    const currentExact = currentRows.filter((row) => currentName(row) === wanted);
    if (currentExact.length === 1) currentRow = currentExact[0];
    else if (currentExact.length > 1) return { ok: false, reason: "project name matches multiple sidebar projects; rename one to disambiguate" };
    else {
      const currentCi = currentRows.filter((row) => currentName(row).toLowerCase() === wanted.toLowerCase());
      if (currentCi.length === 1) currentRow = currentCi[0];
      else if (currentCi.length > 1) return { ok: false, reason: "project name matches multiple sidebar projects case-insensitively; use the exact name" };
    }
    if (currentRow) {
      const newChatLabel = ${JSON.stringify(CURRENT_PROJECT_NEW_CHAT_PREFIX)} + currentName(currentRow);
      const newChatButtons = [...currentRow.querySelectorAll('button[aria-label]')]
        .filter((button) => (button.getAttribute("aria-label") || "") === newChatLabel);
      if (newChatButtons.length > 1) {
        return { ok: false, reason: "project row has multiple matching New chat controls; refusing to guess" };
      }
      if (newChatButtons.length === 0) {
        return { ok: false, reason: "project row has no exact New chat control" };
      }
      const point = clickPoint(newChatButtons[0]);
      if (!point.ok) return point;
      const rowRect = currentRow.getBoundingClientRect();
      return {
        ...point,
        hover: {
          x: Math.round(rowRect.x + rowRect.width / 2),
          y: Math.round(rowRect.y + rowRect.height / 2)
        }
      };
    }
    // Extract the project name from the aria-label wrapper, then match by
    // EQUALITY (mirror of matchProjectOptionName). A bare .includes() let
    // "Codex" select "Codex Review" (substring) and silently sent the prompt
    // into the wrong project.
    const projName = (b) => (b.getAttribute("aria-label") || "").replace(/^open project options for /i, "").replace(/\\s*프로젝트 옵션 열기$/, "").trim();
    const optionButtons = [...document.querySelectorAll(${JSON.stringify(LEGACY_PROJECT_OPTION_BUTTON_SELECTOR)})];
    let opt = null;
    const exact = optionButtons.filter((b) => projName(b) === wanted);
    if (exact.length === 1) opt = exact[0];
    else if (exact.length > 1) return { ok: false, reason: "project name matches multiple sidebar projects; rename one to disambiguate" };
    else {
      // Case-insensitive fallback: sidebar names are user-typed ("Codex") and
      // an agent asking for "codex" should still resolve when unambiguous.
      // Ambiguity fails loudly rather than guessing.
      const ci = optionButtons.filter((b) => projName(b).toLowerCase() === wanted.toLowerCase());
      if (ci.length === 1) opt = ci[0];
      else if (ci.length > 1) return { ok: false, reason: "project name matches multiple sidebar projects case-insensitively; use the exact name" };
    }
    let target = opt ? (opt.closest('a,[role="link"],li') || opt.parentElement) : null;
    if (!target) {
      // The fallback for a sidebar whose option buttons this cannot read. It
      // used to take the first row CONTAINING the name, which is the substring
      // match the exact comparison above exists to prevent: asking for "Codex"
      // took "Codex Review" and sent the prompt into a project nobody named.
      // A row's first line is its name; anything else here is a guess, and a
      // guess about which project to post into is the failure being fixed.
      const icons = [...document.querySelectorAll('[data-testid="project-folder-icon"]')];
      const rowName = (row) => ((row.innerText || row.textContent || "").split("\\n").map((line) => line.trim()).find((line) => line.length > 0) || "");
      const rows = icons.map((ic) => ic.closest('a,li,[role="link"]') || ic.parentElement?.parentElement).filter(Boolean);
      const named = rows.filter((row) => rowName(row).toLowerCase() === wanted.toLowerCase());
      if (named.length > 1) return { ok: false, reason: "project name matches multiple sidebar projects; rename one to disambiguate" };
      if (named.length === 1) target = named[0];
    }
    if (!target) {
      return { ok: false, reason: "project not found in sidebar (" + (currentRows.length + optionButtons.length) + " projects visible; names are matched exactly first, then case-insensitively - check the exact sidebar spelling)" };
    }
    // 2026-07 ChatGPT update: the project row (li) is no longer a link - the
    // navigation affordance is a dedicated "Open project home" button inside
    // the row (verified live: clicking the row does nothing, clicking the home
    // button navigates to /g/g-p-...). Prefer it; fall back to the row click
    // for the old UI.
    const home = target.querySelector('[aria-label*="project home" i],[aria-label*="프로젝트 홈"]');
    if (home) return clickPoint(home);
    return clickPoint(target, 18);
  })()`;
}

/**
 * Show the projects the sidebar keeps behind "Show more".
 *
 * Measured 2026-10-30 on WSL: the sidebar listed 9 project rows (4 pinned, 5
 * under Projects) and a "Show more" button under the Projects section;
 * pressing it added 16 more rows that were not in the page at all before. A
 * --project send for any of them failed as "project not found in sidebar (9
 * projects visible)". The button has no label of its own, so it is found as
 * the ghost button of a section that lists projects, outside every row, and
 * not the section's toggle; its English text is the fallback. The sidebar
 * offers nothing to fold the list again, so it stays shown.
 */
export function expandSidebarProjectsExpression(): string {
  return `(async () => {
    const projectRows = (root) => root.querySelectorAll("[data-app-action-sidebar-project-row]").length;
    const before = projectRows(document);
    const showMore = (button) =>
      !button.closest("[data-app-action-sidebar-project-row],[data-sidebar-project-container-id^='project:']") &&
      !button.hasAttribute("data-app-action-sidebar-section-toggle") &&
      !button.getAttribute("aria-label") &&
      (button.getAttribute("data-variant") === "ghost" || /^show more$/i.test((button.innerText || "").trim())) &&
      button.getClientRects().length > 0;
    const sections = [...document.querySelectorAll("section[data-app-action-sidebar-section]")].filter((section) => projectRows(section) > 0);
    const more = sections.flatMap((section) => [...section.querySelectorAll("button")]).find(showMore);
    if (!more) return { clicked: false, before, after: before };
    more.click();
    for (let waited = 0; waited < 3000 && projectRows(document) <= before; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { clicked: true, before, after: projectRows(document) };
  })()`;
}

/**
 * The navigation target of an existing project, shown first if its row is
 * behind "Show more". Polls, because right after a --new-chat navigation the
 * sidebar's Projects section has not hydrated yet (measured live: "0 projects
 * visible" on the first read, rows appear moments later) - the same class of
 * race as the model-selector button after new-chat (0.15.7).
 */
export async function findSidebarProjectRow(cdp: CdpConnection, project: string, timeoutMs = 6_000): Promise<RectHit> {
  let hit: RectHit = { ok: false };
  let expanded = false;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    hit = await locateProjectNavigationTarget(cdp, project);
    if (hit.ok && hit.x !== undefined && hit.y !== undefined) return hit;
    if (!expanded && /project not found in sidebar/.test(hit.reason ?? "")) {
      const shown = await cdp.evaluate<{ clicked?: boolean }>(expandSidebarProjectsExpression());
      expanded = shown?.clicked === true;
      if (expanded) continue;
    }
    if (Date.now() >= deadline) return hit;
    await sleep(300);
  }
}

export async function locateProjectNavigationTarget(cdp: CdpConnection, project: string): Promise<RectHit> {
  const deadline = Date.now() + 2_000;
  let covered: RectHit = { ok: false, reason: "project navigation target is covered or not hit-testable" };
  for (let attempt = 0; attempt < 3 && Date.now() <= deadline; attempt += 1) {
    let hit = await cdp.evaluate<RectHit>(projectItemRectExpression(project));
    if (hit.hover) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hit.hover.x, y: hit.hover.y });
      await sleep(150);
      hit = await cdp.evaluate<RectHit>(projectItemRectExpression(project));
    }
    if (!hit.ok || hit.x === undefined || hit.y === undefined) return hit;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hit.x, y: hit.y });
    await sleep(150);
    const strictlyOnTarget = await cdp.evaluate<boolean>(`(() => {
      const target = document.querySelector('[data-prodex-click]');
      const hit = document.elementFromPoint(${hit.x}, ${hit.y});
      return Boolean(target && hit && (target === hit || target.contains(hit)));
    })()`);
    if (strictlyOnTarget) return { ...hit, strict: true };
    covered = { ok: false, reason: "project navigation target is covered or not hit-testable" };
  }
  return covered;
}

// Clicking a menuitemradio commits the choice and closes the picker; a menu
// that stays open means the click did not land where we intended.
async function assertSelectionCommitted(cdp: CdpConnection, label: string): Promise<void> {
  const closed = await waitForExpressionTrue(cdp, menuClosedExpression(), MENU_SETTLE_TIMEOUT_MS);
  if (!closed) {
    throw new Error(`ChatGPT selection "${label}" did not commit; the model menu stayed open. Retry, or pick it manually in the visible browser.`);
  }
}


/** One position of the composer's power slider: which model, at what effort. */
export interface PowerLadderRung {
  position: number;
  model: string | null;
  effort: string;
}

interface PowerSliderState {
  ok: boolean;
  reason?: string;
  position?: number;
  min?: number;
  max?: number;
  model?: string | null;
  effort?: string | null;
  lines?: string[];
}

// Roughly three seconds of grace for a menu that is still painting.
const POWER_SLIDER_APPEAR_ATTEMPTS = 5;
// Presses the walk will wait out while the focused slider ignores them: on a
// page built moments ago the key handler attaches after focus is possible.
// About six seconds all told, which is more than the measured gap.
const POWER_SLIDER_SWALLOWED_PRESS_RETRIES = 6;

/**
 * Move the power slider until its Effort readout is the requested step. The
 * menu must already be open. Returns the quota line so the caller can warn
 * when Pro runs are nearly spent.
 */
// Click a model row. They are ordinary `menuitemradio` entries in the same
// menu as the effort slider, so the existing by-label lookup reaches them; what
// was missing is anything routing a model here instead of into the slider.
/**
 * Whether a model selection failure is the picker not offering it at all.
 *
 * Those two cases - the row is absent, or it is inert - are the UI declining to
 * provide the choice, and they must not kill a send that is otherwise fine. It
 * is the same answer prodex already gives for a Pro sub-mode it cannot apply.
 * Anything else (a menu that would not open, a click that would not land) is a
 * real failure and stays one, so a genuine break is not buried under a warning.
 */
/**
 * The models to name in a model_not_applied warning: the model rows as
 * `pro browser models` reads them (a submenu row by its value), else whatever
 * the menu lookup saw. The lookup's list also carries the effort slider's row,
 * which put "Medium" among the models (measured 2026-10-07).
 */
export function offeredModelLabels(options: readonly ChatGptModelOption[] | undefined, fallback?: readonly string[]): string[] | undefined {
  // A submenu row is named by its value; a radio row's second line is a note
  // ("Leaving on October 14"), so it is named by its label.
  const labels = (options ?? [])
    .map((option) => (option.kind === "submenu" ? option.value || option.label : option.label))
    .filter((label) => label.length > 0);
  return labels.length > 0 ? [...new Set(labels)] : fallback ? [...fallback] : undefined;
}

export function modelSelectionUnavailableWarning(
  requested: string,
  reason: string,
  available?: readonly string[]
): string | undefined {
  if (!/menu item not found|not clickable/i.test(reason)) return undefined;
  const offers = available?.length ? ` It offers: ${available.join(", ")}.` : "";
  // A listed row that refuses the click is a different thing from a model the
  // picker never had, and saying "does not offer X" while listing X two clauses
  // later reads as a bug in prodex. Measured on both surfaces: the model rows
  // carry pointer-events: none and no coordinate reaches them. This only runs
  // once the keyboard walk (selectPickerModelByKeyboard) has also failed.
  if (/not clickable/i.test(reason)) {
    return (
      `model_not_applied: this ChatGPT picker lists "${requested}" but prodex could not choose it: ` +
      `walking the menu with the keyboard did not reach it, and its row cannot be clicked, ` +
      `so the send used whatever the composer already had.${offers} ` +
      'Pick a step with --effort, or clear a saved default with `prodex setup --clear-model`.'
    );
  }
  return (
    `model_not_applied: this ChatGPT picker does not offer "${requested}" as a selectable model, ` +
    `so the send used whatever the composer already had.${offers} ` +
    'Pick an effort with --effort instead, or clear a saved default with `prodex setup --clear-model`.'
  );
}

/**
 * A step the slider does not have.
 *
 * Reported from another machine: that account's picker has no "Pro" step at all
 * - five attempts, the same list every time - so a pinned default of model=Pro
 * became a step request the slider could not satisfy and every plain send died.
 * The picker declining to offer something is not prodex breaking, so it reads
 * the same way the model case does: warn, and let the send go.
 */
/**
 * A pinned default the picker does not offer.
 *
 * This is how prodex broke for someone else: model=Pro was pinned back when Pro
 * was a model, ChatGPT turned it into an effort step and dropped it from some
 * accounts entirely, and every plain send there failed afterwards. The picker
 * knows what it offers, so asking it once - when the default is set - beats
 * finding out on every send for weeks.
 */
/**
 * What a temporary chat costs.
 *
 * Measured: the chat list is byte-identical before and after, which is the
 * point - but the answer arrives without the "(transcript ...)" a normal send
 * reports, because the transcript API does not hold a chat that was never
 * saved. So the answer is read off the page, which is where prodex loses
 * markdown tables and citation urls. Trading fidelity for privacy is a fine
 * trade to offer and a bad one to make silently.
 */
export function temporaryChatWarning(temporary: boolean | undefined): string | undefined {
  if (!temporary) return undefined;
  return (
    "temporary_chat: this chat is not saved, so the answer was read from the page rather than the transcript - " +
    "tables and citation links can be lost - and neither `pro browser recover` nor `--target-url` can reach it later."
  );
}

export function pinnedSelectionWarning(
  pinned: { model?: string; effort?: string },
  offered: readonly string[]
): string | undefined {
  // An unreadable picker is not evidence that the pin is wrong.
  if (offered.length === 0) return undefined;
  const has = (wanted: string): boolean =>
    offered.some((label) => label.trim().toLowerCase() === wanted.trim().toLowerCase());
  // A value prodex already knows to be a slider step needs no listing to
  // vouch for it: the slider shows one step at a time, so a listing that
  // happens to read "Extra High" says nothing about Pro. Warning there was a
  // false alarm about a setting the very next send used successfully, and an
  // alarm that cries about known-good settings is one people learn to skip.
  const knownStep = (wanted: string): boolean => {
    try {
      parseReasoningEffort(wanted);
      return true;
    } catch {
      return false;
    }
  };
  const missing = [pinned.model, pinned.effort].find(
    (wanted) => wanted !== undefined && !has(wanted) && !knownStep(wanted)
  );
  if (missing === undefined) return undefined;
  // Say only what was seen. The picker lists its models, but the effort slider
  // shows one step at a time - reading the others means moving it, which would
  // change the user's setting just to look. So this reports that the pin was not
  // among what the picker LISTED, not that the account cannot provide it.
  return (
    `pinned_selection_check: "${missing}" was not among what the picker listed (${offered.join(", ")}). ` +
    "The effort slider only shows its current step, so a step by that name may still exist. " +
    "If sends start warning that it was not applied, pin one of the listed names or clear it with `prodex setup --clear-model`."
  );
}

export function stepSelectionUnavailableWarning(requested: string | undefined, offered: readonly string[]): string | undefined {
  if (!requested) return undefined;
  // Quote what the page said. The browser that hit this runs in Korean, so the
  // steps come back translated and an English label prodex expected would be
  // useless to the person reading the warning.
  const list = offered.length ? ` It offers: ${offered.join(", ")}.` : "";
  return (
    `step_not_applied: this ChatGPT picker has no "${requested}" step, so the send used the slider's current setting.${list} ` +
    'Pick one of those with --effort, or clear a saved default with `prodex setup --clear-model`.'
  );
}

/**
 * Choose a model row through the menu's roving focus.
 *
 * The rows carry pointer-events: none and sit outside the menu's box, so
 * verifiedClickAt refuses them and .focus() is declined. ArrowDown from the row
 * the menu opens on does reach them, and Enter commits. Doing this BEFORE the
 * slider matters: with the recommended set active the slider walks a short
 * mixed ladder ending at Extra High, and picking the model swaps in that
 * model's own ladder, which continues past it.
 */
async function selectPickerModelByKeyboard(cdp: CdpConnection, candidates: readonly string[]): Promise<boolean> {
  const focused = await cdp.evaluate<{ ok: boolean }>(focusPickerMenuExpression());
  if (!focused?.ok) return false;
  const limit = MENU_KEYBOARD_WALK_LIMIT;
  for (let pressed = 0; ; pressed += 1) {
    const active = await cdp.evaluate<{ role: string | null; label: string } | null>(activeMenuItemExpression());
    const move = menuKeyboardStep({ active, requested: candidates, pressed, limit });
    if (move === "exhausted") return false;
    if (move === "select") {
      await dispatchMenuKey(cdp, "Enter", 13);
      // Committing closes the menu. Waiting for it to finish closing keeps the
      // reopen below from landing mid-animation and toggling it shut again.
      await waitForExpressionTrue(cdp, pickerClosedExpression(), 3_000);
      return true;
    }
    await dispatchMenuKey(cdp, "ArrowDown", 40);
    await sleep(140);
  }
}

async function dispatchMenuKey(cdp: CdpConnection, key: string, code: number): Promise<void> {
  for (const type of ["keyDown", "keyUp"] as const) {
    await cdp.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
  }
}

async function selectPickerModel(cdp: CdpConnection, requested: string, warnings: string[] = []): Promise<void> {
  if (await selectPickerModelByKeyboard(cdp, [requested])) return;
  const hit = await cdp.evaluate<RectHit>(menuItemRectExpression(requested));
  if (!hit.ok || hit.x === undefined || hit.y === undefined) {
    let models: ChatGptModelOption[] | undefined;
    try {
      models = await cdp.evaluate<ChatGptModelOption[]>(modelMenuOptionsExpression());
    } catch (error) {
      if (cdpCommandTimedOut(error)) throw error;
    }
    const unavailable = modelSelectionUnavailableWarning(requested, hit.reason ?? "", offeredModelLabels(models, hit.available));
    if (unavailable) {
      warnings.push(unavailable);
      return;
    }
    throw new Error(hit.reason ?? `ChatGPT's model picker has no "${requested}" model.`);
  }
  const view = await cdp.evaluate<RectHit & { needed?: boolean }>(pickerModelViewToggleExpression(requested));
  if (view.needed && view.ok && view.x !== undefined && view.y !== undefined) {
    await verifiedClickAt(cdp, view.x, view.y, "the picker's model list");
    await sleep(400);
  }
  await verifiedClickWithRetry(cdp, () => cdp.evaluate<RectHit>(menuItemRectExpression(requested)), requested);
}

/**
 * Make sure the composer picker is open, reopening it if it is not.
 *
 * Committing a model row closes the menu, and the slider lives inside it - so
 * without this the step that follows reported "the picker did not expose its
 * power slider" on a picker that was simply shut.
 */
/**
 * How to apply the stored Chat-surface preference on a page that renders no
 * surface toggle at all.
 *
 * Reloading in place is the only option for a send that has to stay where it
 * is - a pinned thread, a continuation. On a project home it is the wrong one:
 * a hard load of one comes back as ChatGPT's error page (measured on two
 * projects), which leaves the send on a document with no sidebar, and the
 * project step then reports the project missing from a sidebar that was never
 * drawn. A send that is going to navigate anyway takes the root, which loads.
 */
export function chatSurfaceRecoveryPlan(input: { href: string; mayLeaveCurrentPage: boolean }): "reload" | "fresh-root" {
  const onProjectPage = /^https:\/\/chatgpt\.com\/g\/g-p-/.test(input.href);
  return input.mayLeaveCurrentPage && onProjectPage ? "fresh-root" : "reload";
}

/**
 * Put the browser back on ChatGPT's Chat surface when it has drifted onto Work.
 *
 * The two have different pickers - Work's offers no Pro at all - and nothing on
 * the page announces which one is live, so a drifted browser silently drives
 * the wrong picker. Returns a warning to carry to the caller when it moved.
 */
async function ensureChatSurface(cdp: CdpConnection, options: { mayLeaveCurrentPage: boolean }): Promise<string | undefined> {
  const read = async (): Promise<{ surfaces?: { label: string; checked: boolean }[]; storedMode?: string } | undefined> => {
    try {
      return await cdp.evaluate(chatSurfaceProbeExpression());
    } catch (error) {
      // A stalled tab is the send failing, not the surface being unknown. This
      // probe is the first command of most sends, and swallowing its timeout
      // left the next command to report a closed socket with no cause.
      if (cdpCommandTimedOut(error)) throw error;
      return undefined;
    }
  };
  const settled = (probe: Awaited<ReturnType<typeof read>>): "already-chat" | "switch-to-chat" | "unknown" =>
    probe
      ? chatSurfaceState({
          ...(probe.storedMode !== undefined ? { storedMode: probe.storedMode } : {}),
          surfaces: probe.surfaces ?? []
        })
      : "unknown";

  if (settled(await read()) !== "switch-to-chat") return undefined;
  const note = "ChatGPT was on its Work surface, whose picker offers different models and no Pro. Switched back to Chat.";
  // Confirm the surface actually flipped rather than trusting a click. It took
  // seconds to re-render when measured, and returning early meant the picker
  // read straight afterwards was still Work's.
  const confirm = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < CHAT_SURFACE_SETTLE_ATTEMPTS; attempt += 1) {
      await sleep(700);
      const probe = await read();
      // A probe that cannot be read at all is a connection that is gone; the
      // remaining attempts would each wait out a full command timeout for the
      // same answer.
      if (!probe) return false;
      if (settled(probe) === "already-chat") return true;
    }
    return false;
  };

  try {
    const chat = await cdp.evaluate<RectHit>(chatSurfaceToggleRectExpression());
    if (chat?.ok && chat.x !== undefined && chat.y !== undefined) {
      await verifiedClickAt(cdp, chat.x, chat.y, "Chat surface toggle");
      if (await confirm()) return note;
    }
  } catch (error) {
    if (cdpCommandTimedOut(error)) throw error;
    // reported below
  }
  return "ChatGPT is on its Work surface, whose picker offers different models and no Pro, and it could not be switched back to Chat.";
}

async function ensurePickerOpen(cdp: CdpConnection): Promise<boolean> {
  // The slider, not the menu, is what the caller needs - and an open menu that
  // has not painted its slider yet looks identical to one that has.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await cdp.evaluate<boolean>(powerSliderPresentExpression())) return true;
    if (!await waitForExpressionTrue(cdp, pickerClosedExpression(), 1_500)) return false;
    const button = await cdp.evaluate<RectHit>(modelButtonRectExpression());
    if (!button.ok || button.x === undefined || button.y === undefined) return false;
    await verifiedClickAt(cdp, button.x, button.y, "model selector", true);
    if (await waitForExpressionTrue(cdp, powerSliderPresentExpression(), MENU_OPEN_TIMEOUT_MS)) return true;
  }
  return false;
}

async function selectPowerStep(cdp: CdpConnection, requested: string): Promise<{ effort?: string | null }> {
  // The menu paints a moment after it opens, and on a page that has just been
  // built - a project created seconds ago - that moment is longer. Failing the
  // whole send on the first empty look cost a real consult its answer, so give
  // the slider a few beats to appear.
  let focused = await cdp.evaluate<{ ok: boolean; reason?: string }>(focusPowerSliderExpression());
  for (let attempt = 0; attempt < POWER_SLIDER_APPEAR_ATTEMPTS && !focused?.ok; attempt += 1) {
    await sleep(600);
    focused = await cdp.evaluate<{ ok: boolean; reason?: string }>(focusPowerSliderExpression());
  }
  if (!focused?.ok) {
    throw new Error(
      focused?.reason ??
        "ChatGPT's model picker did not expose its power slider, so the requested model/effort could not be selected."
    );
  }
  let state = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
  for (let attempt = 0; attempt < POWER_SLIDER_APPEAR_ATTEMPTS && !state?.ok; attempt += 1) {
    await sleep(600);
    state = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
  }
  if (!state?.ok) throw new Error(state?.reason ?? "Could not read ChatGPT's power slider");
  const steps = (state.max ?? 4) - (state.min ?? 0) + 1;
  let presses = 0;
  let swallowed = 0;
  let everMoved = false;
  while (presses <= steps * 2) {
    if (state.effort && powerLabelMatches(requested, state.effort)) return { effort: state.effort };
    // Walk upward first, then back down: the labels are ordered, but their
    // exact set can change, so this never assumes a fixed index for a name.
    const atTop = (state.position ?? 0) >= (state.max ?? 4);
    const key: "ArrowLeft" | "ArrowRight" = presses < steps && !atTop ? "ArrowRight" : "ArrowLeft";
    const before = state.position ?? 0;
    await dispatchArrowKey(cdp, key);
    await sleep(400);
    state = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
    if (!state?.ok) throw new Error(state?.reason ?? "Could not read ChatGPT's power slider");
    const outcome = sliderPressOutcome({
      before,
      after: state.position ?? before,
      key,
      ...(state.min !== undefined ? { min: state.min } : {}),
      ...(state.max !== undefined ? { max: state.max } : {})
    });
    if (outcome === "swallowed") {
      // Focus succeeded but the press did nothing with room to move: the
      // handler is not attached yet. Two consults were blocked with "has no
      // Pro step. It showed: Instant, 1 of 5" after ten such presses, and a
      // build that treats that as the picker declining would send at Instant
      // instead. Wait for the handler rather than counting the press.
      swallowed += 1;
      if (swallowed <= POWER_SLIDER_SWALLOWED_PRESS_RETRIES) {
        await sleep(600);
        continue;
      }
      break;
    }
    if (outcome === "moved") everMoved = true;
    presses += 1;
  }
  if (!everMoved) {
    throw new Error(
      `ChatGPT's power slider did not respond to arrow keys: it stayed at "${state.effort ?? "?"}" ` +
        `(${(state.position ?? 0) + 1} of ${(state.max ?? 4) + 1}) while the picker was still hydrating, ` +
        `so the "${requested}" step could not be reached.`
    );
  }
  const available = (state.lines ?? []).join(" / ");
  throw new Error(`ChatGPT's model picker has no "${requested}" step. It showed: ${available}`);
}

/**
 * The slider walk, with one more try when the first found a slider that
 * ignored every press: by then the handler has had seconds to attach.
 */
async function selectPowerStepWithGrace(cdp: CdpConnection, requested: string): Promise<{ effort?: string | null }> {
  try {
    return await selectPowerStep(cdp, requested);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!sliderDidNotRespond(message)) throw error;
    await sleep(1_500);
    if (!(await ensurePickerOpen(cdp))) throw error;
    return await selectPowerStep(cdp, requested);
  }
}

async function dispatchArrowKey(cdp: CdpConnection, key: "ArrowLeft" | "ArrowRight"): Promise<void> {
  const code = key;
  const virtualKey = key === "ArrowLeft" ? 37 : 39;
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: virtualKey });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: virtualKey });
}

export interface SliderWalk {
  /** Presses of ArrowLeft to reach the bottom step. */
  toBottom: number;
  /** Presses of ArrowRight to read every step from there. */
  climb: number;
  /** Presses of ArrowLeft to put the slider back where it was found. */
  back: number;
}

/**
 * How to read every step of the slider and leave it as it was.
 *
 * The control shows one step at a time, and that single visible label was all
 * `pro browser models` ever reported - which is how a machine on this same
 * account concluded "Pro does not exist here" from five listings that each read
 * Instant / GPT-5.6 Sol / GPT-5.5, with the slider parked on Instant every
 * time. Seeing the rest means walking it, and walking someone's setting is only
 * acceptable if it is put back, so the plan always ends where it started.
 *
 * Refuses bounds that do not look like this control, so a misread never becomes
 * thousands of keystrokes in someone's browser.
 */
export function sliderWalkPlan(state: { position?: number; min?: number; max?: number }): SliderWalk | undefined {
  const { position, min, max } = state;
  if (!Number.isInteger(position) || !Number.isInteger(min) || !Number.isInteger(max)) return undefined;
  const steps = (max as number) - (min as number);
  if (steps < 1 || steps > 12) return undefined;
  if ((position as number) < (min as number) || (position as number) > (max as number)) return undefined;
  const offset = (position as number) - (min as number);
  return { toBottom: offset, climb: steps, back: offset };
}

async function selectModelReasoning(
  cdp: CdpConnection,
  options: Pick<SendChatGptPromptOptions, "model" | "proMode" | "effort" | "allowSelectionFallback">,
  selectionWarnings: string[] = [],
  selectionEvidence: { effort?: string } = {}
): Promise<void> {
  if (!options.model && !options.proMode && !options.effort) return;
  // --pro-mode selects a Pro sub-mode, so it is meaningless with a non-Pro
  // --model. Fail loudly instead of silently dropping the requested sub-mode.
  if (options.proMode && options.model && !/pro/i.test(options.model)) {
    throw new Error(`--pro-mode applies to the Pro model, but --model is "${options.model}". Drop --model (or set --model Pro) to choose a Pro sub-mode.`);
  }
  // An already-open Radix menu can aria-hide the background composer. Observe
  // that state before resolving its trigger; resolving first would reject the
  // hidden trigger even though the requested picker is already usable.
  const alreadyOpen = await cdp.evaluate<boolean>(menuOpenExpression());
  // Poll for the model selector button rather than checking once when the menu
  // is closed: right after a new-chat navigation the composer form (and the
  // selector inside it) has not finished rendering yet, so a single check
  // throws "model selector button not found" even though the button appears a
  // moment later.
  //
  // Four seconds was not enough for the case this browser exists for: two
  // agents sending one after the other. Measured - a send that started two
  // seconds behind another, queued on the lock, and entered a page the first
  // one had only just finished with, failed here once in three attempts while
  // the same pattern succeeded either side of it. The neighbouring waits for
  // the same kind of render already allow six to eight.
  let button: RectHit = { ok: false };
  if (!alreadyOpen) {
    // Over 8 s on back-to-back sends with the host at load average 24-44
    // (2026-10-06): a real consult was refused here as composer_not_ready.
    const buttonDeadline = Date.now() + COMPOSER_RENDER_TIMEOUT_MS;
    for (;;) {
      button = await cdp.evaluate<RectHit>(modelButtonRectExpression());
      if (button.ok && button.x !== undefined && button.y !== undefined) break;
      if (Date.now() >= buttonDeadline) break;
      await sleep(200);
    }
    if (!button.ok || button.x === undefined || button.y === undefined) {
      throw new ChatGptBrowserBlockerError(chatGptComposerNotReadyBlocker(button.reason));
    }
  }
  // Skip the menu entirely when the picker already shows the requested model:
  // it is the same end state, and it survives ChatGPT reshuffling the menu
  // (which it did - the models moved behind a "Model" submenu and every
  // --model Pro send started failing).
  if (!alreadyOpen && options.model && !options.proMode && !options.effort && modelButtonAlreadyShows(options.model, button.label)) {
    return;
  }
  try {
    // The hover-verified click can be transiently refused right after a page
    // transition (measured live: the just-closed create-project modal's
    // overlay still covered the selector for a beat, and one refusal aborted
    // the whole send). Retry briefly with FRESH coordinates; a persistent
    // cover still fails with the refusal message.
    const clickDeadline = Date.now() + 5_000;
    // Clicking the trigger TOGGLES the picker, so clicking one that is already
    // open shuts it and the next step reports "power slider not found" about a
    // control that was on screen a moment earlier.
    for (; !alreadyOpen; ) {
      try {
        await verifiedClickAt(cdp, button.x!, button.y!, "model selector", true);
        break;
      } catch (error) {
        if (Date.now() >= clickDeadline || !/Refusing to click/.test(error instanceof Error ? error.message : String(error))) throw error;
        await sleep(700);
        const fresh = await cdp.evaluate<RectHit>(modelButtonRectExpression());
        if (fresh.ok && fresh.x !== undefined && fresh.y !== undefined) button = fresh;
      }
    }
    const opened = await waitForModelMenu(cdp);
    if (!opened) throw new Error("ChatGPT model menu did not open after clicking the selector");

    // Current ChatGPT: one power slider (Instant/Medium/High/Extra High/Pro on
    // GPT-5.6 Sol) instead of a model radio list, so "Pro" is the top EFFORT.
    // Drive it when it is there and fall through to the legacy radio path when
    // it is not, so both UI generations work.
    let sliderState = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
    if (!sliderState?.ok && await waitForExpressionTrue(cdp, powerSliderPresentExpression(), MENU_OPEN_TIMEOUT_MS)) {
      // The container and model rows can paint before the effort control.
      // Do not toggle an already-open menu or guess that this is the old UI.
      sliderState = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
    }
    if (sliderState?.ok) {
      // The slider is the EFFORT control and the models are radios beside it.
      // Sending a model name into the slider made it walk every step looking
      // for one it could never be.
      const plan = pickerSelectionPlan({
        ...(options.model !== undefined ? { model: options.model } : {}),
        ...(options.effort !== undefined ? { effort: options.effort } : {})
      });
      if (plan.warning) selectionWarnings.push(plan.warning);
      // The model goes first: choosing it replaces the ladder the slider walks,
      // so a step picked before it would be a step of the old ladder.
      if (plan.modelLabel) {
        await selectPickerModel(cdp, plan.modelLabel, selectionWarnings);
      }
      if (plan.sliderLabel) {
        // Committing the model closed the menu; the slider is inside it.
        if (!(await ensurePickerOpen(cdp))) {
          throw new Error("ChatGPT's model picker would not reopen after the model was chosen.");
        }
        try {
          const reached = await selectPowerStepWithGrace(cdp, plan.sliderLabel);
          if (reached.effort) selectionEvidence.effort = reached.effort;
        } catch (error) {
          // Only "this slider has no such step" is the picker declining. A
          // slider that will not open, or will not move - the hydrating case,
          // which reads as "did not respond to arrow keys" - is a real
          // failure, and must not turn into a send at whatever step it was on.
          const message = error instanceof Error ? error.message : String(error);
          const noSuchStep = /has no "[^"]*" step/.test(message);
          if (!noSuchStep) throw error;
          // Asking for a step is a contract. Sending at whatever the slider
          // happened to be on is not a lesser version of that contract, it is
          // a different answer that the caller cannot use: measured, a Pro
          // request came back from gpt-5-6-thinking after minutes of waiting
          // and was thrown away. A caller that would rather have any answer
          // says so with --allow-model-fallback.
          if (!options.allowSelectionFallback) throw error;
          const offered = /It showed: (.*)$/.exec(message)?.[1]?.split(" / ").map((part) => part.trim()) ?? [];
          selectionWarnings.push(stepSelectionUnavailableWarning(plan.sliderLabel, offered)!);
        }
      }
      // This branch cannot honour a sub-mode, and used to return without
      // saying so - the caller got a clean receipt for a 확장 it never got.
      const proModeWarning = proModeNotAppliedWarning(options.proMode, sliderState.effort ?? undefined);
      if (proModeWarning) selectionWarnings.push(proModeWarning);
      await dispatchEscapeKey(cdp);
      return;
    }

    const wantsProMode = Boolean(options.proMode) && (!options.model || /pro/i.test(options.model));
    if (wantsProMode && options.proMode) {
      // Open the Pro sub-mode submenu via the chevron, then pick 기본/확장.
      // Forward-compat first: docs say Pro Standard/Extended persist, but this
      // browser's picker may not render the affordance yet (staged rollout).
      // Radix submenus open on ArrowRight from the focused row - keyboard is
      // sturdier than a hover-revealed chevron when the flag lands.
      const subLabelsForProbe = PRO_MODE_SUBMENU_LABELS[options.proMode];
      const proRow = await cdp.evaluate<RectHit>(proRadioRectExpression());
      if (proRow.ok && proRow.x !== undefined && proRow.y !== undefined) {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: proRow.x, y: proRow.y });
        await sleep(200);
        await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
        const subViaKeyboard = await waitForExpressionTrue(cdp, menuItemPresentExpression(subLabelsForProbe), 1_500);
        if (subViaKeyboard) {
          const subHit = await cdp.evaluate<RectHit>(submenuItemRectExpression(subLabelsForProbe));
          if (subHit.ok && subHit.x !== undefined && subHit.y !== undefined) {
            await verifiedClickWithRetry(cdp, () => cdp.evaluate<RectHit>(submenuItemRectExpression(subLabelsForProbe)), subLabelsForProbe[0]);
            await assertSelectionCommitted(cdp, subLabelsForProbe[0]);
            return;
          }
        }
      }
      const expander = await cdp.evaluate<RectHit>(proSubmenuExpanderRectExpression());
      if (!expander.ok || expander.x === undefined || expander.y === undefined) {
        // Only the expander-specific miss means "the 2026-07 update removed the
        // submenu"; other reasons (no Pro entry on a Plus plan, menu not open)
        // must surface verbatim or the guidance sends users to a --model Pro
        // that fails the same way.
        if (expander.reason && expander.reason !== "Pro sub-mode expander not found next to Pro") {
          throw new Error(expander.reason);
        }
        // The saved setup default injects pro_mode into plain asks, so the user
        // may never have typed --pro-mode - name the clear command too.
        throw new Error(
          "This ChatGPT UI does not expose Pro sub-modes yet (staged rollout: Pro Standard/Extended exist per OpenAI docs and may already show in another browser, but this picker renders Pro as a single row - keyboard and hover probes both came up empty). Use --model Pro here for now and retry --pro-mode after the UI updates. If this ask did not pass --pro-mode, a saved default is injecting it: run `prodex setup --clear-pro-mode`."
        );
      }
      await verifiedClickWithRetry(cdp, () => cdp.evaluate<RectHit>(proSubmenuExpanderRectExpression()), "Pro sub-mode expander");
      const subLabels = PRO_MODE_SUBMENU_LABELS[options.proMode];
      const subVisible = await waitForExpressionTrue(cdp, menuItemPresentExpression(subLabels), MENU_OPEN_TIMEOUT_MS);
      if (!subVisible) throw new Error(`ChatGPT Pro sub-mode not found: ${subLabels.join(" / ")}`);
      const sub = await cdp.evaluate<RectHit>(submenuItemRectExpression(subLabels));
      if (!sub.ok || sub.x === undefined || sub.y === undefined) {
        throw new Error(sub.reason ?? `ChatGPT Pro sub-mode not clickable: ${subLabels.join(" / ")}`);
      }
      await verifiedClickWithRetry(cdp, () => cdp.evaluate<RectHit>(submenuItemRectExpression(subLabels)), subLabels[0]);
      await assertSelectionCommitted(cdp, subLabels[0]);
      return;
    }

    const primaryLabel = options.model ?? options.effort;
    if (!primaryLabel) {
      await dispatchEscapeKey(cdp);
      return;
    }

    // --model Pro without a sub-mode: the Pro radio's label carries the active
    // sub-mode, so exact-label lookup would miss it.
    if (options.model && /^pro$/i.test(options.model)) {
      const proRadio = await cdp.evaluate<RectHit>(proRadioRectExpression());
      if (!proRadio.ok || proRadio.x === undefined || proRadio.y === undefined) {
        throw new Error(proRadio.reason ?? "Pro option not found in the model menu");
      }
      await verifiedClickWithRetry(cdp, () => cdp.evaluate<RectHit>(proRadioRectExpression()), "Pro");
      await assertSelectionCommitted(cdp, "Pro");
      return;
    }

    // A user-supplied model name is matched verbatim; efforts match any of the
    // per-locale labels for the canonical value.
    const primaryCandidates = options.model ? [options.model] : EFFORT_MENU_LABELS[options.effort as ChatGptReasoningEffort];
    const primary = await cdp.evaluate<RectHit>(menuItemRectExpression(primaryCandidates));
    if (!primary.ok || primary.x === undefined || primary.y === undefined) {
      throw new Error(`ChatGPT model/effort option not found: ${primaryLabel}${primary.available ? ` (available: ${primary.available.join(", ")})` : ""}`);
    }
    if (primary.role === "menuitem" && primary.haspopup === "menu") {
      throw new Error(
        `ChatGPT model "${primaryLabel}" opens a submenu of variants instead of committing; selecting it is not supported yet. Supported today: reasoning efforts (--effort) and --model Pro.`
      );
    }
    await verifiedClickWithRetry(cdp, () => cdp.evaluate<RectHit>(menuItemRectExpression(primaryCandidates)), primaryLabel);
    await assertSelectionCommitted(cdp, primaryLabel);
  } catch (error) {
    // Leave the user's screen clean: back out of any open menu before rethrowing.
    try {
      await dispatchEscapeKey(cdp);
      await sleep(150);
      await dispatchEscapeKey(cdp);
    } catch {
      // best effort only
    }
    throw error;
  }
}

export function newProjectButtonRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    const el =
      document.querySelector('button[aria-label="새 프로젝트"],button[aria-label="New project"]') ||
      [...document.querySelectorAll('button,[role="button"]')].find((b) =>
        /새 프로젝트|new project/i.test(((b.textContent || "") + (b.getAttribute("aria-label") || "")).trim())
      );
    if (!el) return { ok: false, reason: "new-project button not found in the sidebar" };
    return clickPoint(el);
  })()`;
}

// The new-project popover has a single visible text input for the name;
// creation is committed by pressing Enter (there is no dedicated create button).
const VISIBLE_TEXT_INPUT_FINDER = `
    const findNameInput = () =>
      [...document.querySelectorAll('input[type="text"]')].find((i) => {
        const r = i.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });`;

export function newProjectNameInputRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}${VISIBLE_TEXT_INPUT_FINDER}
    const input = findNameInput();
    if (!input) return { ok: false, reason: "new-project name input did not appear" };
    return clickPoint(input);
  })()`;
}

export function newProjectNameInputVisibleExpression(): string {
  return `(() => {${VISIBLE_TEXT_INPUT_FINDER}
    return Boolean(findNameInput());
  })()`;
}

function newProjectNameInputValueExpression(): string {
  return `(() => {${VISIBLE_TEXT_INPUT_FINDER}
    const input = findNameInput();
    return input ? input.value : null;
  })()`;
}

async function dispatchEnterKey(cdp: CdpConnection): Promise<void> {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
}

// Creates a project in the user's real ChatGPT account: sidebar 새 프로젝트 →
// type the name into the popover input → Enter → wait for navigation into the
// new project. Backs out with Escape on any failure.
async function createChatGptProject(cdp: CdpConnection, name: string): Promise<void> {
  const hrefBefore = await cdp.evaluate<string>("location.href");
  const button = await cdp.evaluate<RectHit>(newProjectButtonRectExpression());
  if (!button.ok || button.x === undefined || button.y === undefined) {
    throw new Error(button.reason ?? "new-project button not found in the sidebar");
  }
  try {
    await verifiedClickAt(cdp, button.x, button.y, "새 프로젝트");
    const inputVisible = await waitForExpressionTrue(cdp, newProjectNameInputVisibleExpression(), MENU_OPEN_TIMEOUT_MS);
    if (!inputVisible) throw new Error("new-project name input did not appear");
    const input = await cdp.evaluate<RectHit>(newProjectNameInputRectExpression());
    if (!input.ok || input.x === undefined || input.y === undefined) {
      throw new Error(input.reason ?? "new-project name input is not clickable");
    }
    await verifiedClickAt(cdp, input.x, input.y, "project name input");
    await sleep(150);
    await cdp.send("Input.insertText", { text: name });
    await sleep(150);
    const typed = await cdp.evaluate<string | null>(newProjectNameInputValueExpression());
    if (typed !== name) {
      throw new Error(`could not type the project name into the new-project input (saw: ${typed === null ? "no input" : JSON.stringify(typed)})`);
    }
    await dispatchEnterKey(cdp);
    const navigated = await waitForExpressionTrue(
      cdp,
      `location.href !== ${JSON.stringify(hrefBefore)}`,
      PROJECT_NAVIGATION_TIMEOUT_MS
    );
    if (!navigated) throw new Error(`Creating project "${name}" did not navigate into the new project`);
    const composerReady = await waitForExpressionTrue(
      cdp,
      `Boolean(document.querySelector('#prompt-textarea,[contenteditable="true"],textarea'))`,
      PROJECT_NAVIGATION_TIMEOUT_MS
    );
    if (!composerReady) throw new Error(`ChatGPT composer did not appear after creating project "${name}"`);
  } catch (error) {
    try {
      await dispatchEscapeKey(cdp);
      await sleep(150);
      await dispatchEscapeKey(cdp);
    } catch {
      // best effort only
    }
    throw error;
  }
}

/** The placeholder of the composer the send will actually type into. */
/**
 * Read the label the composer carries, wherever it keeps it.
 *
 * Measured live on a project home: the editor prodex types into is the
 * contenteditable div, and it carries the label ONLY as `aria-label` -
 * `data-placeholder` is null on it. The 0x0 textarea beside it does carry
 * `placeholder`, but the composer finder rejects that one on size, exactly as
 * it should. Reading a single attribute meant the label was there and prodex
 * could not see it, so every project send refused with "the placeholder could
 * not be read" - the fail-closed branch doing its job on a page that was fine.
 */
export function composerProjectBindingExpression(): string {
  return `(() => {${composerExpressionHelpers()}
    const node = findChatGptComposerCandidate();
    if (!node) return { found: false };
    const label =
      node.getAttribute("data-placeholder") ||
      node.getAttribute("placeholder") ||
      node.getAttribute("aria-label") ||
      "";
    return { found: true, placeholder: label };
  })()`;
}

/**
 * Wait for the composer to belong to the project we just entered.
 *
 * The binding arrives with the project page rather than with the URL, so this
 * polls rather than reading once. A composer that never appears, or one whose
 * placeholder cannot be read, comes back "unknown" - which the caller treats
 * as a failure, so this must not report it lightly.
 */
async function waitForComposerProjectBinding(
  cdp: CdpConnection,
  project: string,
  timeoutMs: number
): Promise<"bound" | "elsewhere" | "unknown"> {
  const deadline = Date.now() + timeoutMs;
  let verdict: "bound" | "elsewhere" | "unknown" = "unknown";
  for (;;) {
    let read: { found: boolean; placeholder?: string };
    try {
      read = await cdp.evaluate<{ found: boolean; placeholder?: string }>(composerProjectBindingExpression());
    } catch (error) {
      // A read that lands between documents answers about neither, and the next
      // poll lands on the new one. A command timeout is a different thing: the
      // tab stopped answering, and swallowing it spent this whole budget and
      // the recovery's before refusing with "the placeholder could not be
      // read" - a binding failure reported for a browser that was gone.
      if (cdpCommandTimedOut(error)) throw error;
      read = { found: false };
    }
    if (read.found) {
      const sample = composerProjectBinding({
        ...(read.placeholder !== undefined ? { placeholder: read.placeholder } : {}),
        projectName: project
      });
      if (sample === "bound") return sample;
      // Keep the worse reading. A composer seen belonging somewhere else stays
      // evidence of that even if the next sample lands mid-render with no
      // placeholder to read - overwriting it turned a known wrong destination
      // into an unknown one, which reads like the softer failure it is not.
      if (sample === "elsewhere" || verdict === "unknown") verdict = sample;
    }
    if (Date.now() >= deadline) return verdict;
    await sleep(250);
  }
}

// Enter an EXISTING project by clicking its sidebar row. Leaves the tab on
// that project's page; whether the composer came with it is the caller's
// question, not this one's.
async function navigateToExistingProject(cdp: CdpConnection, project: string): Promise<void> {
  const hrefBefore = await cdp.evaluate<string>("location.href");
  const hit = await findSidebarProjectRow(cdp, project);
  if (!hit.ok || hit.x === undefined || hit.y === undefined) {
    const detail = hit.reason && hit.reason !== "project not found in sidebar" ? ` (${hit.reason})` : "";
    throw new Error(
      `ChatGPT project not found in sidebar: ${project}${detail} List the visible names with \`prodex pro browser projects\`.`
    );
  }
  await verifiedClickWithRetry(cdp, () => locateProjectNavigationTarget(cdp, project), `project ${project}`);
  const navigated = await waitForExpressionTrue(
    cdp,
    `location.href !== ${JSON.stringify(hrefBefore)}`,
    PROJECT_NAVIGATION_TIMEOUT_MS
  );
  if (!navigated) {
    // The href staying put is fine ONLY when the tab was already on THIS
    // project's home. Requiring the requested project's name in the page title
    // or heading (both carry it, measured live) prevents a stalled cross-
    // project navigation from being accepted while still inside the OLD
    // project - which would silently send the prompt into the wrong project.
    const alreadyInRequestedProject = await cdp.evaluate<boolean>(
      `(() => {
        if (!/^https:\\/\\/chatgpt\\.com\\/g\\/g-p-/.test(location.href)) return false;
        const name = ${JSON.stringify(project)}.toLowerCase();
        // Case-insensitive EQUALITY (not substring): matches the case-insensitive
        // sidebar-row lookup (so "codex" is accepted while sitting on "Codex"),
        // but a stalled cross-project navigation must NOT be accepted just because
        // the current project's name CONTAINS the requested one (e.g. "Research
        // Lab" while "Research" was requested) - that would send into the wrong
        // project.
        if ((document.title || "").trim().toLowerCase() === name) return true;
        return [...document.querySelectorAll('h1,[role="heading"]')].some((h) => (h.innerText || "").trim().toLowerCase() === name);
      })()`
    );
    if (!alreadyInRequestedProject) {
      throw new Error(
        `Clicking project "${project}" did not navigate the visible tab. If the tab is already inside this project, omit --project and retry.`
      );
    }
  }
}

/**
 * The refusal to post into a project prodex cannot confirm, as a blocker.
 *
 * It used to be a plain Error whose English prose a regex in the CLI matched to
 * recover the code - so the difference between "the composer belongs elsewhere"
 * and "the browser stopped answering" survived only as a sentence, and a
 * reworded message would have quietly become an unclassified send failure. The
 * wording still carries the phrase the classifier keys on, because older
 * senders and other paths still reach it as text.
 *
 * The project it OFFERED instead is deliberately absent: naming it would put
 * another project's name in a persisted record, which redaction covers only for
 * the ones this send asked for.
 */
export function projectNotBoundBlocker(input: {
  project: string;
  reason: "elsewhere" | "unknown" | "drifted";
  recoveryNote?: string;
}): NonNullable<ChatGptBrowserStatus["blocker"]> {
  const detail =
    input.reason === "elsewhere"
      ? "after entering it, the composer still offers a chat that belongs somewhere else"
      : input.reason === "unknown"
        ? "after entering it, the composer's placeholder could not be read, so where the prompt would land is unknown"
        : "it read as this project's after entering it and no longer does";
  return {
    code: "project_not_bound",
    message:
      `ChatGPT composer did not bind to project "${input.project}": ${detail}, so nothing was sent.` +
      (input.recoveryNote ?? ""),
    retryable: true,
    next_step:
      "Nothing was sent, so nothing landed in the wrong project. Retry - the composer normally binds on the next navigation - " +
      "or open the project once in the visible browser and send again."
  };
}

/**
 * The project name the composer has to agree with before anything is typed,
 * or undefined for a send that pins no project.
 *
 * A project the send just created is exactly as able to post into the wrong
 * place as one it navigated to - the create flow leaves the tab on a project
 * home like any other - so both answer here, and the binding gate reads this
 * rather than the pinned name alone.
 */
export function composerBindingTarget(options: { project?: string; projectNew?: string }): string | undefined {
  return options.projectNew ?? options.project;
}

/**
 * Put the tab in the project this send is for, and refuse unless the composer
 * agrees that is where it posts.
 *
 * Both ways in share the gate. A project prodex just created is no safer than
 * one it navigated to: the create flow waits for A composer, and the composer
 * that answers can still be the one the tab arrived with - the same silent
 * wrong-project send, with the new project's name in the receipt.
 */
async function selectProject(
  cdp: CdpConnection,
  options: Pick<SendChatGptPromptOptions, "project" | "projectNew">
): Promise<string | undefined> {
  const wanted = composerBindingTarget(options);
  if (!wanted) return undefined;
  if (options.projectNew) await createChatGptProject(cdp, options.projectNew);
  // Clicking the sidebar row when the composer already belongs to this project
  // is work that can only fail. Measured: a send into the project the tab was
  // already sitting in refused with "another element covers its click point" -
  // a promotional banner over the sidebar - on a page that was ready to accept
  // the prompt. The read below is the same evidence the gate accepts, so a
  // composer that already answers with this project needs no navigation.
  else if ((await waitForComposerProjectBinding(cdp, options.project!, 0)) !== "bound") {
    await navigateToExistingProject(cdp, options.project!);
  }
  // A sidebar SPA navigation moves the URL to the target project while the
  // composer can stay bound to the PREVIOUS project's conversation target, so
  // the send silently creates the thread in the OLD project (reproduced live
  // via PRODEX_DEBUG_SEND: baseline URL on the requested project, yet the
  // prompt posted into the project the tab came from).
  //
  // Hard-reloading the project home used to rebind it, and that stopped
  // working: measured on two different projects, EVERY hard load of a project
  // home - Page.reload and location.assign alike - comes back as ChatGPT's
  // error page with no composer, while the sidebar navigation that got us
  // here renders in under two seconds. So read the binding instead of forcing
  // it - the composer says which project it posts into.
  //
  // Read on every path in. A URL that never moved is not proof about the
  // composer either: the route and the title can already be this project's
  // while the composer still belongs to the thread the tab was left on, and
  // that path used to skip this check entirely - as did creating a project,
  // which reached the send with nothing checked at all.
  let binding = await waitForComposerProjectBinding(cdp, wanted, PROJECT_NAVIGATION_TIMEOUT_MS);
  let recoveryNote = "";
  if (binding !== "bound") {
    // The one recovery that cannot inherit a stale binding, and the only one
    // still available: a fresh document - the site root loads fine, unlike a
    // project home - and then the same sidebar navigation over again.
    try {
      await openFreshChatGptHome(cdp);
      await verifiedClickWithRetry(
        cdp,
        () => locateProjectNavigationTarget(cdp, wanted),
        `project ${wanted}`
      );
      // The click's navigation has to land before the placeholder means
      // anything; read on the page we came from, it answers about the wrong
      // document.
      const entered = await waitForExpressionTrue(cdp, `/\\/g\\/g-p-/.test(location.href)`, PROJECT_NAVIGATION_TIMEOUT_MS);
      if (!entered) throw new Error("the sidebar click did not reach a project page");
      binding = await waitForComposerProjectBinding(cdp, wanted, PROJECT_NAVIGATION_TIMEOUT_MS);
    } catch (recoveryError) {
      // Dropping why the recovery failed would leave the refusal below saying
      // only that the binding is still wrong, which is the less useful half.
      recoveryNote = ` Recovery failed: ${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`;
    }
  }
  if (binding !== "bound") {
    // Refuse on "unknown" as well as "elsewhere". A placeholder prodex cannot
    // read is not evidence that the composer is this project's, and what it
    // guards against - a prompt posted into another project, recorded under
    // the requested one - costs far more than a send the caller can retry.
    throw new ChatGptBrowserBlockerError(
      projectNotBoundBlocker({
        project: wanted,
        reason: binding,
        ...(recoveryNote ? { recoveryNote } : {})
      })
    );
  }
  const composerReady = await waitForExpressionTrue(
    cdp,
    `Boolean(document.querySelector('#prompt-textarea,[contenteditable="true"],textarea'))`,
    PROJECT_NAVIGATION_TIMEOUT_MS
  );
  if (!composerReady) {
    throw new Error(`ChatGPT composer did not appear after entering project "${wanted}"`);
  }
  return chatGptProjectIdFromUrl(await cdp.evaluate<string>("location.href"));
}

export interface RecoverChatGptAnswerOptions {
  port?: number;
  targetUrl: string;
  timeoutMs?: number;
  requestId?: string;
}

// Read the finished answer from an existing ChatGPT thread WITHOUT sending a new
// prompt. Recovers a consult whose send timed out but whose answer ChatGPT
// completed afterwards: the durable receipt is "blocked", yet the full answer
// sits in the thread the operator can see. Navigates the visible tab to the
// thread and waits for a stable, non-generating answer.
export async function recoverChatGptAnswerFromThread(
  options: RecoverChatGptAnswerOptions
): Promise<SendChatGptPromptResult> {
  if (options.requestId !== undefined && !/^[a-f0-9]{32}$/.test(options.requestId)) {
    throw new Error("requestId must be the 32-character prodex request identifier.");
  }
  const port = resolveCdpPort(options.port);
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? 60_000);
  const url = normalizeChatGptThreadUrl(options.targetUrl);
  const page = await findChatGptPage(port, 3_000);
  if (!page.ok || !page.page) {
    throw new ChatGptBrowserBlockerError(
      page.blocker ?? {
        code: "browser_unreachable",
        message: `No Chrome DevTools endpoint is reachable on 127.0.0.1:${port}.`,
        retryable: true,
        next_step:
          "Run `prodex pro browser login` to reopen the dedicated window - it reuses the saved session (no manual login unless it expired) and returns immediately when run non-interactively - then retry."
      }
    );
  }
  const currentStatus = await readSettledChatGptPageStatus(page.page);
  const alreadyOnTarget = chatGptUrlsReferToSameTarget(currentStatus.url, url);
  const currentBusy = alreadyOnTarget ? undefined : chatGptBusyBlocker(currentStatus);
  if (currentBusy) throw new ChatGptBrowserBlockerError({ ...currentBusy, message: currentBusy.message + pageTextNote(currentStatus) });
  // Reading an answer needs no quota and no permission, so only an interrupted
  // session stops a recovery. An error page elsewhere is left by opening the
  // thread. While the thread is answering, the loop below decides.
  const stopsRecovery = (blocker: ChatGptBrowserStatus["blocker"] | undefined, onTarget: boolean): blocker is NonNullable<ChatGptBrowserStatus["blocker"]> =>
    endsWait(blocker, true) && (onTarget || blocker.code !== "chatgpt_error_page");
  const currentBlocker = detectChatGptPageBlocker(currentStatus);
  if (!currentStatus.generating && stopsRecovery(currentBlocker, alreadyOnTarget)) {
    throw new ChatGptBrowserBlockerError({ ...currentBlocker, thread: url });
  }
  const cdp = await connectCdp(page.page.webSocketDebuggerUrl);
  let state: ChatGptAnswerState | undefined;
  let generating = false;
  let stableRuns = 0;
  let expandingPolls = 0;
  let lastAnswer = "";
  let lastObservedUrl = "";
  let completed = false;
  let renderFailed = false;
  let reloadedForRenderFailure = false;
  let besideAnswer: string | undefined;
  try {
    await cdp.send("Runtime.enable");
    // In-tab navigation (location.assign, not Page.navigate which has crashed the
    // instance) so we read the requested thread, not whatever was open.
    if (!alreadyOnTarget) await navigateIdleChatGptPage(page.page, url);
    const deadline = Date.now() + timeoutMs;
    const runtimeBlockerCheck = createRuntimeBlockerCheck();
    while (Date.now() < deadline) {
      await sleep(500);
      try {
        state = await evaluateOnPage<ChatGptAnswerState>(page.page, answerExpression());
      } catch {
        continue;
      }
      generating = state.generating;
      if (state.url !== lastObservedUrl) {
        lastObservedUrl = state.url;
        stableRuns = 0;
        lastAnswer = "";
      }
      const onTarget = chatGptUrlsReferToSameTarget(state.url, url);
      const runtimeBlocker = runtimeBlockerCheck(state);
      if (stopsRecovery(runtimeBlocker, onTarget)) throw new ChatGptBrowserBlockerError({ ...runtimeBlocker, thread: url });
      if (!onTarget) {
        stableRuns = 0;
        lastAnswer = "";
        continue;
      }
      // Remembered: the text may be gone again by the read the answer is taken from.
      if (runtimeBlocker) besideAnswer = pageTextBesideAnswerWarning(state);
      // A thread that is still loading already has the target URL but no
      // turns (measured 2026-10-06), and judging the request on it refused a
      // recovery of the very request it was asked for.
      if (state.userMessageCount === 0) {
        stableRuns = 0;
        lastAnswer = "";
        continue;
      }
      if (chatGptUserTurnStillExpanding(state, expandingPolls)) {
        expandingPolls += 1;
        stableRuns = 0;
        lastAnswer = "";
        continue;
      }
      if (options.requestId && !chatGptRequestMarkerMatches(state.lastUserText ?? "", options.requestId)) {
        throw new ChatGptBrowserBlockerError({
          code: "request_mismatch",
          message: "The recovered conversation's latest user turn does not match the requested prodex request. No answer was returned.",
          retryable: false,
          next_step: "Inspect the original request in the browser. Do not treat a later turn in the same conversation as its answer.",
          thread: url
        });
      }
      // The tab may already be on the thread with the page's error in place
      // of the answer, so recovery loads the thread once more to draw it.
      if (state.answerRenderFailed && !state.generating && state.assistantMessageCount > 0) {
        renderFailed = true;
        stableRuns = 0;
        lastAnswer = "";
        if (!reloadedForRenderFailure) {
          reloadedForRenderFailure = true;
          await evaluateOnPage(page.page, markDocumentForReloadExpression());
          await navigateIdleChatGptPage(page.page, url);
          await waitForReloadedDocument(page.page, deadline);
        }
        continue;
      }
      renderFailed = false;
      // Require a REAL assistant message, not answerExpression's page-chrome
      // fallback (empty assistant returns sidebar/nav text): the thread's
      // conversation loads asynchronously after navigation, so keep polling.
      if (state.assistantMessageCount > 0 && isUsableChatGptAnswer(state.answer) && !state.generating) {
        // Two identical settled reads: a just-finished streaming caret artifact
        // must not sneak into the recovered text.
        stableRuns = state.answer === lastAnswer ? stableRuns + 1 : 0;
        lastAnswer = state.answer;
        if (stableRuns >= 1) {
          completed = true;
          break;
        }
      } else {
        stableRuns = 0;
        lastAnswer = "";
      }
    }
  } finally {
    cdp.close();
  }
  if (!completed) {
    const targetMatched = Boolean(state && chatGptUrlsReferToSameTarget(state.url, url));
    if (targetMatched && renderFailed) {
      throw new ChatGptBrowserBlockerError({
        ...answerRenderFailedBlocker(url),
        retryable: true,
        next_step: "The page still could not display the answer after loading the conversation again. Check that the browser is not short of memory or processes, then rerun recovery."
      });
    }
    const hasUsableAnswer = Boolean(state && state.assistantMessageCount > 0 && isUsableChatGptAnswer(state.answer));
    const code = !targetMatched
      ? "thread_target_mismatch"
      : generating
        ? "still_generating"
        : hasUsableAnswer
          ? "answer_not_stable"
          : "no_recoverable_answer";
    const message =
      code === "thread_target_mismatch"
        ? `The visible ChatGPT tab did not settle on the requested conversation. It remained at ${state?.url || "an unreadable page"}.`
        : code === "still_generating"
          ? `That thread is still generating - the answer is not complete yet.${pageTextNote(state)}`
          : code === "answer_not_stable"
            ? "That thread showed changing answer text through the recovery deadline, so prodex cannot mark it complete."
            : `No finished assistant answer loaded from that thread (the conversation may not have rendered, or the URL is not the consult thread).${pageTextNote(state)}`;
    throw new ChatGptBrowserBlockerError({
      code,
      message,
      retryable: true,
      next_step:
        code === "still_generating" || code === "answer_not_stable"
          ? "Wait for ChatGPT to finish and settle, then rerun `prodex pro browser recover --target-url <url>`."
          : "Keep the dedicated visible tab on the requested consult thread, confirm it shows a finished answer, and retry recovery with a larger --timeout-ms if needed.",
      thread: url
    });
  }
  return {
    url,
    title: state!.title,
    answer: state!.answer.trim(),
    modelHints: state!.modelHints,
    ...(state!.modelSlug ? { modelSlug: state!.modelSlug } : {}),
    ...(options.requestId ? { requestId: options.requestId } : {}),
    requestVerified: options.requestId !== undefined,
    warnings: [
      ...(options.requestId ? [] : ["request_unverified: recovered the latest answer in the named conversation without a request ID. Verify the preceding question before using this as a review."]),
      besideAnswer
    ].filter((warning): warning is string => Boolean(warning))
  };
}

export async function sendChatGptPrompt(options: SendChatGptPromptOptions): Promise<SendChatGptPromptResult> {
  const toolLabels = (options.tools ?? []).map(resolveComposerToolLabel);
  if (toolLabels.includes(DEEP_RESEARCH_TOOL_LABEL)) {
    throw unsupportedChatGptOperationError(
      "Deep research",
      "Use Deep research directly in the visible ChatGPT UI, or send an ordinary prodex consult without the Deep research tool."
    );
  }
  const port = resolveCdpPort(options.port);
  const timeoutMs = options.timeoutMs ?? 90_000;
  const requestId = randomBytes(16).toString("hex");
  const sentPrompt = `${options.prompt}\n\n[prodex-request:${requestId}]`;
  const requestMatches = (state: ChatGptAnswerState): boolean =>
    chatGptRequestMatchesUserTurn(state.lastUserText ?? "", sentPrompt, requestId);
  const requestMismatch = (thread?: string): ChatGptBrowserBlockerError => new ChatGptBrowserBlockerError({
    code: "request_mismatch",
    message: "The latest visible user turn could not be verified against this prodex request. No answer was returned. This does not by itself prove another session interfered.",
    retryable: false,
    next_step: `Do not resend automatically. Inspect the original chat for [prodex-request:${requestId}] before recovering its answer.`,
    ...(thread ? { thread } : {})
  });
  /** Dialogs answered on the reload connection, which comes and goes before the send's own, so the receipt still says so. */
  const earlyDialogsAnswered: string[] = [];
  const sendStartedAt = Date.now();
  const emitProgress = (phase: SendChatGptProgressPhase, detail?: string): void => {
    if (!options.onProgress) return;
    try {
      options.onProgress({ phase, elapsedMs: Date.now() - sendStartedAt, ...(detail !== undefined ? { detail } : {}) });
    } catch {
      // Progress reporting must never break the send itself.
    }
  };
  emitProgress("connecting", `port ${port}`);
  const normalizedTargetUrl = options.targetUrl ? normalizeChatGptTargetUrl(options.targetUrl) : undefined;
  if (options.newChat && normalizedTargetUrl) {
    throw new Error("newChat cannot be combined with targetUrl: a fresh chat navigates away from the pinned tab.");
  }
  // A resolved thread is reached by navigating, so page discovery must not
  // demand a tab already sitting on it.
  const requireTabAtTargetUrl = options.navigateToTargetUrl ? undefined : normalizedTargetUrl;
  const pageResult = await findChatGptPage(port, computePageDiscoveryTimeout(timeoutMs), requireTabAtTargetUrl);
  if (!pageResult.ok) {
    throwBlockerOrError(pageResult.blocker, "ChatGPT browser page is not available");
  }
  if (!pageResult.page) {
    if (pageResult.blocker) {
      throw new ChatGptBrowserBlockerError(pageResult.blocker);
    }
    if (requireTabAtTargetUrl) {
      assertChatGptTargetTabAvailable(requireTabAtTargetUrl);
    }
    assertChatGptPageAvailable();
  }
  const page = pageResult.page;
  const preflightWarnings: string[] = [];
  let status: ChatGptPageStatus;
  let reloadedBeforeSend = false;
  try {
    status = await readSettledChatGptPageStatus(page);
  } catch (error) {
    if (!isCrashedTabError(error)) throw error;
    emitProgress("waiting", "Chrome reported a crashed tab; checking same-tab recovery before typing");
    const recovered = await recoverCrashedPageBeforeSend(port, page);
    status = recovered.state;
    if (recovered.reloaded) {
      reloadedBeforeSend = true;
      preflightWarnings.push("browser_tab_recovered: Chrome reported a crashed tab; reloaded the same conversation before typing. No previous prompt was resent.");
      emitProgress("waiting", "crashed tab reloaded at the same address; rechecking readiness");
    }
  }
  status = await ensureVisibleChatGptPage(port, page, status);
  const queuedBlockerCheck = createRuntimeBlockerCheck();
  let blocker = queuedBlockerCheck(status);
  // Only a check prodex's own reload brought on is waited out; one already on
  // the page when the send arrived stops it as before.
  if (blocker?.code === "cloudflare_check" && reloadedBeforeSend) {
    emitProgress("waiting", "Cloudflare checked the reloaded page; waiting for it to clear by itself");
    const waited = await waitForCloudflareCheckToClear(page, status, Math.min(CLOUDFLARE_SELF_CLEAR_WAIT_MS, timeoutMs));
    status = waited.status;
    blocker = detectChatGptPageBlocker(status);
    if (!blocker) {
      preflightWarnings.push(`cloudflare_check_cleared: Cloudflare checked the reloaded page and the check cleared by itself after ${formatDurationMs(waited.waitedMs)}. Nothing was typed before it did.`);
    } else if (blocker.code === "cloudflare_check") {
      blocker = {
        ...blocker,
        message: `Cloudflare checked the page prodex reloaded, and the check did not clear by itself within ${formatDurationMs(waited.waitedMs)}.`,
        next_step: "Complete the check in the visible browser (for the browser container, in its viewer), then send again. Nothing was typed."
      };
    }
  }
  // ChatGPT's error page is not the end of a send; it is left below.
  if (blocker && blocker.code !== "chatgpt_error_page") {
    throw new ChatGptBrowserBlockerError(blocker);
  }
  // Busy handling must run BEFORE the composer readiness assert: a thread
  // still generating locks the composer, and asserting composer presence
  // first misreports that as "missing a visible prompt composer" (see
  // assertChatGptIdleAndReadyForPrompt). Default the queue budget to the send
  // timeout: consults continue threads by default, so landing on a thread
  // whose previous (often timed-out Pro) answer is still streaming is a when,
  // not an if - queueing behind it beats failing.
  let busyBlocker = chatGptBusyBlocker(status);
  const busyWaitBudgetMs = options.busyWaitMs ?? timeoutMs;
  if (busyBlocker && busyWaitBudgetMs > 0) {
    // Queue behind the in-flight response instead of failing: shared-tab
    // contention (another agent or the user mid-generation) is a when, not an
    // if. Bounded, and a mid-wait page blocker (usage limit etc.) still throws.
    const busyDeadline = Date.now() + busyWaitBudgetMs;
    emitProgress("waiting", "tab busy with another response; waiting");
    while (busyBlocker && Date.now() < busyDeadline) {
      await sleep(3_000);
      status = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression());
      const midBlocker = queuedBlockerCheck(status);
      if (midBlocker && midBlocker.code !== "chatgpt_error_page") throw new ChatGptBrowserBlockerError(midBlocker);
      busyBlocker = chatGptBusyBlocker(status);
      if (busyBlocker) emitProgress("waiting", "tab busy with another response; waiting");
    }
    if (!busyBlocker) {
      // The composer takes a moment to unlock after generation ends; settle
      // again so the readiness assert below sees the reopened composer, and
      // weigh that fresh reading the same way - a generation that started in
      // the meantime must still hold the send back.
      status = await readSettledChatGptPageStatus(page);
      busyBlocker = chatGptBusyBlocker(status);
    }
  }
  if (busyBlocker) throw new ChatGptBrowserBlockerError({ ...busyBlocker, message: busyBlocker.message + pageTextNote(status) });
  // ChatGPT's error page does not come back on a reload - measured: a project
  // home that failed reloaded straight back into it - and the tab then stays
  // there for every later send, including the retry its own blocker asks for.
  // Going home is the recovery that works, and an unpinned send has nothing to
  // lose by leaving an error page.
  if (looksLikeChatGptErrorPage({ bodyText: status.textSample, hasComposer: status.hasComposer })) {
    // A send pinned to a thread is not one of those. Navigating to the root
    // would trade the page that explains the failure for a target mismatch
    // that does not, and leave the pinned tab somewhere it was not asked to
    // go, so report the error page and keep the tab where it is.
    if (normalizedTargetUrl) throw new ChatGptBrowserBlockerError(chatGptErrorPageBlocker());
    emitProgress("waiting", "tab on ChatGPT's error page; opening a working page");
    try {
      await evaluateOnPage(page, `location.assign("https://chatgpt.com/")`);
      await waitForFreshChatGptPage(page, RELOAD_SETTLE_TIMEOUT_MS);
      let fresh = await readSettledChatGptPageStatus(page);
      fresh = await ensureVisibleChatGptPage(port, page, fresh);
      const blockerAfterHome = detectChatGptPageBlocker(fresh);
      if (blockerAfterHome) throw new ChatGptBrowserBlockerError(blockerAfterHome);
      // The busy verdict above was decided about the page we just left, and it
      // is handed to the readiness assert as already decided. Carrying it over
      // would let a root page that is generating an answer be typed into.
      busyBlocker = chatGptBusyBlocker(fresh);
      status = fresh;
    } catch (error) {
      // A blocker is the answer; anything else leaves the original status, and
      // the readiness assert below reports the error page it still sees.
      if (error instanceof ChatGptBrowserBlockerError || cdpCommandTimedOut(error)) throw error;
    }
  }
  // A thread can be left rendered with no composer at all - measured after a
  // send, zero contenteditables and zero textareas on the page - and every
  // retry then lands on the same dead page and reports the same "missing a
  // visible prompt composer". One reload brings it back, so spend it here
  // rather than handing the caller a blocker it cannot act on. Decided after
  // the busy check on purpose: a streaming thread hides its composer too, and
  // so does a dead page whose stop button never went away, so the raw
  // generating flag tells them apart in neither direction - the transcript
  // check above does.
  if (
    shouldReloadForMissingComposer({
      hasComposer: status.hasComposer,
      loggedInLikely: inferChatGptPageLoggedInLikely(status),
      hasBlocker: Boolean(detectChatGptPageBlocker(status)),
      busy: Boolean(busyBlocker),
      ...(status.awaitingResponseChoice !== undefined ? { awaitingResponseChoice: status.awaitingResponseChoice } : {}),
      ...(status.openDialogText !== undefined ? { openDialogText: status.openDialogText } : {})
    })
  ) {
    try {
      const reloaded = await reloadPageAndAwaitComposer(page);
      earlyDialogsAnswered.push(...reloaded.dialogsAnswered);
      // Read into a local and adopt it only once every step has passed, so a
      // failure part way leaves the pre-reload status and verdict intact
      // rather than a fresh status with the checks after it skipped.
      let fresh = await readSettledChatGptPageStatus(page);
      fresh = await ensureVisibleChatGptPage(port, page, fresh);
      const blockerAfterReload = detectChatGptPageBlocker(fresh);
      if (blockerAfterReload) throw new ChatGptBrowserBlockerError(blockerAfterReload);
      busyBlocker = chatGptBusyBlocker(fresh);
      status = fresh;
    } catch (error) {
      // A blocker is the answer; a stalled tab is the send failing, and its
      // guidance is worth more than "missing composer" after a wait.
      if (error instanceof ChatGptBrowserBlockerError || cdpCommandTimedOut(error)) throw error;
      // keep the original status; the assertions below still report it
    }
  }
  // A thread ChatGPT has parked on "which response do you prefer?" will not
  // unpark on its own. Sends that navigate away - a fresh chat, a project home
  // - never touch it; a send that means to continue THAT thread has to say so
  // now, rather than type into a composer that will not post.
  if (
    responseChoiceBlocksThisSend({
      awaitingResponseChoice: status.awaitingResponseChoice === true,
      ...(options.newChat !== undefined ? { newChat: options.newChat } : {}),
      ...(options.project !== undefined ? { project: options.project } : {}),
      ...(options.projectNew !== undefined ? { projectNew: options.projectNew } : {}),
      // Navigating to another conversation leaves the parked one alone, the
      // same way a fresh chat or a project home does.
      ...(options.navigateToTargetUrl ? { newChat: true } : {})
    })
  ) {
    throw new ChatGptBrowserBlockerError(chatGptResponseChoiceBlocker(true)!);
  }
  assertChatGptIdleAndReadyForPrompt(status, busyBlocker, true);
  if (options.newChat && !options.project && !options.projectNew) {
    // Never navigate away from a prior in-flight request, including one whose
    // caller timed out and released the process lock. Project homes supply
    // their own fresh composer and must not pass through the root first.
    const freshUrl = options.temporary ? "https://chatgpt.com/?temporary-chat=true" : "https://chatgpt.com/";
    await evaluateOnPage(page, markDocumentForReloadExpression());
    await navigateIdleChatGptPage(page, freshUrl);
    // Measured 5.2-8.5 s for the new-chat page to settle inside the browser
    // container (2026-09-30), so 8 s failed about one send in three; with the
    // host under heavy load (load average 28-32 on 8 cores, 2026-10-06) back-
    // to-back sends overran 15 s too. It is only a ceiling.
    if (!await waitForFreshChatGptPage(page, 30_000)) {
      throw new ChatGptBrowserBlockerError({
        code: "fresh_chat_not_ready",
        message: "The new-chat page did not become an empty conversation. Nothing was sent.",
        retryable: true,
        next_step: "Wait for the dedicated browser to finish loading a new chat, then retry."
      });
    }
    status = await readSettledChatGptPageStatus(page);
    const freshBlocker = detectChatGptPageBlocker(status);
    if (freshBlocker) throw new ChatGptBrowserBlockerError(freshBlocker);
    assertChatGptIdleAndReadyForPrompt(status);
  }
  // Only a PINNED target has to be under the tab already; a resolved thread is
  // navigated to below, and asserting the match here would refuse the send for
  // the tab merely being somewhere else - which is the whole reason a
  // continuation resolves from records rather than from the tab.
  if (requireTabAtTargetUrl) assertChatGptTargetUrlMatches(status.url, requireTabAtTargetUrl);
  assertVisibleChatGptTab(status.visibilityState, status.url, requireTabAtTargetUrl);
  emitProgress("tab_ready");
  // Progress details deliberately avoid project names (receipts redact them too).
  const selectionSummary = [
    options.model !== undefined ? `model=${options.model}` : undefined,
    options.proMode !== undefined ? `pro_mode=${options.proMode}` : undefined,
    options.effort !== undefined ? `effort=${options.effort}` : undefined,
    options.project !== undefined ? "project=set" : undefined,
    options.projectNew !== undefined ? "project_new=set" : undefined
  ]
    .filter((part): part is string => part !== undefined)
    .join(" ");
  if (selectionSummary) emitProgress("selecting", selectionSummary);
  // Env-gated send diagnostics (PRODEX_DEBUG_SEND=1) for field-debugging the
  // send/acceptance path; off by default, no user-facing effect.
  const dbgSend = (msg: string): void => {
    if (process.env.PRODEX_DEBUG_SEND) process.stderr.write(`DBG-SEND +${Date.now() - sendStartedAt}ms ${msg}\n`);
  };
  let beforeSubmit!: ChatGptAnswerState;
  let boundProjectId: string | undefined;
  let submitButtonFound = false;
  let submissionAttempted = false;
  const sendWarnings: string[] = [...preflightWarnings];
  const selectionEvidence: { effort?: string } = {};
  // Anything the page put in front of prodex was answered on the caller's
  // behalf. The note is read at return time - there are several return paths -
  // so it is folded into the array rather than pushed from each of them.
  const withDialogNote = (warnings: readonly (string | undefined)[]): string[] => {
    const note = answeredDialogWarning([...earlyDialogsAnswered, ...cdp.dialogsAnswered]);
    return [...warnings, ...(note ? [note] : [])].filter((warning): warning is string => Boolean(warning));
  };
  const temporaryNote = temporaryChatWarning(options.temporary);
  if (temporaryNote) sendWarnings.push(temporaryNote);
  const cdp = await connectCdp(page.webSocketDebuggerUrl);
  // With diagnostics on, a send that fails leaves behind what the page looked
  // like: the shape prodex reads plus a screenshot. Every UI break in this
  // project has otherwise cost a live debugging session, and a report from
  // another machine can carry none of that. Local only - see browser-diagnostics.
  const captureOnFailure = async (label: string): Promise<void> => {
    if (!diagnosticsEnabled()) return;
    const capture = await captureBrowserDiagnostics(
      {
        evaluate: (expression) => evaluateOnPage(page, expression),
        // cdp.send resolves with the whole CDP message; the command's own result
        // is one level in. Passing the envelope through meant the screenshot
        // bytes were never found and the capture silently held only the shape.
        send: async (method, params) => (await cdp.send(method, params ?? {})).result
      },
      { cwd: options.diagnosticsCwd ?? process.cwd(), label }
    ).catch(() => undefined);
    const note = diagnosticsNote(capture);
    // Warnings only reach the caller on success, and this runs when the send is
    // about to throw - so the note goes out through progress, which the CLI
    // prints as it happens.
    if (note) {
      sendWarnings.push(note);
      emitProgress("waiting", note);
    }
  };
  try {
    await cdp.send("Runtime.enable");
    // Which surface is live decides which picker exists and which models answer,
    // so settle it before navigating anywhere: a project page opened under Work
    // keeps Work's composer, and switching afterwards does not move it.
    // Max and Ultra are rungs of Work's slider, so asking for one means staying
    // there; anything else belongs on Chat, whose top step is Pro.
    if (normalizedTargetUrl && options.navigateToTargetUrl) {
      await openChatGptThread(cdp, normalizedTargetUrl);
    }
    if (!effortNeedsWorkSurface(options.effort)) {
      // Leaving the current page is safe only for a send that was going to
      // navigate anyway; a continuation or a pinned tab has to be reloaded
      // where it stands, because that page IS the destination.
      const surfaceWarning = await ensureChatSurface(cdp, {
        mayLeaveCurrentPage: Boolean(options.newChat || options.project || options.projectNew)
      });
      if (surfaceWarning) sendWarnings.push(surfaceWarning);
    }
    boundProjectId = await selectProject(cdp, options);
    try {
      await selectModelReasoning(cdp, options, sendWarnings, selectionEvidence);
    } catch (modelError) {
      // Pro sub-mode isn't exposed in this UI yet (staged rollout). Pro itself is
      // already selected by this point, so degrade to plain Pro with a warning
      // instead of failing the whole consult - an agent's --pro-mode 확장 becomes
      // a successful plain-Pro send rather than a hard block it has to retry past.
      const modelMsg = modelError instanceof Error ? modelError.message : String(modelError);
      if (options.proMode && /does not expose Pro sub-modes/.test(modelMsg)) {
        sendWarnings.push(
          "pro_mode_unavailable: this ChatGPT UI does not expose Pro sub-modes yet, so the consult was sent as plain Pro. Drop --pro-mode (or run `prodex setup --clear-pro-mode`)."
        );
      } else {
        throw modelError;
      }
    }
    // Capture the answer baseline AFTER any project navigation or model switch
    // so assistant-message counts compare within the thread we actually send
    // into; a --project/--project-new hop lands on a page with its own counts.
    beforeSubmit = await evaluateOnPage<ChatGptAnswerState>(page, answerExpression());
    const beforeTyping = await readSettledChatGptPageStatus(page);
    const beforeTypingBlocker = detectChatGptPageBlocker(beforeTyping);
    if (beforeTypingBlocker) throw new ChatGptBrowserBlockerError(beforeTypingBlocker);
    assertChatGptIdleAndReadyForPrompt(beforeTyping);
    if (normalizedTargetUrl) assertChatGptTargetUrlMatches(beforeSubmit.url, normalizedTargetUrl);
    if ((options.newChat || options.project || options.projectNew) &&
        (beforeSubmit.userMessageCount !== 0 || beforeSubmit.assistantMessageCount !== 0 || conversationIdFromThreadUrl(beforeSubmit.url))) {
      throw new ChatGptBrowserBlockerError({
        code: "fresh_chat_not_ready",
        message: "The fresh-chat destination changed to an existing conversation before typing. Nothing was sent.",
        retryable: true,
        next_step: "Wait for other browser activity to finish before starting a new consult."
      });
    }
    dbgSend(`baseline url=${beforeSubmit.url} user=${beforeSubmit.userMessageCount} assistant=${beforeSubmit.assistantMessageCount}`);
    // Read the binding once more, on the composer this send is about to type
    // into. Everything between selectProject and here - the model picker, the
    // power slider - opens and closes over the composer, and a re-render is
    // exactly when it can come back bound to the project the tab arrived with.
    // This is not atomic and does not pretend to be; it closes a window that
    // measurably existed. It has to run BEFORE the attachments and the text,
    // because a composer holding a prompt no longer shows a placeholder.
    const boundProject = composerBindingTarget(options);
    if (boundProject) {
      const stillBound = await waitForComposerProjectBinding(cdp, boundProject, PROJECT_NAVIGATION_TIMEOUT_MS);
      dbgSend(`project binding before typing=${stillBound}`);
      if (stillBound !== "bound") {
        throw new ChatGptBrowserBlockerError(projectNotBoundBlocker({ project: boundProject, reason: "drifted" }));
      }
    }
    // Attach BEFORE typing: the upload is the slow part, and a file that
    // arrives after the prompt is submitted is a file ChatGPT never saw.
    if (options.attachments && options.attachments.length > 0) {
      emitProgress("selecting", `uploading ${options.attachments.length} file(s)`);
      const uploaded = await attachFilesToComposer(cdp, options.attachments);
      emitProgress("selecting", `attached ${uploaded.attached.join(", ")}`);
    }
    if (toolLabels.length > 0) emitProgress("selecting", `tools=${toolLabels.join(", ")}`);
    await insertComposerTextViaCdp(cdp, sentPrompt, page, toolLabels);
    // The send button renders asynchronously after the prompt lands. Poll for it
    // BEFORE submitting so (a) submitButtonFound reflects whether the control
    // actually EXISTS - otherwise a successful Enter-key submit skips the fallback
    // loop below, leaves submitButtonFound false, and a slow/undetected answer
    // gets mislabeled "ChatGPT web UI may have changed, update prodex" (measured
    // live: submitExpression finds data-testid="send-button" fine, yet the
    // timeout error blamed a UI change) - and (b) we never press Enter before the
    // composer is submit-ready.
    // With an attachment, ChatGPT keeps the send control disabled while it
    // ingests the file server-side; 3s expired mid-ingest and the send never
    // posted (measured live on a markdown attachment: the button was enabled
    // and clickable a moment after prodex gave up).
    const submitReadyBudgetMs = options.attachments && options.attachments.length > 0 ? 120_000 : 3_000;
    submitButtonFound = await waitForExpressionTrue(cdp, `(${submitExpression()}).ok === true`, submitReadyBudgetMs);
    // Submit. Prefer the Enter key: it goes to the focused composer and does
    // not depend on coordinates, whereas the send button moves ~100px as the
    // composer grows after the prompt lands, so a click at captured coordinates
    // can miss the button and never post (measured live: captured y=583 while
    // the button had already moved to y=693 - the core cause of intermittent
    // "ChatGPT never registered the prompt" failures). Verify the user message
    // actually appeared; only if Enter did not send (e.g. a config where Enter
    // inserts a newline) fall back to clicking the send button, re-reading
    // FRESH coordinates each attempt. Safe against double-submit: once the
    // prompt posts the composer clears and no send button is found.
    const promptPostedExpression = chatGptPromptPostedExpression(requestId);
    await options.beforePromptSubmit?.();
    // A dispatch can reach Chrome even if its acknowledgement is lost.
    submissionAttempted = true;
    await cdp.send("Input.dispatchKeyEvent", enterKeyEvent("keyDown"));
    await cdp.send("Input.dispatchKeyEvent", enterKeyEvent("keyUp"));
    let promptPosted = await waitForExpressionTrue(cdp, promptPostedExpression, 1_500);
    // The Pro usage notice holds the prompt; "Got it" lets it go. Acknowledge
    // it before the button fallback, whose click would land on the modal.
    if (!promptPosted && (await cdp.evaluate<string>(chatGptProUsageNoticeAcknowledgeExpression())) === "acknowledged") {
      if (!sendWarnings.includes(CHATGPT_PRO_USAGE_NOTICE_WARNING)) sendWarnings.push(CHATGPT_PRO_USAGE_NOTICE_WARNING);
      promptPosted = await waitForExpressionTrue(cdp, promptPostedExpression, 5_000);
    }
    for (let attempt = 0; attempt < 3 && !promptPosted; attempt += 1) {
      const submitted = await cdp.evaluate<{ ok: boolean; x?: number; y?: number; reason?: string }>(submitExpression());
      if (submitted.ok && submitted.x !== undefined && submitted.y !== undefined) {
        submitButtonFound = true;
        await dispatchMouseClickAt(cdp, submitted.x, submitted.y);
        promptPosted = await waitForExpressionTrue(cdp, promptPostedExpression, 1_500);
      } else {
        await sleep(200);
      }
    }
    dbgSend(`submit posted=${promptPosted} submitButtonFound=${submitButtonFound}`);
  } catch (error) {
    // Capture before the connection closes: this is the moment the page still
    // looks the way it looked when it refused, and the selection failures this
    // project keeps hitting are invisible in the error text alone.
    await captureOnFailure(`send-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    if (isCrashedTabError(error)) throw attachSendWarnings(new ChatGptBrowserBlockerError(crashedTabBlocker(undefined, requestId)), sendWarnings);
    if (submissionAttempted) {
      const blocker = error instanceof ChatGptBrowserBlockerError ? error.blocker : {
        code: "prompt_acceptance_unconfirmed", retryable: false,
        message: `Browser control failed after submission was attempted: ${error instanceof Error ? error.message : String(error)}`
      };
      throw attachSendWarnings(new ChatGptBrowserBlockerError(submittedRequestBlocker(blocker, requestId)), sendWarnings);
    }
    throw attachSendWarnings(error, sendWarnings);
  } finally {
    cdp.close();
  }
  emitProgress("sent", `budget ${formatDurationMs(timeoutMs)}`);

  const started = Date.now();
  const acceptDeadline = computePromptAcceptanceDeadline(timeoutMs, started);
  const runtimeBlockerCheck = createRuntimeBlockerCheck();
  let accepted = false;
  let finalState: ChatGptAnswerState | undefined;
  let expandingPolls = 0;
  while (Date.now() < acceptDeadline) {
    await sleep(500);
    try {
      finalState = await evaluateOnPage<ChatGptAnswerState>(page, answerExpression());
    } catch (error) {
      if (isCrashedTabError(error)) throw attachSendWarnings(new ChatGptBrowserBlockerError(crashedTabBlocker(undefined, requestId)), sendWarnings);
      // Transient CDP failure (command timeout, mid-poll navigation): retry the
      // poll rather than aborting the whole send.
      continue;
    }
    const runtimeBlocker = runtimeBlockerCheck(finalState);
    // A long prompt is shown cut off at first, without the marker that ties the answer to it.
    const mayBeAnswered = chatGptUserTurnStillExpanding(finalState, expandingPolls) || requestMatches(finalState);
    if (endsWait(runtimeBlocker, mayBeAnswered && hasFreshChatGptAnswer(finalState))) {
      throw new ChatGptBrowserBlockerError(submittedRequestBlocker(runtimeBlocker, requestId));
    }
    dbgSend(`accept-poll url=${finalState.url} user=${finalState.userMessageCount} assistant=${finalState.assistantMessageCount} generating=${finalState.generating}`);
    if (requestMatches(finalState)) {
      if (normalizedTargetUrl) assertChatGptTargetUrlMatches(finalState.url, normalizedTargetUrl);
      accepted = true;
      break;
    }
    if (chatGptUserTurnStillExpanding(finalState, expandingPolls)) {
      expandingPolls += 1;
      continue;
    }
    if (hasChatGptPromptAcceptance(beforeSubmit, finalState)) throw requestMismatch(normalizedTargetUrl);
    // The Pro usage notice can open after the check right after Enter: measured
    // 2026-12-15 on a tab freshly loaded after a ChatGPT web release, the send
    // waited out its whole budget with the notice holding the prompt.
    if (await acknowledgeProUsageNotice(page)) {
      if (!sendWarnings.includes(CHATGPT_PRO_USAGE_NOTICE_WARNING)) sendWarnings.push(CHATGPT_PRO_USAGE_NOTICE_WARNING);
      continue;
    }
    emitProgress("waiting", "prompt posting");
  }
  if (!accepted) {
    // Missing logged-in signals do not prove session expiry. Only rendered
    // blockers justify an authentication diagnosis after uncertain submission.
    try {
      const status = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression());
      const blocker = detectChatGptPageBlocker(status);
      if (blocker) {
        throw new ChatGptBrowserBlockerError(submittedRequestBlocker(blocker, requestId));
      }
    } catch (error) {
      if (error instanceof ChatGptBrowserBlockerError) throw error;
      // best effort: a CDP eval failure here falls through to the generic timeout
    }
    // Composer text is only a UI hint, not proof that submission failed.
    let composerStillHasText = false;
    try {
      const composerState = await evaluateOnPage<{ ok: boolean }>(page, composerTextStateExpression());
      composerStillHasText = composerState.ok;
    } catch {
      // best effort: fall back to submit-button signal only
    }
    throw acceptanceTimeoutError({ timeoutMs, composerStillHasText, submitButtonFound, requestId });
  }

  // Pin the conversation the prompt actually landed in. The browser is shared
  // (other agents, the user, tooling), and a tab that moves mid-wait made
  // prodex read a DIFFERENT conversation and save it as this consult's answer -
  // silently, with a receipt (caught live). Nothing about that is recoverable
  // after the fact, so the wait either stays on this thread or fails loudly.
  let pinnedConversationId = conversationIdFromThreadUrl(normalizedTargetUrl ?? finalState?.url ?? "");
  let pinnedThreadUrl = pinnedConversationId
    ? canonicalChatGptThreadUrl(pinnedConversationId, normalizedTargetUrl ?? finalState?.url)
    : undefined;
  let consecutiveReadFailures = 0;
  let answerSettled = false;
  expandingPolls = 0;
  let nonTextPolls = 0;
  let nonTextSettled = false;
  let renderFailedPolls = 0;
  // Remembered: the text may be gone again by the read the answer is taken from.
  let besideAnswer: string | undefined;
  const answerIsStable = createChatGptAnswerStabilityTracker();
  while (Date.now() - started < timeoutMs) {
    await sleep(1000);
    try {
      const observedState = await evaluateOnPage<ChatGptAnswerState>(page, answerExpression());
      consecutiveReadFailures = 0;
      if (chatGptUserTurnStillExpanding(observedState, expandingPolls)) {
        expandingPolls += 1;
        continue;
      }
      // Freeze the first conversation identity the accepted page exposes. A
      // later tab move must never rewrite result metadata to another thread.
      if (!pinnedConversationId) {
        if (!requestMatches(observedState)) throw requestMismatch();
        const observedConversationId = conversationIdFromThreadUrl(observedState.url);
        if (observedConversationId) {
          pinnedConversationId = observedConversationId;
          pinnedThreadUrl = canonicalChatGptThreadUrl(observedConversationId, observedState.url);
        }
      }
      if (shouldRecoverThreadNavigation({ pinnedThreadUrl, currentUrl: observedState.url })) {
        throw new ChatGptBrowserBlockerError({
          code: "thread_navigated_away",
          message: "The browser tab was moved to a different ChatGPT conversation while this consult was waiting for its answer.",
          retryable: false,
          // The answer keeps coming in that thread and recovers by its request id
          // once it finishes (verified 2026-10-07), so name the exact command.
          next_step: `Do not resend automatically. After other sessions finish with the tab, recover this request's answer: \`prodex pro browser recover --target-url ${pinnedThreadUrl} --request-id ${requestId}\`.`,
          thread: pinnedThreadUrl
        } as NonNullable<ChatGptBrowserStatus["blocker"]>);
      }
      if (!requestMatches(observedState)) throw requestMismatch(pinnedThreadUrl);
      // Only a state from the pinned conversation may become eligible for
      // completed or partial result salvage after the polling deadline.
      finalState = observedState;
    } catch (error) {
      if (isCrashedTabError(error)) throw attachSendWarnings(new ChatGptBrowserBlockerError(crashedTabBlocker(pinnedThreadUrl, requestId)), sendWarnings);
      if (error instanceof ChatGptBrowserBlockerError) throw error;
      // Transient CDP failure while the answer is streaming: retry. A throw here
      // would discard an already-streamed partial answer and skip the salvage
      // path below, so keep the last good state and poll again. But a run of
      // failures is a browser that went away rather than a busy one, and
      // sitting out the whole budget on it only delays the recovery.
      consecutiveReadFailures += 1;
      if (consecutiveReadFailures >= CONSECUTIVE_READ_FAILURES_BEFORE_GIVING_UP) {
        throw new ChatGptBrowserBlockerError(browserLostMidWaitBlocker(pinnedThreadUrl ?? finalState?.url, requestId));
      }
      continue;
    }
    const runtimeBlocker = runtimeBlockerCheck(finalState);
    const answered = hasFreshChatGptAnswer(finalState) || (finalState.nonTextAnswer === true && !finalState.generating);
    if (endsWait(runtimeBlocker, answered)) throw new ChatGptBrowserBlockerError(submittedRequestBlocker(runtimeBlocker, requestId, pinnedThreadUrl));
    if (runtimeBlocker) besideAnswer = pageTextBesideAnswerWarning(finalState);
    if (!pinnedConversationId && Date.now() - started >= PROMPT_DELIVERY_DEADLINE_MS &&
        promptStillLocal(finalState, beforeSubmit.assistantMessageCount)) {
      throw attachSendWarnings(new ChatGptBrowserBlockerError(promptNotDeliveredBlocker(finalState.url, Date.now() - started)), sendWarnings);
    }
    emitProgress("waiting", finalState.generating ? "generating" : "stabilizing");
    // A turn that answered with an image leaves no assistant message, so the
    // count below never moves and the send waited out its whole budget and
    // reported a timeout. Two quiet polls in a row settle it.
    // finalState's last user turn is this request (checked above), and the
    // page reports an image only when it follows that turn, so no count
    // against the baseline is needed - or reliable, see hasFreshChatGptAnswer.
    if (finalState.nonTextAnswer && !finalState.generating) {
      nonTextPolls += 1;
      if (nonTextPolls >= 2) {
        nonTextSettled = true;
        break;
      }
      continue;
    }
    nonTextPolls = 0;
    // Two reads in a row, so a failure the renderer is about to replace does
    // not end the send.
    if (finalState.answerRenderFailed && !finalState.generating) {
      renderFailedPolls += 1;
      if (renderFailedPolls >= 2) {
        throw attachSendWarnings(
          new ChatGptBrowserBlockerError(submittedRequestBlocker(answerRenderFailedBlocker(pinnedThreadUrl), requestId, pinnedThreadUrl)),
          sendWarnings
        );
      }
      continue;
    }
    renderFailedPolls = 0;
    if (!hasFreshChatGptAnswer(finalState)) continue;
    // A "fresh" answer must also be stable: ChatGPT can momentarily look done
    // mid-stream, and the streaming caret renders as a literal trailing
    // character that can outlive the stop button. The tracker requires extra
    // confirmations for caret-suspect tails (see its doc comment).
    if (answerIsStable(finalState.answer, finalState.generating)) {
      answerSettled = true;
      break;
    }
  }
  const completed = finalState;
  besideAnswer ??= completed && pageTextBesideAnswerWarning(completed);
  if (nonTextSettled && completed) {
    emitProgress("answered", "non-text");
    return {
      url: pinnedThreadUrl ?? completed.url,
      title: completed.title,
      answer: CHATGPT_NON_TEXT_ANSWER_NOTE,
      modelHints: completed.modelHints,
      ...(selectionEvidence.effort ? { pickerEffort: selectionEvidence.effort } : {}),
      ...(boundProjectId ? { boundProjectId } : {}),
      requestId,
      requestVerified: true,
      warnings: withDialogNote([...sendWarnings, besideAnswer])
    };
  }
  if (answerSettled && completed && hasFreshChatGptAnswer(completed)) {
    emitProgress("answered");
    return {
      url: pinnedThreadUrl ?? completed.url,
      title: completed.title,
      answer: completed.answer.trim(),
      modelHints: completed.modelHints,
      ...(completed.modelSlug ? { modelSlug: completed.modelSlug } : {}),
      ...(selectionEvidence.effort ? { pickerEffort: selectionEvidence.effort } : {}),
      ...(boundProjectId ? { boundProjectId } : {}),
      requestId,
      requestVerified: true,
      warnings: withDialogNote([...sendWarnings, besideAnswer, selectionMismatchWarning({ ...(options.model !== undefined ? { model: options.model } : {}), ...(options.effort !== undefined ? { effort: options.effort } : {}), ...(completed.modelSlug !== undefined ? { modelSlug: completed.modelSlug } : {}) })]).filter(
        (warning): warning is string => Boolean(warning)
      )
    };
  }
  // Timed out while the answer was still streaming: salvage the partial text
  // (a truncated-but-real Pro answer is far more useful than losing it) and
  // flag it so the caller records the incompleteness and the retry hint.
  if (completed && hasPartialChatGptAnswer(completed)) {
    emitProgress("answered", "partial");
    return {
      url: pinnedThreadUrl ?? completed.url,
      title: completed.title,
      answer: completed.answer.trim(),
      modelHints: completed.modelHints,
      ...(completed.modelSlug ? { modelSlug: completed.modelSlug } : {}),
      ...(selectionEvidence.effort ? { pickerEffort: selectionEvidence.effort } : {}),
      ...(boundProjectId ? { boundProjectId } : {}),
      requestId,
      requestVerified: true,
      warnings: withDialogNote([
        ...sendWarnings,
        besideAnswer,
        ...(selectionMismatchWarning({ ...(options.model !== undefined ? { model: options.model } : {}), ...(options.effort !== undefined ? { effort: options.effort } : {}), ...(completed.modelSlug !== undefined ? { modelSlug: completed.modelSlug } : {}) }) ? [selectionMismatchWarning({ ...(options.model !== undefined ? { model: options.model } : {}), ...(options.effort !== undefined ? { effort: options.effort } : {}), ...(completed.modelSlug !== undefined ? { modelSlug: completed.modelSlug } : {}) }) as string] : []),
        `answer_incomplete: ChatGPT's answer did not reach a stable completed state after ${formatDurationMs(timeoutMs)} (${timeoutMs}ms), so the answer below may be truncated. Do not resend the question. Recover the original answer with --target-url ${pinnedThreadUrl ?? completed.url} --request-id ${requestId} once it finishes.`
      ])
    };
  }
  // A budget shorter than the delivery deadline ends here with the prompt still
  // local; pointing recovery at that address would find nothing.
  if (!pinnedConversationId && completed && promptStillLocal(completed, beforeSubmit.assistantMessageCount)) {
    throw attachSendWarnings(new ChatGptBrowserBlockerError(promptNotDeliveredBlocker(completed.url, Date.now() - started)), sendWarnings);
  }
  // Carry the thread the prompt landed in: ChatGPT usually finishes the answer
  // after prodex gives up, and `pro browser recover --target-url` exists to
  // fetch it - but only if the caller knows which thread to point at.
  throw Object.assign(
    new Error(
      `Timed out after ${formatDurationMs(timeoutMs)} (${timeoutMs}ms) waiting for ChatGPT to respond. ` +
        `Pro reasoning can run many minutes. Do not resend the question; recover the original answer once it finishes.${pageTextNote(completed)}`
    ),
    { requestId },
    pinnedThreadUrl ?? completed?.url ? { thread: pinnedThreadUrl ?? completed?.url } : {}
  );
}

export interface ChatGptModelOption {
  label: string;
  kind: "radio" | "submenu";
  checked: boolean;
  /**
   * What a submenu row currently shows. The picker stopped listing models: it
   * has a "Model" row reading GPT-5.6 Sol and an "Effort" row reading Pro, each
   * one line of label above one line of value.
   */
  value?: string;
}

/**
 * One line of `pro browser models`.
 *
 * The listing used to append "not selectable via --model yet" to every submenu
 * row, which is now every row that matters - and it is not true: measured
 * against this same picker, --model Pro, --effort 즉시 and --pro-mode 확장 all
 * selected, because selection walks into the submenu. Saying what the row is
 * set to is the useful half; the false warning was the harmful half.
 */
export function formatModelMenuOption(option: ChatGptModelOption): string {
  const marker = option.checked ? "*" : " ";
  const value = option.kind === "submenu" && option.value ? `  ->  ${option.value}` : "";
  return `${marker} ${option.label}${value}`;
}

export interface ListChatGptModelOptionsResult {
  url: string;
  options: ChatGptModelOption[];
  /** Every step of the effort slider, in order, when it could be walked. */
  effortSteps?: { rungs: PowerLadderRung[]; current: string | null };
  /** Which of ChatGPT's surfaces this was read from - they have different pickers. */
  surface?: string;
}

export function modelMenuOptionsExpression(): string {
  return `(() => {${pickerMenuExpressionHelpers()}
    const m = findChatGptPickerMenu();
    if (!m) return [];
    // Radios are models, and so are the submenu rows an earlier picker kept them
    // behind. What is NOT a model is the power slider's own rows - its track,
    // and the pair naming the live model and effort - which are plain menuitems
    // with nothing to open, and which put GPT-6 Astra in the list twice and
    // Extra High in as if it were a model. Dropping every menuitem instead
    // emptied the listing on the submenu picker entirely.
    return [...m.querySelectorAll('[role="menuitemradio"],[role="menuitem"]')]
      .filter((it) => it.getAttribute("role") === "menuitemradio" || it.getAttribute("aria-haspopup") === "menu")
      .map((it) => {
        // A submenu row renders as label over value ("Model" / "GPT-5.6 Sol"),
        // and the value is the part a person actually wants to read.
        const lines = (it.innerText || it.textContent || "")
          .split(String.fromCharCode(10))
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
        const value = lines[1] || "";
        return {
          label: lines[0] || "",
          kind: it.getAttribute("aria-haspopup") === "menu" ? "submenu" : "radio",
          checked: it.getAttribute("aria-checked") === "true",
          ...(value ? { value } : {})
        };
      })
      .filter((o) => o.label.length > 0);
  })()`;
}

// Read-only discovery: open the composer model menu, read the option labels,
// and press Escape. Nothing is clicked inside the menu, so the user's model
// selection is never changed.
// Sidebar project names, extracted from the per-row options-button aria-labels
// (English "Open project options for <name>", Korean "<name> 프로젝트 옵션 열기").
export function sidebarProjectNamesExpression(): string {
  return `(() => {
    const currentNames = [...document.querySelectorAll(${JSON.stringify(CURRENT_PROJECT_ROW_SELECTOR)})]
      .map((row) => (row.getAttribute("data-app-action-sidebar-project-label") || "").trim())
      .filter(Boolean);
    const legacyNames = [...document.querySelectorAll(${JSON.stringify(LEGACY_PROJECT_OPTION_BUTTON_SELECTOR)})]
      .map((b) => (b.getAttribute("aria-label") || "").replace(/^open project options for /i, "").replace(/\\s*프로젝트 옵션 열기$/, "").trim())
      .filter(Boolean);
    return [...new Set([...currentNames, ...legacyNames])];
  })()`;
}

export interface ListChatGptSidebarProjectsResult {
  url: string;
  projects: string[];
}

// Read-only discovery for --project/setup --project: list the sidebar project
// names exactly as ChatGPT renders them, so nobody has to guess spelling or
// case. Polls briefly because the Projects section hydrates after navigation.
/**
 * Recent conversations with their titles, for the interactive "continue an
 * existing chat" list.
 */
/**
 * Point the dedicated tab at a conversation and wait until it is really there.
 *
 * `--target-url` confirms which conversation a send means; it deliberately does
 * not navigate, so nothing moves a shared browser behind the user's back. When
 * the user has just picked a conversation from a list, moving there IS the
 * request, so the picker navigates first and then confirms.
 */
export async function navigateChatGptTabTo(url: string, options: { port?: number; timeoutMs?: number } = {}): Promise<boolean> {
  const port = resolveCdpPort(options.port);
  const page = await findChatGptPage(port, 3_000);
  if (!page.ok || !page.page) return false;
  const target = normalizeChatGptTargetUrl(url);
  const cdp = await connectCdp(page.page.webSocketDebuggerUrl);
  try {
    await cdp.send("Runtime.enable");
    await cdp.evaluate(`location.assign(${JSON.stringify(target)})`);
    const deadline = Date.now() + Math.max(1_000, options.timeoutMs ?? 20_000);
    while (Date.now() < deadline) {
      await sleep(500);
      try {
        const here = await cdp.evaluate<string>("location.href");
        if (typeof here === "string" && chatGptUrlsReferToSameTarget(here, target)) return true;
      } catch {
        // Mid-navigation evaluate failures are expected; keep polling.
      }
    }
    return false;
  } finally {
    cdp.close();
  }
}

/** Projects with the id their conversations are tagged with. */
export type ProjectDeleteTarget =
  | { ok: true; id: string; name: string }
  | { ok: false; reason: string };

/**
 * Which project a delete means - or why it refuses to guess.
 *
 * Deleting a project is not undoable from here, so the request has to identify
 * exactly one. Names are matched exactly (a typo must not delete a neighbour),
 * and an id is accepted for the case this account actually has: two projects
 * sharing a name.
 */
export type ConversationDeleteTarget =
  | { ok: true; id: string; title: string }
  | { ok: false; reason: string };

/**
 * Which conversation a delete means - or why it refuses to guess.
 *
 * Titles are written by ChatGPT and repeat far more often than project names,
 * so an exact title matching two chats is refused with both ids rather than
 * resolved by picking the newer one.
 */
export function resolveConversationToDelete(
  conversations: Array<{ id: string; title: string }>,
  request: { title?: string; id?: string }
): ConversationDeleteTarget {
  if (request.id) {
    const byId = conversations.find((conversation) => conversation.id === request.id);
    return byId ? { ok: true, id: byId.id, title: byId.title } : { ok: false, reason: `No recent conversation has the id ${request.id}.` };
  }
  const title = request.title?.trim();
  if (!title) return { ok: false, reason: "Name the chat to delete with --title, or identify it with --id." };
  const matches = conversations.filter((conversation) => conversation.title === title);
  if (matches.length === 0) {
    return { ok: false, reason: `No recent conversation is titled exactly "${title}". Run \`prodex pro browser chats\` to see them.` };
  }
  if (matches.length > 1) {
    const ids = matches.map((conversation) => conversation.id).join(", ");
    return { ok: false, reason: `More than one recent conversation is titled "${title}" (${ids}). Pass --id to say which one.` };
  }
  return { ok: true, id: matches[0].id, title: matches[0].title };
}

/**
 * Remove one conversation. ChatGPT deletes a chat by hiding it, which is the
 * same call its own UI makes; the caller is responsible for confirming intent.
 */
/**
 * Processes that ARE the browser prodex launched, from `ps` output.
 *
 * prodex only ever asked whether the debug port answered, so a Chrome that
 * stopped answering read as "not running". Measured on a real machine: such an
 * instance sat for four days with two renderers pinned near 100% and the
 * window server burning 75% CPU on its zombie window, and nothing reported it.
 * The port cannot tell a dead browser from an absent one; the process list can.
 */
export function findLaunchedBrowserProcesses(psOutput: string, input: { port: number; profileDir: string }): number[] {
  return findBrowserProcessesByPort(parsePosixProcessList(psOutput), {
    platform: "linux",
    port: input.port,
    fallbackProfileDir: input.profileDir
  }).map((processInfo) => processInfo.processId);
}

/**
 * A browser that is running but deaf is a different problem from one that is
 * gone, and it needs a different instruction: relaunching on top of it stacks a
 * second Chrome on the same profile rather than fixing anything.
 */
/**
 * The wedged instance, if there is one: a browser prodex launched that is still
 * running while its control port answers nothing.
 */
export function findWedgedBrowser(input: { port?: number; profileDir?: string } = {}): number[] {
  const port = resolveCdpPort(input.port);
  const processes = inspectBrowserProcesses();
  const matching = input.profileDir === undefined
    ? findBrowserProcessesByPort(processes, { port, fallbackProfileDir: defaultChatGptProfileDir() })
    : findMatchingBrowserProcesses(processes, { port, profileDir: input.profileDir });
  return matching
    .map((processInfo) => processInfo.processId);
}

export interface ProcessSignals {
  kill: (pid: number, signal: NodeJS.Signals) => void;
  isAlive: (pid: number) => boolean;
  sleep: (ms: number) => Promise<void>;
}

const realSignals: ProcessSignals = {
  kill: (pid, signal) => process.kill(pid, signal),
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
  sleep: (ms) => sleep(ms)
};

/**
 * End a wedged instance. Callers must have confirmed intent before calling.
 *
 * Continue it first: a browser held in a stopped state cannot act on SIGTERM,
 * so it keeps the profile lock and the replacement launch fails with "no
 * reachable DevTools endpoint" - measured, on exactly that. Then ask politely,
 * and only insist on what will not go.
 */
export async function endWedgedBrowser(
  pids: number[],
  signals: ProcessSignals = realSignals
): Promise<{ ended: number[]; failed: number[] }> {
  const send = (pid: number, signal: NodeJS.Signals): boolean => {
    try {
      signals.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  };
  for (const pid of pids) {
    send(pid, "SIGCONT");
    send(pid, "SIGTERM");
  }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (!pids.some((pid) => signals.isAlive(pid))) break;
    await signals.sleep(500);
  }
  for (const pid of pids.filter((pid) => signals.isAlive(pid))) send(pid, "SIGKILL");
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!pids.some((pid) => signals.isAlive(pid))) break;
    await signals.sleep(500);
  }
  const failed = pids.filter((pid) => signals.isAlive(pid));
  return { ended: pids.filter((pid) => !failed.includes(pid)), failed };
}

export type BrowserRecoveryPlan = "reuse" | "launch" | "reset-first" | "clear-and-launch";

/**
 * What recovery should do when a send finds the browser unreachable.
 *
 * Launching is right when the browser is gone and wrong when it is merely deaf:
 * a second Chrome on the same profile does not replace the wedged one, it joins
 * it, and the wedged one keeps burning CPU while nobody is looking. That is the
 * shape of the four-day incident this came from.
 */
export function browserRecoveryPlan(input: {
  reachable: boolean;
  wedgedPids: number[];
  /** The port stayed silent across several probes, not just one poll. */
  confirmedSilent?: boolean;
  autoClearDisabled?: boolean;
}): BrowserRecoveryPlan {
  if (input.reachable) return "reuse";
  if (input.wedgedPids.length === 0) return "launch";
  // Reporting a wedged browser is not enough - nobody ran a check for four
  // days. prodex started this browser and it has stopped answering its own
  // control port, so clearing it is what a person would do anyway. It waits for
  // several silent probes first: a browser mid-answer can miss a single poll,
  // and ending that one would throw away a consult in flight.
  if (input.confirmedSilent === true && input.autoClearDisabled !== true) return "clear-and-launch";
  return "reset-first";
}

export function wedgedBrowserBlocker(pids: number[], port: number): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "browser_wedged",
    message: `The dedicated ChatGPT browser is still running (pid ${pids.join(", ")}) but stopped answering on 127.0.0.1:${port}. A wedged Chrome keeps burning CPU and holding its window, so it will not recover on its own.`,
    retryable: true,
    next_step: "Clear it with `prodex pro browser reset --confirm` (it previews first), then run `prodex pro browser login`."
  };
}

/** Conversation deletion has no bounded visible-DOM implementation. */
export async function deleteChatGptConversation(_input: { conversationId: string; port?: number; timeoutMs?: number }): Promise<void> {
  throw unsupportedChatGptOperationError(
    "Conversation deletion",
    "Delete the conversation from its menu in the visible ChatGPT UI."
  );
}

export function resolveProjectToDelete(
  projects: Array<{ id: string; name: string }>,
  request: { name?: string; id?: string }
): ProjectDeleteTarget {
  if (request.id) {
    const byId = projects.find((project) => project.id === request.id);
    return byId ? { ok: true, id: byId.id, name: byId.name } : { ok: false, reason: `No project has the id ${request.id}.` };
  }
  const name = request.name?.trim();
  if (!name) return { ok: false, reason: "Name the project to delete with --name, or identify it with --id." };
  const matches = projects.filter((project) => project.name === name);
  if (matches.length === 0) {
    return { ok: false, reason: `No project is named exactly "${name}". Run \`prodex pro browser projects\` to see the names as they are stored.` };
  }
  if (matches.length > 1) {
    const ids = matches.map((project) => project.id).join(", ");
    return {
      ok: false,
      reason: `More than one project is named "${name}" (${ids}). Pass --id to say which one, since deleting the wrong one cannot be undone here.`
    };
  }
  return { ok: true, id: matches[0].id, name: matches[0].name };
}

export async function listChatGptProjectsWithIds(input: { port?: number; timeoutMs?: number } = {}): Promise<
  Array<{ id: string; name: string }>
> {
  return listVisibleChatGptNavigation(input, `(async () => {
    await ${expandSidebarProjectsExpression()};
    return ${projectsWithIdsExpression()};
  })()`);
}

/** Project deletion has no bounded visible-DOM implementation. */
export async function deleteChatGptProject(_input: { projectId: string; port?: number; timeoutMs?: number }): Promise<void> {
  throw unsupportedChatGptOperationError("Project deletion", "Delete the project from its menu in the visible ChatGPT UI.");
}

export async function listRecentChatGptConversations(input: { port?: number; timeoutMs?: number; limit?: number } = {}): Promise<
  Array<{ id: string; title: string; gizmoId?: string }>
> {
  return listVisibleChatGptNavigation(input, recentConversationTitlesExpression(input.limit));
}

async function listVisibleChatGptNavigation<T>(
  input: { port?: number; timeoutMs?: number },
  expression: string
): Promise<T> {
  const port = resolveCdpPort(input.port);
  const timeoutMs = input.timeoutMs ?? 15_000;
  const pageResult = await findChatGptPage(port, computePageDiscoveryTimeout(timeoutMs), undefined);
  if (!pageResult.ok) throwBlockerOrError(pageResult.blocker, "ChatGPT browser page is not available");
  if (!pageResult.page) {
    if (pageResult.blocker) throw new ChatGptBrowserBlockerError(pageResult.blocker);
    assertChatGptPageAvailable();
  }
  const page = pageResult.page;
  const status = await evaluateOnPage<ChatGptPageStatus>(page, statusExpression(), { timeoutMs });
  const blocker = chatGptVisibilityBlocker(status.visibilityState, status.url) ?? detectChatGptPageBlocker(status);
  if (blocker) throw new ChatGptBrowserBlockerError(blocker);
  return evaluateOnPage<T>(page, expression, { timeoutMs });
}

export async function listChatGptSidebarProjects(input: { port?: number; timeoutMs?: number } = {}): Promise<ListChatGptSidebarProjectsResult> {
  const port = resolveCdpPort(input.port);
  const timeoutMs = input.timeoutMs ?? 15_000;
  const pageResult = await findChatGptPage(port, computePageDiscoveryTimeout(timeoutMs), undefined);
  if (!pageResult.ok) {
    throwBlockerOrError(pageResult.blocker, "ChatGPT browser page is not available");
  }
  if (!pageResult.page) {
    if (pageResult.blocker) throw new ChatGptBrowserBlockerError(pageResult.blocker);
    assertChatGptPageAvailable();
  }
  const page = pageResult.page;
  const status = await readSettledChatGptPageStatus(page);
  const blocker = detectChatGptPageBlocker(status);
  if (blocker) throw new ChatGptBrowserBlockerError(blocker);
  let projects: string[] = [];
  const deadline = Date.now() + 6_000;
  for (;;) {
    projects = await evaluateOnPage<string[]>(page, sidebarProjectNamesExpression());
    if (projects.length > 0 || Date.now() >= deadline) break;
    await sleep(300);
  }
  if (projects.length > 0) {
    const shown = await evaluateOnPage<{ clicked?: boolean }>(page, expandSidebarProjectsExpression());
    if (shown?.clicked) projects = await evaluateOnPage<string[]>(page, sidebarProjectNamesExpression());
  }
  return { url: status.url, projects };
}

/**
 * Every step of the effort slider, read by walking it and putting it back.
 *
 * Best effort: a slider that cannot be focused, read or walked leaves the
 * listing exactly as it was rather than failing a read-only command.
 */
async function readEffortSteps(cdp: CdpConnection): Promise<{ rungs: PowerLadderRung[]; current: string | null } | undefined> {
  const focused = await cdp.evaluate<{ ok: boolean }>(focusPowerSliderExpression());
  if (!focused?.ok) return undefined;
  const start = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
  if (!start?.ok) return undefined;
  const plan = sliderWalkPlan({ position: start.position, min: start.min, max: start.max });
  if (!plan) return undefined;
  const current = start.effort ?? null;
  const startedAt = start.position;
  try {
    for (let i = 0; i < plan.toBottom; i += 1) {
      await dispatchArrowKey(cdp, "ArrowLeft");
      await sleep(120);
    }
    // Every position is recorded, including repeats. The slider can walk a
    // ladder of model-and-effort pairs, so one effort name is several rungs -
    // collapsing by label lost which model each one would send with.
    const rungs: PowerLadderRung[] = [];
    const record = async (): Promise<void> => {
      const state = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
      if (!state?.ok) return;
      const effort = state.effort?.trim();
      if (!effort) return;
      rungs.push({ position: state.position ?? rungs.length, model: state.model?.trim() || null, effort });
    };
    await record();
    for (let i = 0; i < plan.climb; i += 1) {
      await dispatchArrowKey(cdp, "ArrowRight");
      await sleep(220);
      await record();
    }
    return rungs.length > 0 ? { rungs, current } : undefined;
  } catch {
    return undefined;
  } finally {
    // Whatever happened above, the setting goes back. Replaying a precomputed
    // count skipped this whenever the walk was interrupted, and one run left a
    // slider on High that had been on Pro.
    await restorePowerSlider(cdp, startedAt);
  }
}

async function restorePowerSlider(cdp: CdpConnection, target?: number): Promise<void> {
  for (let guard = 0; guard < POWER_SLIDER_RESTORE_ATTEMPTS; guard += 1) {
    let state: PowerSliderState | undefined;
    try {
      state = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
    } catch {
      return;
    }
    if (!state?.ok) return;
    const move = sliderRestoreStep({ ...(state.position !== undefined ? { current: state.position } : {}), ...(target !== undefined ? { target } : {}) });
    if (move === "done") return;
    try {
      await dispatchArrowKey(cdp, move === "left" ? "ArrowLeft" : "ArrowRight");
    } catch {
      return;
    }
    await sleep(150);
  }
}

export type SelectorCheck = {
  state: "VERIFIED" | "MISSING" | "UNVERIFIED";
  requested: string;
  observed?: string[];
  reason?: string;
};

export type ConfiguredSelectorProbe = {
  url?: string;
  modelMenu: "OPENED" | "UNVERIFIED";
  model?: SelectorCheck;
  proMode?: SelectorCheck;
  effort?: SelectorCheck;
  project?: SelectorCheck;
};

function selectorProbeSnapshotExpression(): string {
  return `(() => {${composerExpressionHelpers()}
    const selectorProbeSnapshot = true;
    const composer = findChatGptComposerCandidate();
    const visible = (el) => Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const expanded = [...document.querySelectorAll('[aria-haspopup="menu"][aria-expanded="true"]')].some(visible);
    const overlays = [...document.querySelectorAll('[role="menu"],[role="dialog"]')].some(visible);
    return {
      url: location.href,
      composerEmpty: Boolean(composer && !("value" in composer ? composer.value : composer.innerText || composer.textContent || "").trim()),
      menuClosed: !expanded && !overlays,
      overlayOpen: expanded || overlays
    };
  })()`;
}

function selectorProbeStrictHitExpression(x: number, y: number): string {
  return `(() => {
    const selectorProbeStrictHit = true;
    const target = document.querySelector('[data-prodex-click]');
    const hit = document.elementFromPoint(${x}, ${y});
    const ok = Boolean(target && hit && (target === hit || target.contains(hit)));
    if (target) target.removeAttribute('data-prodex-click');
    return ok;
  })()`;
}

async function assertSelectorProbeStrictHit(cdp: CdpConnection, target: RectHit, label: string): Promise<void> {
  if (!target.ok || target.x === undefined || target.y === undefined) {
    throw new Error(target.reason ?? `${label} not found`);
  }
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
  await sleep(150);
  if (!(await cdp.evaluate<boolean>(selectorProbeStrictHitExpression(target.x, target.y)))) {
    throw new Error(`Configured selector check refused ${label}: its native control is covered or no longer at the inspected point`);
  }
}

/** Caller holds the shared send lock. Never sends, navigates, launches, or logs in. */
export async function inspectConfiguredBrowserSelectors(input: {
  port?: number;
  timeoutMs?: number;
  selection: { model?: string; proMode?: string; effort?: string; project?: string };
}): Promise<ConfiguredSelectorProbe> {
  const result: ConfiguredSelectorProbe = { modelMenu: "UNVERIFIED" };
  const axes = ["model", "proMode", "effort", "project"] as const;
  for (const axis of axes) {
    const requested = input.selection[axis];
    if (requested) result[axis] = { state: "UNVERIFIED", requested, reason: "Selector was not inspected" };
  }
  const invalidate = (reason: string): void => {
    for (const axis of axes) if (result[axis]) result[axis] = { ...result[axis]!, state: "UNVERIFIED", reason };
  };
  const deadline = Date.now() + (input.timeoutMs ?? 15_000);
  const remaining = (): number => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("Configured selector check timed out");
    return left;
  };
  let raw: CdpConnection | undefined;
  let openedByProbe = false;
  let start: PowerSliderState | undefined;
  let originalUrl: string | undefined;
  const assertSamePage = async (): Promise<void> => {
    if (originalUrl && (await raw!.evaluate<string>("location.href")) !== originalUrl) {
      throw new Error("Conversation changed during selector inspection; no further input is allowed");
    }
  };
  try {
    const found = await findChatGptPage(resolveCdpPort(input.port), computePageDiscoveryTimeout(remaining()));
    if (!found.ok || !found.page) throwBlockerOrError(found.blocker, "ChatGPT browser page is not available");
    raw = await connectCdp(found.page.webSocketDebuggerUrl, Math.min(remaining(), 3_000), { stopOnDialog: true });
    const cdp: CdpConnection = {
      ...raw,
      send: async (method, params) => {
        remaining();
        if (method.startsWith("Input.")) await assertSamePage();
        remaining();
        return raw!.send(method, params);
      },
      evaluate: async <T>(expression: string) => {
        remaining();
        return raw!.evaluate<T>(expression);
      }
    };
    const status = await cdp.evaluate<ChatGptPageStatus>(statusExpression());
    const blocker = detectChatGptPageBlocker(status);
    if (blocker) throw new ChatGptBrowserBlockerError(blocker);
    assertChatGptIdleAndReadyForPrompt(status);
    assertVisibleChatGptTab(status.visibilityState, status.url, undefined);
    const before = await cdp.evaluate<{ url: string; composerEmpty: boolean; overlayOpen: boolean }>(selectorProbeSnapshotExpression());
    if (!before.composerEmpty || before.overlayOpen) {
      throw new Error("Selector check requires an empty composer and no open menu or dialog");
    }
    originalUrl = before.url;
    result.url = before.url;

    if (result.project) {
      const target = await locateProjectNavigationTarget(cdp, result.project.requested);
      result.project = { ...result.project,
        state: target.ok ? "VERIFIED" : /project not found in sidebar/.test(target.reason ?? "") ? "MISSING" : "UNVERIFIED",
        reason: target.ok ? "Exact sidebar navigation control passed hover hit-testing; project was not opened" : target.reason ?? "Project target unavailable" };
    }

    if (result.model || result.effort || result.proMode) {
      let button = await cdp.evaluate<RectHit>(modelButtonRectExpression());
      if (!button.ok || button.x === undefined || button.y === undefined) {
        throw new Error(button.reason ?? "Model selector not found");
      }
      await assertSelectorProbeStrictHit(cdp, button, "model selector");
      openedByProbe = true;
      await dispatchMouseClickAt(cdp, button.x, button.y);
      if (!(await waitForExpressionTrue(cdp, menuOpenExpression(), Math.min(remaining(), MODEL_MENU_FIRST_PRESS_MS)))) {
        if (await cdp.evaluate<boolean>(modelSelectorReadsClosedExpression())) {
          button = await cdp.evaluate<RectHit>(modelButtonRectExpression());
          await assertSelectorProbeStrictHit(cdp, button, "model selector retry");
          await dispatchMouseClickAt(cdp, button.x!, button.y!);
        }
        if (!(await waitForExpressionTrue(cdp, menuOpenExpression(), Math.min(remaining(), MENU_OPEN_TIMEOUT_MS)))) {
          throw new Error("ChatGPT model menu did not open after clicking the selector");
        }
      }
      result.modelMenu = "OPENED";
      const options = await cdp.evaluate<ChatGptModelOption[]>(modelMenuOptionsExpression());
      start = await cdp.evaluate<PowerSliderState>(powerSliderStateExpression());
      const plan = pickerSelectionPlan(input.selection);
      const observedModels = offeredModelLabels(options) ?? [];
      const modelAlreadySelected =
        !plan.modelLabel ||
        options.some(
          (option) =>
            option.kind === "radio" && option.checked && menuItemLabelMatches(option.label, [plan.modelLabel!])
        ) ||
        Boolean(start?.ok && start.model && menuItemLabelMatches(start.model, [plan.modelLabel]));
      const modelControlUsable = async (target: RectHit): Promise<boolean> => {
        if (!target.ok || target.x === undefined || target.y === undefined || target.haspopup === "menu") return false;
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y });
        await sleep(150);
        return cdp.evaluate<boolean>(selectorProbeStrictHitExpression(target.x, target.y));
      };
      if (result.model && plan.modelLabel) {
        const target = await cdp.evaluate<RectHit>(menuItemRectExpression(plan.modelLabel));
        const usable = modelAlreadySelected || (await modelControlUsable(target));
        result.model = {
          ...result.model,
          observed: observedModels,
          state: usable ? "VERIFIED" : "UNVERIFIED",
          reason: modelAlreadySelected
            ? "Model is already selected"
            : usable
              ? "Model control passed strict hover hit-testing; selection was not changed"
              : target.reason ?? "Model control is covered or requires an unsupported submenu"
        };
      }
      if (plan.sliderLabel && start?.ok && modelAlreadySelected) {
        const steps = await readEffortSteps(cdp);
        remaining();
        const walk = sliderWalkPlan(start);
        const positions = new Set(steps?.rungs.map((rung) => rung.position));
        const complete =
          Boolean(walk) &&
          positions.size === walk!.climb + 1 &&
          Boolean(steps?.rungs.every((rung) => rung.position >= start!.min! && rung.position <= start!.max!));
        const observed = steps?.rungs.map((rung) => rung.effort) ?? [];
        const matchingEffort = steps?.rungs.filter((rung) => powerLabelMatches(plan.sliderLabel!, rung.effort)) ?? [];
        const matchingPair = matchingEffort.some((rung) =>
          !plan.modelLabel || Boolean(rung.model && menuItemLabelMatches(rung.model, [plan.modelLabel]))
        );
        const state = complete
          ? matchingPair
            ? "VERIFIED"
            : plan.modelLabel && matchingEffort.some((rung) => !rung.model)
              ? "UNVERIFIED"
              : "MISSING"
          : "UNVERIFIED";
        const axis = result.effort ? "effort" : "model";
        result[axis] = {
          ...result[axis]!,
          state,
          observed,
          reason: complete
            ? plan.modelLabel
              ? "Inspected model/effort pairs across all steps; original setting restored"
              : "All effort steps inspected; original setting restored"
            : "Effort ladder could not be fully inspected"
        };
        if (result.model && !plan.modelLabel && result.effort) {
          result.model = {
            ...result.model,
            state: "UNVERIFIED",
            reason: "Saved model is overridden by the configured effort; clear the obsolete model default"
          };
        }
      } else if (!start?.ok && result.model && !plan.modelLabel) {
        const target = await cdp.evaluate<RectHit>(menuItemRectExpression(result.model.requested));
        const usable = await modelControlUsable(target);
        result.model = {
          ...result.model,
          state: usable ? "VERIFIED" : "UNVERIFIED",
          reason: usable
            ? "Legacy model control passed strict hover hit-testing"
            : target.reason ?? "Model control is covered or unsupported"
        };
      }
      if (result.proMode) result.proMode.reason = "Pro sub-mode was not verified; no sub-mode was changed";
    }
    remaining();
  } catch (error) {
    invalidate(error instanceof Error ? error.message : String(error));
  } finally {
    if (raw) {
      const cleanupTimer = setTimeout(() => {
        invalidate("Selector cleanup exceeded its 5000ms deadline; inspect the picker before sending");
        raw!.close();
      }, 5_000);
      const cleanup: CdpConnection = {
        ...raw,
        send: async (method, params) => {
          if (method.startsWith("Input.")) await assertSamePage();
          return raw!.send(method, params);
        }
      };
      try {
        await assertSamePage();
        try {
          if (openedByProbe && start?.ok && start.position !== undefined) {
            await restorePowerSlider(cleanup, start.position);
            const restored = await cleanup.evaluate<PowerSliderState>(powerSliderStateExpression());
            if (
              !restored?.ok ||
              restored.position !== start.position ||
              restored.model !== start.model ||
              restored.effort !== start.effort
            ) {
              invalidate("Could not verify restoration of the original model/effort setting; inspect the picker before sending");
            }
          }
        } finally {
          if (openedByProbe) {
            await dispatchEscapeKey(cleanup);
            await sleep(150);
            if (!(await cleanup.evaluate<boolean>(menuClosedExpression()))) {
              await dispatchEscapeKey(cleanup);
              await sleep(150);
            }
          }
        }
        if (originalUrl) {
          await cleanup.evaluate(`document.querySelectorAll('[data-prodex-click]').forEach((node) => node.removeAttribute("data-prodex-click"))`);
          const after = await raw.evaluate<{ url: string; composerEmpty: boolean; menuClosed: boolean }>(selectorProbeSnapshotExpression());
          if (after.url !== originalUrl || !after.composerEmpty || !after.menuClosed) {
            invalidate("Selector check did not finish on the original idle page with the menu closed");
          }
        }
      } catch {
        invalidate("Selector cleanup could not be verified; inspect the picker before sending");
      } finally {
        clearTimeout(cleanupTimer);
        raw.close();
      }
    }
  }
  return result;
}

export async function listChatGptModelOptions(
  input: { port?: number; timeoutMs?: number; walkPowerSlider?: boolean; signal?: AbortSignal } = {}
): Promise<ListChatGptModelOptionsResult> {
  const port = resolveCdpPort(input.port);
  const timeoutMs = input.timeoutMs ?? 15_000;
  // The steps before a connection is held - finding the page, settling its
  // status - are bounded by their own ceilings and cannot be cut short from
  // outside; the signal is honoured between them, and closes the connection
  // once there is one.
  const abandoned = () => new Error("Model listing abandoned: the caller stopped waiting for it");
  if (input.signal?.aborted) throw abandoned();
  const pageResult = await findChatGptPage(port, computePageDiscoveryTimeout(timeoutMs), undefined);
  if (!pageResult.ok) {
    throwBlockerOrError(pageResult.blocker, "ChatGPT browser page is not available");
  }
  if (!pageResult.page) {
    if (pageResult.blocker) throw new ChatGptBrowserBlockerError(pageResult.blocker);
    assertChatGptPageAvailable();
  }
  const page = pageResult.page;
  let status = await readSettledChatGptPageStatus(page);
  status = await ensureVisibleChatGptPage(port, page, status);
  const blocker = detectChatGptPageBlocker(status);
  if (blocker) throw new ChatGptBrowserBlockerError(blocker);
  assertChatGptReadyForPrompt(inferChatGptPageLoggedInLikely(status), status.hasComposer, status.openDialogText);
  assertVisibleChatGptTab(status.visibilityState, status.url, undefined);
  if (input.signal?.aborted) throw abandoned();
  const cdp = await connectCdp(page.webSocketDebuggerUrl);
  // A caller that has stopped waiting (setup's deadline) closes the connection
  // here, which rejects whatever is in flight and lets the send lock go; left
  // alone, the listing ran on unattended holding both until its own timeouts.
  // The picker may be left open in that case; the next send copes with one.
  const abandon = () => cdp.close();
  if (input.signal?.aborted) abandon();
  input.signal?.addEventListener("abort", abandon, { once: true });
  try {
    await cdp.send("Runtime.enable");
    // Right after a send the composer is still rendering, and a single look
    // failed with "the composer has no form around it" (measured 2026-10-07).
    let button = await cdp.evaluate<RectHit>(modelButtonRectExpression());
    const buttonDeadline = Date.now() + COMPOSER_RENDER_TIMEOUT_MS;
    while ((!button.ok || button.x === undefined || button.y === undefined) && Date.now() < buttonDeadline && !input.signal?.aborted) {
      await sleep(300);
      button = await cdp.evaluate<RectHit>(modelButtonRectExpression());
    }
    if (!button.ok || button.x === undefined || button.y === undefined) {
      throw new Error(button.reason ?? "Could not open the ChatGPT model selector");
    }
    try {
      await verifiedClickAt(cdp, button.x, button.y, "model selector", true);
      const opened = await waitForModelMenu(cdp);
      if (!opened) throw new Error("ChatGPT model menu did not open after clicking the selector");
      const options = await cdp.evaluate<ChatGptModelOption[]>(modelMenuOptionsExpression());
      // Walking the ladder moves someone's slider and puts it back. That is
      // worth it when the ladder is what was asked for, and not worth it for a
      // caller that only needs the model names - `setup` was walking the live
      // slider as a side effect of saving a config file.
      const effortSteps = input.walkPowerSlider === false ? undefined : await readEffortSteps(cdp);
      // Chat and Work have different pickers - Work's offers no Pro - and a
      // listing that does not say which one it read is how a browser sitting on
      // Work convinced two machines that Pro had been removed from the account.
      let surface: string | undefined;
      try {
        const probe = await cdp.evaluate<{ surfaces?: { label: string; checked: boolean }[]; storedMode?: string }>(chatSurfaceProbeExpression());
        // Threads and project pages draw no toggle; the persisted choice is
        // what the app itself reads to decide, so it answers there.
        surface = surfaceFromProbe(probe);
      } catch {
        // the toggle predates some builds; saying nothing is right there
      }
      return { url: status.url, options, ...(effortSteps ? { effortSteps } : {}), ...(surface ? { surface } : {}) };
    } finally {
      try {
        await dispatchEscapeKey(cdp);
        await sleep(150);
        await dispatchEscapeKey(cdp);
      } catch {
        // best effort only
      }
    }
  } finally {
    input.signal?.removeEventListener("abort", abandon);
    cdp.close();
  }
}

/**
 * Whether anything is listening on the local port, decided at the TCP level.
 * Treat only "accepted" as proof: a closed port may time out rather than refuse.
 */
export function portAccepts(port: number, timeoutMs = 250): Promise<"accepted" | "refused" | "timeout"> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const done = (verdict: "accepted" | "refused" | "timeout"): void => {
      socket.destroy();
      resolve(verdict);
    };
    socket.setTimeout(timeoutMs, () => done("timeout"));
    socket.once("connect", () => done("accepted"));
    socket.once("error", (error: NodeJS.ErrnoException) => done(error.code === "ECONNREFUSED" ? "refused" : "timeout"));
  });
}

/** True when a fetch failed because its AbortSignal.timeout fired, not because nothing was listening. */
/** Whether an error is a DevTools command that got no answer in time - the one failure that has closed the socket. */
/**
 * Carry the warnings a failed send collected out with its error.
 *
 * They are attached to the RESULT, so a send that throws loses them - and the
 * one that explains the failure is exactly the kind that gets lost: a send
 * that had to move off ChatGPT's Work surface, or that recovered a browser,
 * and then died at the next step reported nothing about either. The error
 * already carries `thread` this way and the classifier already reads it off,
 * so this follows the same road.
 */
export function attachSendWarnings(error: unknown, warnings: readonly string[]): unknown {
  if (warnings.length === 0) return error;
  if (typeof error !== "object" || error === null) return error;
  const carrier = error as { warnings?: unknown };
  if (Array.isArray(carrier.warnings)) return error;
  try {
    carrier.warnings = [...warnings];
  } catch {
    // A frozen error is still the error; the warnings are a bonus, not a duty.
  }
  return error;
}

/** The warnings a failed send carried out with it, if any survived. */
export function sendWarningsFromError(error: unknown): string[] {
  if (typeof error !== "object" || error === null) return [];
  const carried = (error as { warnings?: unknown }).warnings;
  return Array.isArray(carried) ? carried.filter((entry): entry is string => typeof entry === "string") : [];
}

export function cdpCommandTimedOut(error: unknown): boolean {
  return error instanceof Error && /Chrome DevTools command timed out/.test(error.message);
}

export function fetchTimedOut(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "TimeoutError";
}

/**
 * Whether a status probe is evidence that the browser is DEAD, as opposed to
 * merely slow. Only a refused connection counts; a timeout is a busy browser,
 * and ending a busy browser takes the consult it is writing with it.
 */
export function statusMeansBrowserDead(status: { reachable: boolean; blocker?: { code: string } | undefined }): boolean {
  return !status.reachable && status.blocker?.code === "browser_unreachable";
}

async function findChatGptPage(
  port: number,
  timeoutMs: number,
  targetUrl?: string
): Promise<{ ok: true; page?: DevtoolsPage; blocker?: ChatGptBrowserStatus["blocker"] } | { ok: false; blocker: ChatGptBrowserStatus["blocker"] }> {
  let receivedResponse = false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
    receivedResponse = true;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const pages = (await response.json()) as DevtoolsPage[];
    if (!Array.isArray(pages)) throw new Error("Invalid Chrome DevTools page list");
    const visibilityByPage = await getChatGptPageVisibility(pages);
    const blocker = chatGptPageSelectionBlocker(pages, targetUrl, visibilityByPage);
    if (blocker) return { ok: true, blocker };
    return { ok: true, page: selectChatGptPage(pages, targetUrl, visibilityByPage) };
  } catch (error) {
    // An HTTP error or malformed reply proves the endpoint answered. Only a
    // refused TCP connection permits stopped-browser recovery; an uncertain
    // timeout must never authorize terminating an existing process.
    const connection = receivedResponse ? "accepted" : await portAccepts(port);
    if (fetchTimedOut(error) && connection === "accepted") {
      return {
        ok: false,
        blocker: {
          code: "browser_slow",
          message: `The Chrome DevTools endpoint on 127.0.0.1:${port} did not answer within ${timeoutMs}ms. The browser is running but busy.`,
          retryable: true,
          next_step:
            "Wait a moment and retry. If the machine is under load (a test suite, a build), let it finish first. A tab wedged by a dialog looks like this too - check the visible window.",
          ...(error instanceof Error ? { detail: error.message } : {})
        } as ChatGptBrowserStatus["blocker"]
      };
    }
    if (connection !== "refused") {
      return {
        ok: false,
        blocker: {
          code: "browser_control_unavailable",
          message: `The Chrome DevTools endpoint on 127.0.0.1:${port} could not be inspected safely; this does not establish that Chrome stopped.`,
          retryable: false,
          next_step: "Leave the existing browser open and check its control connection. No automatic restart or prompt retry is allowed for this uncertain state.",
          ...(error instanceof Error ? { detail: error.message } : {})
        } as ChatGptBrowserStatus["blocker"]
      };
    }
    return {
      ok: false,
      blocker: {
        code: "browser_unreachable",
        message: `No Chrome DevTools endpoint is reachable on 127.0.0.1:${port}.`,
        retryable: true,
        next_step:
          "Run `prodex pro browser login` to reopen the dedicated window - it reuses the saved session (no manual login unless it expired) and returns immediately when run non-interactively - then retry.",
        ...(error instanceof Error ? { detail: error.message } : {})
      } as ChatGptBrowserStatus["blocker"]
    };
  }
}

async function getChatGptPageVisibility(pages: DevtoolsPage[]): Promise<Map<string, string>> {
  const visibilityByPage = new Map<string, string>();
  await Promise.all(
    pages
      .filter((page) => page.type === "page" && isChatGptPageUrl(page.url))
      .map(async (page) => {
        try {
          visibilityByPage.set(
            page.webSocketDebuggerUrl,
            await evaluateOnPage<string>(page, "document.visibilityState", {
              timeoutMs: PAGE_VISIBILITY_PROBE_TIMEOUT_MS,
              stopOnDialog: true
            })
          );
        } catch (error) {
          if (isCrashedTabError(error)) visibilityByPage.set(page.webSocketDebuggerUrl, "crashed");
          // Other failures leave visibility unknown; untargeted sends treat them conservatively.
        }
      })
  );
  return visibilityByPage;
}

function isChatGptPageUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "chatgpt.com";
  } catch {
    return false;
  }
}

function formatBlockerError(blocker: ChatGptBrowserStatus["blocker"] | undefined): string | undefined {
  if (!blocker) return undefined;
  return `${blocker.message}${blocker.next_step ? ` Next: ${blocker.next_step}` : ""}`;
}

function throwBlockerOrError(blocker: ChatGptBrowserStatus["blocker"] | undefined, fallback: string): never {
  if (blocker) throw new ChatGptBrowserBlockerError(blocker);
  throw new Error(fallback);
}

async function evaluateOnPage<T>(page: DevtoolsPage, expression: string, options: { timeoutMs?: number; stopOnDialog?: boolean } = {}): Promise<T> {
  const cdp = await connectCdp(page.webSocketDebuggerUrl, options.timeoutMs, options);
  try {
    await cdp.send("Runtime.enable");
    return await cdp.evaluate<T>(expression);
  } finally {
    cdp.close();
  }
}

// Every CDP connect and command is bounded, even when the caller passes no
// explicit timeout, so a frozen browser (half-open TCP that never fires open,
// or a command that never gets a reply) rejects instead of leaving the poll
// loop blocked forever. The debug port is loopback, so any healthy single
// round-trip completes well under this ceiling.
const CDP_DEFAULT_TIMEOUT_MS = 20_000;

export function resolveCdpTimeoutMs(explicit?: number): number {
  return typeof explicit === "number" && explicit > 0 ? explicit : CDP_DEFAULT_TIMEOUT_MS;
}

async function connectCdp(webSocketUrl: string, timeoutMs?: number, options: { stopOnDialog?: boolean } = {}): Promise<{
  send: (method: string, params?: Record<string, unknown>) => Promise<CdpResponse>;
  evaluate: <T>(expression: string) => Promise<T>;
  /** Dialog types answered on this connection, so a caller can say it happened. */
  dialogsAnswered: string[];
  crashed: () => boolean;
  close: () => void;
}> {
  const effectiveTimeoutMs = resolveCdpTimeoutMs(timeoutMs);
  const WebSocketConstructor = globalThis.WebSocket ?? WsWebSocket;
  const ws = new WebSocketConstructor(webSocketUrl);
  let id = 0;
  const pending = new Map<
    number,
    { method: string; resolve: (value: CdpResponse) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }
  >();
  let crashError: ChatGptBrowserBlockerError | undefined;
  let dialogError: Error | undefined;
  /** Types of JavaScript dialog answered on this connection. */
  const dialogsAnswered: string[] = [];
  ws.addEventListener("message", (event) => {
    let message: CdpResponse;
    try {
      const data = typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8");
      message = JSON.parse(data) as CdpResponse;
    } catch {
      // A malformed/binary frame must not throw inside the listener (it would
      // be uncaught); drop it - a real response arrives on a later frame or
      // the per-command timeout fires.
      return;
    }
    const method = (message as { method?: string }).method;
    if (method === "Inspector.targetCrashed") {
      crashError = new ChatGptBrowserBlockerError(crashedTabBlocker());
      for (const [messageId, waiter] of pending) {
        if (waiter.method === "Inspector.enable" || waiter.method === "Page.reload") continue;
        if (waiter.timer) clearTimeout(waiter.timer);
        pending.delete(messageId);
        waiter.reject(crashError);
      }
      return;
    }
    if (method === "Inspector.targetReloadedAfterCrash") {
      crashError = undefined;
      return;
    }
    if (message.id && pending.has(message.id)) {
      const waiter = pending.get(message.id)!;
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve(message);
      pending.delete(message.id);
      return;
    }
    // A JavaScript dialog halts the page's main thread: every evaluate after it
    // waits forever, and Page.enable stops answering too, so a client that had
    // not enabled the domain BEFORE the dialog appeared cannot dismiss it - the
    // browser answers "no dialog is showing". Measured live, that is the whole
    // of the "Chrome DevTools command timed out" wedge. Answering it here is
    // the only cure, and it has to be armed in advance.
    if ((message as { method?: string }).method === "Page.javascriptDialogOpening") {
      if (options.stopOnDialog) {
        dialogError = new Error("ChatGPT opened a JavaScript confirmation; diagnostic stopped without answering it");
        for (const waiter of pending.values()) {
          if (waiter.timer) clearTimeout(waiter.timer);
          waiter.reject(dialogError);
        }
        pending.clear();
        ws.close();
        return;
      }
      const type = (message as { params?: { type?: string } }).params?.type;
      const answer = javascriptDialogResponse(type);
      dialogsAnswered.push(type ?? "unknown");
      ws.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: answer }));
    }
  });
  ws.addEventListener("close", () => {
    for (const [messageId, waiter] of pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(crashError ?? new Error("Chrome DevTools websocket closed"));
      pending.delete(messageId);
    }
  });
  // Persistent error listener: the connect promise only registers a one-shot
  // "error" handler, so a second post-open "error" would otherwise be an
  // unhandled EventEmitter 'error' and crash the process. Reject any in-flight
  // commands (a "close" normally follows and clears the rest).
  ws.addEventListener("error", () => {
    for (const [messageId, waiter] of pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(new Error("Chrome DevTools websocket error"));
      pending.delete(messageId);
    }
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("Chrome DevTools websocket timed out"));
    }, Math.max(1, effectiveTimeoutMs));
    ws.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    ws.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error("Chrome DevTools websocket failed"));
      },
      { once: true }
    );
    // A socket that closes during connect without firing "error" would
    // otherwise wait the full timeout; fail fast instead.
    ws.addEventListener(
      "close",
      () => {
        clearTimeout(timer);
        reject(new Error("Chrome DevTools websocket closed during connect"));
      },
      { once: true }
    );
  });
  /** The timeout that closed this socket, so later commands can name it rather than a bare closed socket. */
  let closedByTimeout: string | undefined;
  const send = (method: string, params: Record<string, unknown> = {}) => {
    if (dialogError) return Promise.reject(dialogError);
    if (crashError && method !== "Inspector.enable" && method !== "Page.reload") return Promise.reject(crashError);
    // Once a timeout has closed the socket, every later command would sit out
    // its own full timeout for an answer that cannot come. Measured cost of not
    // checking: a 14-probe confirmation loop turning into minutes of silence.
    // The rejection carries the timeout that did the closing: a caller that
    // swallowed that first error and moved on would otherwise report "socket
    // not open", which names neither the stalled tab nor the dialog cure.
    if (ws.readyState !== WebSocketConstructor.OPEN) {
      return Promise.reject(
        new Error(
          closedByTimeout
            ? `${closedByTimeout} (the connection was closed by that timeout before ${method})`
            : `Chrome DevTools websocket is not open (${method})`
        )
      );
    }
    const messageId = ++id;
    return new Promise<CdpResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(messageId);
        closedByTimeout = `Chrome DevTools command timed out: ${method}`;
        ws.close();
        reject(new Error(closedByTimeout));
      }, Math.max(1, effectiveTimeoutMs));
      pending.set(messageId, { method, resolve, reject, timer });
      ws.send(JSON.stringify({ id: messageId, method, params }));
    });
  };
  // Armed before anything else is asked of the page, because after a dialog
  // opens it is too late.
  //
  // Fire and forget rather than awaited: on a page that is ALREADY wedged,
  // Page.enable never answers either, and the ordinary send path closes the
  // socket when a command times out. Awaiting it there would have turned the
  // caller's diagnosis from "command timed out: Runtime.enable" - which at
  // least names what was being attempted - into a bare "websocket closed".
  // Nothing waits on the arming, so a build without the domain is no worse off.
  // Inspector is browser-side and replays an existing renderer crash. Runtime
  // and DOM commands cannot diagnose that state because the renderer is gone.
  try {
    await send("Inspector.enable");
  } catch (error) {
    ws.close();
    throw error;
  }
  ws.send(JSON.stringify({ id: ++id, method: "Page.enable", params: {} }));
  const evaluate = async <T>(expression: string) => {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (response.error?.message) throw new Error(response.error.message);
    if (response.result?.exceptionDetails) throw new Error("Runtime.evaluate failed");
    return response.result?.result?.value as T;
  };
  return { send, evaluate, dialogsAnswered, crashed: () => crashError !== undefined, close: () => ws.close() };
}

// In-page reasoning-header placeholder test, shared by statusExpression and
// answerExpression. MUST stay in sync with isUsableChatGptAnswer: a header
// ("Thinking", "Thought for 5s", "9s 동안 생각함") is a placeholder ONLY when it is
// the entire single line. A real answer that merely starts with "Thinking
// about..." must NOT be flagged as still-generating (it previously was, because
// the old regex matched any prefix - causing false send-refusals and false
// timeouts). Expects in-scope vars `ansStripped` (trimmed, trailing dots
// removed) and `ansLines` (non-empty lines).
export const CHATGPT_THINKING_PLACEHOLDER_JS =
  `ansLines.length <= 1 && (/^(생각\\s*중|thinking)$/i.test(ansStripped) || /^thought (for|about)\\b.*$/i.test(ansStripped) || /\\d+\\s*s\\s*동안\\s*생각함$/.test(ansStripped) || /(^|\\s)(생각\\s*중|thinking)$/i.test(ansStripped))`;

/**
 * An assistant message as markdown, read from its rendered DOM.
 *
 * innerText drops what markdown carries. Measured 2026-10-06/07: headings lost
 * their #, numbered lists their numbers, bullets their markers, links their
 * urls, code blocks their fences (gaining the toolbar's "Python"/"Run"),
 * tables their structure, KaTeX math came back one glyph per line and twice,
 * and source pills became loose lines. The transcript API that held the
 * markdown is not used (internal endpoints were removed on purpose), so the
 * rendered tree is walked instead: block elements become markdown blocks,
 * ChatGPT's own copy markers ([data-markdown-copy]) identify code blocks,
 * inline code and the toolbar to leave out, math is written from
 * [data-math-source], and a source pill becomes " [label](url)" or
 * " [label]". When nothing could be read, the page text is returned as is.
 */
export const CHATGPT_RENDERED_MESSAGE_TEXT_JS = `
    const renderedMessageText = (root) => {
      const NL = String.fromCharCode(10);
      const BT = String.fromCharCode(96);
      const isSpaceChar = (ch) => ch === " " || ch === NL || ch === String.fromCharCode(9) || ch === String.fromCharCode(13);
      const tagOf = (node) => (node.tagName || "").toLowerCase();
      const attr = (node, name) => (node.getAttribute ? node.getAttribute(name) : null);
      const hasClass = (node, name) => (" " + (attr(node, "class") || "") + " ").includes(" " + name + " ");
      const children = (node) => [...(node.childNodes || [])];
      const findAll = (node, test, out = []) => {
        for (const child of children(node)) {
          if (child.nodeType !== 1) continue;
          if (test(child)) out.push(child);
          findAll(child, test, out);
        }
        return out;
      };
      const collapse = (value) => {
        let out = "";
        let space = false;
        for (const ch of value) {
          if (isSpaceChar(ch)) { space = true; continue; }
          if (space) out += " ";
          space = false;
          out += ch;
        }
        return space ? out + " " : out;
      };
      const trimEnd = (value) => { let end = value.length; while (end > 0 && isSpaceChar(value[end - 1])) end -= 1; return value.slice(0, end); };
      // The newer answer renderer sets white-space: pre-line on a paragraph,
      // so a newline inside it is a line break on screen (measured
      // 2026-10-28). Collapsing it like source whitespace returned "alpha beta"
      // for an answer showing alpha and beta on two lines. Spaces and tabs
      // still collapse; only the newlines stay.
      const collapseKeepingLines = (value) => {
        let out = "";
        let space = false;
        for (const ch of value) {
          if (ch === NL) { while (out.endsWith(" ")) out = out.slice(0, -1); out += NL; space = false; continue; }
          if (isSpaceChar(ch)) { space = true; continue; }
          if (space && out && !out.endsWith(NL)) out += " ";
          space = false;
          out += ch;
        }
        return space && !out.endsWith(NL) ? out + " " : out;
      };
      const keepsLineBreaks = (node, inherited) => {
        if (!node || node.nodeType !== 1) return inherited;
        let whiteSpace = null;
        try {
          const view = node.ownerDocument && node.ownerDocument.defaultView;
          if (view && typeof view.getComputedStyle === "function") whiteSpace = view.getComputedStyle(node).whiteSpace;
        } catch (error) {
          whiteSpace = null;
        }
        if (!whiteSpace) {
          const style = (attr(node, "style") || "").toLowerCase();
          const at = style.indexOf("white-space");
          if (at >= 0) whiteSpace = style.slice(at).split(":")[1].split(";")[0].trim();
        }
        if (!whiteSpace) return inherited;
        return whiteSpace === "pre" || whiteSpace === "pre-wrap" || whiteSpace === "pre-line" || whiteSpace === "break-spaces";
      };
      const isCheckbox = (node) => attr(node, "role") === "checkbox" || (tagOf(node) === "input" && attr(node, "type") === "checkbox");
      const skipped = (node) => {
        const tag = tagOf(node);
        if (isCheckbox(node)) return false;
        return tag === "button" || tag === "svg" || tag === "script" || tag === "style" || tag === "img" ||
          attr(node, "hidden") !== null || attr(node, "data-markdown-copy") === "exclude" || hasClass(node, "sr-only");
      };
      const isMath = (node) => attr(node, "data-math-source") !== null || hasClass(node, "katex") || hasClass(node, "katex-display");
      const mathSource = (node) => {
        const source = attr(node, "data-math-source");
        if (source !== null) return source;
        const annotation = findAll(node, (n) => tagOf(n) === "annotation")[0];
        return annotation ? annotation.textContent || "" : node.textContent || "";
      };
      // Inline math carries data-math-display="false" (measured), so the value counts, not its presence.
      const isDisplayMath = (node) => attr(node, "data-math-display") === "true" || hasClass(node, "katex-display");
      const isCodeBlock = (node) => attr(node, "data-markdown-copy") === "code-block" || tagOf(node) === "pre";
      // A mermaid block is drawn as an SVG preview whose only text is the
      // toolbar and node labels (measured 2026-10-21); its source is in the
      // React props of the preview's fiber ancestors, as CodeMirror's is in
      // its editor state.
      const isMermaidPreview = (node) => attr(node, "data-chatgpt-mermaid-preview") !== null;
      const mermaidBlock = (node) => {
        let source = null;
        try {
          const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber"));
          let fiber = fiberKey ? node[fiberKey] : null;
          for (let depth = 0; fiber && depth < 12 && source === null; depth += 1, fiber = fiber.return) {
            const content = fiber.memoizedProps && fiber.memoizedProps.content;
            if (typeof content === "string" && content.trim()) source = trimEnd(content);
          }
        } catch (error) {
          source = null;
        }
        if (source === null) return "[mermaid diagram - open the thread to see its source]";
        const longestRun = (source.match(new RegExp(BT + "+", "g")) || []).reduce((most, run) => Math.max(most, run.length), 0);
        const fence = BT.repeat(Math.max(3, longestRun + 1));
        return fence + "mermaid" + NL + source + NL + fence;
      };
      const BLOCK_TAGS = ["p", "div", "section", "article", "figure", "ul", "ol", "li", "table", "blockquote", "pre", "hr", "h1", "h2", "h3", "h4", "h5", "h6"];
      const isBlock = (node) => node.nodeType === 1 && !skipped(node) &&
        (BLOCK_TAGS.includes(tagOf(node)) || isCodeBlock(node) || isMermaidPreview(node) || (isMath(node) && isDisplayMath(node)) ||
          (tagOf(node) === "span" && findAll(node, (n) => BLOCK_TAGS.includes(tagOf(n))).length > 0));
      // The renderer web-search answers use since 2026-10-10 marks a source as a
      // badge inside a popover trigger; its urls only exist once it is opened.
      const isSourceBadge = (node) => attr(node, "data-d-component") === "popover-trigger" && findAll(node, (n) => attr(n, "data-pill") !== null).length > 0;
      // ChatGPT's link component appends utm_source=chatgpt.com to every link
      // it renders (measured 2026-10-28), a parameter the answer never wrote.
      const untracked = (href) => {
        const hashAt = href.indexOf("#");
        const base = hashAt === -1 ? href : href.slice(0, hashAt);
        const queryAt = base.indexOf("?");
        if (queryAt === -1) return href;
        const params = base.slice(queryAt + 1).split("&").filter((param) => param !== "utm_source=chatgpt.com");
        return base.slice(0, queryAt) + (params.length > 0 ? "?" + params.join("&") : "") + (hashAt === -1 ? "" : href.slice(hashAt));
      };
      const pill = (node) => {
        const label = collapse(node.textContent || "").trim();
        if (!label) return "";
        const link = findAll(node, (n) => tagOf(n) === "a" && (attr(n, "href") || "").startsWith("http"))[0];
        return link ? "[" + label + "](" + untracked(attr(link, "href")) + ")" : "[" + label + "]";
      };
      // Inline code goes in a backtick run longer than any inside it, padded
      // with a space when it starts or ends with a backtick, or has a space at
      // both ends that markdown would strip. One backtick each side turned the
      // code a\`b into a one-letter span and a stray backtick (measured
      // 2026-10-29).
      const inlineCode = (value) => {
        const longestRun = (value.match(new RegExp(BT + "+", "g")) || []).reduce((most, run) => Math.max(most, run.length), 0);
        const ticks = BT.repeat(longestRun + 1);
        const pad = value.startsWith(BT) || value.endsWith(BT) || (value.startsWith(" ") && value.endsWith(" ") && value.trim() !== "") ? " " : "";
        return ticks + pad + value + pad + ticks;
      };
      const inline = (node, keep) => {
        const keepLines = keepsLineBreaks(node, keep === true);
        let out = "";
        for (const child of children(node)) {
          const piece = inlineNode(child, keepLines);
          if (!piece) continue;
          // A source pill sits right after its sentence; keep one space before it.
          if (child.nodeType === 1 && (attr(child, "data-chatgpt-copy-reference") !== null || isSourceBadge(child)) && out && !isSpaceChar(out[out.length - 1])) out += " ";
          out += piece;
        }
        return out;
      };
      const inlineNode = (node, keep) => {
        if (node.nodeType === 3) return keep === true ? collapseKeepingLines(node.textContent || "") : collapse(node.textContent || "");
        if (node.nodeType !== 1 || skipped(node)) return "";
        const tag = tagOf(node);
        // A task list item's box (measured: button[role=checkbox][aria-checked]).
        if (isCheckbox(node)) return (attr(node, "aria-checked") === "true" || attr(node, "checked") !== null ? "[x]" : "[ ]") + " ";
        if (isMath(node)) return isDisplayMath(node) ? "$$" + mathSource(node) + "$$" : "$" + mathSource(node) + "$";
        if (attr(node, "data-chatgpt-copy-reference") !== null || isSourceBadge(node)) return pill(node);
        if (attr(node, "data-markdown-copy") === "inline-code" || tag === "code") return inlineCode(node.textContent || "");
        if (tag === "br") return NL;
        const inner = inline(node, keep);
        // The newer renderer marks bold as span[data-d-default-strong], italic
        // as span[data-d-font-style=italic] and strikethrough as
        // span[data-d-text-decoration=line-through] (measured 2026-10-28; only
        // bold was read, so the other two came back as plain words). One
        // element can carry several, so each applies in turn.
        const strong = tag === "strong" || tag === "b" || attr(node, "data-d-default-strong") !== null;
        const italic = tag === "em" || tag === "i" || attr(node, "data-d-font-style") === "italic";
        const struck = tag === "del" || tag === "s" || (attr(node, "data-d-text-decoration") || "").includes("line-through");
        if (strong || italic || struck) {
          let marked = inner.trim();
          if (!marked) return "";
          if (strong) marked = "**" + marked + "**";
          if (italic) marked = "*" + marked + "*";
          if (struck) marked = "~~" + marked + "~~";
          return marked;
        }
        if (tag === "a") {
          const href = attr(node, "href") || "";
          return href.startsWith("http") && inner.trim() ? "[" + inner.trim() + "](" + untracked(href) + ")" : inner;
        }
        return inner;
      };
      const codeBlock = (node) => {
        // CodeMirror renders only the lines in view: a 150-line block came back
        // with 36 (measured 2026-10-07). Its editor holds the whole document.
        const editorContent = findAll(node, (n) => hasClass(n, "cm-content"))[0];
        let fullCode = null;
        try {
          const view = editorContent && ((editorContent.cmTile && editorContent.cmTile.view) || (editorContent.cmView && editorContent.cmView.view));
          const doc = view && view.state && view.state.doc;
          if (doc && typeof doc.toString === "function") fullCode = String(doc.toString());
        } catch (error) {
          fullCode = null;
        }
        const lines = findAll(node, (n) => hasClass(n, "cm-line")).map((line) => line.textContent || "");
        const pre = tagOf(node) === "pre" ? node : findAll(node, (n) => tagOf(n) === "pre")[0];
        // Some blocks keep their text in a source element with no <pre>
        // (measured 2026-10-19), and the whole block's text carries the toolbar.
        const source = pre || findAll(node, (n) => attr(n, "data-code-block-source") !== null)[0];
        const code = fullCode !== null ? trimEnd(fullCode) : lines.length > 0 ? lines.join(NL) : trimEnd(source ? source.textContent || "" : node.textContent || "");
        const editor = findAll(node, (n) => attr(n, "data-language") !== null)[0];
        const toolbar = findAll(node, (n) => attr(n, "data-markdown-copy") === "exclude")[0];
        const label = toolbar ? collapse(findAll(toolbar, (n) => n.nodeType === 1 && tagOf(n) === "div" && children(n).every((c) => c.nodeType === 3)).map((n) => n.textContent || "")[0] || "").trim() : "";
        const language = ((editor && attr(editor, "data-language")) || label).trim().toLowerCase();
        // A fence must be longer than any backtick run inside, or a block that
        // shows a fenced example is closed early by it.
        const longestRun = (code.match(new RegExp(BT + "+", "g")) || []).reduce((most, run) => Math.max(most, run.length), 0);
        const fence = BT.repeat(Math.max(3, longestRun + 1));
        return fence + language + NL + code + NL + fence;
      };
      const table = (node) => {
        const cell = (value) => collapse(value).trim().split("|").join(String.fromCharCode(92) + "|");
        const cellNodes = findAll(node, (n) => tagOf(n) === "tr").map((row) => children(row).filter((c) => c.nodeType === 1));
        const rows = cellNodes.map((cells) => cells.map((c) => cell(inline(c))));
        if (rows.length === 0) return "";
        // The newer renderer marks a column written :---, :---: or ---: with
        // data-d-align start, center or end on its cells, and a plain column
        // with none (measured 2026-10-29); every column came back as ---.
        const rule = (c) => {
          const align = attr(c, "data-d-align");
          return align === "start" ? ":---" : align === "center" ? ":---:" : align === "end" ? "---:" : "---";
        };
        const line = (cells) => "| " + cells.join(" | ") + " |";
        return [line(rows[0]), line(cellNodes[0].map(rule)), ...rows.slice(1).map(line)].join(NL);
      };
      const list = (node, keep) => {
        const ordered = tagOf(node) === "ol";
        let number = parseInt(attr(node, "start") || "1", 10);
        if (!Number.isFinite(number)) number = 1;
        const items = [];
        for (const item of children(node)) {
          if (item.nodeType !== 1 || tagOf(item) !== "li") continue;
          const marker = ordered ? number + "." : "-";
          number += 1;
          const words = [];
          const nested = [];
          let buffer = "";
          const keepItemLines = keepsLineBreaks(item, keep === true);
          for (const child of children(item)) {
            const tag = child.nodeType === 1 ? tagOf(child) : "";
            if (tag === "ul" || tag === "ol") { nested.push(list(child, keepItemLines)); continue; }
            if (isBlock(child)) { if (buffer.trim()) words.push(buffer.trim()); buffer = ""; const b = block(child, keepItemLines); if (b) words.push(b); continue; }
            buffer += inlineNode(child, keepItemLines);
          }
          if (buffer.trim()) words.push(buffer.trim());
          // A block spanning lines (a code block, a table) is a paragraph of its own.
          const body = words.reduce((text, word) => (!text ? word : text + (text.includes(NL) || word.includes(NL) ? NL + NL : " ") + word), "");
          // An item's later lines sit at its content column, after the marker
          // and its space. They came back at column 0, or three spaces in for a
          // nested list, so a code block, table, quote or second paragraph
          // ended the item and a list under item 10 was not nested (measured
          // 2026-10-29). Nested content is laid out from column 0 and shifted.
          const pad = " ".repeat(marker.length + 1);
          const lines = (body + (nested.length ? NL + nested.join(NL) : "")).split(NL);
          items.push(marker + " " + lines.map((line, at) => (at === 0 || !line ? line : pad + line)).join(NL));
        }
        return items.join(NL);
      };
      const block = (node, keep) => {
        if (node.nodeType === 3) return (keep === true ? collapseKeepingLines(node.textContent || "") : collapse(node.textContent || "")).trim();
        if (node.nodeType !== 1 || skipped(node)) return "";
        const tag = tagOf(node);
        if (isMath(node)) return isDisplayMath(node) ? "$$" + NL + mathSource(node) + NL + "$$" : "$" + mathSource(node) + "$";
        if (isCodeBlock(node)) return codeBlock(node);
        if (isMermaidPreview(node)) return mermaidBlock(node);
        if (tag === "table") return table(node);
        if (/^h[1-6]$/.test(tag)) return "#".repeat(Number(tag[1])) + " " + inline(node).trim();
        if (tag === "ul" || tag === "ol") return list(node, keepsLineBreaks(node, keep === true));
        // The newer renderer draws a rule as an empty
        // div[data-d-component=divider] (measured 2026-10-29).
        if (tag === "hr" || attr(node, "data-d-component") === "divider") return "---";
        if (tag === "blockquote") return blocks(node, keep).split(NL).map((line) => "> " + line).join(NL);
        if (tag === "p") return inline(node, keep).trim();
        return blocks(node, keep);
      };
      const blocks = (node, keep) => {
        const keepLines = keepsLineBreaks(node, keep === true);
        const parts = [];
        let buffer = "";
        const flush = () => { if (buffer.trim()) parts.push(buffer.trim()); buffer = ""; };
        for (const child of children(node)) {
          if (isBlock(child)) { flush(); const b = block(child, keepLines); if (b) parts.push(b); continue; }
          buffer += inlineNode(child, keepLines);
        }
        flush();
        return parts.join(NL + NL);
      };
      const markdown = blocks(root).trim();
      return markdown || root.innerText || "";
    };
    // A sent user turn renders inline code as <code>, dropping its backticks
    // from innerText (measured 2026-10-07), and the request is matched against
    // what was typed. Each inline code span gets its backticks back, in page order.
    const inlineCodes = (root) =>
      [...root.querySelectorAll('code')].filter((code) => {
        if (code.closest('pre')) return false;
        const value = code.textContent || "";
        // A fenced block in a user turn is one <code> outside any <pre>
        // (measured); inline code is a single line.
        return value.length > 0 && !value.includes(String.fromCharCode(10));
      });
    // Backtick text nodes go in beside each span for one innerText read and come
    // straight out again, so they land where the span is. Searching the text for
    // the span's value put them on an earlier plain occurrence of the same words
    // and refused a request that had posted (measured 2026-10-24). All of it runs
    // in one synchronous evaluation, so the page never renders in between.
    const userMessageTextAtCodePositions = (root) => {
      const doc = root.ownerDocument;
      if (!doc || typeof doc.createTextNode !== "function") return undefined;
      const tick = String.fromCharCode(96);
      const inserted = [];
      try {
        for (const code of inlineCodes(root)) {
          const parent = code.parentNode;
          if (!parent || typeof parent.insertBefore !== "function") return undefined;
          const before = doc.createTextNode(tick);
          const after = doc.createTextNode(tick);
          parent.insertBefore(before, code);
          inserted.push(before);
          parent.insertBefore(after, code.nextSibling);
          inserted.push(after);
        }
        return root.innerText || "";
      } finally {
        for (const node of inserted) node.parentNode?.removeChild(node);
      }
    };
    const userMessageText = (root) => {
      const placed = userMessageTextAtCodePositions(root);
      if (placed !== undefined) return placed;
      let text = root.innerText || "";
      const tick = String.fromCharCode(96);
      let cursor = 0;
      for (const code of [...root.querySelectorAll('code')]) {
        if (code.closest('pre')) continue;
        const value = code.textContent || "";
        // A fenced block in a user turn is one <code> outside any <pre>
        // (measured); inline code is a single line.
        if (!value || value.includes(String.fromCharCode(10))) continue;
        // The span's text can also occur inside a word earlier on ("x" in
        // "exact"), so only an occurrence on word boundaries counts.
        const wordChar = (ch) => !!ch && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_");
        let at = text.indexOf(value, cursor);
        while (at >= 0 && ((wordChar(value[0]) && wordChar(text[at - 1])) || (wordChar(value[value.length - 1]) && wordChar(text[at + value.length])))) {
          at = text.indexOf(value, at + 1);
        }
        if (at < 0) continue;
        if (text[at - 1] === tick && text[at + value.length] === tick) { cursor = at + value.length + 1; continue; }
        const rendered = tick + value + tick;
        text = text.slice(0, at) + rendered + text.slice(at + value.length);
        cursor = at + rendered.length;
      }
      return text;
    };`;

/**
 * Lines that say which model or effort the composer is on, for the hints a
 * consult reports and saves.
 *
 * They were every line of the whole page matching /GPT|Pro|.../i, so the saved
 * answer of every consult listed sidebar project names, conversation titles
 * and the request marker (measured 2026-10-07: 179 saved answers in one test
 * repo carried a project name). They now come only from the model selector
 * and the visible composer form, matched on word boundaries.
 *
 * Measured 2026-11-03, a page can hold more than the composer: a new chat keeps
 * the home page's composer, with its own trigger, mounted but hidden ahead of
 * the conversation's, and an "Edit message" editor is a visible form inside
 * the user turn. Taking the first trigger and every visible form reported the
 * hidden composer's model and the prompt being edited, so only the visible
 * composer outside the messages counts, and not the text typed into it.
 */
export const CHATGPT_MODEL_HINTS_JS = `
    const modelHintLines = () => {
      const sources = [];
      const shown = (el) => el.getClientRects().length > 0 && !(el.parentElement && el.parentElement.closest('[data-message-author-role],[data-chatgpt-search-unit-key]'));
      const trigger = [...document.querySelectorAll('button[aria-label="Select ChatGPT model"],[data-testid="model-switcher-dropdown-button"]')].find(shown);
      // The trigger's text names the model; its aria-label only names the control.
      if (trigger) sources.push(trigger.innerText || "");
      const editor = [...document.querySelectorAll('#prompt-textarea,[contenteditable="true"],textarea')].find(shown);
      const form = editor && editor.closest("form");
      if (form) {
        const typed = (editor.innerText || editor.value || "").split(String.fromCharCode(10)).map((line) => line.trim());
        sources.push((form.innerText || "").split(String.fromCharCode(10)).filter((line) => !typed.includes(line.trim())).join(String.fromCharCode(10)));
      }
      const modelish = /\\b(?:ChatGPT|GPT(?:-[\\w.]+)?|Pro|Plus|Thinking|Instant|Extra High|High|Medium|Auto|Latest)\\b/i;
      const seen = [];
      for (const line of sources.join(String.fromCharCode(10)).split(String.fromCharCode(10))) {
        const trimmed = line.trim();
        if (trimmed && trimmed.length <= 80 && modelish.test(trimmed) && !seen.includes(trimmed)) seen.push(trimmed);
      }
      return seen.slice(0, 30);
    };`;


/**
 * ChatGPT collapses a long user turn behind "Show more" and leaves the rest
 * out of the DOM (measured 2026-10-13: 10,250 of 12,095 characters, the request
 * marker among the missing). Clicking it only changes what is displayed, and
 * the full text renders after the click returns, so the caller reads again.
 */
export const CHATGPT_EXPAND_USER_TURN_JS = `
    const expandCollapsedUserTurn = (node) => {
      if (!node || typeof node.querySelector !== 'function') return false;
      const more = node.querySelector('button[aria-expanded="false"]');
      if (!more) return false;
      more.click();
      return true;
    };`;

function chatGptTranscriptExpressionHelpers(): string {
  const transcriptMessageSelector = JSON.stringify(CHATGPT_TRANSCRIPT_MESSAGE_SELECTOR);
  const userMessageBubbleSelector = JSON.stringify(CHATGPT_USER_MESSAGE_BUBBLE_SELECTOR);
  return `${CHATGPT_RENDERED_MESSAGE_TEXT_JS}${CHATGPT_EXPAND_USER_TURN_JS}
    const transcriptMessageSelector = ${transcriptMessageSelector};
    const userMessageBubbleSelector = ${userMessageBubbleSelector};
    // The turn is numbered ("fallback-turn-3") or, measured 2026-11-17, named
    // by its id (a UUID); a named turn's order is its place on the page.
    const fallbackMessageKeyPattern = /^(?:fallback-turn-(\\d+)|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})):(\\d+):(user|assistant)$/;
    const readChatGptTranscriptMessage = (node) => {
      const legacyRole = node.getAttribute('data-message-author-role');
      const fallbackKey = node.getAttribute('data-content-search-unit-key') || "";
      const fallbackMatch = fallbackMessageKeyPattern.exec(fallbackKey);
      const legacyMessageRole = legacyRole === "user" || legacyRole === "assistant" ? legacyRole : undefined;
      let source;
      let role;
      let turn;
      let turnId;
      let position;
      if (fallbackMatch) {
        source = "fallback";
        role = fallbackMatch[4];
        turnId = fallbackMatch[2];
        turn = turnId === undefined ? Number(fallbackMatch[1]) : undefined;
        position = Number(fallbackMatch[3]);
        if ((turnId === undefined && !Number.isSafeInteger(turn)) || !Number.isSafeInteger(position)) return { invalid: true, source, turn, position };
        if (legacyRole !== null && legacyRole !== role) return { invalid: true, source, turn, position };
      } else if (legacyMessageRole) {
        source = "legacy";
        role = legacyMessageRole;
      } else {
        return undefined;
      }
      let modelSlug = node.getAttribute('data-message-model-slug') || undefined;
      if (!modelSlug && typeof node.closest === "function") {
        const tagged = node.closest('[data-message-model-slug]');
        if (tagged) modelSlug = tagged.getAttribute('data-message-model-slug') || undefined;
      }
      // An assistant turn is read from its answer body when it has one, so the
      // unit's screen-reader heading stays out; a user turn is read as typed.
      const selection = role === "assistant" && typeof node.querySelector === "function" ? node.querySelector('[data-chatgpt-selection-message-id]') : null;
      let messageText = role === "assistant" ? renderedMessageText(selection || node) : userMessageText(node);
      if (source === "fallback" && role === "assistant") {
        const directChildren = Array.from(node.children || []);
        const heading = directChildren[0];
        const body = directChildren[1];
        const headingClasses = (heading?.getAttribute("class") || "").split(/\\s+/).filter(Boolean);
        const measuredAssistantShape = directChildren.length === 2 &&
          heading?.tagName?.toLowerCase() === "h4" && headingClasses.includes("sr-only") &&
          body?.tagName?.toLowerCase() === "div";
        if (measuredAssistantShape && !selection) messageText = renderedMessageText(body);
      }
      return { source, role, turn, turnId, position, text: messageText, modelSlug, node };
    };
    const isInsideChatGptTranscriptMessage = (node) => {
      if (!node || typeof node.closest !== "function") return false;
      if (node.closest(userMessageBubbleSelector)) return true;
      const message = node.closest(transcriptMessageSelector);
      if (!message) return false;
      if (message.getAttribute('data-message-author-role') !== null) return true;
      return fallbackMessageKeyPattern.test(message.getAttribute('data-content-search-unit-key') || "");
    };
    // ChatGPT keeps a previously opened conversation mounted but hidden
    // (measured 2026-10-06: two turns without a box on a project home), and
    // counting them made a fresh chat look like an existing conversation.
    // A display:contents node has no box of its own, so its children decide.
    const isRenderedMessageNode = (node) =>
      node.getClientRects().length > 0 || [...(node.children || [])].some((child) => child.getClientRects().length > 0);
    const collectChatGptTranscriptMessages = () => {
      const nodes = [...document.querySelectorAll(transcriptMessageSelector)].filter(isRenderedMessageNode);
      const fallbackNodes = nodes.filter((node) => fallbackMessageKeyPattern.test(node.getAttribute('data-content-search-unit-key') || ""));
      if (fallbackNodes.length > 0) {
        const legacyMessageNodes = nodes.filter((node) => {
          const role = node.getAttribute('data-message-author-role');
          return role === "user" || role === "assistant";
        });
        if (legacyMessageNodes.some((node) => !fallbackNodes.includes(node))) return [];
        const fallbackMessages = fallbackNodes.map(readChatGptTranscriptMessage);
        if (fallbackMessages.some((message) => !message || message.invalid)) return [];
        // Named turns are numbered in page order. A page mixing both kinds of
        // key has no order prodex can trust, so it reads as no transcript.
        const named = fallbackMessages.filter((message) => message.turnId !== undefined);
        if (named.length > 0) {
          if (named.length !== fallbackMessages.length) return [];
          const order = [];
          for (const message of named) {
            if (!order.includes(message.turnId)) order.push(message.turnId);
            message.turn = order.indexOf(message.turnId);
          }
        }
        const coordinates = new Set();
        for (const message of fallbackMessages) {
          const coordinate = message.turn + ":" + message.position;
          if (coordinates.has(coordinate)) return [];
          coordinates.add(coordinate);
        }
        return fallbackMessages.sort((left, right) => left.turn - right.turn || left.position - right.position);
      }
      return nodes.map(readChatGptTranscriptMessage).filter((message) => message && !message.invalid && message.source === "legacy");
    };
    const latestAssistantForLatestUser = (messages) => {
      const lastUserIndex = messages.map((message) => message.role).lastIndexOf("user");
      if (lastUserIndex < 0) return undefined;
      const user = messages[lastUserIndex];
      const assistants = messages.slice(lastUserIndex + 1).filter((message) =>
        message.role === "assistant" && (user.source !== "fallback" || (message.source === "fallback" && message.turn === user.turn))
      );
      return assistants.at(-1);
    };
  `;
}

export function chatGptPromptPostedExpression(requestId: string): string {
  return `(() => {
    ${chatGptTranscriptExpressionHelpers()}
    const last = collectChatGptTranscriptMessages().filter((message) => message.role === "user").at(-1);
    if (last && expandCollapsedUserTurn(last.node.querySelector?.(userMessageBubbleSelector) || last.node)) return false;
    return Boolean(last && last.text.includes(${JSON.stringify(`[prodex-request:${requestId}]`)}));
  })()`;
}

export function statusExpression(): string {
  const excludedTextSelector = JSON.stringify(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS);
  const blockerScanExcludedSelector = JSON.stringify(CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS);
  const responseChoiceSelector = JSON.stringify(CHATGPT_RESPONSE_CHOICE_SELECTOR);
  const generatingControlPattern = JSON.stringify(CHATGPT_GENERATING_CONTROL_PATTERN.source);
  const generatingControlFlags = JSON.stringify(CHATGPT_GENERATING_CONTROL_PATTERN.flags);
  return `(() => {${CHATGPT_MODEL_HINTS_JS}${CHATGPT_STREAMING_SIGNAL_JS}
    ${composerExpressionHelpers()}
    const text = document.body?.innerText || "";
    const runtimeExcludedTextSelector = ${excludedTextSelector};
    const blockerScanExcludedSelector = ${blockerScanExcludedSelector};
    const generatingControlPattern = new RegExp(${generatingControlPattern}, ${generatingControlFlags});
    ${chatGptTranscriptExpressionHelpers()}
    const visibleTextOutsideMessages = (excludedSelector, skipConversationTitle = false) => {
      if (!document.body) return "";
      // Right after a send, ChatGPT shows the sent prompt as the conversation
      // title, in the page header and in document.title (measured 2026-11-23).
      // A blocker scan that read it stopped a prompt mentioning "권한" as
      // permission_required. A project's home page is titled
      // "ChatGPT - <project name>" and shows the name as its heading.
      const pageTitle = skipConversationTitle ? (document.title || "").trim() : "";
      const titledNames = pageTitle ? [pageTitle, pageTitle.replace(/^ChatGPT\\s*-\\s*/i, "")] : [];
      const parts = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const parent = node.parentElement;
        const value = node.nodeValue?.trim();
        if (!parent || !value) continue;
        if (titledNames.includes(value)) continue;
        if (parent.closest(excludedSelector)) continue;
        if (isInsideChatGptTranscriptMessage(parent)) continue;
        const style = window.getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (!(parent.offsetWidth || parent.offsetHeight || parent.getClientRects().length)) continue;
        parts.push(value);
      }
      return parts.join(String.fromCharCode(10));
    };
    const blockerText = visibleTextOutsideMessages(runtimeExcludedTextSelector);
    const blockerScanText = visibleTextOutsideMessages(blockerScanExcludedSelector, true);
    const lines = text.split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean);
    const visibleControls = [...document.querySelectorAll('button,a,[role="button"]')]
      .filter((el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length))
      .filter((el) => !el.closest(runtimeExcludedTextSelector) && !isInsideChatGptTranscriptMessage(el));
    const visibleButtonLabels = visibleControls
      .map((el) => (el.innerText || el.getAttribute("aria-label") || el.getAttribute("data-testid") || "").trim())
      .filter(Boolean);
    const blockerButtonLabels = visibleControls
      .filter((el) => !el.closest(blockerScanExcludedSelector))
      .map((el) => (el.innerText || el.getAttribute("aria-label") || el.getAttribute("data-testid") || "").trim())
      .filter(Boolean);
    const messages = collectChatGptTranscriptMessages();
    const assistant = messages.filter((message) => message.role === "assistant").at(-1);
    const answer = assistant?.text || "";
    const ansStripped = answer.trim().replace(/\\.+$/, "");
    const ansLines = ansStripped.split(/\\r?\\n/).filter((l) => l.trim());
    const placeholder = ${CHATGPT_THINKING_PLACEHOLDER_JS};
    const hasComposer = Boolean(findChatGptComposerCandidate());
    return {
      title: document.title,
      url: location.href,
      visibilityState: document.visibilityState,
      textSample: text.slice(0, 12000),
      blockerTextSample: blockerText.slice(0, 12000),
      blockerScanTextSample: blockerScanText.slice(0, 12000),
      visibleButtonLabels,
      blockerButtonLabels,
      hasComposer,
      generating: placeholder || streamingSignalVisible() || blockerButtonLabels.some((label) => generatingControlPattern.test(label)),
      awaitingResponseChoice: Boolean(document.querySelector(${responseChoiceSelector})),
      modelHints: modelHintLines(),
      openDialogText: (([...document.querySelectorAll('[role="dialog"]')].find((d) => d.offsetWidth || d.offsetHeight || d.getClientRects().length)?.innerText) || "").trim().slice(0, 200)
    };
  })()`;
}

// Focus, clear, and mark the real composer, WITHOUT inserting text. The prompt
// is typed separately via CDP Input.insertText: ChatGPT's ProseMirror editor
// ignores in-page execCommand/value writes for its internal model (the send
// button then submits an empty message), whereas native CDP-typed input is
// processed correctly. Returns ok so the caller can insert next.
export function prepareComposerExpression(): string {
  return `(() => {
    ${composerExpressionHelpers()}
    const el = findChatGptComposerCandidate();
    if (!el) return { ok: false, reason: "No visible composer" };
    // Clear any stale active-composer marks but do NOT set one: writing a custom
    // attribute onto the composer form makes ChatGPT's React re-render and reset
    // the ProseMirror editor, so the subsequent send posts an empty message.
    // Submit finds the composer fresh instead.
    document.querySelectorAll('[' + activeComposerAttribute + '="true"]').forEach((node) => node.removeAttribute(activeComposerAttribute));
    el.focus();
    // Only the fallback <textarea> is cleared in-page. For the ProseMirror
    // contenteditable editor we do NOT touch the DOM selection here: an in-page
    // Selection API select-all (or execCommand) desyncs ProseMirror's internal
    // state so the composer shows the text and the send button enables, but a
    // click never actually submits (measured live with an A/B repro). Clearing
    // is done submit-safely via native CDP keyboard events in the caller.
    if ("value" in el) {
      el.value = "";
      el.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true, composed: true }));
    }
    const hasText = ("value" in el ? el.value : el.innerText || el.textContent || "").trim().length > 0;
    return { ok: true, hasText };
  })()`;
}

// Read back the composer's current text and verify it MATCHES the prompt (not
// just that it is non-empty): a failed clear would leave stale text prepended,
// silently submitting a contaminated prompt. Whitespace is collapsed on both
// sides because ProseMirror round-trips newlines as extra blank lines.


/**
 * Insert the whole prompt with ONE in-page execCommand("insertText"). The
 * editor applies it as a single input event, so - unlike a chunked
 * Input.insertText sequence - nothing can interleave at a boundary and the
 * text lands byte-for-byte. Used for prompts too large to push through
 * Input.insertText in one CDP command.
 */
export function insertComposerTextInPageExpression(text: string): string {
  const textJson = JSON.stringify(text);
  return `(() => {
    ${composerExpressionHelpers()}
    const el = findChatGptComposerCandidate();
    if (!el) return { ok: false, reason: "No visible composer" };
    el.focus();
    if ("value" in el) {
      el.value = ${textJson};
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { ok: true };
    }
    const selection = window.getSelection();
    const all = document.createRange();
    all.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(all);
    document.execCommand("delete");
    const inserted = document.execCommand("insertText", false, ${textJson});
    if (!inserted) return { ok: false, reason: "The ChatGPT composer refused the prompt text" };
    return { ok: true };
  })()`;
}


// ---------------------------------------------------------------------------
// Attachments (real file upload)
//
// `--file` inlines a file's TEXT into the prompt; this uploads the file itself
// through the composer's file input, which is the only way to hand ChatGPT a
// pdf/pptx/image and let it parse the original. CDP's DOM.setFileInputFiles
// sets the input without any file dialog.
// ---------------------------------------------------------------------------

/**
 * The composer's general file input. Measured live: ChatGPT renders three
 * inputs - one general (accept="") plus two accept="image/*" - and attaching a
 * document to an image-only input silently does nothing.
 */
export function composerFileInputSelector(): string {
  return 'input[type="file"]:not([accept*="image"])';
}

const COMPOSER_TOOLS_MENU_ATTEMPTS = 3;
const LEFTOVER_ATTACHMENT_REMOVE_ATTEMPTS = 5;

export const PRODEX_ATTACH_INPUT_ATTRIBUTE = "data-prodex-attach-input";

/**
 * Tags the general file input of the form that holds the VISIBLE composer, so
 * DOM.querySelector can resolve exactly that node. A project home also keeps
 * a hidden copy of an earlier page mounted with its own complete composer
 * form (measured 2026-10-06), and a structural selector cannot tell the two
 * apart. Returns false when no visible composer form carries a general input.
 */
export function markComposerFileInputExpression(): string {
  const attribute = JSON.stringify(PRODEX_ATTACH_INPUT_ATTRIBUTE);
  return `(() => {${composerExpressionHelpers()}
    document.querySelectorAll('[' + ${attribute} + ']').forEach((node) => node.removeAttribute(${attribute}));
    const editor = findChatGptComposerCandidate();
    const form = editor && editor.closest('form');
    const input = form && form.querySelector(${JSON.stringify(composerFileInputSelector())});
    if (!input) return false;
    input.setAttribute(${attribute}, "1");
    return true;
  })()`;
}

/**
 * Lookup order for the attachment input. A conversation page also renders a
 * second form without the prompt editor, earlier in the document and with its
 * own file inputs (measured 2026-10-02); files set there never reach the
 * composer. The editor's own form is tried first, the bare selector last.
 */
export function composerFileInputSelectors(): string[] {
  return [
    `form:has(#prompt-textarea,[contenteditable="true"]) ${composerFileInputSelector()}`,
    composerFileInputSelector()
  ];
}

/**
 * Which of the expected attachments the composer shows, and whether one is
 * still uploading.
 *
 * Measured live: a DOCUMENT chip carries its filename in visible text, but an
 * IMAGE renders as a blob: thumbnail whose only filename is on the remove
 * button's aria-label ("Remove file 1: cli-banner.png"). Reading innerText
 * alone therefore reported a perfectly good image upload as never accepted.
 * `present` lists the names as given, however ChatGPT spells them.
 */
export function attachmentStateExpression(fileNames: string[]): string {
  const namesJson = JSON.stringify(fileNames);
  return `(() => {
    const names = ${namesJson};
    const text = document.body ? document.body.innerText || "" : "";
    const labels = [...document.querySelectorAll('[aria-label],[title],[alt]')]
      .map((el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt") || ""))
      .join(String.fromCharCode(10));
    const haystack = text + String.fromCharCode(10) + labels;
    // Uploading a name that was used before makes ChatGPT show it as
    // "stem(3).ext", so that spelling counts as the same file.
    const shownAsRenamed = (name) => {
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : "";
      let from = 0;
      while ((from = haystack.indexOf(stem + "(", from)) !== -1) {
        let i = from + stem.length + 1;
        const digitsStart = i;
        while (i < haystack.length && ((haystack[i] >= "0" && haystack[i] <= "9") || (i > digitsStart && haystack[i] === "-"))) i += 1;
        if (i > digitsStart && haystack.startsWith(")" + ext, i)) return true;
        from += 1;
      }
      return false;
    };
    // An image chip reads "stem.png" while it uploads and "stem.webp" once it
    // is done (measured 2026-12-22), so an image counts under that name too.
    const spellings = (name) => {
      const dot = name.lastIndexOf(".");
      const isImage = dot > 0 && ["png", "jpg", "jpeg", "gif", "bmp"].includes(name.slice(dot + 1).toLowerCase());
      return isImage ? [name, name.slice(0, dot) + ".webp"] : [name];
    };
    const present = names.filter((name) => spellings(name).some((shown) => haystack.includes(shown) || shownAsRenamed(shown)));
    const attachedFiles = [...document.querySelectorAll('input[type="file"]')]
      .reduce((total, el) => total + (el.files ? el.files.length : 0), 0);
    // A visible progressbar means a file is still going up; sending now would
    // post the prompt without it.
    const uploading = document.querySelectorAll('[role="progressbar"]').length > 0;
    return { ok: true, present, attachedFiles, uploading };
  })()`;
}


/** How many attachments are already sitting in the composer (read-only). */
export function attachmentPresenceExpression(): string {
  return `(() => {
    // The chip's remove button was "Remove file 1: name" and became
    // "Remove name" (measured 2026-10-06); a tool pill's "Remove Search" is
    // not a file. Chips on a hidden, still-mounted page have no box.
    const buttons = [...document.querySelectorAll('button[aria-label]')].filter((b) => {
      const label = b.getAttribute("aria-label") || "";
      if (!(/remove file|파일 제거|첨부 제거/i.test(label) || /^remove\\s+\\S.*\\.[A-Za-z0-9]{1,8}$/i.test(label))) return false;
      return b.getClientRects().length > 0;
    });
    return { ok: true, removed: buttons.length };
  })()`;
}

/**
 * Where to click to remove one leftover attachment chip: the first rendered
 * "Remove <file name>" button in a composer form, or { ok: false }.
 */
export function leftoverAttachmentRemovePointExpression(): string {
  return `(() => {
    const button = [...document.querySelectorAll('form button[aria-label]')].find((b) => {
      const label = b.getAttribute("aria-label") || "";
      if (!(/remove file|파일 제거|첨부 제거/i.test(label) || /^remove\\s+\\S.*\\.[A-Za-z0-9]{1,8}$/i.test(label))) return false;
      return b.getClientRects().length > 0;
    });
    if (!button) return { ok: false };
    const r = button.getBoundingClientRect();
    return { ok: true, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`;
}

export interface AttachmentUploadResult {
  attached: string[];
}

/**
 * Attach files to the composer and wait until ChatGPT has taken them. The
 * files must be readable by the BROWSER process, so a browser on another
 * machine (or another container) cannot see the caller's paths - that shows up
 * as the attachment never appearing, which this reports as such.
 */
export async function attachFilesToComposer(
  cdp: CdpConnection,
  absolutePaths: string[],
  options: { timeoutMs?: number } = {}
): Promise<AttachmentUploadResult> {
  if (absolutePaths.length === 0) return { attached: [] };
  await cdp.send("DOM.enable");
  // Drop anything a previous (failed) send left attached: it would ride along
  // with this prompt, which is exactly the kind of silent contamination the
  // composer text check already guards against. This must happen BEFORE the
  // input node is resolved - removing a chip re-renders the composer and
  // replaces the input element, and setting files on the old (detached) node
  // silently does nothing (measured live: the file input held the file while
  // the UI showed no attachment at all).
  // Leftover attachments from a previous (failed) send would ride along with
  // this prompt. Clearing them by clicking the remove buttons WEDGES the
  // composer: measured live, after a removal the file input accepts files
  // (input.files becomes 1) while the UI never renders the chip again, and
  // every later attach in that tab silently does nothing. A reload is the only
  // reliable reset, and it costs a few seconds only when there is something to
  // clear.
  // "complete" is not "usable": the server-rendered editor is there before
  // the app attaches its file inputs (measured 2026-10-06: complete at 3.3 s,
  // inputs at 5.1 s). Wait for the visible composer's input itself, before the
  // chip check and before reading the DOM tree.
  const waitForComposerFileInput = async (): Promise<boolean> => {
    const inputDeadline = Date.now() + COMPOSER_RENDER_TIMEOUT_MS;
    for (;;) {
      try {
        if (await cdp.evaluate<boolean>(markComposerFileInputExpression()) === true) return true;
      } catch (error) {
        if (cdpCommandTimedOut(error)) throw error;
      }
      if (Date.now() >= inputDeadline) return false;
      await sleep(500);
    }
  };
  let marked = await waitForComposerFileInput();
  const leftoverCount = async (): Promise<number> =>
    (await cdp.evaluate<{ removed?: number }>(attachmentPresenceExpression()))?.removed ?? 0;
  if (await leftoverCount() > 0) {
    // A leftover chip now survives a reload (measured 2026-10-06), and a send
    // went out carrying it next to the file it was asked for. Its own remove
    // button works and later attaches still work, so it is clicked first; the
    // marked reload stays as a fallback, and a chip that survives both stops
    // the send rather than riding along.
    for (let attempt = 0; attempt < LEFTOVER_ATTACHMENT_REMOVE_ATTEMPTS; attempt += 1) {
      const point = await cdp.evaluate<RectHit>(leftoverAttachmentRemovePointExpression());
      if (!point?.ok || point.x === undefined || point.y === undefined) break;
      await dispatchMouseClickAt(cdp, point.x, point.y);
      await sleep(1_000);
    }
    if (await leftoverCount() > 0) {
      await reloadAndAwaitComposer(cdp, 20_000);
      await waitForComposerFileInput();
    }
    if (await leftoverCount() > 0) {
      throw new ChatGptBrowserBlockerError({
        code: "leftover_attachment",
        message: "The ChatGPT composer still holds an attachment from an earlier send, and it could not be removed. Nothing was sent.",
        retryable: false,
        next_step: "Remove the attachment from the composer in the dedicated browser, then retry."
      });
    }
    marked = await waitForComposerFileInput();
  }
  const document = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const rootNodeId = (document.result as { root?: { nodeId?: number } } | undefined)?.root?.nodeId;
  if (rootNodeId === undefined) throw new Error("Could not read the ChatGPT page DOM to attach files.");
  const selectors = marked ? [`[${PRODEX_ATTACH_INPUT_ATTRIBUTE}]`, ...composerFileInputSelectors()] : composerFileInputSelectors();
  let inputNodeId: number | undefined;
  for (const selector of selectors) {
    const input = await cdp.send("DOM.querySelector", { nodeId: rootNodeId, selector });
    inputNodeId = (input.result as { nodeId?: number } | undefined)?.nodeId || undefined;
    if (inputNodeId) break;
  }
  if (!inputNodeId) {
    throw new Error(
      "The ChatGPT composer has no file input to attach to. Open a normal chat (not a shared or read-only view) and retry."
    );
  }
  await cdp.send("DOM.setFileInputFiles", { files: absolutePaths, nodeId: inputNodeId });
  const fileNames = absolutePaths.map((file) => path.basename(file));
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  let lastPresent: string[] = [];
  while (Date.now() < deadline) {
    await sleep(1_000);
    const state = await cdp.evaluate<{ present?: string[]; uploading?: boolean }>(attachmentStateExpression(fileNames));
    lastPresent = state?.present ?? [];
    if (lastPresent.length === fileNames.length && !state?.uploading) return { attached: lastPresent };
  }
  const missing = fileNames.filter((name) => !lastPresent.includes(name));
  throw new Error(
    `ChatGPT did not finish accepting ${missing.length > 0 ? missing.join(", ") : fileNames.join(", ")} within the upload budget. The file must be readable by the browser process (same machine), and ChatGPT enforces its own size and type limits.`
  );
}


// ---------------------------------------------------------------------------
// Composer tools (Deep research, Web search, Create image, connectors)
//
// Measured live: a tool is NOT a chip beside the composer - selecting it
// inserts its name as a token INSIDE the ProseMirror editor, and it survives a
// page reload. Two consequences drive this code: the tool must be enabled
// AFTER the composer is cleared (clearing removes it), and the composer text
// check has to ignore the token or it reads as leftover contamination.
// ---------------------------------------------------------------------------

const COMPOSER_TOOL_ALIASES: ReadonlyArray<{ label: string; aliases: readonly string[]; menuText: readonly string[] }> = [
  // menuText carries every string the menu row is known to render. ChatGPT
  // dropped the visible "Deep research" title at one point and left only its
  // description, which made a title-only lookup fail (measured live), so each
  // tool is found by title OR description.
  {
    label: "Deep research",
    aliases: ["deep research", "deep-research", "deepresearch", "deep", "research"],
    menuText: ["Deep research", "Get a detailed report"]
  },
  {
    label: "Web search",
    aliases: ["web search", "web-search", "websearch", "search", "web"],
    menuText: ["Web search", "Find real-time news and info"]
  },
  {
    label: "Create image",
    aliases: ["create image", "create-image", "image", "img"],
    menuText: ["Create image", "Visualize anything"]
  }
];

/** Every string the tools menu may render for this tool. */
export function composerToolMenuTexts(label: string): string[] {
  const known = COMPOSER_TOOL_ALIASES.find((tool) => tool.label === label);
  return known ? [...known.menuText] : [label];
}

/**
 * Map what a caller typed to the label ChatGPT renders. An unknown value is
 * passed through unchanged, so a tool ChatGPT adds tomorrow is reachable by
 * its label without a prodex release.
 */
export function resolveComposerToolLabel(requested: string): string {
  const normalized = requested.trim().toLowerCase();
  const known = COMPOSER_TOOL_ALIASES.find((tool) => tool.aliases.includes(normalized) || tool.label.toLowerCase() === normalized);
  return known ? known.label : requested.trim();
}

export const DEEP_RESEARCH_TOOL_LABEL = "Deep research";
const DEEP_RESEARCH_MIN_TIMEOUT_MS = 1_800_000;

/** Deep research browses for minutes; the ordinary budget abandons it mid-report. */
export function defaultTimeoutForTools(tools: readonly string[], fallbackMs: number): number {
  const wantsDeepResearch = tools.some((tool) => resolveComposerToolLabel(tool) === DEEP_RESEARCH_TOOL_LABEL);
  return wantsDeepResearch ? Math.max(fallbackMs, DEEP_RESEARCH_MIN_TIMEOUT_MS) : fallbackMs;
}


export function composerToolsButtonRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    ${composerExpressionHelpers()}
    const isRenderedComposer = (node) => {
      if (!isVisible(node) || node.closest('[inert],[aria-hidden="true"]')) return false;
      for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
      }
      return true;
    };
    const visibleRoots = [...new Set(
      [...document.querySelectorAll('textarea[data-testid="prompt-textarea"], div[role="textbox"], textarea, [contenteditable="true"]')]
        .filter(isEditableComposer)
        .filter(isRenderedComposer)
        .map(findChatGptComposerRoot)
        .filter((candidateRoot) => candidateRoot && isChatGptComposerRootEl(candidateRoot) && isRenderedComposer(candidateRoot))
    )];
    if (visibleRoots.length === 0) return { ok: false, reason: "composer tools button not found: no visible composer" };
    if (visibleRoots.length !== 1) {
      return { ok: false, reason: "multiple visible composer roots found" };
    }
    const root = visibleRoots[0];
    const legacy = [...root.querySelectorAll('[data-testid="composer-plus-btn"]')];
    const current = [...root.querySelectorAll('button[aria-label="Add files and more"]')].filter((button) =>
      button.getAttribute("type") === "button" &&
      button.getAttribute("aria-expanded") === "false" &&
      button.getAttribute("data-state") === "closed"
    );
    const candidates = [...new Set([...legacy, ...current])];
    if (candidates.length === 0) return { ok: false, reason: "composer tools button not found" };
    if (candidates.length !== 1) return { ok: false, reason: "multiple composer tools buttons found" };
    const b = candidates[0];
    const style = getComputedStyle(b);
    if (b.disabled || b.getAttribute("aria-disabled") === "true" || b.closest('[inert],[aria-hidden="true"]')) {
      return { ok: false, reason: "composer tools button is disabled or inert" };
    }
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") {
      return { ok: false, reason: "composer tools button is hidden" };
    }
    const point = clickPoint(b);
    return point.ok ? { ...point, strict: true } : point;
  })()`;
}

/** Click point for a tools-menu entry, matched by its visible label. */
/**
 * Where a tool's name must NOT be taken from.
 *
 * The lookup searches the document for the tool's name, because the menu this
 * ChatGPT build renders is not reachable by any container selector that was
 * tried - it carries no menu role, no aria-controls, and no floating popover
 * node. That search is fine until the sidebar holds a CHAT titled like a tool:
 * measured, the first `--tool create-image` send of an account succeeds and
 * leaves a conversation called "Create Image", and every send after it matched
 * that chat row, clicked it, navigated to the old conversation, and then
 * reported that the composer never showed the tool as active.
 *
 * Scoping the search to an open menu instead looked right and broke every tool
 * - web-search included, which had just been measured working - because
 * nothing matched the container. Excluding the places a tool name can only be
 * a coincidence keeps the search that works and removes the match that lies.
 */
const COMPOSER_TOOL_LOOKUP_EXCLUDED_ANCESTORS = [
  'nav,aside,[role="navigation"],[data-sidebar-item],header[data-app-shell-titlebar],[data-chat-title-menu]',
  '[data-testid="conversation-turn"],[data-message-author-role],[data-turn-key],[data-chatgpt-search-unit-key],[data-user-message-bubble]',
  // An enabled tool stands in the composer as a button that switches it off
  // ("Remove Web search", measured 2026-12-28).
  '[data-composer-leading-controls],[contenteditable="true"]'
].join(",");

export function composerToolEntryRectExpression(label: string): string {
  const candidatesJson = JSON.stringify(composerToolMenuTexts(label).map((text) => text.toLowerCase()));
  const excludedJson = JSON.stringify(COMPOSER_TOOL_LOOKUP_EXCLUDED_ANCESTORS);
  return `(() => {${CLICK_POINT_SNIPPET}
    const candidates = ${candidatesJson};
    const excluded = ${excludedJson};
    const leaves = [...document.querySelectorAll("div,span,button,a")].filter(
      (el) => el.children.length === 0 && !el.closest(excluded)
    );
    const leaf = leaves.find((el) => candidates.includes((el.textContent || "").trim().toLowerCase()));
    if (!leaf) {
      const available = [...new Set(leaves.map((el) => (el.textContent || "").trim()).filter((t) => t.length > 1 && t.length < 30))].slice(0, 20);
      return { ok: false, reason: "tool not found in the composer tools menu", available };
    }
    const target = leaf.closest('[role="menuitem"],[role="option"],button,a') || leaf.parentElement || leaf;
    return clickPoint(target);
  })()`;
}

/** Tool tokens currently sitting in the composer. */
export function activeComposerToolsExpression(labels: readonly string[]): string {
  const labelsJson = JSON.stringify(labels);
  return `(() => {${composerExpressionHelpers()}
    // The token normally lands inside the editor, but some builds render it as
    // a pill in the surrounding composer form - check both before deciding a
    // selection did not take.
    // Read the composer a send types into. Measured 2026-11-03: a new chat
    // leaves the home page's composer mounted in a hidden workspace ahead of
    // the conversation's, and the first editor in the document was that one,
    // so a follow-up's tool was on but read as off.
    const el = findChatGptComposerCandidate();
    const form = el ? (el.closest("form") || el.parentElement) : null;
    const text = ((el ? el.innerText || "" : "") + String.fromCharCode(10) + (form ? form.innerText || "" : "")).toLowerCase();
    // Case-insensitively: prodex carries the label as the menu spells it
    // ("Create image") while the page has been measured using "Create Image"
    // for the same tool.
    return { ok: true, active: ${labelsJson}.filter((label) => text.includes(String(label).toLowerCase())) };
  })()`;
}

export function composerTextStateExpression(expectedText?: string, toolLabels: readonly string[] = []): string {
  const expectedJson = JSON.stringify(expectedText ?? null);
  const toolLabelsJson = JSON.stringify(toolLabels);
  return `(() => {
    ${composerExpressionHelpers()}
    const el = findChatGptComposerCandidate();
    if (!el) return { ok: false, reason: "No visible composer" };
    let raw = ("value" in el ? el.value : el.innerText || el.textContent || "").trim();
    // An enabled tool lives INSIDE the composer as a token; it is not leftover
    // text, so strip it before comparing against the prompt.
    for (const label of ${toolLabelsJson}) raw = raw.split(label).join(" ");
    raw = raw.trim();
    if (!raw) return { ok: false, reason: "Composer stayed empty after text insertion" };
    const expected = ${expectedJson};
    if (expected === null) return { ok: true, actualText: raw.slice(0, 120) };
    // Whitespace is left out of the comparison altogether: the editor adds line
    // breaks of its own, around blank lines and inside an autolinked url
    // ("[link](" then a break then "https://..."), and leftover text still
    // differs in the characters that are not whitespace.
    const norm = (s) => s.replace(/\\s+/g, "");
    if (norm(raw) !== norm(expected)) {
      return { ok: false, reason: "Composer text did not match the prompt after insertion (possible leftover text in the composer)", actualText: raw.slice(0, 120) };
    }
    return { ok: true, actualText: raw.slice(0, 120) };
  })()`;
}

// Focus the composer, clear any leftover text submit-safely, type the prompt
// with native CDP input so ProseMirror registers it, then verify the composer
// holds exactly the prompt.

/**
 * Turn on a composer tool by its menu label and confirm the token landed in
 * the composer. Called after the composer is cleared and before the prompt is
 * typed, because clearing the composer removes the token.
 */
export async function enableComposerTools(cdp: CdpConnection, labels: readonly string[]): Promise<string[]> {
  const enabled: string[] = [];
  for (const label of labels) {
    const activeProbe = composerToolMenuTexts(label);
    const isActive = async (waitMs = 0): Promise<boolean> => {
      const deadline = Date.now() + waitMs;
      for (;;) {
        const state = await cdp.evaluate<{ active?: string[] }>(activeComposerToolsExpression(activeProbe));
        if ((state?.active ?? []).length > 0) return true;
        if (Date.now() >= deadline) return false;
        await sleep(250);
      }
    };
    if (await isActive()) {
      enabled.push(label);
      continue;
    }
    // The server-rendered editor shows before the app wires the composer's
    // controls (measured 2026-10-06): wait for the button, and click it again
    // when a click that came too early opened no menu.
    let button = await cdp.evaluate<RectHit>(composerToolsButtonRectExpression());
    const buttonDeadline = Date.now() + COMPOSER_RENDER_TIMEOUT_MS;
    while ((!button.ok || button.x === undefined || button.y === undefined) && Date.now() < buttonDeadline) {
      await sleep(500);
      button = await cdp.evaluate<RectHit>(composerToolsButtonRectExpression());
    }
    if (!button.ok || button.x === undefined || button.y === undefined) {
      throw new Error(button.reason ?? "Could not open the ChatGPT composer tools menu");
    }
    let entry: RectHit = { ok: false };
    for (let attempt = 0; attempt < COMPOSER_TOOLS_MENU_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await dispatchEscapeKey(cdp);
        const again = await cdp.evaluate<RectHit>(composerToolsButtonRectExpression());
        if (again.ok && again.x !== undefined && again.y !== undefined) button = again;
      }
      await verifiedClickAt(cdp, button.x as number, button.y as number, "composer tools button", true);
      const menuDeadline = Date.now() + 4_000;
      for (;;) {
        entry = await cdp.evaluate<RectHit>(composerToolEntryRectExpression(label));
        if (entry.ok && entry.x !== undefined && entry.y !== undefined) break;
        if (Date.now() >= menuDeadline) break;
        await sleep(250);
      }
      if (entry.ok && entry.x !== undefined && entry.y !== undefined) break;
    }
    // A conversation whose last question used the tool turns it on by itself,
    // 1.5 to 3 s after its composer appears (measured 2026-12-28).
    if (await isActive()) {
      await dispatchEscapeKey(cdp);
      enabled.push(label);
      continue;
    }
    if (!entry.ok || entry.x === undefined || entry.y === undefined) {
      await dispatchEscapeKey(cdp);
      const available = entry.available?.length ? ` Menu showed: ${entry.available.slice(0, 12).join(", ")}.` : "";
      throw new Error(`ChatGPT's composer tools menu has no "${label}".${available}`);
    }
    await dispatchMouseClickAt(cdp, entry.x, entry.y);
    let active = await isActive(8_000);
    if (!active) {
      // One retry: a click on the row can be lost, and the menu is then open or
      // shut. The button is pressed only when it is shut: it would close it.
      let retryEntry = await cdp.evaluate<RectHit>(composerToolEntryRectExpression(label));
      if (!retryEntry.ok) {
        const retryButton = await cdp.evaluate<RectHit>(composerToolsButtonRectExpression());
        if (retryButton.ok && retryButton.x !== undefined && retryButton.y !== undefined) {
          await verifiedClickAt(cdp, retryButton.x, retryButton.y, "composer tools button", true);
          await sleep(1_000);
          retryEntry = await cdp.evaluate<RectHit>(composerToolEntryRectExpression(label));
        }
      }
      if (retryEntry.ok && retryEntry.x !== undefined && retryEntry.y !== undefined) {
        await dispatchMouseClickAt(cdp, retryEntry.x, retryEntry.y);
        active = await isActive(8_000);
      }
    }
    if (!active) throw new Error(`Selected "${label}" but the composer never showed it as active.`);
    enabled.push(label);
  }
  return enabled;
}

async function insertComposerTextViaCdp(
  cdp: CdpConnection,
  text: string,
  page?: DevtoolsPage,
  toolLabels: readonly string[] = []
): Promise<void> {
  const prepared = await cdp.evaluate<{ ok: boolean; reason?: string; hasText?: boolean }>(prepareComposerExpression());
  if (!prepared.ok) throw new Error(prepared.reason ?? "Could not focus the ChatGPT composer");
  // Clear leftover text (e.g. from a prior failed send) via native keyboard
  // events - Ctrl+A then Backspace - which ProseMirror processes without the
  // state desync that an in-page Selection API clear causes. Skipped when the
  // composer is already empty (the common fresh-chat case) to avoid needless
  // key events.
  if (prepared.hasText) {
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await sleep(100);
  }
  // The composer is clear at this point, so the tool tokens can go in now -
  // enabling them earlier would have been wiped by the clear above.
  if (toolLabels.length > 0) {
    await enableComposerTools(cdp, toolLabels);
    await sleep(300);
  }
  // Insertion path, chosen by size:
  //
  // Short prompts go through Input.insertText - real key-level input events,
  // which is what ChatGPT's composer is built for.
  //
  // Long prompts do NOT. One giant insertText stalls ProseMirror past the CDP
  // command timeout, and splitting it into chunks corrupts the text at the
  // chunk boundaries: measured live on a 95 KB prompt, the composer ended up
  // the right LENGTH but with content shifted from the first boundary on
  // (first divergence at 3,938 chars with a 4,000-char chunk size), which is
  // what surfaced to users as "Composer text did not match after insertion".
  // Both failures come from crossing the CDP boundary mid-edit, so large text
  // is inserted by a single in-page execCommand instead: the editor applies it
  // as one input event and nothing can interleave. Measured: 67 KB inserted in
  // ~20s, verified byte-for-byte.
  if (text.length <= COMPOSER_INSERT_CHUNK_CHARS) {
    await cdp.send("Input.insertText", { text });
  } else {
    // A 67 KB insert measured ~20s in the page, which the default 20s CDP
    // command budget would cut off, so this one call gets its own connection
    // with a size-scaled budget instead of loosening the budget for every
    // command on the shared connection.
    const budgetMs = composerInsertBudgetMs(text.length);
    const slowCdp = page ? await connectCdp(page.webSocketDebuggerUrl, budgetMs) : undefined;
    try {
      const target = slowCdp ?? cdp;
      if (slowCdp) await slowCdp.send("Runtime.enable");
      const inserted = await target.evaluate<{ ok: boolean; reason?: string }>(insertComposerTextInPageExpression(text));
      if (!inserted?.ok) throw new Error(inserted?.reason ?? "Could not insert the prompt into the ChatGPT composer");
    } finally {
      slowCdp?.close();
    }
  }
  await sleep(200);
  const state = await cdp.evaluate<{ ok: boolean; reason?: string }>(composerTextStateExpression(text, toolLabels));
  if (!state.ok) throw new Error(state.reason ?? "Composer stayed empty after text insertion");
}

export const COMPOSER_INSERT_CHUNK_CHARS = 4_000;

/**
 * How long one in-page insert of `chars` characters may take. Measured
 * 2026-10-13: 10 s for 15 KB, 34 s for 30 KB, and 63 s then 126 s for the same
 * 57 KB - far slower than when this path was built (67 KB in ~20 s), and the
 * old one-second-per-KB budget cut a 57 KB prompt off. 5 ms per character
 * covers the slowest measured run with room to spare.
 */
export function composerInsertBudgetMs(chars: number): number {
  return Math.max(60_000, chars * 5);
}

/**
 * Split composer text into insertText-sized pieces. Splits on code points (not
 * UTF-16 units) so a surrogate pair - an emoji, or any astral character - can
 * never be cut in half and arrive as two replacement characters.
 */
export function chunkComposerText(text: string, size: number = COMPOSER_INSERT_CHUNK_CHARS): string[] {
  if (text.length === 0) return [];
  if (text.length <= size) return [text];
  const chunks: string[] = [];
  let current = "";
  for (const character of text) {
    if (current.length + character.length > size) {
      chunks.push(current);
      current = "";
    }
    current += character;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}


/**
 * The start control a deep research run shows after the prompt posts. It has a
 * countdown ring and starts on its own eventually, but prodex must not depend
 * on that: a run left waiting produced zero assistant messages for 30+ minutes
 * (measured live), because nothing pressed it.
 */

/**
 * The report is read from the conversation transcript, which is keyed by the
 * conversation id in the thread url. Without that id there is nothing to poll,
 * so hand the run back rather than waiting on a page that never renders it -
 * deep research draws into a widget iframe, leaving the thread DOM empty.
 */
/**
 * The dedicated browser died while a send was waiting for its answer.
 *
 * Observed live: Chrome went away mid deep-research run, every poll threw, the
 * loop swallowed each failure, and the send sat silent for the rest of a
 * 30-minute budget - while the research finished on ChatGPT's side. Nothing is
 * lost except the ability to read it, so fail fast and hand back the thread.
 */
// Reading the page can fail for a moment (a navigation, a busy renderer). Five
// failures in a row is not a moment - it is a browser that went away.
const CONSECUTIVE_READ_FAILURES_BEFORE_GIVING_UP = 5;

export function browserLostMidWaitBlocker(threadUrl: string | undefined, requestId?: string): NonNullable<ChatGptBrowserStatus["blocker"]> {
  // Killing the browser aborts a streaming answer too, so promise nothing
  // about the answer itself - only say where to look. Deep research is the one
  // case that genuinely keeps going without us.
  const where = threadUrl ? ` The consult landed in ${threadUrl}` : "";
  return {
    code: "browser_unreachable",
    message: `The dedicated ChatGPT browser stopped responding while this consult was waiting for its answer.${where}`,
    // Retrying the send would duplicate a prompt that has already posted.
    retryable: false,
    next_step: threadUrl
      ? `Run \`prodex pro browser login\` to reopen the browser, then collect the answer with \`prodex pro browser recover --target-url ${threadUrl}${requestId ? ` --request-id ${requestId}` : ""}\` (MCP: pro_recover with thread ${threadUrl}${requestId ? ` and request_id ${requestId}` : ""}).`
      : `Run \`prodex pro browser login\` to reopen the browser, then inspect the original chat before asking again. The prompt was already submitted; prodex did not capture its thread URL.${requestId ? ` Find [prodex-request:${requestId}] in that conversation before recovering its answer; do not resend automatically.` : ""}`,
    ...(threadUrl ? { thread: threadUrl } : {})
  };
}

// Measured 2026-11-27 in the prodex browsers' history: ChatGPT gives a new chat
// a local address (/c/local-chatgpt:<id>) and swaps in the server's conversation
// id once the server takes the prompt, 1.5-18.4 s later in 36 sends. One M3 send
// kept its local address for its whole 5-minute budget with no answer being
// written; the prompt never reached ChatGPT. A minute is three times the slowest
// measured swap.
const PROMPT_DELIVERY_DEADLINE_MS = 60_000;

export function isLocalChatGptThreadUrl(url: string): boolean {
  return /\/c\/local-chatgpt(?::|%3A)/i.test(url);
}

function promptStillLocal(
  state: Pick<ChatGptAnswerState, "url" | "generating" | "assistantMessageCount" | "nonTextAnswer">,
  previousAssistantMessageCount: number
): boolean {
  return isLocalChatGptThreadUrl(state.url) && !state.generating &&
    state.assistantMessageCount <= previousAssistantMessageCount && state.nonTextAnswer !== true;
}

function promptNotDeliveredBlocker(localUrl: string, waitedMs: number): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "prompt_not_delivered",
    message: `ChatGPT kept this prompt in a conversation that exists only in this browser (${localUrl}). ` +
      `After ${formatDurationMs(waitedMs)} it had no server conversation id and no answer was being written, so the prompt did not reach ChatGPT.`,
    // Nothing reached the server, so a second send cannot duplicate it.
    retryable: true,
    next_step: "Send it again. There is nothing to recover: `prodex pro browser recover` cannot read a conversation the server never received."
  };
}

export function deepResearchUnreadableBlocker(threadUrl: string): NonNullable<ChatGptBrowserStatus["blocker"]> {
  return {
    code: "deep_research_not_readable",
    message: "The deep research run was started, but prodex could not tell which conversation it landed in, so it cannot fetch the report.",
    retryable: true,
    next_step: `Read the run in your browser, or fetch it once it finishes with \`prodex pro browser recover --target-url ${threadUrl}\`: ${threadUrl}`,
    thread: threadUrl
  };
}


/**
 * Deep research renders as a widget app (connector_openai_deep_research) inside
 * an iframe, so the finished report is nowhere in the main frame DOM - which is
 * why a completed run reads as an empty thread. The conversation transcript
 * still carries it: the tool message's `chatgpt_sdk.widget_state` is a JSON
 * blob holding the run status and `report_message.content.parts`.
 *
 * The expression runs in the page so it inherits the signed-in session; it only
 * depends on `fetch`, which keeps it testable off-browser.
 */
export interface TranscriptCitationReference {
  matched_text?: string;
  items?: Array<{ title?: string; url?: string }>;
}

export interface TranscriptAnswerState {
  ok: boolean;
  reason: string;
  status: string;
  endTurn: boolean;
  isComplete: boolean;
  text: string;
  modelSlug: string;
  references: TranscriptCitationReference[];
  /** The prompt this conversation holds, so a caller can prove it is its own. */
  userText: string;
}

/**
 * The transcript is the same data the UI renders, minus the rendering: it
 * carries the answer as markdown (tables and fenced code survive, which
 * innerText flattens), an explicit finish state, and the model that actually
 * answered. Walk from `current_node` up the parents so a regenerated turn reads
 * the branch the UI is on, not an abandoned sibling.
 */
export interface LandedConversationCandidate {
  id: string;
  userText: string;
}

/**
 * Which of those conversations is the one this send posted into, if any.
 *
 * Identity is a PREFIX test - the first 120 normalized characters - because a
 * composer tool prefixes the prompt and attachments append to it, so neither
 * end is reliable on its own. Two consults that open the same way therefore
 * look identical to it, which is not hypothetical: an agent working from a
 * template, or a debate loop, repeats its opening every round. Taking the
 * first match then reads an OLDER conversation and returns its answer as this
 * send's - measured on two prompts sharing a 125-character preamble and
 * differing at character 142, where sending the newer one picked the older.
 *
 * So an ambiguous prefix is resolved by the whole prompt, and if that cannot
 * single one out either, nothing is picked. The caller falls back to its other
 * evidence, which costs a wait; picking wrong costs the wrong answer.
 */
export function pickLandedConversation(candidates: LandedConversationCandidate[], sentPrompt: string): string | undefined {
  const matches = candidates.filter((candidate) => transcriptMatchesSentPrompt(candidate.userText, sentPrompt));
  if (matches.length <= 1) return matches[0]?.id;
  const whole = matches.filter((candidate) => transcriptContainsWholeSentPrompt(candidate.userText, sentPrompt));
  return whole.length === 1 ? whole[0].id : undefined;
}

/**
 * The stricter test, for telling apart conversations the prefix cannot.
 *
 * Still a containment test - the transcript wraps the prompt - but of the
 * whole prompt rather than its opening. A prompt longer than the recorded
 * sample cannot match, which leaves the caller with nothing to pick, and
 * nothing is the safe answer here.
 */
export function transcriptContainsWholeSentPrompt(userText: string, sentPrompt: string): boolean {
  const normalize = (value: string): string =>
    undoMarkdownEscapes(value)
      .replace(AUTOLINKED_URL_PATTERN, "$1")
      .replace(/\s+/g, " ")
      .trim();
  const seen = normalize(userText);
  const sent = normalize(sentPrompt);
  if (seen.length === 0 || sent.length === 0) return false;
  return seen.includes(sent);
}

const NORMALIZED_PROMPT_MATCH_CHARS = 120;

// The composer can autolink a url before the send, storing "[url](url)" in
// place of the bare url (measured 2026-10-07, under load). It escapes the two
// halves differently ("Function\_(x)" vs "Function_\(x\)", measured
// 2026-10-21), so the pattern is applied after markdown escapes are undone.
const AUTOLINKED_URL_PATTERN = /\[(https?:\/\/[^\]\s]+)\]\(\1\)/g;

// The composer escapes more than the markdown it would otherwise misread: an
// autolinked url's href kept "\\&" where its text had "&" (measured
// 2026-10-28). Any ASCII punctuation can carry a markdown escape, so every such
// escape is undone, on both sides alike.
const MARKDOWN_ESCAPE_PATTERN = /\\([!-\/:-@[-`{-~])/g;

function undoMarkdownEscapes(value: string): string {
  return value.replace(MARKDOWN_ESCAPE_PATTERN, "$1");
}

/**
 * ChatGPT displays a sent turn's HTML entities decoded (measured 2026-10-19:
 * "&amp; &lt;b&gt;" was shown as "& <b>"), so both sides are compared decoded.
 */
function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity: string, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith("#")) {
      const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return named[lower] ?? entity;
  });
}

function normalizeChatGptPromptText(value: string): string {
  const unescaped = undoMarkdownEscapes(decodeHtmlEntities(value)).replace(AUTOLINKED_URL_PATTERN, "$1");
  const renderedFences = unescaped.replace(
    /(^|\r?\n)```text[ \t]*\r?\n([\s\S]*?)\r?\n```(?=\r?\n|$)/g,
    "$1text\n$2"
  );
  return renderedFences.replace(/\s+/g, " ").trim();
}

function chatGptRequestMarkerMatches(userText: string, requestId: string): boolean {
  const markers = [...normalizeChatGptPromptText(userText).matchAll(/\[prodex-request:([a-f0-9]{32})\]/g)];
  return markers.at(-1)?.[1] === requestId && markers.filter((match) => match[1] === requestId).length === 1;
}

function renderedSingleBacktickSpans(value: string): string {
  let fence: { character: string; length: number } | undefined;
  return value.split(/(\r?\n)/).map((line) => {
    const boundary = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (boundary && boundary[1][0] === fence.character &&
          boundary[1].length >= fence.length && boundary[2].trim() === "") fence = undefined;
      return line;
    }
    if (boundary) {
      fence = { character: boundary[1][0], length: boundary[1].length };
      return line;
    }
    // Only the observed single-backtick rendering is supported. Preserve
    // multi-backtick spans and escaped literals rather than guessing Markdown.
    if (line.includes("``")) return line;
    return line.replace(/\\.|`([^`]+)`/g, (match: string, content: string | undefined) => content ?? match);
  }).join("");
}

/**
 * A collapsed user turn is not judged until its expanded text has rendered.
 * Bounded, so a turn that collapses again on every render is judged in the end
 * instead of holding the send until its timeout.
 */
export function chatGptUserTurnStillExpanding(
  state: Pick<ChatGptAnswerState, "lastUserText" | "lastUserCollapsed">,
  skippedPolls = 0
): boolean {
  return state.lastUserCollapsed === true && skippedPolls < USER_TURN_EXPAND_MAX_POLLS;
}

export const USER_TURN_EXPAND_MAX_POLLS = 10;

/** Full prompt and per-send identity; wrappers may contain tool/file labels. */
export function chatGptRequestMatchesUserTurn(userText: string, sentPrompt: string, requestId: string): boolean {
  if (!chatGptRequestMarkerMatches(userText, requestId)) return false;
  const seen = normalizeChatGptPromptText(userText);
  if (seen.includes(normalizeChatGptPromptText(sentPrompt))) return true;
  // ChatGPT may render inline code instead of displaying its delimiters. Keep
  // the complete content and nonce check; only project the expected display.
  if (seen.includes(normalizeChatGptPromptText(renderedSingleBacktickSpans(sentPrompt)))) return true;
  // Since 2026-10-10 a sent turn is drawn as markdown: a --file prompt's fence
  // lines disappear and the inner fences shift, so every such send posted and
  // was then refused. Fence lines carry no request text; everything else must
  // still match in order.
  return withoutFenceLines(userText).includes(withoutFenceLines(sentPrompt));
}

function withoutFenceLines(value: string): string {
  return undoMarkdownEscapes(decodeHtmlEntities(value))
    .replace(AUTOLINKED_URL_PATTERN, "$1")
    .replace(/^[ \t]*```[\w-]*[ \t]*$/gm, "")
    .replace(/\s+/g, "");
}

/**
 * Does this transcript belong to the consult that is waiting on it?
 *
 * The browser is shared with the user and other agents. Reading "whatever
 * conversation the tab shows" once cost a consult its answer - prodex saved a
 * different conversation as the result. Identity is checked against the prompt
 * that was actually sent, normalized because ChatGPT re-wraps whitespace, and
 * as a containment test because the transcript wraps the prompt: a composer
 * tool prefixes it ("@Deep research ...") and attachments append to it.
 */
export function transcriptMatchesSentPrompt(userText: string, sentPrompt: string): boolean {
  // The composer escapes markdown when it stores what was typed ("## File" is
  // kept as "\\## File", fences as escaped backticks), so undo that before
  // comparing - otherwise every prompt carrying markdown, which is every
  // --file send, looks like a different conversation.
  const seen = normalizeChatGptPromptText(userText);
  const sent = normalizeChatGptPromptText(sentPrompt);
  if (seen.length === 0 || sent.length === 0) return false;
  const expected = sent.slice(0, NORMALIZED_PROMPT_MATCH_CHARS);
  return seen.includes(expected);
}

// ChatGPT marks citations with private-use delimiters (U+E200 opens, U+E202
// separates, U+E201 closes) and keeps the real sources in content_references.
const CITATION_DELIMITER_PATTERN = /[\uE200-\uE206]/;
const CITATION_MARKER_PATTERN = /\uE200[^\uE200-\uE206]*(?:[\uE202\uE204-\uE206][^\uE200-\uE206]*)*[\uE201\uE203]/g;

/**
 * The words a citation marker was wrapping, if any.
 *
 * The markers come in two shapes. `<E200>cite<E202>turn0search0<E201>` is a
 * bare anchor - kind then reference id, nothing a reader would miss. But
 * `<E200>url<E202>Timeanddate.com — World Clock<E202>turn0search0<E201>` puts a
 * visible title in the middle, and that title is part of the sentence. Caught by
 * diffing a saved answer against its thread: a web-search reply ended at a
 * dangling "Source:" because the title had been deleted along with the marker.
 */
export function citationMarkerText(marker: string): string {
  // The first segment is the kind and the rest are a mix of reference tokens and,
  // for some kinds, prose. Sorting them by SHAPE rather than by kind keeps a
  // title from a kind not seen yet: `cite` can carry several ids
  // (`cite<E202>turn0search19<E202>turn0search5`), and dropping every
  // id-shaped segment leaves nothing there, which is right.
  const referenceToken = /^turn\d+[a-z]+\d+$/i;
  const segments = marker.replace(/^[\uE200-\uE206]|[\uE200-\uE206]$/g, "").split(/[\uE200-\uE206]/);
  return segments
    .slice(1)
    .filter((segment) => segment.length > 0 && !referenceToken.test(segment))
    .join(" ")
    .trim();
}

/**
 * Turn those markers into ordinary markdown links, so a saved answer keeps the
 * sources instead of the private-use noise (or, as in the rendered DOM, nothing
 * at all). Markers with no matching reference are dropped.
 */
export function resolveTranscriptCitations(text: string, references: TranscriptCitationReference[] = []): string {
  const byMarker = new Map<string, TranscriptCitationReference>();
  for (const reference of references) {
    // Only substitute on text that IS a marker. A `sources_footnote` reference
    // carries matched_text " " - a single space - and substituting on that
    // replaced every space in the document, fusing a 47k-character report into
    // one run-on word.
    if (reference && typeof reference.matched_text === "string" && CITATION_DELIMITER_PATTERN.test(reference.matched_text)) {
      byMarker.set(reference.matched_text, reference);
    }
  }
  const linksFor = (reference: TranscriptCitationReference | undefined): string => {
    const seen = new Set<string>();
    const links: string[] = [];
    for (const item of reference?.items ?? []) {
      const url = item?.url;
      if (!url || seen.has(url)) continue;
      seen.add(url);
      links.push(`[${(item.title || url).trim()}](${url})`);
    }
    return links.length > 0 ? ` ${links.join(" ")}` : "";
  };
  let resolved = text;
  for (const [marker, reference] of byMarker) {
    // No items to link is not permission to delete the sentence: fall back to
    // whatever the marker was wrapping.
    resolved = resolved.split(marker).join(linksFor(reference) || citationMarkerText(marker));
  }
  // Anything still delimited had no reference to restore. The delimiters must not
  // reach a receipt, but the words between them still belong to the answer.
  return resolved.replace(CITATION_MARKER_PATTERN, (marker) => citationMarkerText(marker));
}

/**
 * Thread urls come in a plain (`/c/<id>`) and a project (`/g/g-p-.../c/<id>`)
 * shape; both end in the conversation id the backend API is keyed by.
 */
/**
 * The project a ChatGPT URL belongs to, as its stable id.
 *
 * Measured live within one send: the SAME project renders as
 * `/g/g-p-<hash>/project` on its home and `/g/g-p-<hash>-<name>/c/<id>` on the
 * thread that came out of it. Comparing the slugs whole would call those two
 * different projects, so only the hash - the part that does not depend on how
 * the page felt like writing the name - identifies it.
 */
export function chatGptProjectIdFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const match = /\/g\/g-p-([0-9a-f]+)(?:[-/?#]|$)/i.exec(url);
  return match ? match[1].toLowerCase() : undefined;
}

/**
 * Where the prompt actually landed, against where it was aimed.
 *
 * The receipt recorded the project the caller ASKED for, which is intent, not
 * evidence: a send that ended up somewhere else was recorded under the name of
 * the place it never reached. The answered thread's URL carries the project it
 * really belongs to, and the project step knows the id it bound to, so the two
 * can be compared instead of assumed. "unverified" is its own answer - better
 * than a receipt that certifies what nobody checked.
 */
export function destinationVerification(input: {
  requestedProject: boolean;
  boundProjectId?: string;
  answeredUrl?: string;
}): { destination: "project" | "root" | "unknown"; verified?: boolean; warning?: string } {
  const answeredProjectId = chatGptProjectIdFromUrl(input.answeredUrl);
  const destination = !input.answeredUrl ? "unknown" : answeredProjectId ? "project" : "root";
  if (!input.requestedProject) return { destination };
  if (destination === "unknown") return { destination, verified: false };
  // Landing outside every project is wrong on its own evidence: it needs no id
  // to compare against, and requiring one would have retired a warning that
  // caught this in the field.
  if (destination === "root") {
    return {
      destination,
      verified: false,
      warning:
        "project_landing_warning: a project was requested but the answered thread is a root chat, so it landed OUTSIDE the project. " +
        "Move it via the thread menu (Move to project) or re-run; list projects with `prodex pro browser projects`."
    };
  }
  // In a project, with nothing to check it against: not a warning, but not a
  // verified landing either.
  if (!input.boundProjectId) return { destination, verified: false };
  const verified = answeredProjectId === input.boundProjectId;
  return {
    destination,
    verified,
    ...(verified
      ? {}
      : {
          // Naming the project it landed in would put another project's name in
          // a persisted record; the thread URL is already there for anyone who
          // needs to go look.
          warning:
            "project_landing_warning: the answered thread belongs to a different project than the one this send entered. " +
            "Open the thread URL in the receipt to see where it went."
        })
  };
}

export function conversationIdFromThreadUrl(url: string): string | undefined {
  const match = /\/c\/([0-9a-fA-F-]{16,})/.exec(url);
  return match ? match[1] : undefined;
}

/** Freeze a conversation id into stable result metadata, independent of later tab navigation. */
export function canonicalChatGptThreadUrl(conversationId: string, observedUrl?: string): string {
  if (observedUrl && conversationIdFromThreadUrl(observedUrl)?.toLowerCase() === conversationId.toLowerCase()) {
    return normalizeChatGptTargetUrl(observedUrl);
  }
  return `https://chatgpt.com/c/${conversationId}`;
}

export function deepResearchStartButtonRectExpression(): string {
  return `(() => {${CLICK_POINT_SNIPPET}
    const buttons = [...document.querySelectorAll('button,[role="button"]')];
    const target = buttons.find((b) => {
      const text = ((b.innerText || "") + " " + (b.getAttribute("aria-label") || "")).trim();
      // "Start dictation" and "Start Voice" live in the same composer and
      // would otherwise swallow this click - pressing the microphone instead
      // of starting the research (measured live).
      if (/dictation|voice|mic|음성|받아쓰기/i.test(text)) return false;
      return /^(start|시작)\\s*$|start research|시작하기|리서치 시작|조사 시작/i.test(text);
    });
    if (!target) return { ok: false, reason: "no deep research start button" };
    return clickPoint(target);
  })()`;
}

export function submitExpression(): string {
  return `(() => {
    ${composerExpressionHelpers()}
    const markedRoot = findMarkedChatGptComposerRoot();
    const composer = markedRoot ? undefined : findChatGptComposerCandidate();
    const root = markedRoot || (composer ? findChatGptComposerRoot(composer) : undefined);
    const button = root ? findChatGptSubmitButton(root) : undefined;
    if (!button) return { ok: false, reason: "No enabled submit button" };
    // Return the button's click point; the caller performs a real CDP mouse
    // click because ChatGPT ignores a synthetic button.click().
    button.scrollIntoView({ block: "center", inline: "nearest" });
    const r = button.getBoundingClientRect();
    return { ok: true, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`;
}

function composerExpressionHelpers(): string {
  const excludedTextSelector = JSON.stringify(CHATGPT_COMPOSER_CANDIDATE_EXCLUDED_ANCESTORS);
  const activeComposerAttribute = JSON.stringify(PRODEX_ACTIVE_COMPOSER_ATTRIBUTE);
  return `
    const excludedTextSelector = ${excludedTextSelector};
    const activeComposerAttribute = ${activeComposerAttribute};
    // Require real on-screen size. ChatGPT ships a hidden 0x0 fallback <textarea>
    // (class wcDTda_fallbackTextarea) that precedes the real ProseMirror editor
    // in the DOM; getClientRects().length alone counts it as visible, so the
    // composer finder would pick it, set its .value (a false "ok"), and submit
    // the still-empty real editor. A width/height gate excludes it.
    const isVisible = (node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const isEditableComposer = (node) => isVisible(node) && !(node.parentElement && node.parentElement.closest(excludedTextSelector));
    const findChatGptComposerRoot = (node) =>
      node.closest('form') ||
      node.closest('[data-testid*="composer"],[data-testid*="prompt"],[class*="composer"]') ||
      node.parentElement;
    const isChatGptSubmitLikeButton = (node) => {
      const label = (node.innerText || node.getAttribute("aria-label") || node.getAttribute("data-testid") || "").toLowerCase();
      const dataTestId = node.getAttribute("data-testid");
      return isVisible(node) && (dataTestId === "send-button" || /\\b(send|submit)\\b|보내기|전송/.test(label));
    };
    const isEnabledButton = (node) => !node.disabled && node.getAttribute("aria-disabled") !== "true";
    const findChatGptSubmitButton = (root, requireEnabled = true) =>
      [...root.querySelectorAll('button')].find((node) => isChatGptSubmitLikeButton(node) && (!requireEnabled || isEnabledButton(node)));
    const markChatGptComposerRoot = (root) => {
      document.querySelectorAll('[' + activeComposerAttribute + '="true"]').forEach((node) => node.removeAttribute(activeComposerAttribute));
      root.setAttribute(activeComposerAttribute, "true");
    };
    const findMarkedChatGptComposerRoot = () => document.querySelector('[' + activeComposerAttribute + '="true"]');
    const isChatGptComposerRootEl = (root) =>
      root.tagName === 'FORM' || (root.matches && root.matches('[data-testid*="composer"],[data-testid*="prompt"],[class*="composer"]'));
    const findChatGptComposerCandidate = () => {
      const candidates = [...document.querySelectorAll('textarea[data-testid="prompt-textarea"], div[role="textbox"], textarea, [contenteditable="true"]')]
        .filter(isEditableComposer);
      // Prefer a composer whose root still shows a submit button.
      const withSubmit = candidates.find((node) => {
        const root = findChatGptComposerRoot(node);
        return root && findChatGptSubmitButton(root, false);
      });
      if (withSubmit) return withSubmit;
      // ChatGPT hides the send button until text is entered, so also accept an editable inside a
      // composer form/container even when no submit button is visible on an empty composer.
      return candidates.find((node) => {
        const root = findChatGptComposerRoot(node);
        return root && isChatGptComposerRootEl(root);
      });
    };
  `;
}

export function answerExpression(): string {
  const excludedTextSelector = JSON.stringify(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS);
  const blockerScanExcludedSelector = JSON.stringify(CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS);
  const responseChoiceSelector = JSON.stringify(CHATGPT_RESPONSE_CHOICE_SELECTOR);
  const generatingControlPattern = JSON.stringify(CHATGPT_GENERATING_CONTROL_PATTERN.source);
  const generatingControlFlags = JSON.stringify(CHATGPT_GENERATING_CONTROL_PATTERN.flags);
  return `(() => {${CHATGPT_MODEL_HINTS_JS}${CHATGPT_STREAMING_SIGNAL_JS}
    const text = document.body?.innerText || "";
    const excludedTextSelector = ${excludedTextSelector};
    const blockerScanExcludedSelector = ${blockerScanExcludedSelector};
    const generatingControlPattern = new RegExp(${generatingControlPattern}, ${generatingControlFlags});
    ${chatGptTranscriptExpressionHelpers()}
    const visibleTextOutsideMessages = (excludedSelector, skipConversationTitle = false) => {
      if (!document.body) return "";
      // The conversation title can be the sent prompt itself, and a project's
      // home page is titled "ChatGPT - <project name>"; see statusExpression.
      const pageTitle = skipConversationTitle ? (document.title || "").trim() : "";
      const titledNames = pageTitle ? [pageTitle, pageTitle.replace(/^ChatGPT\\s*-\\s*/i, "")] : [];
      const parts = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const parent = node.parentElement;
        const value = node.nodeValue?.trim();
        if (!parent || !value) continue;
        if (titledNames.includes(value)) continue;
        if (parent.closest(excludedSelector)) continue;
        if (isInsideChatGptTranscriptMessage(parent)) continue;
        const style = window.getComputedStyle(parent);
        if (style.display === "none" || style.visibility === "hidden") continue;
        if (!(parent.offsetWidth || parent.offsetHeight || parent.getClientRects().length)) continue;
        parts.push(value);
      }
      return parts.join(String.fromCharCode(10));
    };
    const lines = text.split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean);
    const messages = collectChatGptTranscriptMessages();
    const assistantMessages = messages.filter((message) => message.role === "assistant");
    const userMessages = messages.filter((message) => message.role === "user");
    const lastUserNode = userMessages.at(-1)?.node;
    const lastUserCollapsed = expandCollapsedUserTurn(lastUserNode?.querySelector?.(userMessageBubbleSelector) || lastUserNode);
    // A turn without an assistant message is NOT an answer. Treating one as an
    // answer (a 0.21.3 fallback for deep research, which is read from the
    // transcript now) turned a tool's progress panel into a 28-character
    // "answer" that a consult returned as its result.
    // Pair only within the latest user turn; a previous reply is not the
    // answer to a new question whose assistant node has not rendered yet.
    const assistant = latestAssistantForLatestUser(messages);
    // Links only in the header: a logged-out page offers "Log in" there, and the text scan leaves the title bar out.
    const visibleControls = [...document.querySelectorAll('button,[role="button"],header a')]
      .filter((node) => !!(node.offsetWidth || node.offsetHeight || node.getClientRects().length))
      .filter((node) => !node.closest(excludedTextSelector) && !isInsideChatGptTranscriptMessage(node));
    const buttons = visibleControls
      .map((node) => (node.innerText || node.getAttribute("aria-label") || node.getAttribute("data-testid") || "").trim())
      .filter(Boolean);
    const blockerButtonLabels = visibleControls
      .filter((node) => !node.closest(blockerScanExcludedSelector))
      .map((node) => (node.innerText || node.getAttribute("aria-label") || node.getAttribute("data-testid") || "").trim())
      .filter(Boolean);
    const answer = assistant?.text || "";
    const ansStripped = answer.trim().replace(/\\.+$/, "");
    const ansLines = ansStripped.split(/\\r?\\n/).filter((l) => l.trim());
    const placeholder = ${CHATGPT_THINKING_PLACEHOLDER_JS};
    return {
      title: document.title,
      url: location.href,
      // No assistant message means no answer. This used to hand back the last
      // 4000 characters of the page, which reads as sidebar and navigation text
      // dressed up as a reply.
      answer,
      textSample: text.slice(0, 12000),
      blockerTextSample: visibleTextOutsideMessages(excludedTextSelector).slice(0, 12000),
      blockerScanTextSample: visibleTextOutsideMessages(blockerScanExcludedSelector, true).slice(0, 12000),
      visibleButtonLabels: buttons,
      blockerButtonLabels,
      generating: placeholder || streamingSignalVisible() || blockerButtonLabels.some((label) => generatingControlPattern.test(label)),
      awaitingResponseChoice: Boolean(document.querySelector(${responseChoiceSelector})),
      assistantMessageCount: assistantMessages.length,
      userMessageCount: userMessages.length,
      lastUserText: userMessages.at(-1)?.text || "",
      lastUserCollapsed,
      // An image result is rendered outside every message unit and leaves no
      // assistant message at all (measured 2026-09-29), so it is reported here
      // for the waiter to recognize: a generated image that comes after the
      // last user turn, with no assistant turn after that user turn.
      nonTextAnswer: (() => {
        if (!messages.length || messages.at(-1).role !== "user") return false;
        const userNodes = [...document.querySelectorAll('[data-content-search-unit-key$=":user"],[data-chatgpt-search-unit-key$=":user"],[data-message-author-role="user"]')];
        const lastUserNode = userNodes.at(-1);
        if (!lastUserNode) return false;
        return [...document.querySelectorAll('main img')].some((img) => {
          const r = img.getBoundingClientRect();
          if (r.width < 60 || r.height < 60) return false;
          if (!/^generated image/i.test(img.getAttribute("alt") || "")) return false;
          return Boolean(lastUserNode.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
      })(),
      // The newer answer renderer, when it cannot draw an answer, puts
      // div[role=status][data-dil-render-failed] reading "This response
      // couldn’t load" in its place (measured 2026-10-30, while ChatGPT
      // held the finished answer), and that sentence was saved as the answer.
      answerRenderFailed: Boolean(assistant && [assistant.textNode, assistant.node].some((node) =>
        node && typeof node.querySelector === "function" && node.querySelector("[data-dil-render-failed]"))),
      // ChatGPT tags each assistant message with the model that produced it -
      // the only ground truth for "did the Pro selection actually take".
      modelSlug: assistant ? assistant.modelSlug : undefined,
      modelHints: modelHintLines()
    };
  })()`;
}

function enterKeyEvent(type: "keyDown" | "keyUp"): Record<string, unknown> {
  return { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
}

const CHROME_PATH_BINARY_NAMES = ["google-chrome", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"] as const;

const DARWIN_CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
] as const;

function win32ChromePaths(env: Record<string, string | undefined>): string[] {
  return [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ...(env.LOCALAPPDATA ? [`${env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`] : []),
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  ];
}

/**
 * Ordered browser candidates for the current platform: PATH binary names
 * first, then well-known absolute install locations (macOS app bundles,
 * Windows Program Files/LOCALAPPDATA). Windows-host browsers are deliberately
 * NOT candidates under WSL: auto-selecting a /mnt/c chrome.exe/msedge.exe
 * either opened a blank window (the old --version probe - Windows browsers
 * treat --version as a launch) or launched the user's Windows browser with a
 * Linux profile path, both measured live as the recurring transient
 * Edge+Chrome window spam. Under WSL the dedicated browser is a Linux chrome;
 * a Windows browser is opt-in via PRODEX_CHROME only.
 */
export function chromeCommandCandidates(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env
): string[] {
  const candidates: string[] = [...CHROME_PATH_BINARY_NAMES];
  if (platform === "darwin") candidates.push(...DARWIN_CHROME_PATHS);
  if (platform === "win32") candidates.push(...win32ChromePaths(env));
  return candidates;
}

function resolveChromeCommand(): string {
  const fromEnv = process.env.PRODEX_CHROME;
  if (fromEnv) {
    assertChromeCommandAvailable(fromEnv, "PRODEX_CHROME");
    return fromEnv;
  }
  for (const command of chromeCommandCandidates()) {
    if (isPathLikeCommand(command)) {
      try {
        if (!statSync(command).isFile()) continue;
      } catch {
        continue;
      }
      if (hasChromeLikeVersion(command)) return command;
      continue;
    }
    if (isCommandOnPath(command) && hasChromeLikeVersion(command)) return command;
  }
  throw new Error("Could not find Chrome/Chromium. Set PRODEX_CHROME to the browser executable.");
}

function assertChromeCommandAvailable(command: string, label: string): void {
  if (isPathLikeCommand(command)) {
    try {
      if (!statSync(command).isFile()) {
        throw new Error("not a file");
      }
      accessSync(command, constants.X_OK);
    } catch {
      throw new Error(`${label} does not point to an executable browser: ${command}`);
    }
  } else if (!isCommandOnPath(command)) {
    throw new Error(`${label} browser command was not found on PATH: ${command}`);
  }
  assertChromeLikeVersion(command, label);
}

function isPathLikeCommand(command: string): boolean {
  return path.isAbsolute(command) || command.includes("/") || command.includes("\\");
}

function isCommandOnPath(command: string): boolean {
  const lookup = process.platform === "win32" ? "where" : "which";
  const result = spawnSync(lookup, [command], { stdio: "ignore" });
  return result.status === 0;
}

function assertChromeLikeVersion(command: string, label: string): void {
  if (!hasChromeLikeVersion(command)) {
    throw new Error(`${label} must point to a Chrome/Chromium-compatible browser executable: ${command}`);
  }
}

// Windows chrome.exe/msedge.exe do not implement a console --version: they
// treat it as a normal launch and open a visible blank window. Execing them to
// probe was the source of the recurring transient Edge+Chrome window pairs on
// WSL (trap-logged live: `cmd=msedge.exe --version parent=wslhost.exe`): under
// system load the `google-chrome --version` probe exceeded its old 3s timeout,
// the candidate walk fell through to the /mnt/c .exe paths, and each probe
// spawned a blank window. The .exe candidates are fixed known install paths,
// so file existence (checked by every caller) is the validation - never exec.
export function isWindowsBrowserExecutablePath(command: string): boolean {
  return /\.exe$/i.test(command);
}

function hasChromeLikeVersion(command: string): boolean {
  if (isWindowsBrowserExecutablePath(command)) return true;
  // 10s, not 3s: a loaded machine (e.g. a parallel test suite) can stall a
  // cold `google-chrome --version` past 3s, and a false negative here used to
  // cascade into the Windows .exe candidates above.
  const result = spawnSync(command, ["--version"], {
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: 1024 * 1024
  });
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  return !result.error && result.status === 0 && /Chrome|Chromium|Brave|Microsoft Edge/i.test(output);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
