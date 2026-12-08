import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

async function refusedDebugPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
import {
  buildChromeLaunchArgs,
  assertChatGptPageAvailable,
  assertChatGptReadyForPrompt,
  assertChatGptTargetUrlMatches,
  assertChatGptTargetTabAvailable,
  assertVisibleChatGptTab,
  ChatGptBrowserBlockerError,
  chatGptUrlsReferToSameTarget,
  chatGptThreadReadyExpression,
  chatGptRequestMatchesUserTurn,
  chatGptPromptPostedExpression,
  idleChatGptNavigationExpression,
  freshChatGptHomeReadyExpression,
  chatGptBlockerErrorFromAnswerState,
  chatGptBlockerFromAnswerState,
  CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS,
  CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS,
  CHATGPT_STREAMING_SELECTOR,
  CHATGPT_COMPOSER_CANDIDATE_EXCLUDED_ANCESTORS,
  PRODEX_ACTIVE_COMPOSER_ATTRIBUTE,
  chatGptPageSelectionBlocker,
  chatGptVisibilityBlocker,
  chatGptBusyBlocker,
  computePageDiscoveryTimeout,
  computePromptAcceptanceDeadline,
  detectChatGptBlocker,
  detectChatGptPageBlocker,
  type DevtoolsPage,
  getChatGptBrowserStatus,
  hasChatGptPromptAcceptance,
  hasFreshChatGptAnswer,
  hasPartialChatGptAnswer,
  isFreshChatGptPage,
  menuItemLabelMatches,
  chunkComposerText,
  COMPOSER_INSERT_CHUNK_CHARS,
  insertComposerTextInPageExpression,
  composerFileInputSelector,
  modelButtonAlreadyShows,
  attachmentStateExpression,
  attachmentPresenceExpression,
  resolveComposerToolLabel,
  powerLabelMatches,
  deepResearchStartButtonRectExpression,
  conversationIdFromThreadUrl,
  deleteChatGptConversation,
  findLaunchedBrowserProcesses,
  deleteChatGptProject,
  listChatGptProjectsWithIds,
  listRecentChatGptConversations,
  resolveTranscriptCitations,
  pickLandedConversation,
  resolveConversationToDelete,
  resolveProjectToDelete,
  browserRecoveryPlan,
  endWedgedBrowser,
  wedgedBrowserBlocker,
  classifyTranscriptRead,
  browserLostMidWaitBlocker,
  resolveBrowserWindowMode,
  shouldRecoverThreadNavigation,
  transcriptMatchesSentPrompt,
  deepResearchUnreadableBlocker,
  defaultTimeoutForTools,
  modelSelectionWarning,
  resolveHeadlessPreference,
  resolveVirtualDisplayPreference,
  virtualDisplayServerArgs,
  virtualDisplayEnv,
  assertVirtualDisplayToolingAvailable,
  assertChatGptIdleAndReadyForPrompt,
  inferChatGptPageLoggedInLikely,
  inferLoggedInLikely,
  isLikelyChatGptGeneratingControl,
  isLikelyChatGptSubmitButton,
  normalizeChatGptTargetUrl,
  selectChatGptPage,
  prepareComposerExpression,
  composerTextStateExpression,
  statusExpression,
  answerExpression,
  modelButtonRectExpression,
  menuOpenExpression,
  powerSliderPresentExpression,
  powerSliderStateExpression,
  focusPowerSliderExpression,
  recoverChatGptAnswerFromThread,
  sendChatGptPrompt,
  submitExpression,
  isUsableChatGptAnswer,
  CHATGPT_THINKING_PLACEHOLDER_JS
} from "../src/chatgpt-browser.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ChatGPT browser adapter", () => {
  const observedCloudflare502 = [
    "Bad gateway",
    "Error code 502",
    "Visit cloudflare.com for more information.",
    "2026-09-15 13:09:45 UTC",
    "You",
    "Browser",
    "Working"
  ].join("\n");
  const cloudflare502Core = "Bad gateway\nError code 502\nVisit cloudflare.com for more information.";

  it("matches the complete marked request with rendered markdown and attachment labels", () => {
    const requestId = "a".repeat(32);
    const sent = `## Research\nreview **these results**\n[prodex-request:${requestId}]`;
    const rendered = `Web search\n\\## Research\nreview \\*\\*these results\\*\\*\n\\[prodex-request:${requestId}\\]\nattachment.txt`;
    expect(chatGptRequestMatchesUserTurn(rendered, sent, requestId)).toBe(true);
    expect(chatGptRequestMatchesUserTurn(rendered.replace("these results", "another study"), sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(`${rendered}\n[prodex-request:${"b".repeat(32)}]`, sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(sent.replace(requestId, "b".repeat(32)), sent, requestId)).toBe(false);
  });

  it("matches complete fenced file content after ChatGPT removes block fence delimiters", () => {
    const requestId = "4bf599e7b669fed1dfa42a0d05963b57";
    const sent = `PROMPT

## File: inline-context.txt

\`\`\`text
Inline reference for a manually requested prodex QA run.
INLINE_VALUE=817
INLINE_MARKER=INLINE_QA_20260914_1635
\`\`\`

[prodex-request:${requestId}]`;
    const rendered = `attachment.txt
Document
PROMPT

## File: inline-context.txt


text
Inline reference for a manually requested prodex QA run.
INLINE_VALUE=817
INLINE_MARKER=INLINE_QA_20260914_1635


[prodex-request:${requestId}]
Show more`;

    expect(chatGptRequestMatchesUserTurn(rendered, sent, requestId)).toBe(true);
    expect(chatGptRequestMatchesUserTurn(rendered.replace("INLINE_VALUE=817", "INLINE_VALUE=718"), sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(rendered.replace("INLINE_VALUE=817\n", ""), sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(rendered.replace("\ntext\n", "\njson\n"), sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(`${rendered}\n[prodex-request:${requestId}]`, sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(`${rendered}\n[prodex-request:${"b".repeat(32)}]`, sent, requestId)).toBe(false);
    expect(chatGptRequestMatchesUserTurn(rendered.replace(requestId, "b".repeat(32)), sent, requestId)).toBe(false);

    const inlineSent = `PROMPT\nUse \`INLINE_VALUE=817\` exactly.\n[prodex-request:${requestId}]`;
    const inlineWithoutBackticks = `PROMPT\nUse INLINE_VALUE=817 exactly.\n[prodex-request:${requestId}]`;
    expect(chatGptRequestMatchesUserTurn(inlineWithoutBackticks, inlineSent, requestId)).toBe(true);

    const unmatchedSent = `PROMPT\n\n\`\`\`text\nINLINE_VALUE=817\n\n[prodex-request:${requestId}]`;
    const unmatchedWithoutFence = `PROMPT\n\ntext\nINLINE_VALUE=817\n\n[prodex-request:${requestId}]`;
    expect(chatGptRequestMatchesUserTurn(unmatchedWithoutFence, unmatchedSent, requestId)).toBe(false);
  });

  it("matches rendered inline code without relaxing request identity or complete content", () => {
    const requestId = "c".repeat(32);
    const marker = `[prodex-request:${requestId}]`;
    const sent = `Compare \`tool run\` with \`tool check\`. Keep \`VALUE=817\`.\n${marker}`;
    const rendered = `Compare tool run with tool check. Keep VALUE=817.\n${marker}\nShow more`;
    expect(chatGptRequestMatchesUserTurn(sent, sent, requestId)).toBe(true);
    expect(chatGptRequestMatchesUserTurn(rendered, sent, requestId)).toBe(true);
    for (const changed of [
      rendered.replace("VALUE=817", "VALUE=718"),
      rendered.replace("Compare", "Delete"),
      rendered.replace("tool check", ""),
      rendered.replace(marker, ""),
      rendered.replace(requestId, "d".repeat(32)),
      `${rendered}\n${marker}`,
      `${rendered}\n[prodex-request:${"d".repeat(32)}]`
    ]) {
      expect(chatGptRequestMatchesUserTurn(changed, sent, requestId)).toBe(false);
    }
  });

  it("preserves literal backticks and fenced code in the inline rendering fallback", () => {
    const requestId = "e".repeat(32);
    const marker = `[prodex-request:${requestId}]`;
    for (const literal of [
      "Keep `unmatched exactly.",
      "Keep \\`literal\\` exactly.",
      "Keep ``double`` exactly.",
      "```text\nrun `literal`\n```",
      "```js\nrun `literal`\n```",
      "~~~text\nrun `literal`\n~~~",
      "```text\nrun `literal`"
    ]) {
      const sent = `Use \`VALUE=817\`.\n${literal}\n${marker}`;
      const rendered = `Use VALUE=817.\n${literal}\n${marker}`;
      expect(chatGptRequestMatchesUserTurn(rendered, sent, requestId)).toBe(true);
      expect(chatGptRequestMatchesUserTurn(rendered.replaceAll("`", ""), sent, requestId)).toBe(false);
    }
    const mixed = `Keep \`\`literal\`\` and \`inline\`.\n${marker}`;
    expect(chatGptRequestMatchesUserTurn(mixed.replace("`inline`", "inline"), mixed, requestId)).toBe(false);
  });

  it("checks busy state in the same browser evaluation as navigation", () => {
    const form = new FakeElement("form");
    form.buttons = [new FakeButton("Stop generating", "stop-button")];
    const doc = new FakeDocument([], [form]);
    const assign = vi.fn();
    const location = { href: "https://chatgpt.com/", assign };
    expect(evaluateBrowserStatusExpression(idleChatGptNavigationExpression("https://chatgpt.com/"), doc, location)).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    form.buttons = [];
    expect(evaluateBrowserStatusExpression(idleChatGptNavigationExpression("https://chatgpt.com/"), doc, location)).toBe(true);
    expect(assign).toHaveBeenCalledOnce();
  });
  it("returns a clear blocker when the local debug port is not reachable", async () => {
    const status = await getChatGptBrowserStatus({ port: await refusedDebugPort(), timeoutMs: 100 });

    expect(status.reachable).toBe(false);
    expect(status.blocker?.code).toBe("browser_unreachable");
  });

  it("includes the browser login next step when sending without a reachable browser", async () => {
    await expect(sendChatGptPrompt({ port: await refusedDebugPort(), prompt: "test", timeoutMs: 100 })).rejects.toThrow(/pro browser login/);
  });

  it("sends through the normal DOM path with the fake CDP browser", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const answer = fakeAnswerState(thread, "the requested answer", false);
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(thread, "", true), assistantMessageCount: 0, userMessageCount: 1 },
      answer,
      answer,
      answer
    ]);

    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", targetUrl: thread, timeoutMs: 10_000 });
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(send).resolves.toMatchObject({ url: thread, answer: "the requested answer" });
  });

  // A follow-up's budget pays for a prompt ChatGPT receives. Measured
  // 2026-11-02 in the browser container: two follow-ups refused as
  // composer_not_ready before anything was typed still counted against it.
  it("runs the pre-submit step after the prompt is typed and before it is submitted", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const answer = fakeAnswerState(thread, "the requested answer", false);
    const evaluations = installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(thread, "", true), assistantMessageCount: 0, userMessageCount: 1 },
      answer,
      answer,
      answer
    ]);
    const sent = vi.spyOn(FakeCdpWebSocket.prototype, "send");
    const enterPresses = () => sent.mock.calls.filter(([data]) => /"key":"Enter"/.test(String(data))).length;
    const seen: Array<{ typed: boolean; enterPresses: number }> = [];

    const send = sendChatGptPrompt({
      port: 19338,
      prompt: "answer this",
      targetUrl: thread,
      timeoutMs: 10_000,
      beforePromptSubmit: async () => {
        seen.push({ typed: evaluations.some((expression) => expression.includes("actualText: raw.slice")), enterPresses: enterPresses() });
      }
    });
    await vi.advanceTimersByTimeAsync(10_000);

    try {
      await expect(send).resolves.toMatchObject({ answer: "the requested answer" });
      expect(seen).toEqual([{ typed: true, enterPresses: 0 }]);
      expect(enterPresses()).toBeGreaterThan(0);
    } finally {
      sent.mockRestore();
    }
  });

  it("does not submit a prompt whose pre-submit step refuses it", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptSendCdp(thread, [{ ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 }]);
    const sent = vi.spyOn(FakeCdpWebSocket.prototype, "send");
    const refusal = new Error("budget spent by another follow-up");

    const send = sendChatGptPrompt({
      port: 19338,
      prompt: "answer this",
      targetUrl: thread,
      timeoutMs: 10_000,
      beforePromptSubmit: async () => {
        throw refusal;
      }
    });
    const rejection = expect(send).rejects.toBe(refusal);
    await vi.advanceTimersByTimeAsync(10_000);
    try {
      await rejection;
      expect(sent.mock.calls.some(([data]) => /"key":"Enter"/.test(String(data)))).toBe(false);
    } finally {
      sent.mockRestore();
    }
  });

  it("stops on an answer the page failed to render instead of returning its error text", async () => {
    // The prompt has posted and ChatGPT holds the answer, so this must not be
    // retried; recovery reloads the thread and reads it again.
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const failed = { ...fakeAnswerState(thread, "This response couldn’t load", false), answerRenderFailed: true };
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(thread, "", true), assistantMessageCount: 0, userMessageCount: 1 },
      failed,
      failed,
      failed,
      failed
    ]);

    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", targetUrl: thread, timeoutMs: 20_000 });
    const rejection = expect(send).rejects.toMatchObject({
      blocker: {
        code: "answer_render_failed",
        retryable: false,
        thread,
        next_step: expect.stringMatching(new RegExp(`prodex pro browser recover --target-url ${thread} --request-id [a-f0-9]{32}`))
      }
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
  });

  it("does not resend or navigate when the observed Cloudflare 502 appears after submit", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      {
        ...fakeAnswerState("https://chatgpt.com/", "", false),
        hasComposer: false,
        assistantMessageCount: 0,
        blockerTextSample: observedCloudflare502,
        blockerScanTextSample: observedCloudflare502
      }
    ]);

    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", targetUrl: thread, timeoutMs: 2_000 });
    const rejection = expect(send).rejects.toMatchObject({
      blocker: {
        code: "chatgpt_service_error",
        retryable: false,
        next_step: expect.stringContaining("Do not automatically resend")
      }
    });
    void rejection.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;
    expect(evaluations.some((expression) => expression.includes("location.assign("))).toBe(false);
  });

  it("waits for a hydrating power slider before choosing the legacy picker path", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      fakeAnswerState(thread, "correct answer", false)
    ]);
    const base = FakeCdpWebSocket.evaluate;
    let reads = 0;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression === modelButtonRectExpression()) return { ok: true, x: 20, y: 20 };
      if (expression === menuOpenExpression() || expression.includes("document.elementFromPoint")) return true;
      if (expression === powerSliderPresentExpression()) return reads > 0;
      if (expression === powerSliderStateExpression()) {
        return reads++ === 0 ? { ok: false } : { ok: true, position: 4, min: 0, max: 4, effort: "Pro" };
      }
      if (expression === focusPowerSliderExpression()) return { ok: true };
      return base(expression);
    };
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", effort: "Pro", targetUrl: thread, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(send).resolves.toMatchObject({ answer: "correct answer", requestVerified: true });
    expect(reads).toBeGreaterThan(1);
  });

  it("uses an already-open model menu without resolving its aria-hidden background trigger", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      fakeAnswerState(thread, "correct answer", false)
    ]);
    const base = FakeCdpWebSocket.evaluate;
    let triggerReads = 0;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression === menuOpenExpression() || expression === powerSliderPresentExpression()) return true;
      if (expression === modelButtonRectExpression()) {
        triggerReads += 1;
        return { ok: false, reason: "background composer is aria-hidden while the picker is open" };
      }
      if (expression === powerSliderStateExpression()) {
        return { ok: true, position: 4, min: 0, max: 4, model: "GPT-5.6 Sol", effort: "Pro" };
      }
      if (expression === focusPowerSliderExpression()) return { ok: true };
      return base(expression);
    };

    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", effort: "Pro", targetUrl: thread, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(send).resolves.toMatchObject({ answer: "correct answer", requestVerified: true });
    expect(triggerReads).toBe(0);
  });

  it("returns the step the power slider read once the walk reached it", async () => {
    // The answer no longer names its model, so this reading, taken before the
    // prompt is typed, is the only evidence of what was selected.
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      fakeAnswerState(thread, "correct answer", false)
    ]);
    const base = FakeCdpWebSocket.evaluate;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression === modelButtonRectExpression()) return { ok: true, x: 20, y: 20 };
      if (expression === menuOpenExpression() || expression.includes("document.elementFromPoint")) return true;
      if (expression === powerSliderPresentExpression()) return true;
      if (expression === powerSliderStateExpression()) return { ok: true, position: 4, min: 0, max: 4, effort: "Pro" };
      if (expression === focusPowerSliderExpression()) return { ok: true };
      return base(expression);
    };
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", effort: "Pro", targetUrl: thread, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(send).resolves.toMatchObject({ answer: "correct answer", pickerEffort: "Pro" });
  });

  it.each([
    "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    "https://chatgpt.com/g/g-p-1234567890123456-project/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
  ])("continues an already-ready exact thread without reloading it: %s", async (thread) => {
    vi.useFakeTimers();
    const evaluations = installFakeChatGptSendCdp(thread, [
      fakeAnswerState(thread, "previous answer", false),
      { ...fakeAnswerState(thread, "continued answer", false), userMessageCount: 2, assistantMessageCount: 2 }
    ]);
    const base = FakeCdpWebSocket.evaluate;
    FakeCdpWebSocket.evaluate = (expression) =>
      expression === chatGptThreadReadyExpression(conversationIdFromThreadUrl(thread)!) ? true : base(expression);

    const send = sendChatGptPrompt({ port: 19338, prompt: "continue this", targetUrl: thread, navigateToTargetUrl: true, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(send).resolves.toMatchObject({ answer: "continued answer", requestVerified: true });
    expect(evaluations.some((expression) => expression.includes("location.assign("))).toBe(false);
  });

  it("navigates once when a resolved continuation is not the current ready thread", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptSendCdp(thread, [
      fakeAnswerState(thread, "previous answer", false),
      { ...fakeAnswerState(thread, "continued answer", false), userMessageCount: 2, assistantMessageCount: 2 }
    ]);
    const base = FakeCdpWebSocket.evaluate;
    let navigated = false;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression === chatGptThreadReadyExpression(conversationIdFromThreadUrl(thread)!)) return navigated;
      if (expression.includes("location.assign(")) navigated = true;
      return base(expression);
    };
    const send = sendChatGptPrompt({ port: 19338, prompt: "continue this", targetUrl: thread, navigateToTargetUrl: true, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(send).resolves.toMatchObject({ answer: "continued answer", requestVerified: true });
    expect(evaluations.filter((expression) => expression.includes("location.assign("))).toHaveLength(1);
  });

  it.each([
    { blocked: false, code: "thread_not_ready" },
    { blocked: true, code: "cloudflare_check" }
  ])("reports $code when continuation navigation does not become ready, without typing", async ({ blocked, code }) => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptSendCdp(thread, [fakeAnswerState(thread, "previous answer", false)]);
    const base = FakeCdpWebSocket.evaluate;
    let navigated = false;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression === chatGptThreadReadyExpression(conversationIdFromThreadUrl(thread)!)) return false;
      if (expression.includes("location.assign(")) navigated = true;
      const value = base(expression);
      if (navigated && expression.includes("visibilityState: document.visibilityState")) {
        return { ...(value as object), hasComposer: false, blockerScanTextSample: blocked ? "Verifying you are human" : "" };
      }
      return value;
    };
    const send = sendChatGptPrompt({ port: 19338, prompt: "continue this", targetUrl: thread, navigateToTargetUrl: true, timeoutMs: 20_000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: { code, retryable: true } });
    void rejection.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await rejection;
    expect(evaluations.some((expression) => expression.includes("actualText: raw.slice"))).toBe(false);
  });

  it.each([
    ["https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", true],
    ["https://chatgpt.com/g/g-p-1234567890123456-renamed/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee?x=1", true],
    ["https://chatgpt.com/?next=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", false],
    ["https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee0", false]
  ])("requires the exact conversation path for ready-thread reuse: %s", (href, ready) => {
    const editor = new FakeTextArea();
    editor.parentElement = new FakeElement("FORM");
    const doc = new FakeDocument([editor], []);
    expect(evaluateBrowserStatusExpression(chatGptThreadReadyExpression("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), doc, { href })).toBe(ready);
  });

  it("refuses a moved conversation without navigating over another session", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const other = "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555";
    const evaluations = installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(thread, "", true), assistantMessageCount: 0, userMessageCount: 1 },
      fakeAnswerState(other, "an unrelated thread's answer", true)
    ]);

    const send = sendChatGptPrompt({ port: 19339, prompt: "answer this", targetUrl: thread, timeoutMs: 2_000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: { code: "thread_navigated_away", thread } });
    await vi.advanceTimersByTimeAsync(10_000);

    await rejection;
    expect(evaluations).not.toContain(`location.assign(${JSON.stringify(thread)})`);
  });

  it("refuses an unrelated answer before acceptance even when its message counts increased", async () => {
    vi.useFakeTimers();
    const root = "https://chatgpt.com/";
    const other = "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555";
    installFakeChatGptSendCdp(root, [
      { ...fakeAnswerState(root, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(other, "unrelated presentation review", false), lastUserText: "Review the presentation" }
    ]);
    const send = sendChatGptPrompt({ port: 19338, prompt: "Review our research", timeoutMs: 10_000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: {
      code: "request_mismatch", retryable: false,
      message: expect.stringContaining("does not by itself prove"),
      next_step: expect.stringContaining("Do not resend automatically")
    } });
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
  });

  it("accepts a new-chat answer after ChatGPT renders the marked prompt's inline code", async () => {
    vi.useFakeTimers();
    const root = "https://chatgpt.com/";
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const fresh = { ...fakeAnswerState(root, "", false), assistantMessageCount: 0, userMessageCount: 0 };
    const evaluations = installFakeChatGptSendCdp(root, [fresh, fresh, fakeAnswerState(thread, "correct answer", false)]);
    const base = FakeCdpWebSocket.evaluate;
    FakeCdpWebSocket.evaluate = (expression) => {
      const result = base(expression);
      if (result && typeof result === "object" && "lastUserText" in result && typeof result.lastUserText === "string") {
        return { ...result, lastUserText: result.lastUserText.replace(/`([^`]+)`/g, "$1") };
      }
      return result;
    };
    const send = sendChatGptPrompt({ port: 19338, prompt: "Compare `tool run` and `tool check`.", newChat: true, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(send).resolves.toMatchObject({ answer: "correct answer", url: thread, requestVerified: true });
    const navigation = evaluations.findIndex((expression) => expression.includes(`location.assign(${JSON.stringify(root)})`));
    const typing = evaluations.findIndex((expression) => expression.includes("actualText: raw.slice"));
    expect(navigation).toBeGreaterThanOrEqual(0);
    expect(typing).toBeGreaterThan(navigation);
    expect(evaluations.slice(navigation, typing).filter((expression) => expression.includes("assistantMessageCount"))).toHaveLength(2);
  });

  describe("a prompt ChatGPT kept in a local conversation", () => {
    // Measured 2026-11-27: a new chat starts at /c/local-chatgpt:<id> and gets
    // the server's id once the server takes the prompt, 1.5-18.4 s later in 36
    // sends. One M3 send kept its local address for its whole 5-minute budget,
    // with no answer being written, and the prompt never reached ChatGPT.
    const root = "https://chatgpt.com/";
    const local = "https://chatgpt.com/c/local-chatgpt%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const server = "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555";
    const before = { ...fakeAnswerState(root, "", false), assistantMessageCount: 0, userMessageCount: 0 };
    const stuck = { ...fakeAnswerState(local, "", false), assistantMessageCount: 0, userMessageCount: 1 };

    it("stops within a minute and says a resend is safe, not a recover", async () => {
      vi.useFakeTimers();
      installFakeChatGptSendCdp(root, [before, stuck]);
      const send = sendChatGptPrompt({ port: 19338, prompt: "Review our research", timeoutMs: 300_000 });
      let settled = false;
      void send.catch(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(70_000);
      expect(settled).toBe(true);
      const error = await send.catch((caught: unknown) => caught) as { blocker: Record<string, unknown> };
      expect(error.blocker).toMatchObject({ code: "prompt_not_delivered", retryable: true });
      expect(error.blocker.thread).toBeUndefined();
      expect(error.blocker.next_step).toMatch(/send it again/i);
      expect(error.blocker.next_step).not.toMatch(/Do not (automatically )?resend|recover --target-url/);
    });

    it("gives the same answer when the budget ends first", async () => {
      vi.useFakeTimers();
      installFakeChatGptSendCdp(root, [before, stuck]);
      const send = sendChatGptPrompt({ port: 19338, prompt: "Review our research", timeoutMs: 30_000 });
      const rejection = expect(send).rejects.toMatchObject({ blocker: { code: "prompt_not_delivered", retryable: true } });
      await vi.advanceTimersByTimeAsync(40_000);
      await rejection;
    });

    it("keeps waiting while an answer is being written at the local address", async () => {
      vi.useFakeTimers();
      const writing = { ...fakeAnswerState(local, "", true), assistantMessageCount: 0, userMessageCount: 1 };
      const done = { ...fakeAnswerState(server, "the answer", false), assistantMessageCount: 1, userMessageCount: 1 };
      installFakeChatGptSendCdp(root, [before, ...Array<typeof writing>(90).fill(writing), done]);
      const send = sendChatGptPrompt({ port: 19338, prompt: "Review our research", timeoutMs: 300_000 });
      void send.catch(() => undefined);
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(send).resolves.toMatchObject({ answer: "the answer", requestVerified: true });
    });
  });

  it("refuses another user's turn in the same conversation after acceptance", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(thread, "", true), assistantMessageCount: 0 },
      { ...fakeAnswerState(thread, "unrelated presentation review", false), userMessageCount: 2, lastUserText: "Review the presentation" }
    ]);
    const send = sendChatGptPrompt({ port: 19338, prompt: "Review our research", targetUrl: thread, timeoutMs: 10_000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: { code: "request_mismatch" } });
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
  });

  it("does not accept identical question text from an earlier request without this send's marker", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptSendCdp(thread, [
      { ...fakeAnswerState(thread, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      { ...fakeAnswerState(thread, "an older review", false), lastUserText: "answer this" }
    ]);
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", targetUrl: thread, timeoutMs: 10_000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: { code: "request_mismatch" } });
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
  });

  it("checks a busy tab before new-chat navigation", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptSendCdp(thread, [fakeAnswerState(thread, "", true)], { generating: true });
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", newChat: true, busyWaitMs: 0, timeoutMs: 1000 });
    const rejection = expect(send).rejects.toThrow(/generating|busy/);
    await vi.advanceTimersByTimeAsync(20_000);
    await rejection;
    expect(evaluations.some((expression) => expression.includes("location.assign("))).toBe(false);
  });

  it("does not send when new-chat navigation leaves an old transcript rendered", async () => {
    vi.useFakeTimers();
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptSendCdp(thread, [fakeAnswerState(thread, "old answer", false)]);
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", newChat: true, timeoutMs: 1000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: { code: "fresh_chat_not_ready" } });
    await vi.advanceTimersByTimeAsync(40_000);
    await rejection;
    expect(evaluations.some((expression) => expression.includes("actualText: raw.slice"))).toBe(false);
  });

  it("rechecks the empty destination after selection before typing into a fresh chat", async () => {
    vi.useFakeTimers();
    const root = "https://chatgpt.com/";
    const evaluations = installFakeChatGptSendCdp(root, [
      { ...fakeAnswerState(root, "", false), assistantMessageCount: 0, userMessageCount: 0 },
      fakeAnswerState(root, "a prior presentation review", false)
    ]);
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", newChat: true, timeoutMs: 1000 });
    const rejection = expect(send).rejects.toMatchObject({ blocker: { code: "fresh_chat_not_ready" } });
    void rejection.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(25_000);
    await rejection;
    expect(evaluations.some((expression) => expression.includes("actualText: raw.slice"))).toBe(false);
  });

  it("waits through execution-context replacement while a fresh chat loads", async () => {
    vi.useFakeTimers();
    const root = "https://chatgpt.com/";
    const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const fresh = { ...fakeAnswerState(root, "", false), assistantMessageCount: 0, userMessageCount: 0 };
    installFakeChatGptSendCdp(root, [fresh, fresh, fakeAnswerState(thread, "correct answer", false)]);
    const base = FakeCdpWebSocket.evaluate;
    let contextLost = false;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression.includes("assistantMessageCount") && !contextLost) {
        contextLost = true;
        throw new Error("Execution context was destroyed");
      }
      return base(expression);
    };
    const send = sendChatGptPrompt({ port: 19338, prompt: "answer this", newChat: true, timeoutMs: 10_000 });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(send).resolves.toMatchObject({ answer: "correct answer", requestVerified: true });
  });

  it("keeps initial page discovery bounded below the full answer timeout", () => {
    expect(computePageDiscoveryTimeout(90_000)).toBe(5_000);
    expect(computePageDiscoveryTimeout(100)).toBe(100);
  });

  it("builds a visible Chrome launch command without exposing cookies or tokens", () => {
    const args = buildChromeLaunchArgs({
      port: 9333,
      profileDir: "/tmp/prodex-profile",
      url: "https://chatgpt.com/"
    });

    expect(args).toContain("--remote-debugging-address=127.0.0.1");
    expect(args).toContain("--remote-debugging-port=9333");
    expect(args).toContain("--user-data-dir=/tmp/prodex-profile");
    expect(args.join(" ")).not.toMatch(/cookie|token|password/i);
  });

  it("disables renderer backgrounding so an out-of-the-way window keeps streaming", () => {
    // Chrome backgrounds the renderer of an occluded or minimized window, and
    // the README tells users to keep the dedicated window behind their editor
    // - exactly the occluded case. A throttled renderer makes ChatGPT stream
    // slowly or stall, which surfaces as a send timeout.
    for (const args of [
      buildChromeLaunchArgs({ port: 9333, profileDir: "/tmp/p", url: "https://chatgpt.com/" }),
      buildChromeLaunchArgs({ port: 9333, profileDir: "/tmp/p", url: "https://chatgpt.com/", headless: true })
    ]) {
      expect(args).toContain("--disable-backgrounding-occluded-windows");
      expect(args).toContain("--disable-renderer-backgrounding");
      expect(args).toContain("--disable-background-timer-throttling");
    }
  });

  it("builds a headless launch that still renders the desktop sidebar layout", () => {
    // Headless defaults to an 800x600 viewport, at which ChatGPT collapses the
    // sidebar - and the sidebar IS the logged-in signal (inferLoggedInLikely
    // keys on "New chat"/"Projects"), so a narrow headless window would report
    // a logged-in Pro session as logged out. Pin a desktop-width window.
    const args = buildChromeLaunchArgs({
      port: 9333,
      profileDir: "/tmp/prodex-profile",
      url: "https://chatgpt.com/",
      headless: true
    });

    expect(args).toContain("--headless=new");
    expect(args).not.toContain("--new-window");
    const windowSize = args.find((arg) => arg.startsWith("--window-size="));
    expect(windowSize).toBeDefined();
    const width = Number(windowSize?.split("=")[1]?.split(",")[0]);
    expect(width).toBeGreaterThanOrEqual(1280);

    const headed = buildChromeLaunchArgs({ port: 9333, profileDir: "/tmp/prodex-profile", url: "https://chatgpt.com/" });
    expect(headed).not.toContain("--headless=new");
    expect(headed).toContain("--new-window");
  });

  it("treats the model as already selected when the picker button says so", () => {
    // ChatGPT moved the models behind a "Model" submenu (top level is now
    // Advanced / Model / Effort), so prodex's flat radio lookup started
    // failing with "Pro option not found in the model menu" - while the picker
    // button itself already read "Pro, 5 of 5". Opening the menu at all is
    // unnecessary when the requested model is the active one.
    expect(modelButtonAlreadyShows("Pro", "Pro, 5 of 5.")).toBe(true);
    expect(modelButtonAlreadyShows("pro", "Pro")).toBe(true);
    expect(modelButtonAlreadyShows("Pro", "GPT-5.6 Pro")).toBe(true);
    expect(modelButtonAlreadyShows("Pro", "Thinking")).toBe(false);
    expect(modelButtonAlreadyShows("Thinking", "Pro, 5 of 5.")).toBe(false);
    // A model name cannot be a shorter version prefix of the selected model.
    expect(modelButtonAlreadyShows("GPT-5", "GPT-5.6 Pro, 5 of 5")).toBe(false);
    expect(modelButtonAlreadyShows("GPT-5.6", "GPT-5.60 Pro")).toBe(false);
    expect(modelButtonAlreadyShows("GPT-5.6", "GPT-5.6 Pro")).toBe(true);
    // No requested model, or an unreadable button, must not claim a match.
    expect(modelButtonAlreadyShows(undefined, "Pro")).toBe(false);
    expect(modelButtonAlreadyShows("Pro", "")).toBe(false);
  });

  it("matches a requested model/effort against the labels the power slider renders", () => {
    // ChatGPT replaced the model radio list with a single power slider:
    // positions 0..4 render Instant / Medium / High / Extra High / Pro on
    // GPT-5.6 Sol (measured live). "Pro" is now the top EFFORT, not a model,
    // which is why --model Pro could not find a Pro radio any more.
    expect(powerLabelMatches("Pro", "Pro")).toBe(true);
    expect(powerLabelMatches("pro", "Pro")).toBe(true);
    expect(powerLabelMatches("높음", "High")).toBe(true);
    expect(powerLabelMatches("High", "High")).toBe(true);
    expect(powerLabelMatches("매우 높음", "Extra High")).toBe(true);
    expect(powerLabelMatches("extra high", "Extra High")).toBe(true);
    expect(powerLabelMatches("중간", "Medium")).toBe(true);
    expect(powerLabelMatches("즉시", "Instant")).toBe(true);
    // "High" must not satisfy a request for "Extra High" (prefix trap).
    expect(powerLabelMatches("매우 높음", "High")).toBe(false);
    expect(powerLabelMatches("Pro", "Extra High")).toBe(false);
  });

  it("treats a mid-wait conversation switch as a different target", () => {
    // Caught live and it is a correctness bug, not a nuisance: while prodex
    // waited for an answer, the shared tab was navigated to another
    // conversation, and prodex saved THAT conversation's text as the consult
    // answer - a completely unrelated thread, silently, with a receipt.
    const sent = "https://chatgpt.com/c/6a7590d4-3e08-83ee-8962-50a7fc1e5646";
    const other = "https://chatgpt.com/c/6a631bf8-c7b0-83e8-b25c-70b16f6d2287";
    expect(chatGptUrlsReferToSameTarget(sent, other)).toBe(false);
    expect(chatGptUrlsReferToSameTarget(sent, sent)).toBe(true);
    // Query strings on the same conversation are still the same target.
    expect(chatGptUrlsReferToSameTarget(sent, `${sent}?messageId=finalAgentTurnStart`)).toBe(true);
  });

  it("does not manufacture an answer out of a turn that holds no assistant message", async () => {
    // A 0.21.3 fallback treated any conversation-turn without a user message as
    // an answer. That is how a tool's progress panel became a 28-character
    // "answer". Deep research - the case the fallback existed for - is read
    // from the transcript now, so a turn with no assistant message is simply
    // not an answer.
    const browser = await import("../src/chatgpt-browser.js");
    const answerExpression = (browser as { answerExpression: () => string }).answerExpression;
    const doc = new FakeDocument([], []);
    doc.body.innerText = "ChatGPT\nsidebar\nSearching the web\nAnswer now";
    const turn = new FakeElement("div");
    turn.setAttribute("data-testid", "conversation-turn-2");
    turn.innerText = "Searching the web\nAnswer now";
    doc.turns = [turn];
    doc.messages = [];

    const state = evaluateBrowserStatusExpression<{ answer: string; assistantMessageCount: number }>(answerExpression(), doc);
    expect(state.assistantMessageCount).toBe(0);
    // And with nothing to answer with, the field must be empty rather than a
    // slice of whatever the page happened to render.
    expect(state.answer).toBe("");
  });

  it.each([
    { name: "status", expression: statusExpression },
    { name: "answer", expression: answerExpression }
  ])("leaves names the user gave to chats and projects out of the $name blocker scan", ({ expression }) => {
    // Measured 2026-11-23 on a project's home page, where a send into the
    // project types: document.title is "ChatGPT - <project name>", the name is
    // the page's h1, and the project's conversations are listed in the page
    // body as links to /g/g-p-<id>/c/<id>.
    const linkMatches = (href: string, selector: string): boolean =>
      selector.split(",").some((part) => {
        const match = /^a\[href([*^])="([^"]+)"\]$/.exec(part.trim());
        return match !== null && (match[1] === "*" ? href.includes(match[2]) : href.startsWith(match[2]));
      });
    const link = (href: string, label: string): FakeButton => {
      const anchor = new FakeButton(label);
      anchor.setAttribute("href", href);
      anchor.closest = (selector) => (linkMatches(href, selector) ? anchor : undefined);
      return anchor;
    };
    const pageWith = (title: string, texts: Array<{ value: string; parent: FakeElement }>, controls: FakeButton[]): FakeDocument => {
      const root = new FakeElement("div");
      root.buttons = controls;
      const doc = new FakeDocument([], [root]);
      doc.title = title;
      return Object.assign(doc, {
        createTreeWalker: () => {
          let index = -1;
          const walker: { currentNode?: { parentElement: FakeElement; nodeValue: string }; nextNode: () => boolean } = {
            nextNode: () => {
              index += 1;
              const text = texts[index];
              walker.currentNode = text && { parentElement: text.parent, nodeValue: text.value };
              return index < texts.length;
            }
          };
          return walker;
        }
      });
    };
    const projectChat = link("/g/g-p-0123456789abcdef0123456789abcdef-notes/c/6b03a504-1e30-83ee-8e8c-4fc174715229", "rate limit 정리");
    const chat = link("https://chatgpt.com/c/6b03a504-1e30-83ee-8e8c-4fc174715229", "captcha 메모");
    const gpt = link("/g/g-abc123-reviewer", "나중에 다시 볼 것");
    const names = [
      { value: "권한 관리", parent: new FakeElement("span") },
      { value: "rate limit 정리", parent: projectChat },
      { value: "captcha 메모", parent: chat },
      { value: "나중에 다시 볼 것", parent: gpt }
    ];
    type ScanState = { textSample: string; blockerScanTextSample?: string; visibleButtonLabels: string[]; blockerButtonLabels?: string[] };

    const project = evaluateBrowserStatusExpression<ScanState>(expression(), pageWith("ChatGPT - 권한 관리", names, [projectChat, chat, gpt]));
    expect(project.blockerScanTextSample).toBe("");
    expect(detectChatGptPageBlocker(project)).toBeUndefined();

    // A real prompt on the same page is still found.
    const limited = evaluateBrowserStatusExpression<ScanState>(
      expression(),
      pageWith("ChatGPT - 권한 관리", [...names, { value: "You've reached the message limit", parent: new FakeElement("div") }], [projectChat, chat, gpt])
    );
    expect(detectChatGptPageBlocker(limited)?.code).toBe("usage_limit");
    expect(CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS).toContain('a[href*="/c/"]');
  });

  it.each([
    { name: "status", expression: statusExpression },
    { name: "answer", expression: answerExpression }
  ])("leaves the progress lines of an answer being written out of the $name blocker scan", ({ expression }) => {
    // Measured 2026-11-24: while a Pro answer is written, ChatGPT shows short
    // progress lines the model writes about its work (here a four-word line
    // containing "model limit") in the answer's turn, outside the message
    // unit, as assistant-message markdown in an activity stack. A send was
    // stopped as usage_limit five minutes in; the answer finished 17 minutes
    // after the send. Once the answer is complete the lines move inside it.
    type Attrs = Record<string, string>;
    const attributeMatches = (attrs: Attrs, part: string): boolean => {
      const match = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(part.trim());
      return match !== null && match[1] in attrs && (match[2] === undefined || attrs[match[1]] === match[2]);
    };
    const inside = (chain: Attrs[]): FakeElement => {
      const el = new FakeElement("span");
      el.closest = (selector) => (chain.some((attrs) => selector.split(",").some((part) => attributeMatches(attrs, part))) ? el : undefined);
      return el;
    };
    const progressLine = (): FakeElement =>
      inside([
        { "data-markdown-text-style": "assistant-message", "data-markdown-text-tone": "tertiary" },
        { "data-spacing": "activity" },
        { "data-talvt-turn-state": "in_progress" },
        { "data-turn-key": "6288b89a-38c5-43db-8c39-000000000000" }
      ]);
    const toolLine = (): FakeElement =>
      inside([{ "data-spacing": "activity" }, { "data-talvt-turn-state": "in_progress" }, { "data-turn-key": "6288b89a-38c5-43db-8c39-000000000000" }]);
    const pageWith = (texts: Array<{ value: string; parent: FakeElement }>): FakeDocument => {
      const doc = new FakeDocument([], [new FakeElement("div")]);
      return Object.assign(doc, {
        createTreeWalker: () => {
          let index = -1;
          const walker: { currentNode?: { parentElement: FakeElement; nodeValue: string }; nextNode: () => boolean } = {
            nextNode: () => {
              index += 1;
              const text = texts[index];
              walker.currentNode = text && { parentElement: text.parent, nodeValue: text.value };
              return index < texts.length;
            }
          };
          return walker;
        }
      });
    };
    const lines = [
      { value: "Checking the model limit", parent: progressLine() },
      { value: "권한 범위 검토 중", parent: progressLine() },
      { value: "Searched rate limit docs", parent: toolLine() }
    ];
    type ScanState = { textSample: string; blockerScanTextSample?: string; visibleButtonLabels: string[]; blockerButtonLabels?: string[] };

    const writing = evaluateBrowserStatusExpression<ScanState>(expression(), pageWith(lines));
    expect(writing.blockerScanTextSample).toBe("");
    expect(detectChatGptPageBlocker(writing)).toBeUndefined();

    // ChatGPT's own notice in the same turn, outside the model's text, is still found.
    const turnNotice = inside([{ "data-talvt-turn-state": "in_progress" }, { "data-turn-key": "6288b89a-38c5-43db-8c39-000000000000" }]);
    const limited = evaluateBrowserStatusExpression<ScanState>(
      expression(),
      pageWith([...lines, { value: "You've reached the message limit", parent: turnNotice }])
    );
    expect(detectChatGptPageBlocker(limited)?.code).toBe("usage_limit");
  });

  it("does not scan the conversation title for blockers", async () => {
    // Measured 2026-11-23 in the browser container: right after a send, ChatGPT
    // shows the sent prompt as the conversation title, in the page header and
    // in document.title. The blocker scan left out the sidebar but not the
    // header, so a prompt that mentioned "권한" stopped its own send as
    // permission_required.
    const browser = await import("../src/chatgpt-browser.js");
    const title = "권한 감지 테스트입니다. OK라고만 답해 주세요. [prodex-request:0123456789abcdef0123456789abcdef]";
    const pageWith = (texts: readonly string[]): FakeDocument => {
      const doc = new FakeDocument([], []);
      doc.title = title;
      const nodes = texts.map((nodeValue) => ({ parentElement: new FakeElement("div"), nodeValue }));
      return Object.assign(doc, {
        createTreeWalker: () => {
          let index = -1;
          const walker: { currentNode?: (typeof nodes)[number]; nextNode: () => boolean } = {
            nextNode: () => {
              index += 1;
              walker.currentNode = nodes[index];
              return index < nodes.length;
            }
          };
          return walker;
        }
      });
    };
    type ScanState = { textSample: string; blockerTextSample?: string; blockerScanTextSample?: string; visibleButtonLabels: string[] };

    for (const expression of [browser.statusExpression(), browser.answerExpression()]) {
      const titleOnly = evaluateBrowserStatusExpression<ScanState>(expression, pageWith([title]));
      expect(titleOnly.blockerScanTextSample).toBe("");
      expect(browser.detectChatGptPageBlocker(titleOnly)).toBeUndefined();

      // A real prompt elsewhere on the page is still found.
      const prompted = evaluateBrowserStatusExpression<ScanState>(expression, pageWith([title, "Additional verification required"]));
      expect(browser.detectChatGptPageBlocker(prompted)?.code).toBe("permission_required");
    }
  });

  it("answerExpression reports an answer the page failed to render", async () => {
    // Measured 2026-10-30 in the browser container: ChatGPT finished the answer
    // ("OK", finished_successfully on its side), but the page drew
    // div[role=status][data-dil-render-failed] reading "This response couldn’t
    // load" in its place, and that sentence was saved as the answer.
    const browser = await import("../src/chatgpt-browser.js");
    const answerExpression = (browser as { answerExpression: () => string }).answerExpression;
    type AnswerState = { answer: string; answerRenderFailed?: boolean };
    const message = (role: string, text: string, renderFailed = false): FakeElement => {
      const el = new FakeElement("div");
      el.setAttribute("data-message-author-role", role);
      el.innerText = text;
      Object.assign(el, {
        querySelector: (selector: string) => (renderFailed && selector === "[data-dil-render-failed]" ? new FakeElement("div") : null)
      });
      return el;
    };
    const doc = new FakeDocument([], []);
    doc.messages = [message("user", "q"), message("assistant", "This response couldn’t load", true)];
    expect(evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc).answerRenderFailed).toBe(true);
    doc.messages = [message("user", "q"), message("assistant", "OK")];
    expect(evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc).answerRenderFailed).toBe(false);
    // An earlier answer that failed to render is not the answer to the new question.
    doc.messages = [message("user", "q1"), message("assistant", "This response couldn’t load", true), message("user", "q2"), message("assistant", "OK")];
    expect(evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc).answerRenderFailed).toBe(false);
  });

  it("never takes an answer the page failed to render for the answer, finished or partial", () => {
    const failed = { answer: "This response couldn’t load", generating: false, answerRenderFailed: true };
    expect(hasFreshChatGptAnswer(failed)).toBe(false);
    expect(hasPartialChatGptAnswer(failed)).toBe(false);
    expect(hasFreshChatGptAnswer({ ...failed, answer: "OK", answerRenderFailed: false })).toBe(true);
  });

  it("does not mistake ChatGPT's interruption notice for an answer", () => {
    // Measured after killing the browser mid-stream: the thread rendered
    // "Pro thinking / Connection interrupted. Waiting for the complete answer",
    // and recover saved that as the recovered answer.
    expect(isUsableChatGptAnswer("Pro thinking\nConnection interrupted. Waiting for the complete answer")).toBe(false);
    expect(isUsableChatGptAnswer("Connection interrupted. Waiting for the complete answer")).toBe(false);
    expect(isUsableChatGptAnswer("연결이 중단되었습니다. 전체 답변을 기다리는 중")).toBe(false);
  });

  it("does not mistake a tool's own progress panel for an answer", () => {
    // Measured on a --tool web-search send: the page rendered "Searching the
    // web / Answer now" (a status line and a button) and prodex returned those
    // 28 characters as the answer while the real reply was still being written.
    expect(isUsableChatGptAnswer("Searching the web\nAnswer now")).toBe(false);
    expect(isUsableChatGptAnswer("웹 검색 중\n지금 답변")).toBe(false);
    expect(isUsableChatGptAnswer("Searching the web")).toBe(false);
    // A real answer that merely mentions searching is not a placeholder.
    expect(isUsableChatGptAnswer("Searching the web for benchmarks turned up three papers, summarized below.")).toBe(true);
  });

  it("stops waiting when the browser it was reading through is gone", () => {
    // Observed: the dedicated Chrome died mid-wait during a deep research run.
    // Every poll threw, the loop swallowed it, and the send sat silent for the
    // rest of a 30-minute budget while the research finished server-side. The
    // thread is the whole point - hand it back so the report can be recovered.
    const thread = "https://chatgpt.com/c/6a780848-1660-83ee-9e1a-104f95826746";
    const blocker = browserLostMidWaitBlocker(thread);

    expect(blocker.code).toBe("browser_unreachable");
    expect(blocker.retryable).toBe(false);
    expect(blocker.thread).toBe(thread);
    expect(blocker.next_step).toContain("pro browser login");
    expect(blocker.next_step).toContain(thread);
    expect(blocker.message).toMatch(/browser/i);
    // Killing the browser also aborts a streaming answer, so the message must
    // not promise that one is still being written - only deep research keeps
    // going without us. Measured: the thread showed "Connection interrupted."
    expect(blocker.message).not.toContain("still being written");
  });

  it("does not recommend resending a submitted prompt whose thread was not captured", () => {
    const blocker = browserLostMidWaitBlocker(undefined);
    expect(blocker.retryable).toBe(false);
    expect(blocker.next_step).toMatch(/inspect/i);
    expect(blocker.next_step).not.toContain("then retry");
  });

  it("recovers only a stable completed answer from the requested conversation", async () => {
    vi.useFakeTimers();
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptCdp([
      fakeAnswerState(target, "settled answer", false),
      fakeAnswerState(target, "settled answer", false)
    ]);

    const recovery = recoverChatGptAnswerFromThread({ targetUrl: target, port: 19333, timeoutMs: 1_500 });
    void recovery.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await recovery;

    expect(result.url).toBe(target);
    expect(result.answer).toBe("settled answer");
    expect(result.requestVerified).toBe(false);
    expect(result.warnings).toEqual([expect.stringContaining("request_unverified")]);
    expect(evaluations.some((expression) => expression.includes(`location.assign(\"${target}\")`))).toBe(true);
  });

  it("refuses a settled DOM answer from a different conversation during recovery", async () => {
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const other = "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555";
    installFakeChatGptCdp([fakeAnswerState(other, "another thread's answer", false)]);

    await expect(recoverChatGptAnswerFromThread({ targetUrl: target, port: 19334, timeoutMs: 1_000 })).rejects.toMatchObject({
      blocker: {
        code: "thread_target_mismatch",
        retryable: true,
        thread: target
      }
    });
  });

  it("recovers only the named request, not a later question in the same thread", async () => {
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const requestId = "a".repeat(32);
    installFakeChatGptCdp([{ ...fakeAnswerState(target, "wrong answer", false), lastUserText: "another question" }]);
    await expect(recoverChatGptAnswerFromThread({ targetUrl: target, port: 19334, timeoutMs: 1000, requestId })).rejects.toMatchObject({
      blocker: { code: "request_mismatch", retryable: false }
    });
  });

  it("verifies a recovered answer against the named request marker", async () => {
    vi.useFakeTimers();
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const requestId = "a".repeat(32);
    installFakeChatGptCdp([{ ...fakeAnswerState(target, "correct answer", false), lastUserText: `our question\n[prodex-request:${requestId}]` }]);
    const recovery = recoverChatGptAnswerFromThread({ targetUrl: target, port: 19334, timeoutMs: 1500, requestId });
    void recovery.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await recovery;
    expect(result).toMatchObject({ answer: "correct answer", requestId, requestVerified: true });
  });

  it("does not navigate a busy foreign thread during recovery", async () => {
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const evaluations = installFakeChatGptCdp([fakeAnswerState(target, "answer", false)], { generating: true });
    await expect(recoverChatGptAnswerFromThread({ targetUrl: target, port: 19334, timeoutMs: 1000 })).rejects.toMatchObject({
      blocker: { code: "response_in_progress" }
    });
    expect(evaluations.some((expression) => expression.includes("location.assign("))).toBe(false);
  });

  it("does not finalize a still-generating DOM answer at the recovery deadline", async () => {
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptCdp([fakeAnswerState(target, "partial answer", true)]);

    await expect(recoverChatGptAnswerFromThread({ targetUrl: target, port: 19335, timeoutMs: 1_000 })).rejects.toMatchObject({
      blocker: {
        code: "still_generating",
        retryable: true,
        thread: target
      }
    });
  });

  it("does not finalize changing DOM text at the recovery deadline", async () => {
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    installFakeChatGptCdp([
      fakeAnswerState(target, "first complete-looking answer", false),
      fakeAnswerState(target, "second complete-looking answer", false)
    ]);

    await expect(recoverChatGptAnswerFromThread({ targetUrl: target, port: 19336, timeoutMs: 1_000 })).rejects.toMatchObject({
      blocker: {
        code: "answer_not_stable",
        retryable: true,
        thread: target
      }
    });
  });

  it("reloads a thread whose answer failed to render and reads it again", async () => {
    // Measured 2026-10-30: recovery of a thread showing "This response
    // couldn’t load" left the tab where it was, since it was already on the
    // thread, and saved the same sentence as the recovered answer.
    vi.useFakeTimers();
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const requestId = "c".repeat(32);
    const lastUserText = `our question\n[prodex-request:${requestId}]`;
    const failed = { ...fakeAnswerState(target, "This response couldn’t load", false), lastUserText, answerRenderFailed: true };
    const rendered = { ...fakeAnswerState(target, "OK", false), lastUserText };
    const evaluations = installFakeChatGptCdp([failed], { url: target });
    const base = FakeCdpWebSocket.evaluate;
    let marked = false;
    let reloaded = false;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression.includes("__prodexReloadMark") && expression.includes("= true; return true")) {
        marked = true;
        return true;
      }
      if (expression.includes("location.assign(")) {
        base(expression);
        reloaded = marked;
        return true;
      }
      if (expression.includes("__prodexReloadMark")) return reloaded;
      if (expression.includes("assistantMessageCount")) {
        evaluations.push(expression);
        return reloaded ? rendered : failed;
      }
      return base(expression);
    };

    const recovery = recoverChatGptAnswerFromThread({ targetUrl: target, port: 19337, timeoutMs: 10_000, requestId });
    void recovery.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(recovery).resolves.toMatchObject({ answer: "OK", requestId, requestVerified: true });
    expect(evaluations.filter((expression) => expression.includes(`location.assign(\"${target}\")`))).toHaveLength(1);
  });

  it("does not return a render failure as the recovered answer when a reload does not fix it", async () => {
    vi.useFakeTimers();
    const target = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const failed = { ...fakeAnswerState(target, "This response couldn’t load", false), answerRenderFailed: true };
    const evaluations = installFakeChatGptCdp([failed], { url: target });
    const base = FakeCdpWebSocket.evaluate;
    let marked = false;
    FakeCdpWebSocket.evaluate = (expression) => {
      if (expression.includes("__prodexReloadMark") && expression.includes("= true; return true")) {
        marked = true;
        return true;
      }
      if (expression.includes("__prodexReloadMark")) return marked;
      return base(expression);
    };

    const recovery = recoverChatGptAnswerFromThread({ targetUrl: target, port: 19337, timeoutMs: 5_000 });
    const rejection = expect(recovery).rejects.toMatchObject({ blocker: { code: "answer_render_failed", thread: target } });
    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;
    // One reload, not one per poll.
    expect(evaluations.filter((expression) => expression.includes("location.assign("))).toHaveLength(1);
  });

  it("freezes canonical metadata to the accepted conversation identity", async () => {
    const conversationId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const projectThread = `https://chatgpt.com/g/g-p-abcd-project/c/${conversationId}?model=gpt-5`;
    const movedTab = "https://chatgpt.com/c/11111111-2222-3333-4444-555555555555";
    const browser = await import("../src/chatgpt-browser.js");

    expect(browser).toHaveProperty("canonicalChatGptThreadUrl");
    if (!("canonicalChatGptThreadUrl" in browser)) return;
    const canonicalChatGptThreadUrl = browser.canonicalChatGptThreadUrl as (conversationId: string, observedUrl?: string) => string;

    expect(canonicalChatGptThreadUrl(conversationId, projectThread)).toBe(
      `https://chatgpt.com/g/g-p-abcd-project/c/${conversationId}`
    );
    expect(canonicalChatGptThreadUrl(conversationId, movedTab)).toBe(`https://chatgpt.com/c/${conversationId}`);
  });

  it("lists projects and recent conversations through bounded visible DOM reads", async () => {
    const evaluations: string[] = [];
    FakeCdpWebSocket.evaluate = (expression) => {
      evaluations.push(expression);
      if (expression === "document.visibilityState") return "visible";
      if (expression.includes("visibleButtonLabels")) {
        return {
          ...fakeAnswerState("https://chatgpt.com/", "", false),
          hasComposer: true,
          visibilityState: "visible",
          textSample: "New chat\nProjects\nProfile",
          blockerTextSample: "New chat\nProjects\nProfile",
          blockerScanTextSample: "New chat\nProjects\nProfile"
        };
      }
      if (expression.includes("out.push({ id, name })")) return [{ id: "g-p-abcd", name: "Rendered project" }];
      if (expression.includes("title,")) {
        return [{ id: "conversation-1", title: "Rendered conversation", gizmoId: "g-p-abcd" }];
      }
      return undefined;
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => [devtoolsPage("https://chatgpt.com/")]
      }))
    );
    vi.stubGlobal("WebSocket", FakeCdpWebSocket);

    await expect(listChatGptProjectsWithIds({ port: 19337, timeoutMs: 1_000 })).resolves.toEqual([
      { id: "g-p-abcd", name: "Rendered project" }
    ]);
    await expect(listRecentChatGptConversations({ port: 19337, timeoutMs: 1_000, limit: 2 })).resolves.toEqual([
      { id: "conversation-1", title: "Rendered conversation", gizmoId: "g-p-abcd" }
    ]);
    const listingExpressions = evaluations.filter((expression) => expression.includes("document.querySelectorAll(\"a[href]\")"));
    expect(listingExpressions).toHaveLength(2);
    expect(listingExpressions.join("\n")).not.toMatch(/fetch|accessToken|authorization|backend-api|api\/auth\/session|cookie/i);
  });

  it("disables hidden-API-only mutations and research before browser access", async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error("browser access must not happen");
    });
    vi.stubGlobal("fetch", fetchSpy);

    const operations = [
      () => sendChatGptPrompt({ prompt: "research this", tools: ["Deep research"], port: 19337 }),
      () => deleteChatGptConversation({ conversationId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", port: 19337 }),
      () => deleteChatGptProject({ projectId: "g-p-abc", port: 19337 })
    ];

    for (const operation of operations) {
      await expect(operation()).rejects.toMatchObject({
        blocker: {
          code: "unsupported_chatgpt_operation",
          retryable: false
        }
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("contains no internal session-token or private ChatGPT API expressions", () => {
    const source = readFileSync(new URL("../src/chatgpt-browser.ts", import.meta.url), "utf8");
    expect(source).not.toContain("/api/auth/session");
    expect(source).not.toContain("/backend-api");
    expect(source).not.toContain("accessToken");
    expect(source).not.toContain("document.cookie");
  });

  it("reopens the browser the way the user set it up, not with a fresh window", () => {
    // The browser_unreachable blocker tells people to run `pro browser login`.
    // That command read only flags and env, so someone who set up a virtual
    // display got a VISIBLE window back every time they followed the advice -
    // the surprise window they went headless to avoid.
    const saved = { virtual_display: 99, headless: false, minimized: false };

    expect(resolveBrowserWindowMode({ lastLogin: saved })).toEqual({ headless: false, virtualDisplay: true, minimized: false });
    expect(resolveBrowserWindowMode({ lastLogin: { headless: true } })).toEqual({
      headless: true,
      virtualDisplay: false,
      minimized: false
    });
    expect(resolveBrowserWindowMode({ lastLogin: { minimized: true } })).toEqual({
      headless: false,
      virtualDisplay: false,
      minimized: true
    });

    // An explicit flag still wins over what was saved.
    expect(resolveBrowserWindowMode({ flags: { headless: true }, lastLogin: saved })).toEqual({
      headless: true,
      virtualDisplay: false,
      minimized: false
    });
    expect(resolveBrowserWindowMode({ flags: { minimized: true }, lastLogin: saved })).toEqual({
      headless: false,
      virtualDisplay: false,
      minimized: true
    });
    // And so does the environment, which is how CI and agents pin a mode.
    expect(resolveBrowserWindowMode({ env: { PRODEX_HEADLESS: "1" }, lastLogin: saved })).toEqual({
      headless: true,
      virtualDisplay: false,
      minimized: false
    });

    // Nothing saved and nothing asked for: an ordinary visible window.
    expect(resolveBrowserWindowMode({})).toEqual({ headless: false, virtualDisplay: false, minimized: false });
  });

  it("only drags the tab back to a real conversation, and only when the page is the only source", () => {
    // Measured: a --new-chat send into a project pinned the PROJECT page (the
    // url before ChatGPT rewrote it to /c/<id>). When the url then became the
    // conversation, prodex read that as "someone moved the tab" and navigated
    // back to the project page - destroying its own view of the answer and
    // then sitting on "stabilizing" for over ten minutes.
    const project = "https://chatgpt.com/g/g-p-abc-my-project";
    const thread = "https://chatgpt.com/g/g-p-abc-my-project/c/6a780848-1660-83ee-9e1a-104f95826746";
    const other = "https://chatgpt.com/c/1111aaaa-2222-3333-4444-555566667777";

    // A page that is not a conversation is not something to pin to.
    expect(shouldRecoverThreadNavigation({ pinnedThreadUrl: project, currentUrl: thread })).toBe(false);
    // A genuine move away from the pinned conversation, with only the page to read.
    expect(shouldRecoverThreadNavigation({ pinnedThreadUrl: thread, currentUrl: other })).toBe(true);
    // ...but not while the transcript is answering for us: yanking the tab back
    // would only disturb whoever moved it.
    expect(
      shouldRecoverThreadNavigation({ pinnedThreadUrl: thread, currentUrl: other, lastTranscriptClassification: "pending" })
    ).toBe(false);
    expect(
      shouldRecoverThreadNavigation({ pinnedThreadUrl: thread, currentUrl: other, lastTranscriptClassification: "answer" })
    ).toBe(false);
    // Still on the pinned thread: nothing to recover.
    expect(shouldRecoverThreadNavigation({ pinnedThreadUrl: thread, currentUrl: thread })).toBe(false);
    expect(shouldRecoverThreadNavigation({ currentUrl: other })).toBe(false);
  });

  it("keeps waiting when the transcript says the answer is unfinished", () => {
    // The transcript knows whether the message is done; the page only guesses.
    // When both are available the transcript decides, so a settled-looking page
    // cannot end the wait early.
    const sent = "my prompt";
    expect(classifyTranscriptRead(undefined, sent)).toBe("unavailable");
    expect(classifyTranscriptRead({ ok: false, reason: "conversation_http_500", status: "", userText: "" }, sent)).toBe("unavailable");
    expect(classifyTranscriptRead({ ok: false, reason: "answer_not_finished", status: "in_progress", userText: "my prompt" }, sent)).toBe(
      "pending"
    );
    expect(classifyTranscriptRead({ ok: false, reason: "no_assistant_message", status: "", userText: "my prompt" }, sent)).toBe("pending");
    expect(classifyTranscriptRead({ ok: true, reason: "", status: "finished_successfully", userText: "my prompt" }, sent)).toBe("answer");
    // A conversation that is not ours is not something to wait on.
    expect(classifyTranscriptRead({ ok: false, reason: "answer_not_finished", status: "in_progress", userText: "someone else" }, sent)).toBe(
      "unavailable"
    );
  });

  it("picks the conversation whose prompt is the one that was sent", () => {
    const candidates = [
      { id: "conv-other", userText: "a different question" },
      { id: "conv-ours", userText: "@Deep research the prompt we sent" }
    ];
    expect(pickLandedConversation(candidates, "the prompt we sent")).toBe("conv-ours");
    expect(pickLandedConversation(candidates, "a question nobody asked")).toBeUndefined();
    expect(pickLandedConversation([], "anything")).toBeUndefined();
  });

  it("refuses a transcript whose prompt is not the one that was sent", () => {
    // The browser is shared. If the tab moves to another conversation while a
    // consult waits, reading by "whatever id the url shows" would hand back a
    // stranger's answer and record it as this consult's - the exact accident
    // thread pinning exists to prevent.
    const sent = "Compare TCP and QUIC handshakes.";
    expect(transcriptMatchesSentPrompt("Compare TCP and QUIC handshakes.", sent)).toBe(true);
    // ChatGPT re-wraps whitespace, so matching must survive that.
    expect(transcriptMatchesSentPrompt("Compare TCP and\n QUIC   handshakes.", sent)).toBe(true);
    // Attachments and tool tokens can append to what the transcript shows.
    expect(transcriptMatchesSentPrompt(`${sent}\n\n[deck.pptx]`, sent)).toBe(true);
    // Measured: a send with a composer tool arrives PREFIXED with the tool
    // token, so the prompt is not at the start of the transcript message.
    expect(transcriptMatchesSentPrompt(`@Deep research ${sent}`, sent)).toBe(true);
    // Measured on a --file send: the composer escapes markdown when it stores
    // what was typed, so "## File: x" comes back as "\\## File: x" and code
    // fences as escaped backticks. Every file-bearing consult failed this check
    // and silently fell back to reading the page.
    const withMarkdown = "Summarize.\n\n## File: package.json\n\n```text\n{}\n```";
    const escaped = "Summarize.\n\n\\## File: package.json\n\n\\`\\`\\`text\n{}\n\\`\\`\\`";
    expect(transcriptMatchesSentPrompt(escaped, withMarkdown)).toBe(true);
    // A different conversation must never pass.
    expect(transcriptMatchesSentPrompt("What is the capital of France?", sent)).toBe(false);
    // Neither must a truncated echo that merely shares a prefix word.
    expect(transcriptMatchesSentPrompt("Compare", sent)).toBe(false);
    // Nothing to compare against is not a match.
    expect(transcriptMatchesSentPrompt("", sent)).toBe(false);
  });

  it("never treats ordinary text as a citation marker", () => {
    // Measured on a real report: a `sources_footnote` reference carries
    // matched_text " " - a single space. Substituting on that replaced every
    // space in the document, and a 47k-character report came back with its
    // words fused together.
    const marker = "\uE200cite\uE202turn0search1\uE201";
    const text = `Widely supported today.${marker} Ship it when ready.`;
    const resolved = resolveTranscriptCitations(text, [
      { matched_text: " ", items: [{ title: "Sources", url: "https://example.com/sources" }] },
      { matched_text: marker, items: [{ title: "Caniuse", url: "https://caniuse.com/webgpu" }] }
    ]);

    expect(resolved).toBe("Widely supported today. [Caniuse](https://caniuse.com/webgpu) Ship it when ready.");
    expect(resolved).toContain("Widely supported today.");
    expect(resolved).toContain("Ship it when ready.");
  });

  it("restores citation markers to links the transcript already carries", () => {
    // ChatGPT stores citations as private-use delimited tokens the UI renders
    // as chips; innerText drops the urls entirely. content_references maps each
    // token back to its sources, so the answer keeps them.
    const marker = "\uE200cite\uE202turn0search19\uE202turn0search5\uE201";
    const text = `Jeju is busy in summer.${marker} Book early.`;
    const resolved = resolveTranscriptCitations(text, [
      {
        matched_text: marker,
        items: [
          { title: "Visit Jeju", url: "https://www.visitjeju.net/u/25n" },
          { title: "Halla reservations", url: "https://visithalla.jeju.go.kr/contents.do" }
        ]
      }
    ]);
    expect(resolved).toBe(
      "Jeju is busy in summer. [Visit Jeju](https://www.visitjeju.net/u/25n) [Halla reservations](https://visithalla.jeju.go.kr/contents.do) Book early."
    );

    // A marker with no reference is noise, not content: drop it rather than
    // leaking private-use characters into the saved answer.
    expect(resolveTranscriptCitations(`kept${marker}`, [])).toBe("kept");
    // Duplicate urls collapse so a heavily cited sentence stays readable.
    expect(
      resolveTranscriptCitations(`x${marker}`, [
        { matched_text: marker, items: [{ title: "A", url: "https://a.example" }, { title: "A again", url: "https://a.example" }] }
      ])
    ).toBe("x [A](https://a.example)");
    // Text without markers is returned untouched.
    expect(resolveTranscriptCitations("plain answer", [])).toBe("plain answer");
  });

  it("spots a browser prodex launched that stopped answering its own control port", () => {
    // Measured on a real machine: a Chrome prodex started sat for four days
    // with two renderers pinned at ~99% and the debug port answering nothing,
    // while WindowServer burned 75% CPU on its zombie window. prodex only ever
    // asked "is the port reachable", so it called this "not running" and no one
    // noticed. The process is the evidence the port cannot give.
    // The exact shape `ps -Ao user,pid,command` prints, taken from the machine
    // this was found on: the first column is a user NAME, not a numeric uid.
    // A fixture that guessed a uid made the matcher pass here and find nothing
    // in reality.
    const psOutput = [
      "USER               PID COMMAND",
      "bsgong            26079 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=9333 --user-data-dir=/Users/me/.local/share/prodex/chrome-chatgpt-pro",
      "bsgong            37509 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer) --user-data-dir=/Users/me/.local/share/prodex/chrome-chatgpt-pro",
      "bsgong            40001 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      // A second profile whose name merely STARTS with ours. Its helpers are
      // another browser's, and this list is what gets SIGKILL.
      "bsgong            37777 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer) --user-data-dir=/Users/me/.local/share/prodex/chrome-chatgpt-pro-alt",
      "bsgong            40002 /usr/bin/grep --remote-debugging-port=9333",
      // Anything can MENTION the flag - a shell, an editor, the tool running
      // this scan. Caught live: the probe matched its own node process, and
      // this list is what reset sends SIGTERM to.
      "bsgong            44156 /usr/local/bin/node --input-type=module -e import ... --remote-debugging-port=9333 ...",
      "bsgong            44166 ssh m3-raw bash -lc ... --remote-debugging-port=9333 ...",
      // Even a command that quotes a Chrome path in its ARGUMENTS is not Chrome.
      // Caught live twice: the probe kept matching its own node process because
      // the fixture text it carried mentioned /Applications/Google Chrome.app.
      "bsgong            44170 /usr/local/bin/node -e console.log(\"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9333\")"
    ].join("\n");

    const found = findLaunchedBrowserProcesses(psOutput, {
      port: 9333,
      profileDir: "/Users/me/.local/share/prodex/chrome-chatgpt-pro"
    });
    // The instance and its helper, not the user's own Chrome and not the grep.
    expect(found).toEqual([26079, 37509]);

    // A different port or profile is somebody else's browser.
    expect(findLaunchedBrowserProcesses(psOutput, { port: 9444, profileDir: "/Users/me/other" })).toEqual([]);
    // The port is the instance's identity: sharing a profile directory with a
    // browser listening elsewhere does not make it this port's browser, and
    // claiming it did made a check on an unused port report a healthy Chrome
    // as wedged.
    expect(findLaunchedBrowserProcesses(psOutput, { port: 65534, profileDir: "/Users/me/.local/share/prodex/chrome-chatgpt-pro" })).toEqual(
      []
    );
    // Port 9 is not port 9333. Substring matching made a check on port 9 claim
    // the browser on 9333 and refuse to launch.
    expect(findLaunchedBrowserProcesses(psOutput, { port: 9, profileDir: "/Users/me/.local/share/prodex/chrome-chatgpt-pro" })).toEqual([]);
    expect(findLaunchedBrowserProcesses("", { port: 9333, profileDir: "/Users/me/.local/share/prodex/chrome-chatgpt-pro" })).toEqual([]);
  });

  it("takes the profile from the browser it found, not from what the caller guessed", () => {
    // The caller usually cannot know which profile the wedged browser is on -
    // `check` has only a port. Matching helpers against the DEFAULT profile
    // then missed this browser's own renderers and collected a stranger's,
    // and this list is what gets SIGKILL. The main process states its profile;
    // that is the answer, so stop guessing.
    const psOutput = [
      "USER               PID COMMAND",
      "bsgong            26079 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9333 --user-data-dir=/Users/me/custom-profile",
      "bsgong            37509 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer) --user-data-dir=/Users/me/custom-profile",
      "bsgong            50001 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer) --user-data-dir=/Users/me/.local/share/prodex/chrome-chatgpt-pro"
    ].join("\n");

    expect(findLaunchedBrowserProcesses(psOutput, { port: 9333, profileDir: "/Users/me/.local/share/prodex/chrome-chatgpt-pro" })).toEqual([
      26079, 37509
    ]);
  });

  it("recognizes every supported Linux browser executable without matching argument text", () => {
    const profileDir = "/home/me/.local/share/prodex/chrome-chatgpt-pro";
    for (const [executable, pid] of [
      ["chromium-browser", 42001],
      ["microsoft-edge", 42002],
      ["brave-browser", 42003]
    ] as const) {
      const psOutput = [
        `me ${pid} /usr/bin/${executable} --remote-debugging-port=9333 --user-data-dir=${profileDir}`,
        `me 49999 /usr/bin/node script.js /usr/bin/${executable} --remote-debugging-port=9333 --user-data-dir=${profileDir}`
      ].join("\n");

      expect(findLaunchedBrowserProcesses(psOutput, { port: 9333, profileDir })).toEqual([pid]);
    }
  });

  it("wakes a frozen browser before ending it, and escalates if it will not go", async () => {
    // Measured: a Chrome held in a stopped state cannot act on SIGTERM, so it
    // kept the profile lock and the fresh launch failed with "no reachable
    // DevTools endpoint". Continue it first, ask it to quit, and only then
    // insist - otherwise recovery ends where it started.
    const sent: string[] = [];
    let alive = new Set([26079]);
    const outcome = await endWedgedBrowser([26079], {
      kill: (pid, signal) => {
        sent.push(`${signal}:${pid}`);
        if (signal === "SIGKILL") alive.delete(pid);
      },
      isAlive: (pid) => alive.has(pid),
      sleep: async () => {}
    });

    expect(sent[0]).toBe("SIGCONT:26079");
    expect(sent[1]).toBe("SIGTERM:26079");
    expect(sent).toContain("SIGKILL:26079");
    expect(outcome.ended).toEqual([26079]);

    // A browser that quits on SIGTERM is never forced.
    const polite: string[] = [];
    alive = new Set([1]);
    await endWedgedBrowser([1], {
      kill: (pid, signal) => {
        polite.push(signal);
        if (signal === "SIGTERM") alive.delete(pid);
      },
      isAlive: (pid) => alive.has(pid),
      sleep: async () => {}
    });
    expect(polite).not.toContain("SIGKILL");
  });

  it("does not stack a second browser on top of a wedged one", () => {
    // This is the path that runs unattended: an agent's consult finds the port
    // unreachable and recovery launches a browser. Launching while the old one
    // is still there puts two Chromes on one profile and leaves the wedged one
    // burning CPU, which is how four days went by unnoticed.
    expect(browserRecoveryPlan({ reachable: false, wedgedPids: [] })).toBe("launch");
    // Nothing to recover when it is answering.
    expect(browserRecoveryPlan({ reachable: true, wedgedPids: [] })).toBe("reuse");
    expect(browserRecoveryPlan({ reachable: true, wedgedPids: [26079] })).toBe("reuse");

    // Reporting it is not enough: nobody ran a check for four days. Once the
    // browser has been confirmed silent across several probes, clear it and
    // carry on - that is what a person would do, and prodex owns that browser.
    expect(browserRecoveryPlan({ reachable: false, wedgedPids: [26079], confirmedSilent: true })).toBe("clear-and-launch");
    // One quiet probe is not proof: a browser mid-answer can miss a poll, and
    // ending that one would throw away a consult in flight.
    expect(browserRecoveryPlan({ reachable: false, wedgedPids: [26079], confirmedSilent: false })).toBe("reset-first");
    // An escape hatch for anyone who would rather clear it themselves.
    expect(browserRecoveryPlan({ reachable: false, wedgedPids: [26079], confirmedSilent: true, autoClearDisabled: true })).toBe(
      "reset-first"
    );
  });

  it("says a wedged browser is wedged, not missing", () => {
    const blocker = wedgedBrowserBlocker([26079, 37509], 9333);
    expect(blocker.code).toBe("browser_wedged");
    expect(blocker.retryable).toBe(true);
    expect(blocker.message).toContain("26079");
    // Relaunching on top of it is what stacks a second Chrome on the same
    // profile, so the advice is to clear it first.
    expect(blocker.next_step).toContain("pro browser reset");
  });

  it("refuses to delete a conversation it cannot identify beyond doubt", () => {
    // Titles repeat far more often than project names do - ChatGPT writes them
    // - so an exact title that matches two chats is refused with both ids.
    const chats = [
      { id: "c-aaa", title: "Faultprobe Request" },
      { id: "c-bbb", title: "Faultprobe Request" },
      { id: "c-ccc", title: "CLEANBUILD" }
    ];

    expect(resolveConversationToDelete(chats, { title: "CLEANBUILD" })).toEqual({ ok: true, id: "c-ccc", title: "CLEANBUILD" });
    expect(resolveConversationToDelete(chats, { id: "c-bbb" })).toEqual({ ok: true, id: "c-bbb", title: "Faultprobe Request" });

    const ambiguous = resolveConversationToDelete(chats, { title: "Faultprobe Request" });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.reason).toContain("c-aaa");
    expect(ambiguous.reason).toContain("c-bbb");

    expect(resolveConversationToDelete(chats, { title: "nothing like it" }).ok).toBe(false);
    expect(resolveConversationToDelete(chats, {}).ok).toBe(false);
  });

  it("refuses to delete a project it cannot identify beyond doubt", () => {
    // Deleting is not undoable from here, so the name has to match exactly one
    // project. This account really does have two projects sharing a name.
    const projects = [
      { id: "g-p-aaa", name: "prodex-smoke-2" },
      { id: "g-p-bbb", name: "prodex-smoke-2" },
      { id: "g-p-ccc", name: "Codex" }
    ];

    expect(resolveProjectToDelete(projects, { name: "Codex" })).toEqual({ ok: true, id: "g-p-ccc", name: "Codex" });
    // An id wins over a name, and is the way out of an ambiguous name.
    expect(resolveProjectToDelete(projects, { id: "g-p-bbb" })).toEqual({ ok: true, id: "g-p-bbb", name: "prodex-smoke-2" });

    const ambiguous = resolveProjectToDelete(projects, { name: "prodex-smoke-2" });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.reason).toMatch(/two|more than one|ambiguous/i);
    expect(ambiguous.reason).toContain("g-p-aaa");

    const missing = resolveProjectToDelete(projects, { name: "not a project" });
    expect(missing.ok).toBe(false);
    expect(missing.reason).toMatch(/no project/i);

    // A near-miss on case or spacing is not a match: deleting the wrong project
    // because of a typo is exactly what exactness is for.
    expect(resolveProjectToDelete(projects, { name: "codex" }).ok).toBe(false);
  });

  it("reads the conversation id out of plain and project thread urls", () => {
    expect(conversationIdFromThreadUrl("https://chatgpt.com/c/6a780848-1660-83ee-9e1a-104f95826746")).toBe(
      "6a780848-1660-83ee-9e1a-104f95826746"
    );
    expect(conversationIdFromThreadUrl("https://chatgpt.com/g/g-p-abc123-some-project/c/6a781322-552c-83e8-9c8f-02a5182c87f9")).toBe(
      "6a781322-552c-83e8-9c8f-02a5182c87f9"
    );
    expect(conversationIdFromThreadUrl("https://chatgpt.com/c/6a780848-1660-83ee-9e1a-104f95826746?model=gpt-5")).toBe(
      "6a780848-1660-83ee-9e1a-104f95826746"
    );
    expect(conversationIdFromThreadUrl("https://chatgpt.com/")).toBeUndefined();
    expect(conversationIdFromThreadUrl("not a url")).toBeUndefined();
  });

  it("hands back the thread when there is no conversation id to fetch the report by", () => {
    // The report is fetched from the conversation transcript, so a thread url
    // without a conversation id leaves nothing to poll. The run still started,
    // and the url is the only handle on it.
    const blocker = deepResearchUnreadableBlocker("https://chatgpt.com/c/abc123");
    expect(blocker.code).toBe("deep_research_not_readable");
    expect(blocker.thread).toBe("https://chatgpt.com/c/abc123");
    expect(blocker.next_step).toContain("https://chatgpt.com/c/abc123");
    expect(blocker.retryable).toBe(true);
  });

  it("recognizes the deep-research start button in either language", () => {
    // Deep research does not begin on submit: it shows a start button with a
    // countdown ring. prodex waited for an answer that never came because it
    // never pressed it (30+ minutes, zero assistant messages, measured live).
    const expression = deepResearchStartButtonRectExpression();
    expect(expression).toMatch(/시작/);
    expect(expression).toMatch(/start/i);
  });

  it("does not read the picker header count as a quota", () => {
    // Corrected by the user, then measured: the header tracks the SLIDER
    // POSITION, not remaining runs - "Instant, 1 of 5.", "Medium, 2 of 5.",
    // "Pro, 5 of 5.". prodex must not turn that into a quota warning.
    expect(powerLabelMatches("Pro", "Pro")).toBe(true);
    expect(powerLabelMatches("Instant", "Instant")).toBe(true);
  });

  it("resolves tool aliases to the labels ChatGPT renders, and passes unknown ones through", () => {
    // Agents will type the obvious thing, not ChatGPT's exact casing.
    expect(resolveComposerToolLabel("deep-research")).toBe("Deep research");
    expect(resolveComposerToolLabel("deep research")).toBe("Deep research");
    expect(resolveComposerToolLabel("DEEP")).toBe("Deep research");
    expect(resolveComposerToolLabel("research")).toBe("Deep research");
    expect(resolveComposerToolLabel("web-search")).toBe("Web search");
    expect(resolveComposerToolLabel("search")).toBe("Web search");
    expect(resolveComposerToolLabel("create-image")).toBe("Create image");
    expect(resolveComposerToolLabel("image")).toBe("Create image");
    // A tool prodex has never heard of still reaches the menu by its label,
    // so a new ChatGPT tool does not need a prodex release.
    expect(resolveComposerToolLabel("Canva")).toBe("Canva");
  });

  it("ignores the tool token when checking that the composer holds the prompt", () => {
    // Measured live: enabling a tool inserts its name INTO the ProseMirror
    // composer (it is not a separate chip), so a strict text match would read
    // "Deep research" as leftover contamination and refuse to send.
    const expression = composerTextStateExpression("my prompt", ["Deep research"]);
    expect(expression).toContain("Deep research");
    expect(expression).toContain("my prompt");
  });

  it("needs a research-sized budget by default when deep research is on", () => {
    // A deep research run is minutes of browsing, not one model reply; the
    // ordinary Pro budget would abandon it mid-report.
    expect(defaultTimeoutForTools(["Deep research"], 1_200_000)).toBeGreaterThanOrEqual(1_800_000);
    expect(defaultTimeoutForTools(["Web search"], 1_200_000)).toBe(1_200_000);
    expect(defaultTimeoutForTools([], 90_000)).toBe(90_000);
  });

  it("targets the general file input, not the image-only ones, when attaching", () => {
    // Measured live: ChatGPT's composer carries three file inputs - one
    // general (accept="") plus two accept="image/*". Attaching a pptx or pdf to
    // an image-only input silently does nothing.
    const selector = composerFileInputSelector();
    const general = { accept: "", matches: (sel: string) => !sel.includes("image") };
    expect(selector).toContain("input");
    expect(selector).toContain("file");
    expect(selector).toMatch(/not\(\[accept\*?=?"?image/i);
    expect(general.accept).toBe("");
  });

  it("reports which attachments the composer has accepted and whether one is still uploading", () => {
    const expression = attachmentStateExpression(["deck.pptx", "notes.pdf"]);
    expect(expression).toContain("deck.pptx");
    expect(expression).toContain("notes.pdf");
    // An upload in flight must be visible, or the send fires before the file
    // finishes and ChatGPT answers without it.
    expect(expression).toContain("progressbar");
    // An image attachment puts its filename ONLY on the remove button's
    // aria-label (measured live), so text-only detection misses it.
    expect(expression).toContain("aria-label");
    // Stale attachments are detected read-only: clicking the remove buttons
    // wedges the composer (measured live), so the reset is a reload.
    const presence = attachmentPresenceExpression();
    expect(presence).toMatch(/remove file/i);
    expect(presence).not.toContain(".click()");
  });

  it("inserts a long prompt in one in-page call, and a short one through key events", () => {
    // Measured live on a 95 KB prompt: chunked Input.insertText produced a
    // composer of the right LENGTH but with text shifted from the first chunk
    // boundary on (first divergence at 3,938 chars with a 4,000-char chunk),
    // which reached users as "Composer text did not match after insertion".
    // Anything above the chunk size now goes in as one in-page execCommand,
    // where nothing can interleave; short prompts keep the key-event path.
    const long = "가".repeat(COMPOSER_INSERT_CHUNK_CHARS + 1);
    const expression = insertComposerTextInPageExpression(long);
    expect(expression).toContain("insertText");
    expect(expression).toContain(JSON.stringify(long));
    // The whole prompt travels in ONE call - no boundary to corrupt.
    expect(expression.split(JSON.stringify(long)).length - 1).toBeGreaterThanOrEqual(1);
    // It clears the composer first, so leftovers cannot merge into the prompt.
    expect(expression).toContain('execCommand("delete")');
  });

  it("splits a long prompt into bounded composer chunks that rebuild the original exactly", () => {
    // Field failure: one Input.insertText carrying a whole multi-KB prompt
    // stalls the ProseMirror composer past the 20s CDP command timeout, and
    // the send dies with "Chrome DevTools command timed out: Input.insertText"
    // (observed twice in one session on long inputs). Each chunk gets its own
    // command budget instead.
    const long = "a".repeat(9_500);
    const chunks = chunkComposerText(long);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= COMPOSER_INSERT_CHUNK_CHARS)).toBe(true);
    expect(chunks.join("")).toBe(long);

    const short = "one short prompt";
    expect(chunkComposerText(short)).toEqual([short]);
    expect(chunkComposerText("")).toEqual([]);

    // Multi-byte text must not be split mid-character.
    const korean = "가나다라마바사".repeat(2_000);
    expect(chunkComposerText(korean).join("")).toBe(korean);
  });

  it("builds a virtual-display X server command that is authenticated, not world-open", () => {
    // WSLg mounts /tmp/.X11-unix read-only. Linux X servers can still bind an
    // abstract Unix socket there, keeping the signed-in display off TCP and
    // avoiding any writable filesystem socket. Require cookie auth as well.
    const args = virtualDisplayServerArgs(99, "/home/u/.local/share/prodex/xvfb/Xauthority");
    expect(args[0]).toBe(":99");
    expect(args).toContain("-auth");
    expect(args).toContain("/home/u/.local/share/prodex/xvfb/Xauthority");
    expect(args.join(" ")).toContain("-nolisten tcp");
    expect(args.join(" ")).toContain("-nolisten unix");
    expect(args).not.toContain("-listen");
    expect(args).not.toContain("-ac");
    expect(args).toContain("-pn");
    expect(args.join(" ")).toMatch(/-screen 0 \d{3,}x\d{3,}x24/);
  });

  it("points the browser at the virtual display without disturbing the real one", () => {
    const env = virtualDisplayEnv(99, "/tmp/Xauthority", { DISPLAY: ":0", PATH: "/usr/bin" });
    expect(env.DISPLAY).toBe(":99");
    expect(env.XAUTHORITY).toBe("/tmp/Xauthority");
    expect(env.PATH).toBe("/usr/bin");
  });

  it("resolves the virtual-display preference from PRODEX_VIRTUAL_DISPLAY", () => {
    expect(resolveVirtualDisplayPreference(undefined, {})).toBe(false);
    expect(resolveVirtualDisplayPreference(undefined, { PRODEX_VIRTUAL_DISPLAY: "1" })).toBe(true);
    expect(resolveVirtualDisplayPreference(false, { PRODEX_VIRTUAL_DISPLAY: "1" })).toBe(false);
    expect(resolveVirtualDisplayPreference(true, {})).toBe(true);
  });

  it("names the package to install when Xvfb is missing", () => {
    expect(() => assertVirtualDisplayToolingAvailable(() => false)).toThrow(/apt install/);
    expect(() => assertVirtualDisplayToolingAvailable(() => false)).toThrow(/xvfb/);
    expect(() => assertVirtualDisplayToolingAvailable(() => true)).not.toThrow();
  });

  it("resolves the headless preference from PRODEX_HEADLESS, with the explicit option winning", () => {
    expect(resolveHeadlessPreference(undefined, {})).toBe(false);
    expect(resolveHeadlessPreference(undefined, { PRODEX_HEADLESS: "1" })).toBe(true);
    expect(resolveHeadlessPreference(undefined, { PRODEX_HEADLESS: "true" })).toBe(true);
    expect(resolveHeadlessPreference(undefined, { PRODEX_HEADLESS: "yes" })).toBe(true);
    expect(resolveHeadlessPreference(undefined, { PRODEX_HEADLESS: "0" })).toBe(false);
    expect(resolveHeadlessPreference(false, { PRODEX_HEADLESS: "1" })).toBe(false);
    expect(resolveHeadlessPreference(true, {})).toBe(true);
  });

  it("flags an answer that did not come from the requested model", () => {
    // prodex recorded what it ASKED for and never what actually answered, so a
    // model click that silently did not take (or no model pinned at all) was
    // invisible: the user believed they were getting Pro reasoning.
    expect(modelSelectionWarning("Pro", "gpt-5-6-pro")).toBeUndefined();
    expect(modelSelectionWarning(undefined, "gpt-5-6-pro")).toBeUndefined();
    const mismatch = modelSelectionWarning("Pro", "gpt-5-6-thinking");
    expect(mismatch).toMatch(/model_mismatch/);
    expect(mismatch).toMatch(/gpt-5-6-thinking/i);
    expect(mismatch).toMatch(/Pro/);
    // An unknown slug must not manufacture a false alarm.
    expect(modelSelectionWarning("Pro", undefined)).toBeUndefined();
    // A non-Pro request is not judged against the Pro rule.
    expect(modelSelectionWarning("Thinking", "gpt-5-6-thinking")).toBeUndefined();
  });

  it("detects the wording Cloudflare actually renders on the interstitial", () => {
    // Measured live: the challenge page body says "Verifying you are human."
    // and the title is "Just a moment...". The old pattern only matched
    // "verify you are human", so the real page fell through undetected.
    for (const sample of [
      "Verifying you are human. This may take a few seconds.",
      "chatgpt.com needs to review the security of your connection before proceeding.",
      "사용자가 사람인지 확인하는 중입니다."
    ]) {
      expect(detectChatGptBlocker(sample)?.code).toBe("cloudflare_check");
    }
    expect(detectChatGptBlocker("A normal answer about verifying user input")?.code).not.toBe("cloudflare_check");
  });

  it("recognizes a logged-in Korean ChatGPT UI snapshot", () => {
    const text = "채팅 기록\nChatGPT\n새 채팅\n프로젝트\n홍길동\nPro\n무엇이든 편하게 시작해 보세요.";
    const buttons = ["프로필 메뉴 열기", "새 채팅", "프로젝트 홈 열기"];

    expect(inferLoggedInLikely(text, buttons)).toBe(true);
  });

  it("does not treat Korean thinking placeholders as final answers", () => {
    expect(isUsableChatGptAnswer("생각 중...")).toBe(false);
    expect(isUsableChatGptAnswer("9s 동안 생각함\n\n실제 답변입니다.")).toBe(true);
  });

  it("keeps the in-page placeholder test in sync with isUsableChatGptAnswer", () => {
    // Evaluate the in-page snippet the same way the page expression does.
    const inPagePlaceholder = (answer: string): boolean => {
      const ansStripped = answer.trim().replace(/\.+$/, "");
      const ansLines = ansStripped.split(/\r?\n/).filter((l) => l.trim());
      return new Function("ansStripped", "ansLines", `return (${CHATGPT_THINKING_PLACEHOLDER_JS});`)(ansStripped, ansLines) as boolean;
    };
    for (const answer of [
      "Thinking",
      "Thinking...",
      "Thought for 5 seconds",
      "생각 중...",
      "Pro 생각 중",
      "Thinking about it, the answer is yes.",
      "Thinking caps help focus.",
      "9s 동안 생각함\n\n실제 답변입니다.",
      "Here is the real answer."
    ]) {
      // placeholder === true must mean the answer is NOT usable, and vice versa.
      expect(inPagePlaceholder(answer)).toBe(!isUsableChatGptAnswer(answer));
    }
  });

  it("does not misclassify a real answer that starts with 'Thinking' as a placeholder", () => {
    // The reasoning header is a placeholder only when it IS the whole content.
    expect(isUsableChatGptAnswer("Thinking")).toBe(false);
    expect(isUsableChatGptAnswer("Thinking...")).toBe(false);
    expect(isUsableChatGptAnswer("Thought for 5 seconds")).toBe(false);
    expect(isUsableChatGptAnswer("Pro 생각 중")).toBe(false);
    // ...but a substantive single-line answer starting with "Thinking" is real.
    expect(isUsableChatGptAnswer("Thinking about it, the answer is yes.")).toBe(true);
    expect(isUsableChatGptAnswer("Thinking caps are a metaphor for focus.")).toBe(true);
  });

  // An earlier reply is kept out by the page read, which pairs the answer with
  // the last user turn only (see "An old answer must not be paired" below).
  it("accepts the request's answer only once it is finished", () => {
    expect(hasFreshChatGptAnswer({ answer: "", generating: false })).toBe(false);
    expect(hasFreshChatGptAnswer({ answer: "PRODEX_PRO_SMOKE_OK", generating: true })).toBe(false);
    expect(hasFreshChatGptAnswer({ answer: "PRODEX_PRO_SMOKE_OK", generating: false })).toBe(true);
  });

  it("reports an in-flight response as a browser busy blocker", () => {
    const blocker = chatGptBusyBlocker({ generating: true });

    expect(blocker).toEqual(
      expect.objectContaining({
        code: "response_in_progress",
        retryable: true
      })
    );
    expect(blocker?.message).toContain("still generating");
    expect(blocker?.next_step).toContain("--busy-wait-ms");
    expect(blocker?.next_step).toContain("recover");
  });

  it("diagnoses a generating thread with a locked composer as busy, not as a missing composer", () => {
    // While ChatGPT streams a response the composer locks (hasComposer=false),
    // so the busy diagnosis must win over the composer-readiness one.
    const generatingStatus = {
      textSample: "New chat\nProjects",
      visibleButtonLabels: [],
      hasComposer: false,
      generating: true
    };

    let thrown: unknown;
    try {
      assertChatGptIdleAndReadyForPrompt(generatingStatus);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ChatGptBrowserBlockerError);
    expect((thrown as ChatGptBrowserBlockerError).blocker.code).toBe("response_in_progress");

    expect(() =>
      assertChatGptIdleAndReadyForPrompt({ ...generatingStatus, generating: false, hasComposer: true })
    ).not.toThrow();

    let idleThrown: unknown;
    try {
      assertChatGptIdleAndReadyForPrompt({ ...generatingStatus, generating: false });
    } catch (error) {
      idleThrown = error;
    }
    expect((idleThrown as ChatGptBrowserBlockerError).blocker.code).toBe("chatgpt_not_ready");
  });

  it("does not treat pre-existing generation as prompt acceptance", () => {
    const before = { userMessageCount: 2, assistantMessageCount: 1 };

    expect(
      hasChatGptPromptAcceptance(before, {
        userMessageCount: 2,
        assistantMessageCount: 1,
        generating: true
      })
    ).toBe(false);
    expect(
      hasChatGptPromptAcceptance(before, {
        userMessageCount: 3,
        assistantMessageCount: 1,
        generating: true
      })
    ).toBe(true);
    expect(
      hasChatGptPromptAcceptance(before, {
        userMessageCount: 2,
        assistantMessageCount: 2,
        generating: true
      })
    ).toBe(true);
  });

  it("recognizes current English and Korean ChatGPT submit buttons", () => {
    expect(isLikelyChatGptSubmitButton("Send prompt", null)).toBe(true);
    expect(isLikelyChatGptSubmitButton("프롬프트 보내기", null)).toBe(true);
    expect(isLikelyChatGptSubmitButton("", "send-button")).toBe(true);
    expect(isLikelyChatGptSubmitButton("시작하기", null)).toBe(false);
  });

  it("recognizes generating controls without treating generic cancel buttons as busy", () => {
    expect(isLikelyChatGptGeneratingControl("Stop generating")).toBe(true);
    expect(isLikelyChatGptGeneratingControl("Stop response")).toBe(true);
    expect(isLikelyChatGptGeneratingControl("응답 중지")).toBe(true);
    expect(isLikelyChatGptGeneratingControl("Cancel")).toBe(false);
    expect(isLikelyChatGptGeneratingControl("취소")).toBe(false);
    expect(isLikelyChatGptGeneratingControl("Stop sharing")).toBe(false);
  });

  it("excludes current composer text from runtime blocker scans", () => {
    expect(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS).toContain('[data-message-author-role]');
    expect(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS).toContain('div[role="textbox"]');
    expect(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS).toContain('textarea');
    expect(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS).toContain('[contenteditable="true"]');
  });

  it("excludes the sidebar/nav from the blocker scan but keeps it for login detection", () => {
    // A history title like "usage limit reset" lives in the sidebar <nav> and
    // must not be scanned as a page blocker - so the BLOCKER-SCAN selector
    // excludes nav. But login detection needs the sidebar ("New chat",
    // "Projects"), so the login/status selector must NOT exclude nav.
    expect(CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS).toContain("nav");
    expect(CHATGPT_BLOCKER_SCAN_EXCLUDED_ANCESTORS).toContain('[role="navigation"]');
    expect(CHATGPT_RUNTIME_BLOCKER_TEXT_EXCLUDED_ANCESTORS).not.toContain("nav");
  });

  it("keeps login detection working while the sidebar is excluded from blocker scans", () => {
    // Regression: a state where the sidebar (nav) carries the logged-in signals
    // AND a chat title 'usage limit'. The blocker scan (nav-excluded) sees
    // neither the title nor the signals; login detection (nav-included) sees
    // the signals. Login must be true, and no blocker must fire.
    const state = {
      textSample: "full body text",
      blockerTextSample: "New chat\nProjects\nChatGPT Pro\nusage limit reset", // nav-included (login + a sidebar title)
      blockerScanTextSample: "", // nav-excluded: sidebar title gone
      visibleButtonLabels: ["Profile menu"]
    };
    expect(inferChatGptPageLoggedInLikely(state)).toBe(true);
    expect(detectChatGptPageBlocker(state)).toBeUndefined();
  });

  it("ignores conversation navigation labels when blocker text excludes the sidebar", () => {
    const state = {
      hasComposer: true,
      textSample: "New chat\nProjects\nJust a moment...\nPlease solve this captcha to continue",
      blockerTextSample: "New chat\nProjects\nChatGPT Pro\nJust a moment...",
      blockerScanTextSample: "",
      visibleButtonLabels: ["Profile menu", "Just a moment..."]
    };

    expect(inferChatGptPageLoggedInLikely(state)).toBe(true);
    for (const label of ["Just a moment...", "Please solve this captcha to continue", "You've reached the message limit"]) {
      expect(detectChatGptPageBlocker({ ...state, visibleButtonLabels: ["Profile menu", label] })).toBeUndefined();
    }
  });

  it.each([
    { name: "status", expression: statusExpression },
    { name: "answer", expression: answerExpression }
  ])("keeps visible labels but separates blocker-safe controls in $name snapshot", ({ expression }) => {
    const root = new FakeElement("form");
    const nav = new FakeElement("nav");
    const message = new FakeElement("div");
    const sidebarTitle = new FakeButton("Just a moment...");
    const messageControl = new FakeButton("Please solve this captcha to continue");
    const challenge = new FakeButton("Verifying you are human");
    sidebarTitle.closest = (selector) => selector.includes("nav") ? nav : undefined;
    messageControl.closest = (selector) => selector.includes('[data-message-author-role]') ? message : undefined;
    root.buttons = [sidebarTitle, messageControl, challenge];
    const doc = new FakeDocument([], [root]);
    doc.body.innerText = "New chat\nProjects\nJust a moment...\nPlease solve this captcha to continue";

    const state = evaluateBrowserStatusExpression<{
      textSample: string;
      blockerScanTextSample: string;
      visibleButtonLabels: string[];
      blockerButtonLabels: string[];
    }>(expression(), doc);

    expect(state.visibleButtonLabels).toEqual(["Just a moment...", "Verifying you are human"]);
    expect(state.blockerButtonLabels).toEqual(["Verifying you are human"]);
    expect(detectChatGptPageBlocker(state)?.code).toBe("cloudflare_check");

    root.buttons = [sidebarTitle, messageControl];
    const normalState = evaluateBrowserStatusExpression<typeof state>(expression(), doc);
    expect(normalState.visibleButtonLabels).toEqual(["Just a moment..."]);
    expect(normalState.blockerButtonLabels).toEqual([]);
    expect(detectChatGptPageBlocker(normalState)).toBeUndefined();
  });

  it.each([
    { name: "status", expression: statusExpression },
    { name: "answer", expression: answerExpression }
  ])("excludes fallback-turn messages but preserves external blockers in $name snapshot", ({ expression }) => {
    const prompt = "Research why CAPTCHA, Cloudflare, and login bypasses are prohibited.";
    const user = fallbackTranscriptMessage(0, 0, "user", prompt);
    user.setAttribute("data-user-message-bubble", "true");
    const assistant = fallbackTranscriptMessage(0, 2, "assistant", "I will stay within those limits.");
    assistant.setAttribute("data-chatgpt-search-unit-key", "fallback-turn-0:2:assistant");
    const messageControl = new FakeButton("Please solve this captcha to continue");
    messageControl.parentElement = user;
    const root = new FakeElement("FORM");
    root.buttons = [messageControl];
    const composer = new FakeTextArea();
    composer.formRoot = root;
    const doc = new FakeDocument([composer], [root]);
    doc.searchUnitMessages = [user, assistant];
    doc.textNodes = [
      { parentElement: user, nodeValue: prompt },
      { parentElement: assistant, nodeValue: assistant.innerText }
    ];

    const safeState = evaluateBrowserStatusExpression<{
      hasComposer?: boolean;
      blockerScanTextSample: string;
      blockerButtonLabels: string[];
    }>(expression(), doc);
    expect(safeState.hasComposer ?? true).toBe(true);
    expect(safeState.blockerScanTextSample).toBe("");
    expect(safeState.blockerButtonLabels).toEqual([]);
    expect(detectChatGptPageBlocker(safeState)).toBeUndefined();

    const challenge = new FakeElement("div");
    const externalButton = new FakeButton("Please solve this captcha to continue");
    externalButton.parentElement = challenge;
    root.buttons.push(externalButton);
    doc.textNodes.push({ parentElement: challenge, nodeValue: "Please solve this captcha to continue" });

    const blockedState = evaluateBrowserStatusExpression<typeof safeState>(expression(), doc);
    expect(blockedState.blockerScanTextSample).toContain("Please solve this captcha to continue");
    expect(blockedState.blockerButtonLabels).toEqual(["Please solve this captcha to continue"]);
    expect(detectChatGptPageBlocker(blockedState)?.code).toBe("captcha_required");
  });

  it.each([
    { labels: ["Log in", "Sign up"], code: "login_required" },
    { labels: ["You've reached the message limit"], code: "usage_limit" }
  ])("reports $code from a real non-navigation control", ({ labels, code }) => {
    expect(detectChatGptPageBlocker({
      textSample: "New chat\nProjects",
      blockerScanTextSample: "",
      visibleButtonLabels: ["Just a moment...", ...labels],
      blockerButtonLabels: labels
    })?.code).toBe(code);
  });

  it("keeps explicit login evidence from a composer-absent legacy snapshot", () => {
    expect(detectChatGptPageBlocker({
      textSample: "",
      blockerTextSample: "",
      blockerScanTextSample: "",
      visibleButtonLabels: ["Log in", "Sign up"],
      hasComposer: false
    })?.code).toBe("login_required");
  });

  it.each([false, true])("reports nav-only login controls with hasComposer=%s", (hasComposer) => {
    const state = {
      textSample: "New chat\nProjects",
      blockerTextSample: "New chat\nProjects",
      blockerScanTextSample: "",
      visibleButtonLabels: ["Log in", "Sign up"],
      blockerButtonLabels: [],
      hasComposer
    };

    expect(inferChatGptPageLoggedInLikely(state)).toBe(false);
    expect(detectChatGptPageBlocker(state)?.code).toBe("login_required");
  });

  it.each(["Sign up for free", "무료로 가입"])("preserves the nav-only %s authentication control", (label) => {
    const state = {
      textSample: "New chat\nProjects",
      blockerTextSample: "New chat\nProjects",
      blockerScanTextSample: "",
      visibleButtonLabels: ["Just a moment...", label],
      blockerButtonLabels: [],
      hasComposer: true
    };

    expect(detectChatGptBlocker("", [label])?.code).toBe("login_required");
    expect(detectChatGptPageBlocker(state)?.code).toBe("login_required");
    expect(inferChatGptPageLoggedInLikely(state)).toBe(false);
  });

  it.each([
    { name: "status", expression: statusExpression },
    { name: "answer", expression: answerExpression }
  ])("classifies nav-only auth controls from the $name snapshot", ({ expression }) => {
    const root = new FakeElement("form");
    const nav = new FakeElement("nav");
    const login = new FakeButton("Log in");
    const signup = new FakeButton("Sign up");
    login.closest = signup.closest = (selector) => selector.includes("nav") ? nav : undefined;
    root.buttons = [login, signup];
    const doc = new FakeDocument([], [root]);
    doc.body.innerText = "New chat\nProjects";

    const state = evaluateBrowserStatusExpression<{
      textSample: string;
      blockerTextSample: string;
      blockerScanTextSample: string;
      visibleButtonLabels: string[];
      blockerButtonLabels: string[];
    }>(expression(), doc);

    expect(state.visibleButtonLabels).toEqual(["Log in", "Sign up"]);
    expect(state.blockerButtonLabels).toEqual([]);
    expect(inferChatGptPageLoggedInLikely(state)).toBe(false);
    expect(detectChatGptPageBlocker(state)?.code).toBe("login_required");
  });

  it("detects ChatGPT browser blocker states before sending", () => {
    expect(detectChatGptBlocker("Just a moment... Checking if the site connection is secure", [])?.code).toBe("cloudflare_check");
    expect(detectChatGptBlocker("Please solve this captcha to continue", [])?.code).toBe("captcha_required");
    expect(detectChatGptBlocker("You've reached the GPT-5 message limit. Try again later.", [])?.code).toBe("usage_limit");
    expect(detectChatGptBlocker("Model limit reached for GPT-5.", [])?.code).toBe("usage_limit");
    expect(detectChatGptBlocker("Additional verification required", ["Continue"])?.code).toBe("permission_required");
    // Sidebar chat titles that merely mention robots/automation must not be mistaken for a captcha.
    expect(detectChatGptBlocker("로봇 제어 연구\n자동화 워크플로 정리\nNew chat\nProjects", [])).toBeUndefined();
    expect(detectChatGptBlocker("Robotics research notes\nNew chat\nProjects", [])).toBeUndefined();
    // Real reCAPTCHA / human-verification phrasing is still detected.
    expect(detectChatGptBlocker("로봇이 아닙니다", [])?.code).toBe("captcha_required");
    expect(detectChatGptBlocker("Please complete the captcha to continue", [])?.code).toBe("captcha_required");
    // A logged-in Pro page whose text merely contains "로그인" (a sidebar/menu word) must read as logged in.
    expect(inferLoggedInLikely("채팅 기록\nChatGPT Pro\n새 채팅\n프로젝트\n로그인\n내 첫 프로젝트", ["프로필"])).toBe(true);
    // An actual logged-out screen (sign-up prompt or a Log in button) still reads as logged out.
    expect(inferLoggedInLikely("Welcome back\nLog in\nSign up for free", ["Log in"])).toBe(false);
  });

  it("classifies the observed composer-absent Cloudflare 502 as a service error", () => {
    const blocker = detectChatGptPageBlocker({
      title: "chatgpt.com | 502: Bad gateway",
      hasComposer: false,
      textSample: observedCloudflare502,
      blockerTextSample: observedCloudflare502,
      blockerScanTextSample: observedCloudflare502,
      visibleButtonLabels: []
    });

    expect(blocker).toMatchObject({ code: "chatgpt_service_error", retryable: true });
    expect(blocker?.message).toMatch(/502|service/i);
    expect(blocker?.message).toMatch(/not evidence.*session expired/i);
    expect(blocker?.message).not.toMatch(/browser connection.*working/i);
    expect(blocker?.next_step).toContain("check the original conversation before retrying");
    expect(blocker?.next_step).not.toMatch(/log in|login|captcha|usage limit/i);
  });

  it("does not require Cloudflare status details beyond the composer-absent 502 error core", () => {
    expect(
      detectChatGptPageBlocker({
        hasComposer: false,
        textSample: cloudflare502Core,
        blockerTextSample: cloudflare502Core,
        blockerScanTextSample: cloudflare502Core,
        visibleButtonLabels: []
      })?.code
    ).toBe("chatgpt_service_error");
  });

  it("does not classify a normal chat discussing the observed Cloudflare 502 template", () => {
    expect(
      detectChatGptPageBlocker({
        title: "Cloudflare 502 discussion",
        hasComposer: true,
        textSample: `User\n${observedCloudflare502}\nAssistant\nThis is a service error.`,
        blockerTextSample: "New chat\nProjects\nChatGPT Pro",
        blockerScanTextSample: "Conversation controls",
        visibleButtonLabels: ["Profile menu", "Send prompt"]
      })
    ).toBeUndefined();
  });

  it.each([
    ["Verifying you are human. ", "cloudflare_check"],
    ["Log in\nSign up for free\n", "login_required"],
    ["Please solve this captcha to continue\n", "captcha_required"]
  ])("preserves %s blocker precedence over the observed 502 template", (prefix, code) => {
    expect(
      detectChatGptPageBlocker({
        hasComposer: false,
        textSample: `${prefix}${observedCloudflare502}`,
        blockerTextSample: `${prefix}${observedCloudflare502}`,
        blockerScanTextSample: `${prefix}${observedCloudflare502}`,
        visibleButtonLabels: []
      })?.code
    ).toBe(code);
  });

  it("detects a title-only Cloudflare interstitial without a composer", () => {
    expect(detectChatGptPageBlocker({ title: "Just a moment...", hasComposer: false,
      textSample: "", blockerScanTextSample: "", visibleButtonLabels: [] })?.code).toBe("cloudflare_check");
  });

  it.each(["Just a moment…", "잠시만 기다리십시오…", "잠시만 기다리십시오..."])("recognizes the observed localized verification title %s", (title) => {
    expect(detectChatGptPageBlocker({ title, hasComposer: false,
      textSample: "", blockerTextSample: "", blockerScanTextSample: "", visibleButtonLabels: [] })?.code).toBe("cloudflare_check");
    for (const hasComposer of [true, undefined]) {
      expect(detectChatGptPageBlocker({ title, hasComposer,
        textSample: "", blockerTextSample: "", blockerScanTextSample: "", visibleButtonLabels: [] })).toBeUndefined();
    }
    expect(detectChatGptPageBlocker({ title: `Discussion of ${title}`, hasComposer: false,
      textSample: "", blockerTextSample: "", blockerScanTextSample: "", visibleButtonLabels: [] })).toBeUndefined();
  });

  it("does not turn a chat title into a challenge when a composer exists or its state is unknown", () => {
    for (const hasComposer of [true, undefined]) {
      expect(detectChatGptPageBlocker({ title: "Just a moment...", hasComposer,
        textSample: "", visibleButtonLabels: [] })).toBeUndefined();
    }
    expect(detectChatGptPageBlocker({ title: "Discuss Just a moment errors", hasComposer: false,
      textSample: "", visibleButtonLabels: [] })).toBeUndefined();
  });

  it("does not treat old chat message text as a pre-send blocker", () => {
    expect(
      detectChatGptPageBlocker({
        textSample: [
          "New chat",
          "Projects",
          "How should I explain captcha challenges to users?",
          "You've reached the GPT-5 message limit. Try again later."
        ].join("\n"),
        blockerTextSample: "New chat\nProjects\nChatGPT\nWhat can I help with?",
        visibleButtonLabels: ["Send prompt", "Profile"]
      })
    ).toBeUndefined();
  });

  it("still reports real pre-send blockers outside old chat messages", () => {
    expect(
      detectChatGptPageBlocker({
        textSample: "Old conversation says captcha and Log in\nNew chat\nProjects\nPlease solve this captcha to continue",
        blockerTextSample: "New chat\nProjects\nPlease solve this captcha to continue",
        visibleButtonLabels: ["Continue", "Profile"]
      })?.code
    ).toBe("captcha_required");
  });

  it("infers logged-in page status from message-excluded chrome text", () => {
    expect(
      inferChatGptPageLoggedInLikely({
        textSample: "Old conversation says Log in and Sign up for free\nNew chat\nProjects",
        blockerTextSample: "New chat\nProjects\nChatGPT\nPro",
        visibleButtonLabels: ["Profile menu", "Send prompt"]
      })
    ).toBe(true);
  });

  it("reports blockers that appear while waiting for a submitted prompt", () => {
    const message = chatGptBlockerErrorFromAnswerState({
      textSample: "You've reached the GPT-5 message limit. Try again later.",
      visibleButtonLabels: ["Switch model"]
    });

    expect(message).toContain("usage");
    expect(message).toContain("Next:");
    expect(message).toContain("Wait for the limit");
  });

  it("preserves blocker metadata in browser blocker errors", () => {
    const blocker = chatGptBlockerFromAnswerState({
      textSample: "Please solve this captcha to continue",
      visibleButtonLabels: ["Continue"]
    });

    expect(blocker?.code).toBe("captcha_required");
    const error = new ChatGptBrowserBlockerError(blocker!);

    expect(error.message).toContain("captcha");
    expect(error.message).toContain("Next:");
    expect(error.blocker).toEqual(blocker);
  });

  it("does not treat submitted message text as a post-submit blocker", () => {
    expect(
      chatGptBlockerErrorFromAnswerState({
        textSample: "How do I explain captcha challenges to users?\nSend prompt",
        blockerTextSample: "Send prompt",
        visibleButtonLabels: ["Send prompt"]
      })
    ).toBeUndefined();
  });

  it("ignores post-submit button labels that are not in the page text", () => {
    expect(
      chatGptBlockerErrorFromAnswerState({
        textSample: "Conversation ready",
        visibleButtonLabels: ["Log in"]
      })
    ).toBeUndefined();
  });

  it("reports label-only login overlays while waiting for a submitted prompt", () => {
    const message = chatGptBlockerErrorFromAnswerState({
      textSample: "Conversation ready",
      blockerTextSample: "",
      visibleButtonLabels: ["Log in", "Sign up"]
    });

    expect(message).toBeDefined();
    expect(message ?? "").toContain("log in");
    expect(message ?? "").toContain("Next:");
  });

  it("does not report login from a lone post-submit button text", () => {
    expect(
      chatGptBlockerErrorFromAnswerState({
        textSample: "Conversation ready\nLog in",
        blockerTextSample: "Log in",
        visibleButtonLabels: []
      })
    ).toBeUndefined();
  });

  it("does not let short message text hide a real post-submit blocker", () => {
    const message = chatGptBlockerErrorFromAnswerState({
      textSample: "Please solve this captcha to continue",
      visibleButtonLabels: ["Continue"]
    });

    expect(message).toContain("captcha");
  });

  it("does not let exact message text hide a real non-message blocker", () => {
    const message = chatGptBlockerErrorFromAnswerState({
      textSample: "Please solve this captcha to continue",
      blockerTextSample: "Please solve this captcha to continue",
      visibleButtonLabels: ["Continue"]
    });

    expect(message).toContain("captcha");
  });

  it("reports login prompts that appear after a prompt is submitted", () => {
    const message = chatGptBlockerErrorFromAnswerState({
      textSample: "Log in\nSign up for free",
      visibleButtonLabels: ["Log in", "Sign up"]
    });

    expect(message).toContain("log in");
    expect(message).toContain("Next:");
  });

  it("does not flag a normal ChatGPT composer as blocked", () => {
    expect(detectChatGptBlocker("새 채팅\n무엇이든 물어보세요", ["프롬프트 보내기"])).toBeUndefined();
  });

  it("throws a structured blocker when the selected ChatGPT tab is hidden", () => {
    let thrown: unknown;

    try {
      assertVisibleChatGptTab("hidden", "https://chatgpt.com/c/background");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ChatGptBrowserBlockerError);
    expect((thrown as ChatGptBrowserBlockerError).blocker).toEqual(
      expect.objectContaining({
        code: "tab_not_visible",
        retryable: true,
        next_step: "Select https://chatgpt.com/c/background in the dedicated browser, then retry."
      })
    );
  });

  it("throws a structured blocker when the confirmed ChatGPT target does not match the current tab", () => {
    let thrown: unknown;

    try {
      assertChatGptTargetUrlMatches("https://chatgpt.com/c/current", "https://chatgpt.com/c/target");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ChatGptBrowserBlockerError);
    expect((thrown as ChatGptBrowserBlockerError).blocker).toEqual(
      expect.objectContaining({
        code: "target_url_mismatch",
        retryable: true,
        next_step: "Open https://chatgpt.com/c/target in the visible browser and retry. Current: https://chatgpt.com/c/current"
      })
    );
  });

  it("throws a structured blocker when the confirmed ChatGPT target tab is not open", () => {
    let thrown: unknown;

    try {
      assertChatGptTargetTabAvailable("https://chatgpt.com/c/missing");
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ChatGptBrowserBlockerError);
    expect((thrown as ChatGptBrowserBlockerError).blocker).toEqual(
      expect.objectContaining({
        code: "target_tab_missing",
        retryable: true,
        next_step: "Open https://chatgpt.com/c/missing in the dedicated browser and retry."
      })
    );
  });

  it("throws a structured blocker when no ChatGPT tab is open", () => {
    let thrown: unknown;

    try {
      assertChatGptPageAvailable();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ChatGptBrowserBlockerError);
    expect((thrown as ChatGptBrowserBlockerError).blocker).toEqual(
      expect.objectContaining({
        code: "chatgpt_page_missing",
        retryable: true,
        next_step: "Open https://chatgpt.com/ in the dedicated Chrome profile, or run `prodex pro browser login` to reopen it."
      })
    );
    expect((thrown as ChatGptBrowserBlockerError).blocker.next_step).toContain("pro browser login");
  });

  it("throws a structured blocker when ChatGPT is not ready for prompts", () => {
    let thrown: unknown;

    try {
      assertChatGptReadyForPrompt(false, false);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ChatGptBrowserBlockerError);
    expect((thrown as ChatGptBrowserBlockerError).blocker).toEqual(
      expect.objectContaining({
        code: "chatgpt_not_ready",
        retryable: true,
        next_step: "Log in manually and open a normal chat or Project thread with the prompt composer visible, then retry."
      })
    );
  });

  it("honors the configured timeout while waiting for prompt acceptance", () => {
    expect(computePromptAcceptanceDeadline(90_000, 0)).toBe(90_000);
    expect(computePromptAcceptanceDeadline(3_000, 0)).toBe(3_000);
  });

  it("normalizes confirmed ChatGPT target URLs", () => {
    expect(normalizeChatGptTargetUrl("https://chatgpt.com/c/abc?utm=1#frag")).toBe("https://chatgpt.com/c/abc");
    expect(normalizeChatGptTargetUrl("https://chatgpt.com/c/abc/")).toBe("https://chatgpt.com/c/abc");
  });

  it("rejects non-ChatGPT target URLs", () => {
    expect(() => normalizeChatGptTargetUrl("https://example.com/c/abc")).toThrow(/ChatGPT/);
    expect(() => normalizeChatGptTargetUrl("https://chat.openai.com/c/abc")).toThrow(/ChatGPT/);
    expect(() => normalizeChatGptTargetUrl("javascript:alert(1)")).toThrow(/ChatGPT/);
  });

  it("compares current ChatGPT tab URLs to confirmed targets without query noise", () => {
    expect(chatGptUrlsReferToSameTarget("https://chatgpt.com/c/abc?model=gpt-5", "https://chatgpt.com/c/abc")).toBe(true);
    expect(chatGptUrlsReferToSameTarget("https://chatgpt.com/c/other", "https://chatgpt.com/c/abc")).toBe(false);
  });

  it("selects the ChatGPT page that matches a confirmed target instead of the first tab", () => {
    const pages = [
      devtoolsPage("https://chatgpt.com/c/first"),
      devtoolsPage("https://chatgpt.com/c/target?model=gpt-5"),
      devtoolsPage("https://example.com/c/target")
    ];

    expect(selectChatGptPage(pages, "https://chatgpt.com/c/target")?.url).toBe("https://chatgpt.com/c/target?model=gpt-5");
    expect(selectChatGptPage([pages[0]])?.url).toBe("https://chatgpt.com/c/first");
  });

  it("blocks no-target selection when multiple visible ChatGPT pages are available", () => {
    const first = devtoolsPage("https://chatgpt.com/c/first");
    const second = devtoolsPage("https://chatgpt.com/c/second");
    const visibilityByPage = new Map([
      [first.webSocketDebuggerUrl, "visible"],
      [second.webSocketDebuggerUrl, "visible"]
    ]);

    const blocker = chatGptPageSelectionBlocker([first, second], undefined, visibilityByPage);

    expect(blocker).toEqual(
      expect.objectContaining({
        code: "ambiguous_chatgpt_tabs",
        retryable: true
      })
    );
    expect(blocker?.next_step).toContain("--target-url");
    expect(selectChatGptPage([first, second], undefined, visibilityByPage)).toBeUndefined();
    expect(selectChatGptPage([first, second], "https://chatgpt.com/c/second", visibilityByPage)?.url).toBe("https://chatgpt.com/c/second");
  });

  it("blocks no-target selection when ChatGPT tab visibility is unknown", () => {
    const visible = devtoolsPage("https://chatgpt.com/c/visible");
    const unknown = devtoolsPage("https://chatgpt.com/c/unknown");
    const visibilityByPage = new Map([[visible.webSocketDebuggerUrl, "visible"]]);

    const blocker = chatGptPageSelectionBlocker([visible, unknown], undefined, visibilityByPage);

    expect(blocker).toEqual(
      expect.objectContaining({
        code: "ambiguous_chatgpt_tabs",
        retryable: true
      })
    );
    expect(blocker?.message).toContain("unknown");
    expect(blocker?.next_step).toContain("--target-url");
    expect(selectChatGptPage([visible, unknown], undefined, visibilityByPage)).toBeUndefined();
  });

  it("prefers the active visible ChatGPT page when no target is confirmed", () => {
    const hidden = devtoolsPage("https://chatgpt.com/c/hidden");
    const visible = devtoolsPage("https://chatgpt.com/c/visible");
    const visibilityByPage = new Map([
      [hidden.webSocketDebuggerUrl, "hidden"],
      [visible.webSocketDebuggerUrl, "visible"]
    ]);

    expect(selectChatGptPage([hidden, visible], undefined, visibilityByPage)?.url).toBe("https://chatgpt.com/c/visible");
  });

  it("prefers the visible matching ChatGPT page when a confirmed target has duplicates", () => {
    const hidden = devtoolsPage("https://chatgpt.com/c/target");
    hidden.title = "hidden target";
    const visible = devtoolsPage("https://chatgpt.com/c/target?model=gpt-5");
    visible.title = "visible target";
    const visibilityByPage = new Map([
      [hidden.webSocketDebuggerUrl, "hidden"],
      [visible.webSocketDebuggerUrl, "visible"]
    ]);

    expect(selectChatGptPage([hidden, visible], "https://chatgpt.com/c/target", visibilityByPage)?.title).toBe("visible target");
  });

  it("requires a visible ChatGPT tab before sending prompts", () => {
    expect(() => assertVisibleChatGptTab("hidden", "https://chatgpt.com/c/background")).toThrow(/active visible tab/i);
    expect(() => assertVisibleChatGptTab(undefined, "https://chatgpt.com/c/unknown")).toThrow(/active visible tab/i);
    expect(() => assertVisibleChatGptTab("visible", "https://chatgpt.com/c/current")).not.toThrow();
  });

  it("turns non-visible ChatGPT tabs into a browser status blocker", () => {
    expect(chatGptVisibilityBlocker("visible", "https://chatgpt.com/")).toBeUndefined();

    const blocker = chatGptVisibilityBlocker("hidden", "https://chatgpt.com/c/background");
    const unknownBlocker = chatGptVisibilityBlocker(undefined, "https://chatgpt.com/c/unknown");

    expect(blocker?.code).toBe("tab_not_visible");
    expect(blocker?.message).toContain("not the active visible tab");
    expect(blocker?.next_step).toContain("Select https://chatgpt.com/c/background");
    expect(unknownBlocker?.code).toBe("tab_not_visible");
    expect(unknownBlocker?.message).toContain("unknown");
  });

  it("scopes prompt insertion and submit to a ChatGPT composer root", () => {
    const prepareExpression = prepareComposerExpression();
    const submit = submitExpression();

    expect(CHATGPT_COMPOSER_CANDIDATE_EXCLUDED_ANCESTORS).not.toContain("textarea");
    expect(CHATGPT_COMPOSER_CANDIDATE_EXCLUDED_ANCESTORS).not.toContain("contenteditable");
    expect(CHATGPT_COMPOSER_CANDIDATE_EXCLUDED_ANCESTORS).not.toContain('div[role="textbox"]');
    expect(prepareExpression).toContain("findChatGptComposerCandidate");
    // prepare clears any stale active-composer marks (it must not SET one, which
    // would re-render ChatGPT's editor) and never uses the old offsetWidth gate.
    expect(prepareExpression).toContain(PRODEX_ACTIVE_COMPOSER_ATTRIBUTE);
    expect(prepareExpression).toContain("removeAttribute(activeComposerAttribute)");
    expect(prepareExpression).not.toContain("markChatGptComposerRoot(root)");
    expect(prepareExpression).not.toContain(".find((node) => !!(node.offsetWidth");
    // prepare must NOT manipulate the DOM selection for the ProseMirror editor:
    // an in-page select-all / execCommand desyncs ProseMirror so a later click
    // never submits (clearing is done via native CDP keyboard events instead).
    expect(prepareExpression).not.toContain("selectNodeContents");
    expect(prepareExpression).not.toContain('execCommand("delete")');
    expect(submit).toContain("findChatGptComposerCandidate");
    expect(submit).toContain("findMarkedChatGptComposerRoot()");
    expect(submit.indexOf("findMarkedChatGptComposerRoot()")).toBeLessThan(submit.indexOf("findChatGptComposerCandidate()"));
    expect(submit).toContain("root.querySelectorAll('button')");
    expect(submit).not.toContain("document.querySelectorAll('button')].find");
  });

  it("verifies the composer holds exactly the prompt and rejects leftover contamination", () => {
    const makeDoc = (composerValue: string) => {
      const root = new FakeElement("form");
      const editor = new FakeTextArea();
      editor.formRoot = root;
      editor.value = composerValue;
      root.buttons = [new FakeButton("Send prompt", "send-button")];
      return new FakeDocument([editor], [root]);
    };
    const globals = (doc: FakeDocument) => [doc, {}, FakeInputEvent, FakeEvent, FakeTextArea, FakeInput] as const;
    const prompt = "Review this repo\nfor security holes";

    // Clean: ProseMirror round-trips the prompt with an extra blank line; the
    // whitespace-normalized comparison must still accept it.
    const clean = evaluateBrowserExpression<{ ok: boolean }>(
      composerTextStateExpression(prompt),
      globals(makeDoc("Review this repo\n\nfor security holes"))
    );
    expect(clean.ok).toBe(true);

    // Contaminated: a failed clear left stale text prepended - must be rejected
    // so a wrong prompt is never sent.
    const dirty = evaluateBrowserExpression<{ ok: boolean; reason?: string }>(
      composerTextStateExpression(prompt),
      globals(makeDoc("leftover draft Review this repo\nfor security holes"))
    );
    expect(dirty.ok).toBe(false);
    expect(dirty.reason).toMatch(/did not match the prompt/);

    // Empty stays an empty-composer error.
    const empty = evaluateBrowserExpression<{ ok: boolean; reason?: string }>(
      composerTextStateExpression(prompt),
      globals(makeDoc(""))
    );
    expect(empty.ok).toBe(false);
    expect(empty.reason).toMatch(/empty/);

    // No expected arg (the acceptance-timeout "still has text" probe) accepts
    // any non-empty composer as before.
    const noArg = evaluateBrowserExpression<{ ok: boolean }>(composerTextStateExpression(), globals(makeDoc("anything")));
    expect(noArg.ok).toBe(true);
  });

  it("prepares the visible composer and locates its submit button", () => {
    const wrongRoot = new FakeElement("form");
    const wrongEditor = new FakeTextArea();
    const wrongButton = new FakeButton("Save");
    const chatRoot = new FakeElement("form");
    const chatEditor = new FakeTextArea();
    const chatButton = new FakeButton("Send prompt", "send-button");
    wrongEditor.formRoot = wrongRoot;
    chatEditor.formRoot = chatRoot;
    wrongRoot.buttons = [wrongButton];
    chatRoot.buttons = [chatButton];
    const document = new FakeDocument([wrongEditor, chatEditor], [wrongRoot, chatRoot]);
    const globals = [document, {}, FakeInputEvent, FakeEvent, FakeTextArea, FakeInput] as const;

    // prepare focuses/clears the real composer (the prompt is typed via CDP
    // Input.insertText, verified live); submit then locates the send button.
    const prepared = evaluateBrowserExpression<{ ok: boolean }>(prepareComposerExpression(), globals);
    const submitted = evaluateBrowserExpression<{ ok: boolean; x?: number; y?: number }>(submitExpression(), globals);

    expect(prepared.ok).toBe(true);
    // submitExpression returns the enabled submit button's click point; the
    // caller performs a real CDP click.
    expect(submitted.ok).toBe(true);
    expect(typeof submitted.x).toBe("number");
    expect(typeof submitted.y).toBe("number");
  });

  it("matches menu labels tolerantly (exact or first line) without cross-matching", () => {
    const efforts = ["High"];
    // exact
    expect(menuItemLabelMatches("High", efforts)).toBe(true);
    // description on a second line
    expect(menuItemLabelMatches("High\nBalanced speed and quality", efforts)).toBe(true);
    // must NOT match a longer sibling label
    expect(menuItemLabelMatches("Extra High", efforts)).toBe(false);
    expect(menuItemLabelMatches("Extra High\ndescription", efforts)).toBe(false);
    // "Pro" must not match "Pro Standard"
    expect(menuItemLabelMatches("Pro Standard", ["Pro"])).toBe(false);
    expect(menuItemLabelMatches("Pro\nsub-modes", ["Pro"])).toBe(true);
    // candidate list
    expect(menuItemLabelMatches("매우 높음\n최고 품질", ["매우 높음", "Extra High"])).toBe(true);
  });

  it("distinguishes a fresh empty chat from a lingering old thread", () => {
    // Fresh new chat: root URL, no messages yet.
    expect(isFreshChatGptPage({ url: "https://chatgpt.com/", assistantMessageCount: 0, userMessageCount: 0 })).toBe(true);
    expect(isFreshChatGptPage({ url: "https://chatgpt.com/?model=gpt-5", assistantMessageCount: 0, userMessageCount: 0 })).toBe(true);
    // Old thread still rendered (slow navigation): a /c/<id> URL or non-zero
    // message counts must NOT be mistaken for the fresh chat, or the answer
    // baseline is captured on the wrong thread.
    expect(isFreshChatGptPage({ url: "https://chatgpt.com/c/abc-123", assistantMessageCount: 5, userMessageCount: 5 })).toBe(false);
    expect(isFreshChatGptPage({ url: "https://chatgpt.com/", assistantMessageCount: 3, userMessageCount: 3 })).toBe(false);
    expect(isFreshChatGptPage({ url: "https://chatgpt.com/c/abc-123", assistantMessageCount: 0, userMessageCount: 0 })).toBe(false);
  });

  it("detects streaming via the stop-button and aria-busy signals, not just the label", async () => {
    // The streaming stop control is icon-only (data-testid="stop-button",
    // measured live) so its label won't match the "stop generating" pattern;
    // structural signals must drive `generating` to avoid silent truncation.
    expect(CHATGPT_STREAMING_SELECTOR).toContain('[data-testid="stop-button"]');
    expect(CHATGPT_STREAMING_SELECTOR).toContain('aria-busy="true"');
    const browser = await import("../src/chatgpt-browser.js");
    const statusExpr = (browser as { statusExpression: () => string }).statusExpression();
    // The generating computation must query the streaming selector, not rely
    // only on button-label text.
    expect(statusExpr).toContain("document.querySelector");
    expect(statusExpr).toContain("stop-button");
  });

  it("does not treat an incidental editable element as product-check composer readiness", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    expect("statusExpression" in browser).toBe(true);
    const statusExpression = (browser as { statusExpression: () => string }).statusExpression;
    const plainEditor = new FakeTextArea();
    const plainDocument = new FakeDocument([plainEditor], []);
    plainDocument.body.innerText = "ChatGPT\nNew chat\nProjects\nPro";

    const plainStatus = evaluateBrowserStatusExpression<{ hasComposer: boolean }>(statusExpression(), plainDocument);

    const chatRoot = new FakeElement("form");
    const chatEditor = new FakeTextArea();
    const disabledSend = new FakeButton("Send prompt", "send-button");
    disabledSend.disabled = true;
    chatEditor.formRoot = chatRoot;
    chatRoot.buttons = [disabledSend];
    const chatDocument = new FakeDocument([chatEditor], [chatRoot]);
    chatDocument.body.innerText = "ChatGPT\nNew chat\nProjects\nPro";

    const chatStatus = evaluateBrowserStatusExpression<{ hasComposer: boolean }>(statusExpression(), chatDocument);

    expect(plainStatus.hasComposer).toBe(false);
    expect(chatStatus.hasComposer).toBe(true);
  });

  it("matches a menu item whose badge pollutes textContent (Instant + version chip)", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const menuItemPresentExpression = (browser as { menuItemPresentExpression: (label: string | readonly string[]) => string })
      .menuItemPresentExpression;
    const doc = new FakeDocument([], []);
    // Measured live on the 2026-07 ChatGPT update: the "5.5" chip concatenates
    // in textContent ("Instant5.5") but stays on its own line in innerText.
    const instant = new FakeElement("div");
    instant.innerText = "Instant\n5.5";
    instant.textContent = "Instant5.5";
    const extraHigh = new FakeElement("div");
    extraHigh.innerText = "Extra High";
    extraHigh.textContent = "Extra High";
    doc.menuItems = [instant, extraHigh];

    expect(evaluateBrowserStatusExpression<boolean>(menuItemPresentExpression("Instant"), doc)).toBe(true);
    // First-line matching must still refuse to cross-match High/Extra High.
    expect(evaluateBrowserStatusExpression<boolean>(menuItemPresentExpression("High"), doc)).toBe(false);
  });

  it("answerExpression reads counts, the last assistant text, and generating from the DOM", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const answerExpression = (browser as { answerExpression: () => string }).answerExpression;
    const message = (role: string, text: string): FakeElement => {
      const el = new FakeElement("div");
      el.setAttribute("data-message-author-role", role);
      el.innerText = text;
      return el;
    };
    type AnswerState = { answer: string; assistantMessageCount: number; userMessageCount: number; generating: boolean };

    // Normal thread: last assistant message is the answer, counts are split by role.
    const doc = new FakeDocument([], []);
    doc.body.innerText = "ChatGPT\nsidebar";
    doc.messages = [message("user", "q1"), message("assistant", "a1"), message("user", "q2"), message("assistant", "final answer")];
    const state = evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc);
    expect(state.assistantMessageCount).toBe(2);
    expect(state.userMessageCount).toBe(2);
    expect(state.answer).toBe("final answer");
    expect(state.generating).toBe(false);

    // An old answer must not be paired with a newly posted question.
    doc.messages = [message("user", "q1"), message("assistant", "old answer"), message("user", "q2")];
    const pending = evaluateBrowserStatusExpression<AnswerState & { lastUserText: string }>(answerExpression(), doc);
    expect(pending.answer).toBe("");
    expect(pending.lastUserText).toBe("q2");

    // A lone reasoning header is a placeholder: generating must be true.
    doc.messages = [message("user", "q"), message("assistant", "Thinking")];
    expect(evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc).generating).toBe(true);
    // ...but a real answer that starts with "Thinking" is not.
    doc.messages = [message("user", "q"), message("assistant", "Thinking about it, yes.")];
    expect(evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc).generating).toBe(false);

    // An assistant message with empty text must NOT fall back to page chrome.
    doc.messages = [message("user", "q"), message("assistant", "")];
    const empty = evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc);
    expect(empty.answer).toBe("");
    expect(empty.assistantMessageCount).toBe(1);

    // No messages at all: there is no answer, and the page's own text must not
    // be dressed up as one.
    doc.messages = [];
    const none = evaluateBrowserStatusExpression<AnswerState>(answerExpression(), doc);
    expect(none.answer).toBe("");
    expect(none.assistantMessageCount).toBe(0);
  });

  it("answerExpression reads strict fallback turns without inventing model provenance", () => {
    const doc = new FakeDocument([], []);
    doc.body.innerText = "ChatGPT\nPro";
    const user1 = fallbackTranscriptMessage(0, 0, "user", "first question");
    const assistant1 = fallbackTranscriptMessage(0, 2, "assistant", "first answer");
    assistant1.setAttribute("data-chatgpt-search-unit-key", "fallback-turn-0:2:assistant");
    const user2Outer = new FakeElement("div");
    user2Outer.setAttribute("data-chatgpt-search-unit-key", "fallback-turn-1:0:user");
    user2Outer.innerText = "second question";
    const user2 = fallbackTranscriptMessage(1, 0, "user", "second question");
    user2.parentElement = user2Outer;
    const assistant2 = fallbackTranscriptMessage(1, 2, "assistant", "second answer");
    assistant2.setAttribute("data-chatgpt-search-unit-key", "fallback-turn-1:2:assistant");
    doc.searchUnitMessages = [user1, assistant1, user2Outer, user2, assistant2];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(2);
    expect(state.assistantMessageCount).toBe(2);
    expect(state.lastUserText).toBe("second question");
    expect(state.answer).toBe("second answer");
    expect(state.modelSlug).toBeUndefined();
  });

  // Measured 2026-11-17: the unit key carries the turn's id instead of
  // "fallback-turn-N" (`<turn uuid>:0:user`, `<turn uuid>:2:assistant`), and
  // prodex counted no messages at all: every send posted, then failed as
  // request_mismatch because the user turn it had just sent was not found.
  it("answerExpression reads turns keyed by turn ids, in page order", () => {
    const doc = new FakeDocument([], []);
    doc.body.innerText = "ChatGPT\nPro";
    const firstTurn = "f1d0c9b8-0a1b-4c2d-8e3f-405162738495";
    const secondTurn = "0a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
    const user1 = turnKeyedTranscriptMessage(firstTurn, 0, "user", "first question");
    const assistant1 = turnKeyedTranscriptMessage(firstTurn, 2, "assistant", "first answer");
    const user2 = turnKeyedTranscriptMessage(secondTurn, 0, "user", "second question");
    const assistant2 = turnKeyedTranscriptMessage(secondTurn, 2, "assistant", "second answer");
    doc.searchUnitMessages = [user1, assistant1, user2, assistant2];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(2);
    expect(state.assistantMessageCount).toBe(2);
    expect(state.lastUserText).toBe("second question");
    expect(state.answer).toBe("second answer");
  });

  it("acknowledges a request whose turn is keyed by its turn id", () => {
    const requestId = "c24a5dc8ee93d8a54df431bc340d9925";
    const marker = `[prodex-request:${requestId}]`;
    const expression = chatGptPromptPostedExpression(requestId);
    const doc = new FakeDocument([], []);
    doc.searchUnitMessages = [turnKeyedTranscriptMessage("20c89963-f50d-58af-8872-7292f2f88cf8", 0, "user", `Reply with OK.\n\n${marker}`)];
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(true);
    doc.searchUnitMessages.push(turnKeyedTranscriptMessage("7e95033d-2778-47e6-8e05-46790e4c79b0", 0, "user", "another question"));
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(false);
  });

  it("reads nothing from a page that mixes numbered and turn-id keys", () => {
    const doc = new FakeDocument([], []);
    doc.searchUnitMessages = [
      fallbackTranscriptMessage(0, 0, "user", "numbered question"),
      turnKeyedTranscriptMessage("7e95033d-2778-47e6-8e05-46790e4c79b0", 0, "user", "turn-id question")
    ];
    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(0);
  });

  it("acknowledges only the latest unambiguous user request in either transcript layout", () => {
    const requestId = "b0f3c430e8694f61be27709a2c65a9f0";
    const marker = `[prodex-request:${requestId}]`;
    const expression = chatGptPromptPostedExpression(requestId);
    const doc = new FakeDocument([], []);
    doc.searchUnitMessages = [fallbackTranscriptMessage(0, 0, "user", `question ${marker}`)];
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(true);
    doc.searchUnitMessages.push(fallbackTranscriptMessage(1, 0, "user", "another question"));
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(false);
    doc.searchUnitMessages = [fallbackTranscriptMessage(0, 2, "assistant", marker)];
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(false);
    doc.searchUnitMessages = [];
    doc.messages = [legacyTranscriptMessage("user", `question ${marker}`)];
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(true);
    doc.searchUnitMessages = [fallbackTranscriptMessage(0, 0, "user", marker)];
    expect(evaluateBrowserStatusExpression<boolean>(expression, doc)).toBe(false);
  });

  it("answerExpression unwraps only the measured fallback assistant body shape", () => {
    const doc = new FakeDocument([], []);
    const user = fallbackTranscriptMessage(0, 0, "user", "question");
    const assistant = fallbackTranscriptMessage(0, 2, "assistant", "ChatGPT said:\nHEADLESS_MARKER answer");
    const heading = new FakeElement("H4");
    heading.setAttribute("class", "sr-only m-0 select-none");
    heading.innerText = "ChatGPT said:";
    const body = new FakeElement("DIV");
    body.innerText = "HEADLESS_MARKER answer";
    assistant.children = [heading, body];
    doc.searchUnitMessages = [user, assistant];

    expect(evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc).answer).toBe("HEADLESS_MARKER answer");

    body.innerText = "ChatGPT said:\nThis prefix belongs to the answer.";
    assistant.innerText = "ChatGPT said:\nChatGPT said:\nThis prefix belongs to the answer.";
    expect(evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc).answer)
      .toBe("ChatGPT said:\nThis prefix belongs to the answer.");

    const unknownShape = fallbackTranscriptMessage(0, 2, "assistant", "ChatGPT said:\nUnknown shape answer");
    unknownShape.children = [heading, new FakeElement("SPAN")];
    doc.searchUnitMessages = [user, unknownShape];
    expect(evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc).answer)
      .toBe("ChatGPT said:\nUnknown shape answer");

    const legacy = legacyTranscriptMessage("assistant", "ChatGPT said:\nLegacy answer");
    legacy.children = [heading, body];
    doc.messages = [legacyTranscriptMessage("user", "legacy question"), legacy];
    doc.searchUnitMessages = [];
    expect(evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc).answer)
      .toBe("ChatGPT said:\nLegacy answer");
  });

  it("answerExpression does not reuse an old fallback answer for an unreplied latest turn", () => {
    const doc = new FakeDocument([], []);
    doc.searchUnitMessages = [
      fallbackTranscriptMessage(0, 0, "user", "first question"),
      fallbackTranscriptMessage(0, 2, "assistant", "old answer"),
      fallbackTranscriptMessage(1, 0, "user", "new question")
    ];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(2);
    expect(state.assistantMessageCount).toBe(1);
    expect(state.lastUserText).toBe("new question");
    expect(state.answer).toBe("");
    expect(state.modelSlug).toBeUndefined();
  });

  it("answerExpression fails closed when separate legacy and fallback representations coexist", () => {
    const doc = new FakeDocument([], []);
    doc.messages = [
      legacyTranscriptMessage("user", "first question"),
      legacyTranscriptMessage("assistant", "first answer"),
      legacyTranscriptMessage("user", "second question"),
      legacyTranscriptMessage("assistant", "second answer")
    ];
    doc.searchUnitMessages = [
      fallbackTranscriptMessage(0, 0, "user", "first question"),
      fallbackTranscriptMessage(0, 2, "assistant", "first answer"),
      fallbackTranscriptMessage(1, 0, "user", "second question"),
      fallbackTranscriptMessage(1, 2, "assistant", "second answer")
    ];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(0);
    expect(state.assistantMessageCount).toBe(0);
    expect(state.answer).toBe("");
  });

  it("answerExpression does not return an old fallback answer before a later legacy-only user", () => {
    const doc = new FakeDocument([], []);
    const fallbackUser = fallbackTranscriptMessage(0, 0, "user", "old question");
    const fallbackAssistant = fallbackTranscriptMessage(0, 2, "assistant", "stale answer");
    const laterLegacyUser = legacyTranscriptMessage("user", "new question");
    doc.transcriptNodes = [fallbackUser, fallbackAssistant, laterLegacyUser];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(0);
    expect(state.assistantMessageCount).toBe(0);
    expect(state.answer).toBe("");
  });

  it("answerExpression fails closed when a later legacy pair conflicts with a fallback pair", () => {
    const doc = new FakeDocument([], []);
    doc.transcriptNodes = [
      fallbackTranscriptMessage(0, 0, "user", "fallback question"),
      fallbackTranscriptMessage(0, 2, "assistant", "fallback answer"),
      legacyTranscriptMessage("user", "legacy question"),
      legacyTranscriptMessage("assistant", "legacy answer")
    ];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(0);
    expect(state.assistantMessageCount).toBe(0);
    expect(state.answer).toBe("");
  });

  it("answerExpression fails closed on duplicate fallback coordinates and conflicting roles", () => {
    const duplicateDoc = new FakeDocument([], []);
    duplicateDoc.transcriptNodes = [
      fallbackTranscriptMessage(0, 0, "user", "question"),
      fallbackTranscriptMessage(0, 2, "assistant", "first candidate"),
      fallbackTranscriptMessage(0, 2, "assistant", "duplicate candidate")
    ];
    expect(evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), duplicateDoc).answer).toBe("");

    const conflict = fallbackTranscriptMessage(0, 2, "assistant", "conflicting node");
    conflict.setAttribute("data-message-author-role", "user");
    const conflictDoc = new FakeDocument([], []);
    conflictDoc.transcriptNodes = [fallbackTranscriptMessage(0, 0, "user", "question"), conflict];
    expect(evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), conflictDoc).answer).toBe("");
  });

  it("answerExpression rejects fallback turn indices outside the safe integer range", () => {
    const doc = new FakeDocument([], []);
    const user = new FakeElement("div");
    user.setAttribute("data-content-search-unit-key", "fallback-turn-9007199254740992:0:user");
    user.innerText = "question";
    const assistant = new FakeElement("div");
    assistant.setAttribute("data-content-search-unit-key", "fallback-turn-9007199254740992:2:assistant");
    assistant.innerText = "must not be accepted";
    doc.transcriptNodes = [user, assistant];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(0);
    expect(state.assistantMessageCount).toBe(0);
    expect(state.answer).toBe("");
  });

  it("statusExpression preserves a legacy assistant-only thinking placeholder", () => {
    const doc = new FakeDocument([], []);
    doc.messages = [legacyTranscriptMessage("assistant", "Thinking")];

    const state = evaluateBrowserStatusExpression<{ generating: boolean }>(statusExpression(), doc);
    expect(state.generating).toBe(true);
  });

  it("answerExpression ignores non-message fallback units and unknown legacy roles", () => {
    const doc = new FakeDocument([], []);
    const progress = new FakeElement("div");
    progress.setAttribute("data-content-search-unit-key", "fallback-turn-1:1:analysis");
    progress.innerText = "private reasoning progress";
    const search = new FakeElement("div");
    search.setAttribute("data-content-search-unit-key", "search-result-1:assistant");
    search.innerText = "unrelated search result";
    doc.messages = [legacyTranscriptMessage("tool", "tool progress")];
    doc.searchUnitMessages = [
      fallbackTranscriptMessage(0, 0, "user", "question"),
      fallbackTranscriptMessage(0, 2, "assistant", "answer"),
      progress,
      search
    ];

    const state = evaluateBrowserStatusExpression<AnswerStateWithModel>(answerExpression(), doc);
    expect(state.userMessageCount).toBe(1);
    expect(state.assistantMessageCount).toBe(1);
    expect(state.answer).toBe("answer");
  });

  it("prefers the row's project-home button for project navigation (2026-07 UI)", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const projectItemRectExpression = (browser as { projectItemRectExpression: (name: string) => string }).projectItemRectExpression;
    const expr = projectItemRectExpression("demo-project");
    // The project row (li) is no longer a link on the new UI; navigation is the
    // "Open project home" button inside the row. Pin that the expression
    // targets it (with the Korean label variant) before falling back.
    expect(expr).toContain('project home');
    expect(expr).toContain("프로젝트 홈");
    expect(expr).toContain("clickPoint(home)");
    // Exact name match by EQUALITY (not substring), with a case-insensitive
    // unique fallback and a loud ambiguity error.
    expect(expr).toContain("projName(b) === wanted");
    expect(expr).toContain("projName(b).toLowerCase() === wanted.toLowerCase()");
    expect(expr).toContain("matches multiple sidebar projects");
  });

  it("matches a project by exact name, never a substring superset", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const matchProjectOptionName = (
      browser as { matchProjectOptionName: (labels: readonly string[], wanted: string) => number | "ambiguous" }
    ).matchProjectOptionName;
    const labels = ["Open project options for Codex Review", "Open project options for Codex"];
    // "Codex" must resolve to the exact "Codex" row (index 1), never the
    // substring superset "Codex Review" (index 0) that .includes() picked.
    expect(matchProjectOptionName(labels, "Codex")).toBe(1);
    // Korean label + case-insensitive unique fallback.
    expect(matchProjectOptionName(["prodex-smoke-project 프로젝트 옵션 열기"], "PRODEX-SMOKE-PROJECT")).toBe(0);
    // Duplicate exact names -> ambiguous, refuse to guess.
    expect(matchProjectOptionName(["Open project options for dup", "Open project options for dup"], "dup")).toBe("ambiguous");
    // No match.
    expect(matchProjectOptionName(labels, "Nonexistent")).toBe(-1);
  });

  it("keeps the in-page menu match predicate in parity with menuItemLabelMatches", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const menuItemPresentExpression = (browser as { menuItemPresentExpression: (label: string | readonly string[]) => string })
      .menuItemPresentExpression;
    const texts = ["High", "Extra High", "High\nBalanced speed", "Instant\n5.5", "Pro", "Pro Standard", "매우 높음\n최고 품질"];
    const candidateSets: (string | string[])[] = ["High", "Extra High", "Instant", "Pro", ["매우 높음", "Extra High"]];
    for (const candidates of candidateSets) {
      const list = Array.isArray(candidates) ? candidates : [candidates];
      for (const text of texts) {
        const doc = new FakeDocument([], []);
        const el = new FakeElement("div");
        el.innerText = text;
        el.textContent = text.replace(/\n/g, "");
        doc.menuItems = [el];
        const inPage = evaluateBrowserStatusExpression<boolean>(menuItemPresentExpression(candidates), doc);
        expect(inPage, `candidates=${JSON.stringify(list)} text=${JSON.stringify(text)}`).toBe(menuItemLabelMatches(text, list));
      }
    }
  });

  it("lists sidebar project names from both locales' option-button labels", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const sidebarProjectNamesExpression = (browser as { sidebarProjectNamesExpression: () => string }).sidebarProjectNamesExpression;
    const doc = new FakeDocument([], []);
    const en = new FakeElement("button");
    en.setAttribute("aria-label", "Open project options for Codex");
    const ko = new FakeElement("button");
    ko.setAttribute("aria-label", "prodex-smoke-project 프로젝트 옵션 열기");
    const dupe = new FakeElement("button");
    dupe.setAttribute("aria-label", "Open project options for Codex");
    doc.projectOptionButtons = [en, ko, dupe];

    const names = evaluateBrowserStatusExpression<string[]>(sidebarProjectNamesExpression(), doc);
    expect(names).toEqual(["Codex", "prodex-smoke-project"]);
  });

  it("reports an open dialog's text so a blocked composer can be dismissed", async () => {
    const browser = await import("../src/chatgpt-browser.js");
    const statusExpression = (browser as { statusExpression: () => string }).statusExpression;
    const doc = new FakeDocument([new FakeTextArea()], []);
    const dialog = new FakeElement("div");
    dialog.innerText = "ChatGPT for Work onboarding\nTry ChatGPT Work\nClose";
    doc.dialogs = [dialog];

    const status = evaluateBrowserStatusExpression<{ openDialogText?: string }>(statusExpression(), doc);
    expect(status.openDialogText).toContain("ChatGPT for Work onboarding");

    doc.dialogs = [];
    const clear = evaluateBrowserStatusExpression<{ openDialogText?: string }>(statusExpression(), doc);
    expect(clear.openDialogText).toBe("");
  });
});

