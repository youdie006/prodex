import { afterEach, describe, expect, it, vi } from "vitest";

import { chatGptProUsageNoticeAcknowledgeExpression, detectChatGptBlocker, sendChatGptPrompt } from "../src/chatgpt-browser.js";

// Measured on WSL (2026-12-15): with Pro selected, pressing Enter did not post
// the prompt. ChatGPT opened a modal instead and held the prompt until it was
// acknowledged:
//   heading   "Pro consumes usage faster"
//   paragraph "Pro thinks more to help with challenging tasks, so you may reach
//              your usage limit sooner."
//   buttons   "Adjust effort", "Got it", "Close dialog"
// The acceptance poll read "usage limit" in that warning and stopped the send as
// usage_limit 14 s after submit, with no limit reached and the prompt unsent.
// Pressing "Got it" afterwards posted the held prompt.

const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const NOTICE_TEXT = "Pro consumes usage faster\nPro consumes usage faster\nPro thinks more to help with challenging tasks, so you may reach your usage limit sooner.\nAdjust effort\nGot it\nClose dialog";

// Measured on the MacBook M4 (2026-12-16), whose ChatGPT renders in Korean:
// the same notice, translated. 0.40.65 stopped the send as usage_limit 6 s
// after Enter, because "사용 한도" (usage limit) is in it and only the English
// wording was set aside, and it could not press the Korean "Got it" either.
//   heading   "Pro는 사용 한도를 더 빠르게 소진합니다"
//   paragraph "Pro는 어려운 작업을 도와주기 위해 더 많이 생각하므로 사용 한도에 더 빨리
//              도달할 수 있습니다."
//   buttons   "추론 수준 조정", "알겠습니다", "대화 상자 닫기"
const KOREAN_NOTICE_TEXT =
  "Pro는 사용 한도를 더 빠르게 소진합니다\nPro는 사용 한도를 더 빠르게 소진합니다\nPro는 어려운 작업을 도와주기 위해 더 많이 생각하므로 사용 한도에 더 빨리 도달할 수 있습니다.\n추론 수준 조정\n알겠습니다\n대화 상자 닫기";
const KOREAN_NOTICE_BUTTONS = ["추론 수준 조정", "알겠습니다", "대화 상자 닫기"];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as { document?: unknown }).document;
});

// Runs the acknowledge expression against one open dialog and reports which
// buttons it pressed.
function acknowledgeIn(dialogText: string, buttonLabels: string[]): { result: string; pressed: string[] } {
  const pressed: string[] = [];
  const buttons = buttonLabels.map((label) => ({ innerText: label, click: () => pressed.push(label) }));
  (globalThis as { document?: unknown }).document = {
    querySelectorAll: (selector: string) => (selector.includes("dialog") ? [{ innerText: dialogText, querySelectorAll: () => buttons }] : [])
  };
  const result = (0, eval)(chatGptProUsageNoticeAcknowledgeExpression()) as string;
  return { result, pressed };
}

describe("the Pro usage notice", () => {
  it("is not a usage limit", () => {
    expect(detectChatGptBlocker(NOTICE_TEXT, ["Adjust effort", "Got it", "Close dialog"])).toBeUndefined();
  });

  it("leaves a reached limit detected", () => {
    expect(detectChatGptBlocker("You've reached your usage limit for Pro. Your limit resets at 4:00 PM.")).toMatchObject({ code: "usage_limit" });
    expect(detectChatGptBlocker(`${NOTICE_TEXT}\nYou've hit your usage limit.`)).toMatchObject({ code: "usage_limit" });
  });

  it("is not a usage limit in Korean either", () => {
    expect(detectChatGptBlocker(KOREAN_NOTICE_TEXT, KOREAN_NOTICE_BUTTONS)).toBeUndefined();
  });

  it("leaves a reached limit detected next to the Korean notice", () => {
    expect(detectChatGptBlocker(`${KOREAN_NOTICE_TEXT}\n사용 한도에 도달했습니다.`)).toMatchObject({ code: "usage_limit" });
  });

  it("is pressed through its own acknowledge button, in English or Korean", () => {
    expect(acknowledgeIn(NOTICE_TEXT, ["Adjust effort", "Got it", "Close dialog"])).toEqual({ result: "acknowledged", pressed: ["Got it"] });
    expect(acknowledgeIn(KOREAN_NOTICE_TEXT, KOREAN_NOTICE_BUTTONS)).toEqual({ result: "acknowledged", pressed: ["알겠습니다"] });
  });

  it("leaves any other dialog alone", () => {
    expect(acknowledgeIn("Share link\nCopy link\n알겠습니다", ["Copy link", "알겠습니다"])).toEqual({ result: "absent", pressed: [] });
  });

  it("is acknowledged when it holds the prompt, and the send completes", async () => {
    const fixture = install();
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "a Pro question", targetUrl: thread, timeoutMs: 120_000 }), 130_000);
    expect(result.error).toBeUndefined();
    expect(fixture.acknowledged).toBe(1);
    expect(result.value).toMatchObject({ answer: "the finished answer", requestVerified: true });
    expect(result.value?.warnings.join("\n")).toMatch(/^pro_usage_notice_acknowledged: /m);
  });

  // Measured 2026-12-15 20:17-20:22 UTC on the WSL host: right after ChatGPT
  // shipped a new web build, the watchdog's round trip on a freshly loaded tab
  // waited its whole 5 minutes for the prompt to post and stopped as
  // prompt_acceptance_unconfirmed, with the notice open afterwards. The check
  // right after Enter runs once; a notice that opens later was never pressed.
  it("is acknowledged when it opens after the check right after Enter", async () => {
    const fixture = install(3);
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "a Pro question", targetUrl: thread, timeoutMs: 120_000 }), 130_000);
    expect(result.error).toBeUndefined();
    expect(fixture.acknowledged).toBe(1);
    expect(result.value).toMatchObject({ answer: "the finished answer", requestVerified: true });
    expect(result.value?.warnings.filter((w: string) => w.startsWith("pro_usage_notice_acknowledged:"))).toHaveLength(1);
  });
});

