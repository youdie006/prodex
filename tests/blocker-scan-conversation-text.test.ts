import vm from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  answerExpression,
  detectChatGptBlocker,
  detectChatGptPageBlocker,
  getChatGptBrowserStatus,
  inferLoggedInLikely,
  recoverChatGptAnswerFromThread,
  sendChatGptPrompt,
  statusExpression
} from "../src/chatgpt-browser.js";

// The page-blocker scan reads visible page text, so everything ChatGPT shows that
// the user or the model wrote has to be left out of it. Every element chain below
// was read from live pages on 2026-12-24 (attribute names only). With a prompt that
// contains "권한" (permission), 0.40.67 stopped its own new-chat send as
// permission_required 1 s after submit, first on the freshly sent bubble, then on the
// title button, which showed the whole prompt for about 4 s.

const PROMPT = "What does 접근 권한이 필요합니다 mean? Reply exactly: OK [prodex-request:0123456789abcdef0123456789abcdef]";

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
  within(selector: string): boolean {
    return this.matches(selector);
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
      /^button\b/.test(selector) ? elements.flatMap((el) => { const control = el.closest("button,a"); return control?.within(selector) ? [control] : []; }).filter((el, i, all) => all.indexOf(el) === i) : []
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
const link = (text: string, ...outer: El[]): El => chain(...outer, new El("a", { href: "/auth/login" }, text), new El("span", {}, text));
const titleBar = (): El => new El("header", { "data-app-shell-titlebar": "" });

const USER_OR_MODEL_TEXT: Array<[string, string, () => El]> = [
  ["the freshly sent prompt, before its turn has any markup", "ChatGPT", () =>
    chain(new El("div", { "data-thread-user-message-navigation-content": "" }), new El("div", { "data-message-send-animating": "" }), new El("div", { "data-user-message-bubble": "true" }), new El("span", {}, PROMPT))],
  ["the title button of a saved chat, showing the sent prompt", PROMPT, () => button({ "data-chat-title-menu": "" }, PROMPT, titleBar())],
  ["a title menu outside the title bar", "ChatGPT", () => button({ "data-chat-title-menu": "" }, "권한이 없는 계정 정리")],
  ["a plain title that changed before document.title did", "ChatGPT", () => chain(titleBar(), new El("span", {}, "권한이 없는 계정 정리"))],
  ["a project's name on its home page", "ChatGPT - 계정 인증 앱", () => button({}, "계정 인증 앱", new El("h1"))],
  ["a mail or issue title on a home page suggestion card", "ChatGPT", () => button({ "data-dismissible": "", "data-composer-mode": "" }, "Reply to: Verify your account")],
  ["the screen-reader copy of what the model just wrote", "Chat", () =>
    chain(new El("div", { "data-turn-transcript": "" }), new El("span", { "data-thread-find-skip": "", "aria-live": "polite", role: "status" }, "Response complete: the usage limit of each tier and its rate limit"))],
  ["the title of a running activity", "Chat", () => chain(new El("span", { "data-activity-text-slot": "" }), new El("span", { "data-activity-title": "" }, "권한이 필요한 화면 검토 중"))],
  ["the title of a running step in the newer row", "Chat", () => chain(new El("div", { "data-live-response-surface": "" }), new El("span", { "data-d-component": "Text" }, "권한이 필요한 화면 검토 중"))],
  ["a file attached to a sent message", "Chat", () =>
    button({ "aria-label": "captcha 권한정책.md" }, "captcha 권한정책.md", new El("div", { "data-chatgpt-search-unit-key": "x:user" }))],
  ["a file waiting in the composer", "Chat", () => button({ "aria-label": "Remove 계정 인증.pdf" }, "계정 인증.pdf", new El("form"), new El("div", { "data-composer-attachments": "" }))],
  ["the header line over the finished steps", "Chat", () => button({ "data-turn-disclosure-button": "", "aria-expanded": "false" }, "권한이 필요한 화면을 검토함")]
];

const REAL_BLOCKERS: Array<[string, string, () => El[], string]> = [
  ["a verification dialog", "Chat", () => [chain(new El("div", { role: "dialog" }), new El("h2", {}, "Additional verification required"))], "permission_required"],
  ["an expired session", "Chat", () => [chain(new El("div", { role: "dialog" }), new El("h2", {}, "Your session has expired"))], "login_required"],
  ["a limit notice in an ordinary live region", "Chat", () => [chain(new El("div", { role: "status", "aria-live": "polite" }), new El("span", {}, "You've reached your usage limit"))], "usage_limit"],
  ["a limit notice inside the turn", "Chat", () => [chain(new El("div", { "data-turn-transcript": "" }), new El("div", {}, "You've reached the message limit"))], "usage_limit"],
  ["a notice button", "Chat", () => [button({}, "Verify your account")], "permission_required"],
  ["a challenge page titled like its only button", "Verify you are human", () => [button({}, "Verify you are human")], "cloudflare_check"],
  ["logged-out controls in the title bar", "ChatGPT", () => [button({}, "Log in", titleBar()), button({}, "Sign up for free", titleBar())], "login_required"],
  ["logged-out links in the title bar", "ChatGPT", () => [link("Log in", titleBar()), link("Sign up for free", titleBar())], "login_required"],
  ["Korean logged-out controls in the title bar", "ChatGPT", () => [button({}, "로그인", titleBar()), button({}, "무료로 회원가입", titleBar())], "login_required"]
];

describe.each([["statusExpression", statusExpression], ["answerExpression", answerExpression]])("the blocker scan of %s", (_name, expression) => {
  it.each(USER_OR_MODEL_TEXT)("does not read %s", (_what, title, element) => {
    expect(detectChatGptPageBlocker(read(expression(), title, [element()]))).toBeUndefined();
  });

  it.each(USER_OR_MODEL_TEXT)("would have read %s", (_what, _title, element) => {
    // Without this, a change of the rules could leave the test above with nothing to exclude.
    expect(detectChatGptPageBlocker(read(expression(), "ChatGPT", [new El("div", {}, element().text)]))).toBeDefined();
  });

  it.each(REAL_BLOCKERS)("still finds %s, next to all of that text", (_what, title, elements, code) => {
    const noise = USER_OR_MODEL_TEXT.map(([, , element]) => element());
    expect(detectChatGptPageBlocker(read(expression(), title, [...noise, ...elements()]))?.code).toBe(code);
  });
});

it("takes only log-in and sign-up controls for a logged-out page", () => {
  const sidebar = "New chat\nProjects\nPro";
  for (const label of ["로그인", "회원 가입", "무료로 회원가입", "무료로 가입", "Log in", "Sign up for free"]) expect(inferLoggedInLikely(sidebar, [label]), label).toBe(false);
  // "가입" alone is also how a group is joined.
  for (const label of ["가입", "로그인 오류 정리", "Sign up flow review"]) expect(inferLoggedInLikely(sidebar, [label]), label).toBe(true);
});

it("reads generation from the page's controls, not from titles that mention it", () => {
  const title = "Why nginx workers stop responding";
  for (const expression of [statusExpression(), answerExpression()]) {
    expect(read(expression, title, [button({ "data-chat-title-menu": "" }, title, titleBar())])).toMatchObject({ generating: false });
    expect(read(expression, title, [button({}, "Stop generating", new El("form"))])).toMatchObject({ generating: true });
  }
});

describe("the Korean permission wording", () => {
  it.each(["계속하려면 권한이 필요합니다", "접근 권한이 없습니다", "권한을 허용해 주세요", "관리자에게 권한을 요청하세요", "접근 권한이 거부되었습니다", "권한 부여가 필요합니다",
    // Read in ChatGPT's Korean strings on 2026-12-24: a connector card, a label, a command approval.
    "현재 연결에는 이 요청에 필요한 권한이 포함되어 있지 않습니다.", "접근 권한 필요", "ChatGPT가 이 명령을 실행하도록 허용할까요?"])("still stops on %s", (text) => {
    expect(detectChatGptBlocker(text)?.code).toBe("permission_required");
  });
  it.each(["권한", "권한 구조 검토 중", "프로젝트 권한", "RBAC 권한 모델"])("does not stop on %s", (text) => {
    expect(detectChatGptBlocker(text)).toBeUndefined();
  });
  it("does not read the Pro reminder as a reached limit, whatever its verb ending", () => {
    expect(detectChatGptBlocker("Pro는 사용 한도를 더 빠르게 소진")).toBeUndefined();
  });
});

// The scan cannot know every place where ChatGPT will show such text next, and one
// matching read used to end the wait although ChatGPT was visibly answering, or had
// already finished the answer.
describe("text that reads as a blocker", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const PERMISSION = "접근 권한이 필요";
  const LIMIT = "You've reached your usage limit";
  const EXPIRED = "Your session has expired";
  const during = (from: number, to: number, text: string) => (t: number) => (t >= from && t < to ? text : "");

  describe("while a send waits for its answer", () => {
    it("does not stop the send when it goes away", async () => {
      install({ text: during(0, 25, PERMISSION), answeredAt: 28 });
      const { value, error } = await settle(send());
      expect(error).toBeUndefined();
      expect(value).toMatchObject({ answer: "the finished answer", requestVerified: true, warnings: [] });
    });

    it.each([
      ["comes back later", (t: number) => during(0, 20, PERMISSION)(t) || during(40, 60, PERMISSION)(t)],
      ["is replaced by another one", (t: number) => during(0, 20, PERMISSION)(t) || during(20, 40, EXPIRED)(t)]
    ])("starts counting again when it %s", async (_how, text) => {
      install({ text, answeredAt: 65 });
      expect((await settle(send())).error).toBeUndefined();
    });

    it("stops the send once it has stood for half a minute", async () => {
      const page = install({ text: () => PERMISSION, answeredAt: Infinity });
      const { error } = await settle(send());
      expect(error?.blocker).toMatchObject({ code: "permission_required", thread: THREAD });
      expect(page.lastReadAt).toBeGreaterThanOrEqual(30);
      expect(page.lastReadAt).toBeLessThan(45);
    });

    it("does not count the time a machine slept", async () => {
      const page = install({ text: (t) => (t < 5 || (t >= 600 && t < 602) ? PERMISSION : ""), answeredAt: 620 });
      page.sleepAt(5, 595);
      expect((await settle(send(1_200_000))).error).toBeUndefined();
    });

    it("never stops the send for a limit while ChatGPT is writing the answer", async () => {
      // 2026-11-24: a progress line with "model limit" stood until the answer was complete.
      install({ text: during(2, 60, LIMIT), answeredAt: 60 });
      expect((await settle(send())).value).toMatchObject({ answer: "the finished answer", warnings: [] });
    });

    it("stops the send for a limit that ends the generation", async () => {
      const page = install({ text: during(20, 200, LIMIT), answeredAt: Infinity, answering: (t) => t < 20 });
      expect((await settle(send())).error?.blocker).toMatchObject({ code: "usage_limit", thread: THREAD });
      expect(page.lastReadAt).toBeLessThan(23);
    });

    it("stops the send at once when ChatGPT is not answering", async () => {
      const page = install({ text: () => PERMISSION, answeredAt: Infinity, answering: false });
      expect((await settle(send())).error?.blocker?.code).toBe("permission_required");
      expect(page.lastReadAt).toBeLessThan(5);
    });

    it.each([8, 0])("does not throw away an answer that is already finished after %d s", async (answeredAt) => {
      install({ text: (t) => (t >= answeredAt ? LIMIT : ""), answeredAt });
      const { value, error } = await settle(send());
      expect(error).toBeUndefined();
      expect(value?.answer).toBe("the finished answer");
      expect(value?.warnings.join("\n")).toMatch(/^page_text_beside_answer: .*usage_limit/m);
    });

    it("is reported with the answer even when it is gone again before the answer settles", async () => {
      install({ text: during(8, 9.5, LIMIT), answeredAt: 8 });
      expect((await settle(send())).value?.warnings.join("\n")).toMatch(/^page_text_beside_answer: .*usage_limit/m);
    });

    it("waits for a long prompt to be expanded before judging its finished answer", async () => {
      install({ text: () => LIMIT, answeredAt: 0, collapsedReads: 1 });
      expect((await settle(send())).value?.answer).toBe("the finished answer");
    });

    it("says that the page failed to load when it did, not that a limit was reached", async () => {
      install({ text: () => "", answeredAt: Infinity, body: ERROR_PAGE, bodyAfterEnter: true });
      const { error } = await settle(send());
      expect(error?.blocker).toMatchObject({ code: "chatgpt_error_page", retryable: false });
      expect(error?.blocker.next_step).not.toMatch(/then retry/);
      expect(error?.blocker.next_step).toMatch(/Do not automatically resend/);
    });

    it("stops the send beside a finished answer when the session was interrupted", async () => {
      install({ text: (t) => (t >= 8 ? EXPIRED : ""), answeredAt: 8 });
      expect((await settle(send())).error?.blocker).toMatchObject({ code: "login_required", thread: THREAD });
    });

    it("is named when the budget ends first, in the time-out or beside the part of the answer that is there", async () => {
      install({ text: () => LIMIT, answeredAt: Infinity });
      const { error } = await settle(send(25_000));
      expect(error?.blocker).toBeUndefined();
      expect(error).toMatchObject({ message: expect.stringMatching(/^Timed out .*usage_limit/), thread: THREAD });

      install({ text: () => LIMIT, answeredAt: Infinity, written: "the first half" });
      const { value } = await settle(send(25_000));
      expect(value?.answer).toBe("the first half");
      expect(value?.warnings.join("\n")).toMatch(/^page_text_beside_answer: .*usage_limit[\s\S]*^answer_incomplete: /m);
    });
  });

  describe("while a send waits behind another answer", () => {
    it("does not stop the send when it goes away", async () => {
      install({ text: () => "", answeredAt: 4, resting: { answeringUntil: 12, text: during(0, 7, PERMISSION) } });
      expect((await settle(send())).value?.answer).toBe("the finished answer");
    });

    it("is named when the queue time runs out", async () => {
      install({ text: () => "", answeredAt: 4, resting: { answeringUntil: 60, text: () => PERMISSION } });
      const { error } = await settle(sendChatGptPrompt({ port: 19333, prompt: "a question", targetUrl: THREAD, timeoutMs: 110_000, busyWaitMs: 9_000 }));
      expect(error?.blocker).toMatchObject({ code: "response_in_progress", message: expect.stringContaining("permission_required") });
    });

    it("stops the send before anything is typed when nothing is being answered", async () => {
      const page = install({ text: () => "", answeredAt: 4, resting: { answeringUntil: 0, text: () => LIMIT } });
      expect((await settle(send())).error?.blocker?.code).toBe("usage_limit");
      expect(page.prompt).toBe("");
    });
  });

  // Reading an answer needs no quota and no permission.
  describe("while an answer is recovered", () => {
    const recover = (timeoutMs = 60_000) => recoverChatGptAnswerFromThread({ port: 19333, targetUrl: THREAD, timeoutMs });

    it.each([PERMISSION, LIMIT])("does not hide a finished answer, and is named beside it: %s", async (text) => {
      install({ text: () => text, answeredAt: 0, recovering: true, resting: { answeringUntil: 0, text: () => text } });
      const { value, error } = await settle(recover());
      expect(error).toBeUndefined();
      expect(value).toMatchObject({ answer: "the finished answer" });
      expect(value?.warnings.join("\n")).toMatch(/^page_text_beside_answer: /m);
    });

    it("does not stop the recovery while the thread is still being drawn, or on the page it leaves", async () => {
      install({ text: () => LIMIT, answeredAt: 3, answering: false, recovering: true, resting: { answeringUntil: 0, text: () => LIMIT, url: ELSEWHERE } });
      expect((await settle(recover())).value?.answer).toBe("the finished answer");
    });

    it("leaves an error page elsewhere by opening the thread", async () => {
      install({ text: () => "", answeredAt: 0, recovering: true, body: ERROR_PAGE, resting: { answeringUntil: 0, text: () => "", url: ELSEWHERE } });
      expect((await settle(recover())).value?.answer).toBe("the finished answer");
    });

    it("says that the thread's page failed to load when it did", async () => {
      const page = install({ text: () => "", answeredAt: 0, recovering: true, body: ERROR_PAGE, bodyAfterEnter: true });
      expect((await settle(recover())).error?.blocker).toMatchObject({ code: "chatgpt_error_page", thread: THREAD });
      expect(page.lastReadAt).toBeLessThan(2);
    });

    it.each([
      ["an expired session", { text: EXPIRED, title: "Chat" }, "login_required"],
      ["a Cloudflare check that shows only in the page title", { text: "", title: "Just a moment..." }, "cloudflare_check"]
    ])("stops at once for %s", async (_what, { text, title }, code) => {
      const page = install({ text: () => text, answeredAt: Infinity, answering: false, recovering: true, title, resting: { answeringUntil: 0, text: () => text } });
      expect((await settle(recover())).error?.blocker).toMatchObject({ code, thread: THREAD });
      expect(page.lastReadAt).toBeLessThan(2);
    });

    it("does not stop for a passing text while the thread is still answering", async () => {
      install({ text: during(0, 10, EXPIRED), answeredAt: 12, recovering: true, resting: { answeringUntil: 60, text: () => "" } });
      expect((await settle(recover())).value?.answer).toBe("the finished answer");
    });

    it("waits for its turn when the tab is answering another conversation, and names the text there", async () => {
      install({ text: () => "", answeredAt: 0, resting: { answeringUntil: 60, text: () => PERMISSION, url: ELSEWHERE } });
      expect((await settle(recover(20_000))).error?.blocker).toMatchObject({ code: "response_in_progress", message: expect.stringContaining("permission_required") });
    });

    it.each([
      ["an answer that is still being written", true, "still_generating"],
      ["a thread without an answer", false, "no_recoverable_answer"]
    ])("is named when the budget ends on %s", async (_what, answering, code) => {
      install({ text: () => LIMIT, answeredAt: Infinity, answering, recovering: true });
      expect((await settle(recover(20_000))).error?.blocker).toMatchObject({ code, message: expect.stringContaining("usage_limit") });
    });
  });

  it.each([
    ERROR_PAGE,
    "ChatGPT hit a snag\nSomething went wrong. Please try again later.\nGo to Home",
    "ChatGPT hit a snag\nSomething went wrong. Try again to continue\nTry again",
    "ChatGPT에 문제가 발생했습니다\n문제가 생겼습니다. 나중에 다시 시도하세요.\n홈으로 이동"
  ])("is not a limit on ChatGPT's own error page: %s", async (body) => {
    const page = { textSample: body, blockerScanTextSample: body, visibleButtonLabels: [] };
    expect(detectChatGptPageBlocker(page)?.code).toBe("chatgpt_error_page");
    expect(detectChatGptPageBlocker({ ...page, hasComposer: true })?.code).not.toBe("chatgpt_error_page");
    install({ text: () => "", answeredAt: 0, resting: { answeringUntil: 0, text: () => "" }, body });
    expect((await settle(getChatGptBrowserStatus({ port: 19333 }), 5_000)).value?.blocker?.code).toBe("chatgpt_error_page");
  });

  it("leaves the status of an answering tab at response_in_progress", async () => {
    install({ text: () => "", answeredAt: 0, resting: { answeringUntil: 60, text: () => PERMISSION } });
    const { value } = await settle(getChatGptBrowserStatus({ port: 19333 }), 5_000);
    expect(value?.blocker).toMatchObject({ code: "response_in_progress", message: expect.stringContaining("permission_required") });
  });
});

