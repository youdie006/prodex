import vm from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import { answerExpression, detectChatGptPageBlocker, sendChatGptPrompt, statusExpression } from "../src/chatgpt-browser.js";

// The page-blocker scan reads visible page text, so everything ChatGPT shows that
// the user or the model wrote has to be left out of it. Every element chain below
// was read from live pages on 2026-12-24 (attribute names only). With a prompt that
// contains "권한" (permission), 0.40.67 stopped its own new-chat send as
// permission_required 1 s after submit, first on the freshly sent bubble, then on the
// title button, which showed the whole prompt for about 4 s.

const PROMPT = "one-time smoke test about the word 권한. Reply exactly: OK [prodex-request:0123456789abcdef0123456789abcdef]";

class El {
  offsetWidth = 10;
  offsetHeight = 10;
  parentElement: El | null = null;
  constructor(readonly tag: string, readonly attrs: Record<string, string> = {}, readonly text = "") {}
  get innerText(): string { return this.text; }
  get textContent(): string { return this.text; }
  getClientRects(): unknown[] { return [1]; }
  getBoundingClientRect() { return { width: 10, height: 10, x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10 }; }
  getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
  querySelector(): null { return null; }
  querySelectorAll(): El[] { return []; }
  private is(compound: string): boolean {
    const parts = /^([a-z0-9]*)((?:\[[^\]]+\])*)$/i.exec(compound);
    if (!parts || (!parts[1] && !parts[2])) return false;
    if (parts[1] && parts[1].toLowerCase() !== this.tag) return false;
    return [...parts[2]!.matchAll(/\[([a-z-]+)(?:([*^]?)="([^"]*)")?\]/gi)].every(([, name, op, value]) => {
      const own = this.attrs[name!];
      if (own === undefined) return false;
      return value === undefined || (op === "*" ? own.includes(value) : op === "^" ? own.startsWith(value) : own === value);
    });
  }
  private matches(selector: string): boolean {
    return selector.split(",").some((one) => {
      const compounds = one.trim().split(/\s+/);
      if (!this.is(compounds.pop()!)) return false;
      let up = this.parentElement;
      for (const compound of compounds.reverse()) {
        while (up && !up.is(compound)) up = up.parentElement;
        if (!up) return false;
        up = up.parentElement;
      }
      return true;
    });
  }
  closest(selector: string): El | null {
    for (let el: El | null = this; el; el = el.parentElement) if (el.matches(selector)) return el;
    return null;
  }
}

/** Builds outermost-first chains and returns the innermost element. */
function chain(...elements: El[]): El {
  elements.reduce((parent, child) => ((child.parentElement = parent), child));
  return elements.at(-1)!;
}

type Scan = Parameters<typeof detectChatGptPageBlocker>[0];

function read(expression: string, title: string, elements: El[]): Scan {
  const body = new El("body");
  for (const el of elements) {
    let top = el;
    while (top.parentElement) top = top.parentElement;
    if (top !== body) top.parentElement = body;
  }
  const document = {
    title,
    body,
    documentElement: body,
    visibilityState: "visible",
    createTreeWalker: () => {
      let index = -1;
      const walker: { currentNode?: unknown; nextNode: () => boolean } = {
        nextNode: () => {
          index += 1;
          const el = elements[index];
          walker.currentNode = el && { parentElement: el, nodeValue: el.text };
          return index < elements.length;
        }
      };
      return walker;
    },
    querySelector: () => null,
    querySelectorAll: (selector: string) =>
      /^button\b/.test(selector) ? elements.flatMap((el) => el.closest("button") ?? []).filter((el, i, all) => all.indexOf(el) === i) : []
  };
  const window = { getComputedStyle: () => ({ display: "block", visibility: "visible" }) };
  return vm.runInNewContext(expression, {
    document,
    window,
    getComputedStyle: window.getComputedStyle,
    location: { href: "https://chatgpt.com/c/x", pathname: "/c/x" },
    NodeFilter: { SHOW_TEXT: 4 },
    Node: { DOCUMENT_POSITION_FOLLOWING: 4 },
    HTMLElement: El
  }) as Scan;
}

