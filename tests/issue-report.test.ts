import { describe, expect, it } from "vitest";

import { buildIssueReport, chooseIssueAction } from "../src/issue-report.js";

const environment = { version: "0.36.5", platform: "linux", nodeVersion: "v22.22.0" };

// Bug reports from this project have been arriving as chat messages - a sibling
// session hit a broken picker three different ways and nothing was recorded
// anywhere. A blocked receipt already holds what a report needs (code, message,
// next_step), so the report is built from that rather than retyped.
describe("a bug report built from a blocked consult", () => {
  const blocked = {
    task_id: "task_20260903_024913_gpt-pro-consult",
    status: "blocked" as const,
    blocker: {
      code: "browser_send_failed",
      message: "model selector button not found",
      retryable: true,
      next_step: "Resolve the visible browser issue manually, then rerun the consult if needed."
    }
  };

  it("carries what someone would need to reproduce it", () => {
    const report = buildIssueReport(blocked, environment);
    expect(report.title).toContain("browser_send_failed");
    expect(report.title).toContain("Consult blocked");
    expect(report.title).not.toContain("model selector button not found");
    expect(report.body).toContain("0.36.5");
    expect(report.body).toContain("linux");
    expect(report.body).toContain("v22.22.0");
    expect(report.body).toContain("Private error details and recovery instructions are omitted");
    expect(report.body).not.toContain(blocked.blocker.next_step);
    expect(report.labels).toContain("bug");
  });

  it("says when the consult failed and that the version is the one filing", () => {
    // Records do not store the version that ran the consult, so an old failure
    // filed today looked like it happened on today's release.
    const report = buildIssueReport({ ...blocked, blockedAt: "2026-09-03T02:49:13.000Z" }, environment);
    expect(report.body).toContain("| blocked at | 2026-09-03T02:49:13.000Z |");
    expect(report.body).toContain("| prodex filing this report | 0.36.5 |");
    expect(report.body).not.toMatch(/^\| prodex \|/m);
  });

  it("drops a blocked-at value that is not a timestamp", () => {
    const report = buildIssueReport({ ...blocked, blockedAt: "see https://chatgpt.com/c/private" }, environment);
    expect(report.body).not.toContain("chatgpt.com");
    expect(report.body).toContain("| blocked at | (not recorded) |");
  });

  it("never carries the prompt or the answer", () => {
    // The failure is the report; the conversation is the user's. A public issue
    // must not become the place a private consult leaks.
    const report = buildIssueReport(
      {
        ...blocked,
        summary: "the assistant said something confidential",
        prompt: "our unreleased pricing model is ...",
        answer: "here is the analysis of your unreleased pricing"
      } as never,
      environment
    );
    expect(report.body).not.toMatch(/unreleased|confidential|pricing/i);
  });

  it("does not publish task identifiers derived from private titles", () => {
    const taskId = "task_20260915_010000_acme-acquisition-plan";
    const report = buildIssueReport({ ...blocked, task_id: taskId }, environment);
    expect(JSON.stringify(report)).not.toContain(taskId);
    expect(JSON.stringify(report)).not.toContain("acme-acquisition-plan");
  });

  it("refuses a consult that did not fail, so nothing files a report about a success", () => {
    expect(() => buildIssueReport({ ...blocked, status: "done", blocker: undefined } as never, environment)).toThrow(/not a failure/i);
  });

  it("labels by area so triage does not start from scratch", () => {
    expect(buildIssueReport(blocked, environment).labels).toContain("area:browser");
    expect(
      buildIssueReport({ ...blocked, blocker: { ...blocked.blocker, code: "response_choice_pending" } }, environment).labels
    ).toContain("area:browser");
    expect(
      buildIssueReport({ ...blocked, blocker: { ...blocked.blocker, code: "bridge_store_corrupt" } }, environment).labels
    ).toContain("area:bridge");
  });
});

// A watchdog runs on a schedule, so a broken thing would file the same report
// every run. The pile is what makes people stop reading them.
describe("filing the same failure twice", () => {
  const report = buildIssueReport(
    {
      task_id: "task_x",
      status: "blocked",
      blocker: { code: "browser_send_failed", message: "model selector button not found" }
    },
    environment
  );

  it("adds to the open issue about that blocker instead of opening another", () => {
    expect(
      chooseIssueAction([{ number: 7, title: "browser_send_failed: something slightly different" }], report)
    ).toEqual({ action: "comment", number: 7 });
  });

  it("opens one when nothing about that blocker is open", () => {
    expect(chooseIssueAction([{ number: 7, title: "response_choice_pending: waiting" }], report)).toEqual({ action: "create" });
    expect(chooseIssueAction([], report)).toEqual({ action: "create" });
  });
  // Measured 2026-12-14..15: the hourly UI watchdog added the same report to
  // issue #140 fifteen times, one comment per run, while one false usage_limit
  // stayed unchanged. A scheduled reporter adds nothing by repeating itself.
  it("files nothing when asked to skip a blocker that already has an open issue", () => {
    expect(
      chooseIssueAction([{ number: 7, title: "browser_send_failed: something slightly different" }], report, { skipIfOpen: true })
    ).toEqual({ action: "skip", number: 7 });
  });

  it("still opens a new issue under skipIfOpen when nothing about that blocker is open", () => {
    expect(chooseIssueAction([{ number: 7, title: "response_choice_pending: waiting" }], report, { skipIfOpen: true })).toEqual({
      action: "create"
    });
  });
});
