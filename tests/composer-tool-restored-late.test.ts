import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activeComposerToolsExpression,
  composerToolEntryRectExpression,
  composerToolMenuTexts,
  composerToolsButtonRectExpression,
  enableComposerTools
} from "../src/chatgpt-browser.js";

// Measured 2026-12-28 on the WSL host: a conversation whose last question used web
// search turns the tool on by itself when it is opened again, 1.5 to 3 s after its
// composer appears. prodex had read "off" by then and opened the tools menu. Its
// lookup of the words "Web search" found the button that had just appeared in the
// composer, whose label is "Remove Web search", before the row in the menu, and
// switched the tool off: 6 of 8 times. In the browser container the menu then
// stayed open, the retry looked for the button of a closed menu, and two consults
// (2026-12-19 and 2026-12-28) ended as tool_not_applied.

const LABEL = "Web search";

class El {
  children: El[] = [];
  attrs: Record<string, string>;
  constructor(readonly tag: string, attrs: string[] = [], readonly textContent = "", readonly x = 0, readonly parentElement: El | null = null) {
    this.attrs = Object.fromEntries(attrs.map((name) => [name, name === "contenteditable" ? "true" : ""]));
    parentElement?.children.push(this);
  }
  closest(selector: string): El | null {
    const is = (el: El) => selector.split(",").some((one) => {
      const [, tag, rest] = /^([a-z]*)(.*)$/.exec(one.trim())!;
      return (!tag || tag === el.tag) && [...rest!.matchAll(/\[([a-z-]+)[^\]]*\]/g)].every(([, name]) => name! in el.attrs);
    });
    for (let el: El | null = this; el; el = el.parentElement) if (is(el)) return el;
    return null;
  }
  scrollIntoView(): void {}
  setAttribute(): void {}
  removeAttribute(): void {}
  getBoundingClientRect() { return { x: this.x, y: 0, width: 10, height: 10 }; }
}

const leaf = (x: number, text: string, ...chain: Array<[string, string[]]>): El => {
  let parent: El | null = null;
  for (const [tag, attrs] of chain) parent = new El(tag, attrs, "", x, parent);
  return new El("span", [], text, x, parent);
};
const inComposer = () => leaf(100, LABEL, ["form", []], ["div", ["data-composer-leading-controls"]], ["button", ["aria-label", "data-state"]]);
const inMenu = () => leaf(200, LABEL, ["div", ["data-mention-list-scroll-area"]], ["button", ["data-list-navigation-item"]]);
const all = (el: El | null): El[] => (el ? [...all(el.parentElement), el] : []);
const lookUp = (leaves: El[]): { ok: boolean; x?: number } =>
  new Function("document", "getComputedStyle", `return ${composerToolEntryRectExpression(LABEL)};`)(
    { querySelectorAll: (selector: string) => (selector.startsWith("[data-prodex-click]") ? [] : leaves.flatMap(all)) },
    () => ({ pointerEvents: "auto" })
  );

describe("the row of a tool in the tools menu", () => {
  it.each<[string, El]>([
    ["the button in the composer that switches the tool off", inComposer()],
    ["the same words in the composer's editor", leaf(100, LABEL, ["form", []], ["div", ["contenteditable"]])],
    ["the same words in a message", leaf(100, LABEL, ["div", ["data-turn-key"]], ["div", ["data-chatgpt-search-unit-key"]])],
    ["the same words in a freshly sent message", leaf(100, LABEL, ["div", ["data-user-message-bubble"]])],
    ["a conversation titled like the tool", leaf(100, LABEL, ["header", ["data-app-shell-titlebar"]], ["button", ["data-chat-title-menu"]])]
  ])("is not mistaken for %s", (_what, other) => {
    expect(lookUp([other]).ok).toBe(false);
    expect(lookUp([other, inMenu()])).toMatchObject({ ok: true, x: 205 });
  });
});

describe("enabling a tool", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each([1_000, 200, 5_000])("leaves on what ChatGPT turned on by itself after %d ms", async (restoredAfter) => {
    const page = install({ restoredAfter, menuDrawnAfter: 1_500 });
    await expect(run(page)).resolves.toEqual([LABEL]);
    // On by the time the menu is drawn: nothing is left to click.
    expect(page.presses).toEqual(restoredAfter < 1_500 ? ["menu button"] : ["menu button", "row"]);
    expect(page.state()).toEqual({ on: true, menuOpen: false });
  });

  it.each(["finds no button", "finds the button"] as const)("clicks the row again when the menu is still open and the lookup %s", async (whileOpen) => {
    const page = install({ ignoredRowClicks: 1, whileOpen });
    await expect(run(page)).resolves.toEqual([LABEL]);
    expect(page.presses).toEqual(["menu button", "row", "row"]);
  });

  it("opens the menu again when a click on the row only closed it", async () => {
    const page = install({ rowOnlyCloses: 1 });
    await expect(run(page)).resolves.toEqual([LABEL]);
    expect(page.presses).toEqual(["menu button", "row", "menu button", "row"]);
  });

  it("still says so when the tool never comes on", async () => {
    await expect(run(install({ ignoredRowClicks: 99 }))).rejects.toThrow(/never showed it as active/);
  });
});

async function run(page: ReturnType<typeof install>): Promise<string[]> {
  const result = enableComposerTools(page.cdp as never, [LABEL]);
  result.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  return result;
}

// The page as measured: the button opens and shuts the menu, the row turns the tool on
// and shuts the menu, and the button in the composer turns the tool off.
function install(script: { restoredAfter?: number; menuDrawnAfter?: number; ignoredRowClicks?: number; rowOnlyCloses?: number; whileOpen?: "finds no button" | "finds the button" }) {
  const start = Date.now();
  let on = false, menuOpen = false, openedAt = 0, restored = false, ignored = script.ignoredRowClicks ?? 0, closing = script.rowOnlyCloses ?? 0;
  const presses: string[] = [];
  const settle = () => {
    if (script.restoredAfter !== undefined && !restored && Date.now() - start >= script.restoredAfter) restored = on = true;
  };
  const press = (x: number) => {
    settle();
    if (x === 10) { presses.push("menu button"); menuOpen = !menuOpen; openedAt = Date.now(); }
    else if (x === 105 && on) { presses.push("switch off"); on = false; }
    else if (x === 205 && menuOpen) {
      presses.push("row");
      if (ignored-- > 0) return;
      menuOpen = false;
      if (closing-- <= 0) on = true;
    }
  };
  const cdp = {
    send: async (method: string, params: { type?: string; x?: number; key?: string } = {}) => {
      if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") press(params.x!);
      if (method === "Input.dispatchKeyEvent" && params.key === "Escape") menuOpen = false;
      return { result: {} };
    },
    evaluate: async (expression: string) => {
      settle();
      if (expression === composerToolsButtonRectExpression()) return menuOpen && script.whileOpen === "finds no button" ? { ok: false } : { ok: true, x: 10, y: 10 };
      if (expression === composerToolEntryRectExpression(LABEL)) return lookUp([...(on ? [inComposer()] : []), ...(menuOpen && Date.now() - openedAt >= (script.menuDrawnAfter ?? 0) ? [inMenu()] : [])]);
      if (expression === activeComposerToolsExpression(composerToolMenuTexts(LABEL))) return { active: on ? [LABEL] : [] };
      return expression.includes("elementFromPoint") ? true : undefined;
    }
  };
  return { cdp, presses, state: () => ({ on, menuOpen }) };
}