const button = (attrs: Record<string, string>, text: string, ...outer: El[]): El => chain(...outer, new El("button", attrs, text), new El("span", {}, text));
const titleBar = (): El => new El("header", { "data-app-shell-titlebar": "" });

const USER_OR_MODEL_TEXT: Array<[string, string, () => El]> = [
  ["the freshly sent prompt, before its turn has any markup", "ChatGPT", () =>
    chain(new El("div", { "data-thread-user-message-navigation-content": "" }), new El("div", { "data-message-send-animating": "" }), new El("div", { "data-user-message-bubble": "true" }), new El("span", {}, PROMPT))],
  ["the title button of a saved chat, showing the sent prompt", PROMPT, () => button({ "data-chat-title-menu": "" }, PROMPT, titleBar())],
  ["a title that changed before document.title did", "ChatGPT", () => button({ "data-chat-title-menu": "" }, "권한 상속 검토", titleBar())],
  ["a project's name on its home page", "ChatGPT - 계정 인증 앱", () => button({}, "계정 인증 앱", new El("h1"))],
  ["a mail or issue title on a home page suggestion card", "ChatGPT", () => button({ "data-dismissible": "", "data-composer-mode": "" }, "Reply to: Verify your account")],
  ["the screen-reader copy of what the model just wrote", "Chat", () =>
    chain(new El("div", { "data-turn-transcript": "" }), new El("span", { "data-thread-find-skip": "", "aria-live": "polite", role: "status" }, "Response complete: the usage limit of each tier and its rate limit"))],
  ["the title of a running activity", "Chat", () => chain(new El("span", { "data-activity-text-slot": "" }), new El("span", { "data-activity-title": "" }, "권한 구조 검토 중"))],
  ["the header line over the finished steps", "Chat", () => button({ "data-turn-disclosure-button": "", "aria-expanded": "false" }, "권한 구조를 검토함")]
];

const REAL_BLOCKERS: Array<[string, string, () => El[], string]> = [
  ["a verification dialog", "Chat", () => [chain(new El("div", { role: "dialog" }), new El("h2", {}, "Additional verification required"))], "permission_required"],
  ["a limit notice in an ordinary live region", "Chat", () => [chain(new El("div", { role: "status", "aria-live": "polite" }), new El("span", {}, "You've reached your usage limit"))], "usage_limit"],
  ["a limit notice inside the turn", "Chat", () => [chain(new El("div", { "data-turn-transcript": "" }), new El("div", {}, "You've reached the message limit"))], "usage_limit"],
  ["a notice button", "Chat", () => [button({}, "Verify your account")], "permission_required"],
  ["a challenge page titled like its only button", "Verify you are human", () => [button({}, "Verify you are human")], "cloudflare_check"],
  ["logged-out controls in the title bar", "ChatGPT", () => [button({}, "Log in", titleBar()), button({}, "Sign up", titleBar())], "login_required"]
];

describe.each([["statusExpression", statusExpression], ["answerExpression", answerExpression]])("the blocker scan of %s", (_name, expression) => {
  it.each(USER_OR_MODEL_TEXT)("does not read %s", (_what, title, element) => {
    expect(detectChatGptPageBlocker(read(expression(), title, [element()]))).toBeUndefined();
  });

  it.each(REAL_BLOCKERS)("still finds %s, next to all of that text", (_what, title, elements, code) => {
    const noise = USER_OR_MODEL_TEXT.map(([, , element]) => element());
    expect(detectChatGptPageBlocker(read(expression(), title, [...noise, ...elements()]))?.code).toBe(code);
  });
});