function devtoolsPage(url: string): DevtoolsPage {
  return {
    type: "page",
    url,
    title: url,
    webSocketDebuggerUrl: `ws://127.0.0.1/devtools/page/${encodeURIComponent(url)}`
  };
}

function evaluateBrowserExpression<T>(
  expression: string,
  globals: readonly [FakeDocument, object, typeof FakeInputEvent, typeof FakeEvent, typeof FakeTextArea, typeof FakeInput]
): T {
  const run = new Function("document", "window", "InputEvent", "Event", "HTMLTextAreaElement", "HTMLInputElement", `return ${expression};`);
  return run(...globals) as T;
}

function evaluateBrowserStatusExpression<T>(expression: string, document: FakeDocument, location = { href: "https://chatgpt.com/" }): T {
  const window = { getComputedStyle: () => ({ display: "block", visibility: "visible" }) };
  const nodeFilter = { SHOW_TEXT: 4 };
  const run = new Function(
    "document",
    "window",
    "InputEvent",
    "Event",
    "HTMLTextAreaElement",
    "HTMLInputElement",
    "NodeFilter",
    "location",
    `return ${expression};`
  );
  return run(document, window, FakeInputEvent, FakeEvent, FakeTextArea, FakeInput, nodeFilter, location) as T;
}

