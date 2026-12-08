import { afterEach, describe, expect, it, vi } from "vitest";

import { CHATGPT_NON_TEXT_ANSWER_NOTE, sendChatGptPrompt } from "../src/chatgpt-browser.js";

// Measured on WSL (2026-12-04 and 2026-12-07): a follow-up into a conversation
// with two earlier turns rendered both of them before the send, so prodex read a
// baseline of two assistant messages. After submit ChatGPT unmounted the oldest
// turn: the page showed one assistant message while the answer was written and
// two once it was done, never more than the baseline. The send compared counts
// with that baseline, so it never saw the finished answer and held the browser
// for its whole budget; `recover`, which has no baseline, returned the answer
// at once.

const thread = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

type AnswerRead = {
  answer: string;
  assistantMessageCount: number;
  userMessageCount: number;
  generating: boolean;
  nonTextAnswer?: boolean;
  answerRenderFailed?: boolean;
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a follow-up whose oldest turn ChatGPT unmounts after submit", () => {
  it("returns the finished answer", async () => {
    install((read) => read <= 3
      ? { answer: "", assistantMessageCount: 1, userMessageCount: 2, generating: true }
      : { answer: "the finished answer", assistantMessageCount: 2, userMessageCount: 2, generating: false });
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "follow-up question", targetUrl: thread, timeoutMs: 120_000 }), 130_000);
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({ answer: "the finished answer", requestVerified: true });
    expect(result.value?.warnings.join("\n")).not.toMatch(/answer_incomplete/);
  });

  it("salvages the partial answer when the budget ends while it is still written", async () => {
    install(() => ({ answer: "a partial answer so far", assistantMessageCount: 1, userMessageCount: 2, generating: true }));
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "follow-up question", targetUrl: thread, timeoutMs: 10_000 }), 30_000);
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({ answer: "a partial answer so far", requestVerified: true });
    expect(result.value?.warnings.join("\n")).toMatch(/^answer_incomplete:/m);
  });

  it("settles a turn that answered with an image", async () => {
    install(() => ({ answer: "", assistantMessageCount: 1, userMessageCount: 2, generating: false, nonTextAnswer: true }));
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "follow-up question", targetUrl: thread, timeoutMs: 120_000 }), 130_000);
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({ answer: CHATGPT_NON_TEXT_ANSWER_NOTE, requestVerified: true });
  });

  it("stops as answer_render_failed when the page cannot draw the answer", async () => {
    install(() => ({ answer: "This response couldn’t load", assistantMessageCount: 2, userMessageCount: 2, generating: false, answerRenderFailed: true }));
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "follow-up question", targetUrl: thread, timeoutMs: 120_000 }), 130_000);
    expect(result.error?.blocker).toMatchObject({ code: "answer_render_failed" });
  });

  it("keeps waiting while this request's turn has no answer yet", async () => {
    install(() => ({ answer: "", assistantMessageCount: 1, userMessageCount: 2, generating: false }));
    const result = await settle(sendChatGptPrompt({ port: 19333, prompt: "follow-up question", targetUrl: thread, timeoutMs: 10_000 }), 30_000);
    expect(result.value).toBeUndefined();
    expect(result.error?.message).toMatch(/^Timed out after 10s/);
  });
});

async function settle<T>(promise: Promise<T>, advanceMs: number): Promise<{ value?: T; error?: any }> {
  const settled = promise.then((value) => ({ value }), (error) => ({ error }));
  await vi.advanceTimersByTimeAsync(advanceMs);
  return settled;
}

// A visible, idle tab on an existing conversation whose two earlier turns are
// rendered. After the prompt is submitted, `afterSubmit` gives the page's
// answer state for each read, counted from 1; the last user turn is always this
// request.
function install(afterSubmit: (read: number) => AnswerRead) {
  vi.useFakeTimers();
  const fixture = { submissions: 0, prompt: "", reads: 0 };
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
        if (request.method === "Input.dispatchKeyEvent" && request.params?.key === "Enter" && request.params?.type === "keyDown") fixture.submissions += 1;
        let value: unknown;
        if (request.method === "Runtime.evaluate") {
          const expression = request.params.expression as string;
          if (expression === "document.visibilityState") value = "visible";
          else if (expression.includes("visibilityState: document.visibilityState")) value = {
            title: "ChatGPT", url: thread, visibilityState: "visible", textSample: "New chat\nProjects\nPro",
            blockerTextSample: "", blockerScanTextSample: "", visibleButtonLabels: [], hasComposer: true, generating: false, modelHints: ["Pro"]
          };
          else if (expression.includes("const surfaces = buttons.map")) value = { surfaces: [{ label: "Chat", checked: true }] };
          else if (expression.includes("assistantMessageCount")) {
            const page = fixture.submissions
              ? { ...afterSubmit(++fixture.reads), lastUserText: fixture.prompt }
              : { answer: "an earlier answer", assistantMessageCount: 2, userMessageCount: 2, generating: false, lastUserText: "an earlier question" };
            value = { title: "ChatGPT", url: thread, modelHints: ["Pro"], textSample: "", blockerTextSample: "", visibleButtonLabels: [], ...page };
          }
          else if (expression.includes("actualText: raw.slice")) {
            const expected = /const expected = (.+);/.exec(expression)?.[1];
            if (expected && expected !== "null") fixture.prompt = JSON.parse(expected);
            value = { ok: true, actualText: fixture.prompt };
          }
          else if (expression.includes("return { ok: true, hasText }")) value = { ok: true, hasText: false };
          else if (expression.includes(").ok === true")) value = true;
          else if (expression.includes('chatMessageNodes().filter((message) => message.role === "user")')) value = fixture.submissions > 0;
        }
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: request.id, result: { result: { value } } }) }));
      });
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }
  vi.stubGlobal("WebSocket", Socket);
  return fixture;
}
