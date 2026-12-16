/**
 * Turn a blocked consult into a bug report.
 *
 * Reports from this project have been arriving as chat messages: a session on
 * another machine hit a broken picker three different ways, and the only record
 * was the conversation it was typed into. A blocked receipt already holds what a
 * report needs, so this reads that rather than asking anyone to retype it.
 */

export interface BlockedConsultLike {
  task_id: string;
  status: string;
  /** When the result was recorded; the version that ran it is not stored. */
  blockedAt?: string;
  blocker?: {
    code?: string;
    message?: string;
    retryable?: boolean;
    next_step?: string;
  };
}

export interface ReportEnvironment {
  version: string;
  platform: string;
  nodeVersion: string;
}

export interface IssueReport {
  title: string;
  body: string;
  labels: string[];
}

/**
 * Which part of prodex a blocker belongs to.
 *
 * Guessing from the code prefix keeps this honest about what it does not know:
 * an unfamiliar code gets no area label rather than a wrong one.
 */
export function issueAreaLabel(code: string): string | undefined {
  if (/^(browser|chatgpt|send|model|response|tab|composer|login|captcha|deep_research|pro_mode)/.test(code)) return "area:browser";
  if (/^(bridge|store|receipt|task|result|session|artifact)/.test(code)) return "area:bridge";
  if (/^(config|setup|token|mcp|server)/.test(code)) return "area:config";
  return undefined;
}

/**
 * Build the report. Only the failure travels: never the prompt, the answer, or
 * the summary, because a public issue must not become where a private consult
 * leaks. Blocker prose can contain answers, paths and thread URLs, so it stays
 * local too. Public reports carry a code and a fixed diagnostic summary.
 */
export function buildIssueReport(consult: BlockedConsultLike, environment: ReportEnvironment): IssueReport {
  if (consult.status !== "blocked" || !consult.blocker) {
    throw new Error(`${consult.task_id} is not a failure (status ${consult.status}), so there is nothing to report.`);
  }
  const rawCode = (consult.blocker.code ?? "unknown").trim();
  const code = /^[a-z][a-z0-9_]{0,79}$/.test(rawCode) ? rawCode : "unknown";
  const message = code === "smoke_token_mismatch"
    ? "The browser response did not match the smoke-test token."
    : "Consult blocked; detailed diagnostics are kept in the local receipt.";
  const area = issueAreaLabel(code);
  // Only a bare timestamp travels: the field comes from a local record, and
  // anything else in it stays local like the rest of the blocker prose.
  const blockedAt = consult.blockedAt && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(consult.blockedAt) ? consult.blockedAt : "(not recorded)";
  const body = [
    "A consult was blocked. Filed from its receipt, so the prompt and the answer are not included.",
    "",
    "| | |",
    "| --- | --- |",
    `| blocker | \`${code}\` |`,
    `| message | ${message || "(none)"} |`,
    `| retryable | ${consult.blocker.retryable === true ? "yes" : "no"} |`,
    `| blocked at | ${blockedAt} |`,
    // Records do not store the version that ran the consult, so name this one
    // for what it is; the time above places the failure among releases.
    `| prodex filing this report | ${environment.version} |`,
    `| platform | ${environment.platform} |`,
    `| node | ${environment.nodeVersion} |`,
    "",
    "Private error details and recovery instructions are omitted. Review the local receipt before sharing more context."
  ].join("\n");
  return {
    title: `${code}: ${message || "blocked consult"}`.slice(0, 120),
    body,
    labels: ["bug", ...(area ? [area] : [])]
  };
}

export interface OpenIssueSummary {
  number: number;
  title: string;
}

/**
 * Whether this report is news.
 *
 * A watchdog that files on every run turns one broken thing into a daily pile of
 * identical issues, and the pile is what makes people stop reading them. Same
 * blocker code, still open: add to it instead of opening another.
 */
export function chooseIssueAction(
  openIssues: readonly OpenIssueSummary[],
  report: IssueReport,
  options: IssueFilingOptions = {}
): { action: "create" } | { action: "comment"; number: number } | { action: "skip"; number: number } {
  const code = report.title.split(":")[0]?.trim();
  if (!code) return { action: "create" };
  const existing = openIssues.find((issue) => issue.title.split(":")[0]?.trim() === code);
  if (!existing) return { action: "create" };
  return options.skipIfOpen ? { action: "skip", number: existing.number } : { action: "comment", number: existing.number };
}

export interface IssueFilingOptions {
  /**
   * File nothing when an issue about the same blocker is already open. For a
   * scheduled reporter: measured 2026-12-14..15, the hourly UI watchdog added
   * the same report to issue #140 fifteen times while nothing changed.
   */
  skipIfOpen?: boolean;
}

/** The repository a report goes to when the caller does not name one. */
export const PRODEX_ISSUE_REPO = "youdie006/prodex";

/**
 * File the report through the `gh` CLI, which already holds the user's GitHub
 * auth. Shelling out beats storing a token: prodex never asks for one, and
 * whatever `gh` is allowed to do is exactly what this is allowed to do.
 */
export async function fileGitHubIssue(repo: string, report: IssueReport, options: IssueFilingOptions = {}): Promise<string> {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  try {
    // Only ask for labels the repository has. A label it lacks makes `gh` refuse
    // the whole issue ("could not add label: 'area:browser' not found"), so a
    // missing label would cost the report rather than cost the label.
    const known = await run("gh", ["label", "list", "--repo", repo, "--limit", "100", "--json", "name"], { timeout: 60_000 }).then(
      ({ stdout }) => new Set((JSON.parse(stdout || "[]") as { name: string }[]).map((label) => label.name)),
      () => undefined
    );
    const labels = known ? report.labels.filter((label) => known.has(label)) : report.labels;
    const open = await run("gh", ["issue", "list", "--repo", repo, "--state", "open", "--limit", "100", "--json", "number,title"], {
      timeout: 60_000
    }).then(
      ({ stdout }) => JSON.parse(stdout || "[]") as OpenIssueSummary[],
      () => [] as OpenIssueSummary[]
    );
    const decision = chooseIssueAction(open, report, options);
    if (decision.action === "skip") return `already open as #${decision.number}; nothing added (--skip-if-open)`;
    if (decision.action === "comment") {
      await run("gh", ["issue", "comment", String(decision.number), "--repo", repo, "--body", report.body], { timeout: 60_000 });
      return `commented on existing #${decision.number}`;
    }
    const args = ["issue", "create", "--repo", repo, "--title", report.title, "--body", report.body];
    for (const label of labels) args.push("--label", label);
    const { stdout } = await run("gh", args, { timeout: 60_000 });
    return stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? "(no url returned)";
  } catch (error) {
    // `gh` puts the reason on stderr and Node puts the command line in
    // error.message, so reporting message first hid every real cause behind the
    // command that produced it.
    const stderr = (error as { stderr?: unknown }).stderr;
    const detail =
      (typeof stderr === "string" ? stderr.split(/\r?\n/).map((line) => line.trim()).find(Boolean) : undefined) ??
      (error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error));
    throw new Error(
      `Could not file the issue with \`gh\`: ${detail}. Check \`gh auth status\`, or copy the report above into a new issue by hand.`
    );
  }
}