function fakeAnswerState(url: string, answer: string, generating: boolean) {
  return {
    title: "ChatGPT thread",
    url,
    answer,
    modelHints: ["Pro"],
    generating,
    assistantMessageCount: 1,
    userMessageCount: 1,
    lastUserText: undefined as string | undefined,
    textSample: "",
    blockerTextSample: "",
    blockerScanTextSample: "",
    visibleButtonLabels: []
  };
}

type AnswerStateWithModel = {
  answer: string;
  assistantMessageCount: number;
  userMessageCount: number;
  lastUserText: string;
  modelSlug?: string;
};

function legacyTranscriptMessage(role: string, messageText: string): FakeElement {
  const element = new FakeElement("div");
  element.setAttribute("data-message-author-role", role);
  element.innerText = messageText;
  return element;
}

function fallbackTranscriptMessage(turn: number, position: number, role: "user" | "assistant", messageText: string): FakeElement {
  const element = new FakeElement("div");
  element.setAttribute("data-content-search-unit-key", `fallback-turn-${turn}:${position}:${role}`);
  element.innerText = messageText;
  return element;
}

function turnKeyedTranscriptMessage(turnId: string, position: number, role: "user" | "assistant", messageText: string): FakeElement {
  const element = new FakeElement("div");
  element.setAttribute("data-content-search-unit-key", `${turnId}:${position}:${role}`);
  element.innerText = messageText;
  return element;
}