const THREAD = "https://chatgpt.com/c/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const ELSEWHERE = "https://chatgpt.com/c/cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee";
const ERROR_PAGE = "Something went wrong. Please try again later.";

function send(timeoutMs = 110_000) {
  return sendChatGptPrompt({ port: 19333, prompt: "a question", targetUrl: THREAD, timeoutMs });
}

async function settle<T>(promise: Promise<T>, advanceMs = 180_000): Promise<{ value?: T; error?: any }> {
  const settled = promise.then((value) => ({ value }), (error) => ({ error }));
  await vi.advanceTimersByTimeAsync(advanceMs);
  return settled;
}

interface Script {
  /** Scanned page text, by seconds since the prompt was posted (or since the start, when recovering). */
  text: (seconds: number) => string;
  /** When this request's answer is finished; until then ChatGPT is answering. */
  answeredAt: number;
  answering?: boolean | ((seconds: number) => boolean);
  /** What is there of the answer while it is still being written. */
  written?: string;
  recovering?: boolean;
  /** For how many reads after Enter the page shows a long prompt cut off, without its request marker. */
  collapsedReads?: number;
  title?: string;
  /** The page before anything is typed: how long it answers someone else, its text, and where it is. */
  resting?: { answeringUntil: number; text: (seconds: number) => string; url?: string };
  /** The whole page, when it is not a conversation; from the start, or only once the prompt is sent. */
  body?: string;
  bodyAfterEnter?: boolean;
}