// The scan cannot know every place where ChatGPT will show such text next, and one
// matching read used to end the wait although ChatGPT was visibly answering.
describe("a blocker match while ChatGPT is answering", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does not stop the send when it goes away", async () => {
    install({ matchingReads: 25, generatingWhileMatching: true });
    const { value, error } = await settle(send(), 120_000);
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ answer: "the finished answer", requestVerified: true });
  });

  it("stops the send once it has stood for half a minute", async () => {
    const page = install({ matchingReads: Number.POSITIVE_INFINITY, generatingWhileMatching: true });
    const { error } = await settle(send(), 120_000);
    expect(error?.blocker).toMatchObject({ code: "permission_required", thread: THREAD });
    expect(page.secondsUntilStop()).toBeGreaterThanOrEqual(30);
    expect(page.secondsUntilStop()).toBeLessThan(45);
  });

  it("stops the send at once when ChatGPT is not answering", async () => {
    const page = install({ matchingReads: Number.POSITIVE_INFINITY, generatingWhileMatching: false });
    const { error } = await settle(send(), 120_000);
    expect(error?.blocker?.code).toBe("permission_required");
    expect(page.secondsUntilStop()).toBeLessThan(5);
  });
});

const THREAD = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function send() {
  return sendChatGptPrompt({ port: 19333, prompt: "a question", targetUrl: THREAD, timeoutMs: 110_000 });
}

async function settle<T>(promise: Promise<T>, advanceMs: number): Promise<{ value?: T; error?: any }> {
  const settled = promise.then((value) => ({ value }), (error) => ({ error }));
  await vi.advanceTimersByTimeAsync(advanceMs);
  return settled;
}

// A visible, idle tab on an existing conversation. Enter posts the prompt; for the next
// `matchingReads` reads the page text holds a phrase of the permission rule.
function install(options: { matchingReads: number; generatingWhileMatching: boolean }) {
  vi.useFakeTimers();
  const page = { posted: false, prompt: "", reads: 0, postedAt: 0, lastReadAt: 0, secondsUntilStop: () => (page.lastReadAt - page.postedAt) / 1000 };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => [{ id: "a", type: "page", title: "ChatGPT", url: THREAD, webSocketDebuggerUrl: "ws://fake/a" }] })));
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
        if (request.method === "Input.dispatchKeyEvent" && request.params?.key === "Enter" && request.params?.type === "keyDown" && !page.posted) {
          page.posted = true;
          page.postedAt = Date.now();
        }
        let value: unknown;
        if (request.method === "Runtime.evaluate") {
          const expression = request.params.expression as string;
          const idle = { title: "Chat", url: THREAD, textSample: "New chat\nProjects\nPro", blockerTextSample: "", blockerScanTextSample: "", visibleButtonLabels: [], modelHints: ["Pro"] };
          if (expression === "document.visibilityState") value = "visible";
          else if (expression.includes("visibilityState: document.visibilityState")) value = { ...idle, visibilityState: "visible", hasComposer: true, generating: false };
          else if (expression.includes("const surfaces = buttons.map")) value = { surfaces: [{ label: "Chat", checked: true }] };
          else if (expression.includes("consumes usage faster")) value = "absent";
          else if (expression.includes("assistantMessageCount")) {
            if (!page.posted) value = { ...idle, answer: "an earlier answer", assistantMessageCount: 1, userMessageCount: 1, generating: false, lastUserText: "an earlier question" };
            else {
              page.reads += 1;
              page.lastReadAt = Date.now();
              const matching = page.reads <= options.matchingReads;
              value = matching
                ? { ...idle, blockerScanTextSample: "권한 구조 검토 중", answer: "", assistantMessageCount: 1, userMessageCount: 2, generating: options.generatingWhileMatching, lastUserText: page.prompt }
                : { ...idle, answer: "the finished answer", assistantMessageCount: 2, userMessageCount: 2, generating: false, lastUserText: page.prompt };
            }
          } else if (expression.includes("actualText: raw.slice")) {
            const expected = /const expected = (.+);/.exec(expression)?.[1];
            if (expected && expected !== "null") page.prompt = JSON.parse(expected);
            value = { ok: true, actualText: page.prompt };
          } else if (expression.includes("No enabled submit button")) value = { ok: false, reason: "No enabled submit button" };
          else if (expression.includes("return { ok: true, hasText }")) value = { ok: true, hasText: !page.posted };
          else if (expression.includes(").ok === true")) value = true;
          else if (expression.includes('chatMessageNodes().filter((message) => message.role === "user")')) value = page.posted;
        }
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: request.id, result: { result: { value } } }) }));
      });
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }
  vi.stubGlobal("WebSocket", Socket);
  return page;
}