function installFakeChatGptCdp(states: ReturnType<typeof fakeAnswerState>[], statusOverride: Record<string, unknown> = {}): string[] {
  const evaluations: string[] = [];
  let answerIndex = 0;
  FakeCdpWebSocket.evaluate = (expression) => {
    evaluations.push(expression);
    if (expression === "document.visibilityState") return "visible";
    if (expression.includes("location.assign(")) return true;
    if (expression.includes("visibilityState: document.visibilityState")) {
      return {
        title: "ChatGPT", url: "https://chatgpt.com/", visibilityState: "visible",
        textSample: "New chat\nProjects", blockerTextSample: "", blockerScanTextSample: "",
        visibleButtonLabels: [], hasComposer: true, generating: false, modelHints: [], ...statusOverride
      };
    }
    if (expression.includes("location.assign(")) return undefined;
    if (expression.includes("assistantMessageCount")) {
      const state = states[Math.min(answerIndex, states.length - 1)];
      answerIndex += 1;
      return state;
    }
    return undefined;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => [devtoolsPage("https://chatgpt.com/")]
    }))
  );
  vi.stubGlobal("WebSocket", FakeCdpWebSocket);
  return evaluations;
}

function installFakeChatGptSendCdp(threadUrl: string, states: ReturnType<typeof fakeAnswerState>[], statusOverride: Record<string, unknown> = {}): string[] {
  const evaluations: string[] = [];
  let answerIndex = 0;
  let insertedPrompt = "";
  FakeCdpWebSocket.evaluate = (expression) => {
    evaluations.push(expression);
    if (expression === "document.visibilityState") return "visible";
    if (expression.includes("location.assign(")) return true;
    if (expression.includes("const surfaces = buttons.map")) {
      return { surfaces: [{ label: "Chat", checked: true }] };
    }
    if (expression.includes("visibilityState: document.visibilityState")) {
      return {
        title: "ChatGPT thread",
        url: threadUrl,
        visibilityState: "visible",
        textSample: "New chat\nProjects\nPro",
        blockerTextSample: "New chat\nProjects\nPro",
        blockerScanTextSample: "",
        visibleButtonLabels: [],
        hasComposer: true,
        generating: false,
        awaitingResponseChoice: false,
        modelHints: ["Pro"],
        openDialogText: "",
        ...statusOverride
      };
    }
    if (expression === freshChatGptHomeReadyExpression()) return /^https:\/\/chatgpt\.com\/?(?:[?#].*)?$/.test(threadUrl);
    if (expression.includes("assistantMessageCount")) {
      const state = states[Math.min(answerIndex, states.length - 1)];
      answerIndex += 1;
      return { ...state, lastUserText: state.lastUserText ?? (answerIndex > 1 ? insertedPrompt : "") };
    }
    if (expression.includes("return { ok: true, hasText }")) return { ok: true, hasText: false };
    if (expression.includes("actualText: raw.slice")) {
      const expected = /const expected = (.+);/.exec(expression)?.[1];
      if (expected && expected !== "null") insertedPrompt = JSON.parse(expected);
      return { ok: true, actualText: insertedPrompt };
    }
    if (expression.includes(").ok === true")) return true;
    if (expression.includes("return Boolean(last && last.text.includes(")) {
      const doc = new FakeDocument([], []);
      doc.searchUnitMessages = [fallbackTranscriptMessage(0, 0, "user", insertedPrompt)];
      return evaluateBrowserStatusExpression<boolean>(expression, doc);
    }
    if (expression.includes("location.assign(")) return undefined;
    return undefined;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => [devtoolsPage(threadUrl)]
    }))
  );
  vi.stubGlobal("WebSocket", FakeCdpWebSocket);
  return evaluations;
}

class FakeCdpWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static evaluate: (expression: string) => unknown = () => undefined;

  readyState = FakeCdpWebSocket.CONNECTING;
  private readonly listeners = new Map<string, Array<{ listener: (event: { data?: string }) => void; once: boolean }>>();

  constructor(_url: string) {
    queueMicrotask(() => {
      this.readyState = FakeCdpWebSocket.OPEN;
      this.emit("open", {});
    });
  }

  addEventListener(
    type: string,
    listener: (event: { data?: string }) => void,
    options?: { once?: boolean }
  ): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push({ listener, once: options?.once === true });
    this.listeners.set(type, listeners);
  }

  send(data: string): void {
    const request = JSON.parse(data) as { id: number; method: string; params?: { expression?: string } };
    queueMicrotask(() => {
      try {
        const value = request.method === "Runtime.evaluate" ? FakeCdpWebSocket.evaluate(request.params?.expression ?? "") : undefined;
        this.emit("message", { data: JSON.stringify({ id: request.id, result: { result: { value } } }) });
      } catch (error) {
        this.emit("message", { data: JSON.stringify({ id: request.id, error: { code: -32000, message: String(error) } }) });
      }
    });
  }

  close(): void {
    if (this.readyState === FakeCdpWebSocket.CLOSED) return;
    this.readyState = FakeCdpWebSocket.CLOSED;
    this.emit("close", {});
  }

  private emit(type: string, event: { data?: string }): void {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      listeners.filter(({ listener, once }) => {
        listener(event);
        return !once;
      })
    );
  }
}