// A visible tab resting on an existing conversation. Enter posts the prompt.
function install(script: Script) {
  vi.useFakeTimers();
  const startedAt = Date.now();
  let postedAt = script.recovering ? startedAt : 0;
  let sleep: { at: number; seconds: number } | undefined;
  const page = {
    prompt: "",
    lastReadAt: 0,
    sleepAt: (at: number, seconds: number) => { sleep = { at, seconds }; }
  };
  const seconds = (since: number) => (Date.now() - since) / 1000;
  let url = script.resting?.url ?? THREAD;
  let collapsedReads = script.collapsedReads ?? 0;
  const idle = { title: script.title ?? "Chat", textSample: "New chat\nProjects\nPro", blockerTextSample: "", visibleButtonLabels: [], modelHints: ["Pro"] };
  // Opening a thread leaves an error page; a page that fails after Enter stays.
  const failed = () => script.body !== undefined && (script.bodyAfterEnter ? postedAt > 0 : url !== THREAD || !script.recovering);
  const status = () => {
    const t = seconds(startedAt);
    const generating = t < (script.resting?.answeringUntil ?? 0);
    const page = { ...idle, url, blockerScanTextSample: script.resting?.text(t) ?? "", visibilityState: "visible", hasComposer: !generating && !script.title, generating };
    return failed() ? { ...page, textSample: script.body, blockerScanTextSample: script.body, hasComposer: false } : page;
  };
  const answer = () => {
    if (!postedAt) return { ...idle, url, blockerScanTextSample: "", answer: "an earlier answer", assistantMessageCount: 1, userMessageCount: 1, generating: false, lastUserText: "an earlier question" };
    if (sleep && seconds(postedAt) >= sleep.at) {
      vi.setSystemTime(Date.now() + sleep.seconds * 1000);
      sleep = undefined;
    }
    const t = seconds(postedAt);
    page.lastReadAt = t;
    const finished = t >= script.answeredAt;
    const answering = typeof script.answering === "function" ? script.answering(t) : script.answering !== false;
    if (failed()) return { ...idle, url, textSample: script.body, blockerScanTextSample: script.body, answer: "", assistantMessageCount: 0, userMessageCount: 0, generating: false };
    if (collapsedReads > 0) {
      collapsedReads -= 1;
      return { ...idle, url, blockerScanTextSample: script.text(t), answer: "the finished answer", assistantMessageCount: 2, userMessageCount: 2, generating: false, lastUserText: page.prompt.slice(0, 5), lastUserCollapsed: true };
    }
    return {
      ...idle,
      url,
      blockerScanTextSample: script.text(t),
      answer: finished ? "the finished answer" : script.written ?? "",
      assistantMessageCount: finished || script.written ? 2 : 1,
      userMessageCount: 2,
      generating: !finished && answering,
      lastUserText: page.prompt
    };
  };
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => [{ id: "a", type: "page", title: "ChatGPT", url, webSocketDebuggerUrl: "ws://fake/a" }] })));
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
        if (request.method === "Input.dispatchKeyEvent" && request.params?.key === "Enter" && request.params?.type === "keyDown") postedAt ||= Date.now();
        let value: unknown;
        if (request.method === "Runtime.evaluate") {
          const expression = request.params.expression as string;
          if (expression === "document.visibilityState") value = "visible";
          else if (expression.includes("location.assign(")) {
            setTimeout(() => { url = THREAD; }, 800);
            value = true;
          }
          else if (expression.includes("visibilityState: document.visibilityState")) value = status();
          else if (expression.includes("const surfaces = buttons.map")) value = { surfaces: [{ label: "Chat", checked: true }] };
          else if (expression.includes("consumes usage faster")) value = "absent";
          else if (expression.includes("assistantMessageCount")) value = answer();
          else if (expression.includes("actualText: raw.slice")) {
            const expected = /const expected = (.+);/.exec(expression)?.[1];
            if (expected && expected !== "null") page.prompt = JSON.parse(expected);
            value = { ok: true, actualText: page.prompt };
          } else if (expression.includes("No enabled submit button")) value = { ok: false, reason: "No enabled submit button" };
          else if (expression.includes("return { ok: true, hasText }")) value = { ok: true, hasText: !postedAt };
          else if (expression.includes(").ok === true")) value = true;
          else if (expression.includes('chatMessageNodes().filter((message) => message.role === "user")')) value = Boolean(postedAt);
        }
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: request.id, result: { result: { value } } }) }));
      });
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }
  vi.stubGlobal("WebSocket", Socket);
  return page;
}