async function settle<T>(promise: Promise<T>, advanceMs: number): Promise<{ value?: T; error?: any }> {
  const settled = promise.then((value) => ({ value }), (error) => ({ error }));
  await vi.advanceTimersByTimeAsync(advanceMs);
  return settled;
}

// A visible, idle tab on an existing conversation. Enter opens the notice and
// holds the prompt; pressing the notice's "Got it" posts it, and the answer is
// finished from the third read after that.
function install(noticeAfterReads = 0) {
  vi.useFakeTimers();
  const fixture = { submissions: 0, noticeOpen: false, noticePending: false, readsWhilePending: 0, posted: false, acknowledged: 0, prompt: "", reads: 0 };
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => [{ id: "a", type: "page", title: "ChatGPT", url: thread, webSocketDebuggerUrl: "ws://fake/a" }]
  })));
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    constructor() {
      super();
      queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event("open")); });
    }
    send(raw: string) {
      const request = JSON.parse(raw);
      queueMicrotask(() => {
        if (request.method === "Input.dispatchKeyEvent" && request.params?.key === "Enter" && request.params?.type === "keyDown") {
          fixture.submissions += 1;
          if (!fixture.posted) {
            if (noticeAfterReads === 0) fixture.noticeOpen = true;
            else fixture.noticePending = true;
          }
        }
        let value: unknown;
        if (request.method === "Runtime.evaluate") {
          const expression = request.params.expression as string;
          const noticeSample = fixture.noticeOpen ? NOTICE_TEXT : "";
          if (expression === "document.visibilityState") value = "visible";
          else if (expression.includes("visibilityState: document.visibilityState")) value = {
            title: "ChatGPT", url: thread, visibilityState: "visible", textSample: "New chat\nProjects\nPro",
            blockerTextSample: noticeSample, blockerScanTextSample: noticeSample, visibleButtonLabels: [], hasComposer: true, generating: false, modelHints: ["Pro"]
          };
          else if (expression.includes("const surfaces = buttons.map")) value = { surfaces: [{ label: "Chat", checked: true }] };
          else if (expression.includes("consumes usage faster")) {
            if (fixture.noticeOpen) {
              fixture.noticeOpen = false;
              fixture.posted = true;
              fixture.acknowledged += 1;
              value = "acknowledged";
            } else value = "absent";
          }
          else if (expression.includes("assistantMessageCount")) {
            if (fixture.noticePending && ++fixture.readsWhilePending >= noticeAfterReads) {
              fixture.noticePending = false;
              fixture.noticeOpen = true;
            }
            const page = fixture.posted
              ? (++fixture.reads <= 2
                ? { answer: "", assistantMessageCount: 1, userMessageCount: 2, generating: true }
                : { answer: "the finished answer", assistantMessageCount: 2, userMessageCount: 2, generating: false })
              : { answer: "an earlier answer", assistantMessageCount: 1, userMessageCount: 1, generating: false };
            const lastUserText = fixture.posted ? fixture.prompt : "an earlier question";
            value = { title: "ChatGPT", url: thread, modelHints: ["Pro"], textSample: "", blockerTextSample: noticeSample, blockerScanTextSample: noticeSample, visibleButtonLabels: [], lastUserText, ...page };
          }
          else if (expression.includes("actualText: raw.slice")) {
            const expected = /const expected = (.+);/.exec(expression)?.[1];
            if (expected && expected !== "null") fixture.prompt = JSON.parse(expected);
            value = { ok: true, actualText: fixture.prompt };
          }
          else if (expression.includes("No enabled submit button")) value = { ok: false, reason: "No enabled submit button" };
          else if (expression.includes("return { ok: true, hasText }")) value = { ok: true, hasText: !fixture.posted };
          else if (expression.includes(").ok === true")) value = true;
          else if (expression.includes('chatMessageNodes().filter((message) => message.role === "user")')) value = fixture.posted;
          else if (expression.includes("return Boolean(last && last.text.includes(")) value = fixture.posted;
        }
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: request.id, result: { result: { value } } }) }));
      });
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }
  vi.stubGlobal("WebSocket", Socket);
  return fixture;
}