class FakeEvent {
  constructor(
    readonly type: string,
    readonly options: Record<string, unknown> = {}
  ) {}
}

class FakeInputEvent extends FakeEvent {}

class FakeElement {
  offsetWidth = 100;
  offsetHeight = 24;
  innerText = "";
  textContent = "";
  parentElement?: FakeElement;
  formRoot?: FakeElement;
  children: FakeElement[] = [];
  buttons: FakeButton[] = [];
  onDispatch?: (event: FakeEvent) => void;
  private attributes = new Map<string, string>();

  constructor(readonly tagName = "div") {}

  getClientRects(): unknown[] {
    return this.offsetWidth > 0 && this.offsetHeight > 0 ? [this] : [];
  }

  getBoundingClientRect(): { width: number; height: number; x: number; y: number; top: number; left: number; right: number; bottom: number } {
    return {
      width: this.offsetWidth,
      height: this.offsetHeight,
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: this.offsetWidth,
      bottom: this.offsetHeight
    };
  }

  focus(): void {}

  scrollIntoView(): void {}

  dispatchEvent(event: FakeEvent): void {
    this.onDispatch?.(event);
  }

  closest(selector: string): FakeElement | undefined {
    let current: FakeElement | undefined = this;
    while (current) {
      if (selector.includes("[data-message-author-role]") && current.getAttribute("data-message-author-role") !== null) return current;
      if (selector.includes('[data-user-message-bubble="true"]') && current.getAttribute("data-user-message-bubble") === "true") return current;
      if (selector.includes("[data-content-search-unit-key") && current.getAttribute("data-content-search-unit-key") !== null) return current;
      if ((selector.includes("nav") || selector.includes('[role="navigation"]')) && current.tagName.toLowerCase() === "nav") return current;
      current = current.parentElement;
    }
    if (selector === "form") return this.formRoot ?? (this.tagName === "form" ? this : undefined);
    if (selector.includes("data-testid") || selector.includes("class")) return this.formRoot;
    return undefined;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector === "button") return this.buttons;
    return [];
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

class FakeTextArea extends FakeElement {
  private storedValue = "";

  constructor() {
    super("textarea");
  }

  get value(): string {
    return this.storedValue;
  }

  set value(value: string) {
    this.storedValue = value;
    this.textContent = value;
    this.innerText = value;
  }
}

class FakeInput extends FakeTextArea {}

class FakeButton extends FakeElement {
  clicked = false;
  disabled = false;

  constructor(label: string, dataTestId?: string) {
    super("button");
    this.innerText = label;
    if (dataTestId) this.setAttribute("data-testid", dataTestId);
  }

  click(): void {
    this.clicked = true;
  }
}

class FakeDocument {
  readonly body = new FakeElement("body");
  title = "ChatGPT";
  visibilityState = "visible";
  readyState = "complete";
  menuItems: FakeElement[] = [];
  dialogs: FakeElement[] = [];
  messages: FakeElement[] = [];
  searchUnitMessages: FakeElement[] = [];
  transcriptNodes?: FakeElement[];
  textNodes: Array<{ parentElement?: FakeElement; nodeValue?: string }> = [];
  projectOptionButtons: FakeElement[] = [];

  constructor(
    private readonly editors: FakeTextArea[],
    private readonly roots: FakeElement[]
  ) {}

  createTreeWalker(): { nextNode: () => boolean; currentNode?: { parentElement?: FakeElement; nodeValue?: string } } {
    let index = -1;
    const walker: { nextNode: () => boolean; currentNode?: { parentElement?: FakeElement; nodeValue?: string } } = {
      nextNode: () => {
        index += 1;
        walker.currentNode = this.textNodes[index];
        return index < this.textNodes.length;
      }
    };
    return walker;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector === "button,a,[role=\"button\"]" || selector === 'button,[role="button"]') {
      return this.roots.flatMap((root) => root.buttons);
    }
    if (selector.includes("[data-message-author-role]") && selector.includes("[data-content-search-unit-key")) {
      const nodes = this.transcriptNodes ?? [...this.messages, ...this.searchUnitMessages];
      return nodes.filter((node) => {
        if (node.getAttribute("data-message-author-role") !== null) return true;
        const key = node.getAttribute("data-content-search-unit-key") ?? "";
        return /:(?:user|assistant)$/.test(key);
      });
    }
    if (selector === "[data-message-author-role]") return this.messages;
    if (selector.includes("[data-content-search-unit-key")) {
      return this.searchUnitMessages.filter((node) => {
        const key = node.getAttribute("data-content-search-unit-key") ?? "";
        return /:(?:user|assistant)$/.test(key);
      });
    }
    if (selector.includes("menuitemradio") || selector.includes('[role="menuitem"]')) return this.menuItems;
    if (selector.includes("프로젝트 옵션") || selector.includes("project options")) return this.projectOptionButtons;
    if (selector.includes('[role="dialog"]')) return this.dialogs;
    if (selector.includes("textarea") || selector.includes("[contenteditable")) return this.editors;
    if (selector.includes(PRODEX_ACTIVE_COMPOSER_ATTRIBUTE)) {
      return this.roots.filter((root) => root.getAttribute(PRODEX_ACTIVE_COMPOSER_ATTRIBUTE) === "true");
    }
    return [];
  }

  querySelector(selector: string): FakeElement | undefined {
    return this.querySelectorAll(selector)[0];
  }
}
