# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Fixed
- A `--tool web-search` consult that continued a conversation could switch web search off instead of on, and end as `tool_not_applied` with nothing sent. Measured 2026-12-28: ChatGPT remembers the tool of a conversation's last question and turns it on by itself 1.5 to 3 seconds after the composer appears. prodex had read "off" by then, opened the tools menu, and took the button that had just appeared in the composer, "Remove Web search", for the row in the menu. That happened in 6 of 8 tries on the WSL host with 0.40.68, where a retry repaired it after about 12 seconds, and stopped two consults in the WSL container (2026-12-19 and 2026-12-28). The row is now looked for only outside the composer, the conversation and its title, a tool that has come on in the meantime is left alone, and a menu that is still open after a lost click is used again instead of being given up on.

## 0.40.68

### Fixed
- A consult whose prompt contained a phrase such as "권한" (permission), "rate limit" or "account verification" could stop its own send as `permission_required` or `usage_limit` within seconds, although ChatGPT had accepted it and went on to answer. The page-blocker scan leaves messages out, but it still read other places that show what the user or the model wrote. Measured 2026-12-24 on the WSL host with 0.40.67: a new chat with such a prompt stopped every time, first on the freshly sent bubble, which carries no message markup for about a second, then on the title of the saved chat, a button that shows the whole prompt for about 4 seconds. On 2026-12-21 a consult in the WSL container was lost this way. The scan now also leaves out the title bar, a project's name on its home page, the home page's suggestion cards (titled after the user's mail and issues), the names of files waiting in the composer, the title of the running step, the header over the finished steps, and the screen-reader copy of the answer. A resting chat whose title contained such a phrase would have refused every later send and `recover` until the tab was moved; that is covered too.
- While ChatGPT is answering, text that reads as a usage limit no longer stops anything: a limit that stops an answer also ends its generation, and is reported then. Any other page blocker has to stand for 30 seconds before it stops a send, a send queued behind another answer, or a recovery. One matching read used to be enough, and each time that happened in the middle of an answer the text was the user's or the model's. A blocker on a page that is not answering still stops the send at once. A wait that ends earlier says which kind of notice the page showed, and `status` calls an answering tab `response_in_progress`, with the same note.
- A finished answer is no longer thrown away because the page also shows text that reads as a usage limit or a permission prompt. It is returned with the warning `page_text_beside_answer`, which says which of the two it reads as. `recover` does not stop for either: reading an answer needs no quota and no permission. A login, captcha or Cloudflare page still stops both, because the session was interrupted and the answer may be cut short.
- The word "권한" alone is no longer read as a permission prompt; a phrase that asks for one ("권한이 필요합니다", "허용할까요?") still is. The word is everywhere in ChatGPT's Korean interface.
- ChatGPT's own error page ("Something went wrong. Please try again later.") was reported as `usage_limit` with the advice to wait for a reset. It is now `chatgpt_error_page`, in English and Korean, before a send, after it and in `recover`; a send that names no thread leaves that page by itself, as it already did for the page's shorter wording.
- "Your session has expired" is now recognised as `login_required`; the wait used to run out instead. A title that contains "stop responding" or "stop generating" no longer makes a resting tab look busy.
- When the dedicated browser has no window, the advice for a login, captcha or Cloudflare stop dropped the instruction to recover a prompt that had already been sent, and said to retry. It now keeps the `recover` command.

## 0.40.67

### Fixed
- A consult with a PNG or JPEG attached stopped as `attachment_upload_timeout` after 2 minutes although the upload had finished, and nothing was sent. ChatGPT now renames an image when its upload completes: measured 2026-12-22 on the WSL host, the chip read `name.png` while uploading and `name.webp` 3 seconds later. prodex kept waiting for the original name. Two consults in the WSL container failed this way the same day. An image now also counts as attached under its `.webp` name, including the `name(3).webp` forms ChatGPT uses for a repeated name.
- The hourly UI watchdog's page canary (`scripts/page-canary.mjs`, a maintainer tool not in the package) judged a healthy sidebar as `broken: project entry` once ChatGPT showed a group of projects. Measured 2026-12-17 from 08:17 UTC on the WSL host: nine project rows each still had their own "New chat in" button, and the group carried one more, so counting every such button on the page gave ten for nine rows. Every hourly run then judged the page broken and sent a round trip, 15 extra smoke sends on Pro by 23:17 UTC. The canary now counts the project rows that carry their own "New chat in" button.

## 0.40.66

### Fixed
- On a ChatGPT that shows its interface in Korean, a Pro send still stopped as `usage_limit` within seconds although no limit had been reached, and its prompt was never sent. Measured 2026-12-16 on the MacBook M4 with 0.40.65: ChatGPT showed the Pro usage notice translated ("Pro는 사용 한도를 더 빠르게 소진합니다" / "Pro는 어려운 작업을 도와주기 위해 더 많이 생각하므로 사용 한도에 더 빨리 도달할 수 있습니다.", buttons "추론 수준 조정" and "알겠습니다"), and the send stopped 6 seconds after Enter on the "사용 한도" (usage limit) in it. 0.40.64 and 0.40.65 set aside and pressed only the English notice. The blocker scan now also sets aside the Korean wording, a reached limit on the same page is still reported, and prodex presses "알겠습니다" the same way it presses "Got it", which sends the held prompt; the result carries `pro_usage_notice_acknowledged`.

### Changed
- A browser send that names no model or effort, from a repo with none saved and no `PRODEX_DEFAULT_*` selection, now selects Pro. Until now it ran on whatever step the shared ChatGPT picker had been left on and only warned (`model_selection_warning`). Measured 2026-12-16: the M3 browser sat on "6.2 Sol - Instant", so such a consult was answered by Instant. Such a send now also gets Pro's 20-minute budget instead of 5 minutes. `--model` or `--effort` on the send, or a saved default, still replace Pro. `pro browser smoke` now runs on the same selection a send gets (Pro unless one is saved), not on whatever the picker holds, and it still never enters a project. `--model Pro` no longer prints `model_is_now_an_effort`, since it lands on the Pro step as asked; another step named as a model, or Pro overridden by `--effort`, still warns. `pro browser check` still verifies only saved defaults, so it does not open the picker to check the built-in Pro.
- The hourly UI watchdog (`scripts/ui-watchdog.mjs --file-issue`) no longer adds a comment to an open issue about the same blocker on every run. Measured 2026-12-14 to 2026-12-15: one false `usage_limit` left issue #140 with 15 identical comments, one per hour, while nothing changed. The watchdog now files with the new `prodex pro report-issue --skip-if-open`, which opens an issue for a blocker that has none open and otherwise files nothing and prints `already open as #N; nothing added (--skip-if-open)`. The watchdog's log still records every failed run. Without the flag, `report-issue --confirm` still adds to the open issue, as before.

## 0.40.65

### Fixed
- A Pro send could still wait out its whole budget behind ChatGPT's "Pro consumes usage faster" notice, holding the browser for every other consult. 0.40.64 pressed the notice's "Got it" only if the notice was open 1.5 seconds after Enter. Measured 2026-12-15 20:17-20:22 UTC on the WSL host: right after ChatGPT shipped a new web build, the hourly watchdog's round trip on a freshly loaded tab waited its full 5 minutes for the prompt to post and stopped as `prompt_acceptance_unconfirmed`, with the notice still open afterwards. The same check on the same build an hour later pressed the notice 0.7 seconds after it opened and finished in 10 seconds. While prodex waits for the prompt to post, it now presses "Got it" whenever the notice opens, then keeps waiting; the result carries `pro_usage_notice_acknowledged` once.

## 0.40.64

### Fixed
- A Pro send stopped as `usage_limit` within seconds although no limit had been reached, and its prompt was never sent. Measured 2026-12-15 on WSL: with Pro selected, ChatGPT answered Enter with a "Pro consumes usage faster" notice ("Pro thinks more to help with challenging tasks, so you may reach your usage limit sooner.", buttons "Adjust effort" and "Got it") and held the prompt until it was acknowledged. The blocker scan read "usage limit" in that warning and stopped the send 14 seconds after submit. When the notice holds a prompt, prodex now presses "Got it", which is what sends it, waits for the prompt to post and carries on; the result carries `pro_usage_notice_acknowledged`. The blocker scan no longer counts that notice's wording as a limit, while a reached limit on the same page is still reported. Only the English wording was measured.

## 0.40.63

### Fixed
- A follow-up into a conversation with three or more turns missed its finished answer and waited out its whole budget, holding the browser for every other consult. Before the send both earlier turns are on the page, so prodex counted two assistant messages. After submit ChatGPT takes the oldest turn off the page, so the count never rose above two, and prodex only accepted an answer once it did. Measured on WSL: on 2026-12-04 the answer was complete 5.5 minutes into a 40-minute wait, and on 2026-12-07 a follow-up held the browser for its full 60 minutes after ChatGPT had finished by the 31st. Each time, `recover` returned the answer within seconds. prodex now accepts the answer that follows this request's own turn, which it already checks by the request marker, without comparing counts. The same applies to the partial answer saved at a timeout, image answers and answers the page cannot display.

## 0.40.62

### Fixed
- A send that found a crashed tab stopped as `cloudflare_check` when Cloudflare checked the reload prodex made to recover it, even though the check clears by itself. Measured 2026-11-27 on WSL: the send stopped 0.5 s after the reload, and the check cleared by itself 125 s later. After its own reload, prodex now waits up to three minutes, or the send's budget if shorter, for the check to clear. It only reads the page while it waits. Once the check clears it sends, and the result carries `cloudflare_check_cleared`. If the check has not cleared by then, the send stops with `cloudflare_check` and nothing is typed. A check already on the page when a send arrives still stops it at once. The general `cloudflare_check` next step no longer just says to complete the check manually: it says the check can clear by itself within a few minutes.

## 0.40.61

### Fixed
- A send whose prompt never reached ChatGPT waited out its whole budget and then advised against resending. ChatGPT first gives a new chat an address that exists only in the browser (`/c/local-chatgpt:...`) and switches to the server's conversation id once the server takes the prompt, 1.5 to 18 seconds later in 36 measured sends. On 2026-11-27 one send kept the local address for its full 5 minutes, with no answer being written. prodex then said "Do not resend" and pointed `pro browser recover` at the local address, where there is nothing to read. A send whose conversation is still local, with no answer being written, a minute after the prompt was posted now stops with `prompt_not_delivered` (retryable). Its next step says to send it again. A budget that ends earlier gives the same result.

## 0.40.60

### Fixed
- A browser send could stop as a blocker (`usage_limit`, `permission_required`, `captcha_required`) while the answer was still being written, because of words the model itself wrote. While a Pro answer is in progress, ChatGPT shows short progress lines the model writes about its work in the answer's place, but outside the message, and the blocker scan read them as page text. A progress line containing "model limit" stopped a Pro consult as `usage_limit` five minutes in; the answer finished about twelve minutes later. The blocker scan now leaves out the model's markdown text and the progress area of an answer being written. ChatGPT's own notices, including one in the answer's place outside the model's text, are still reported.

## 0.40.59

### Fixed
- `pro browser check` no longer treats login and an available composer as proof that saved model, effort and project selections can be used. It inspects configured controls under the shared send lock without sending or navigating, verifies UI restoration, and reports missing, busy or incomplete checks as unverified. A check with no saved selection is explicitly session-only. This brings the configured-readiness protection from the experimental branch into the current release line without replacing newer send logic; it does not prove response-model provenance or a future new-chat load.
- Readiness inspection reveals hover-only project controls before hit-testing, verifies model/effort pairs on the same slider step, and stops without answering JavaScript confirmations. Base status and tab-visibility reads also leave those confirmations untouched.
- A button showing `GPT-5.6` no longer satisfies a request for `GPT-5`. Configured readiness requires exact checked-model or slider evidence instead of inferring the active model from a decorated button label; send-time button matching also rejects decimal version prefixes.

## 0.40.58

### Changed
- A browser consult no longer carries a `model_unverified` warning when the ChatGPT page does not name the model that answered. Since November 2026 the page never names it, so every consult carried the warning (twice in an MCP response, once among `warnings` and once among `notes`), and calling agents repeated "Pro was selected, but the answering model was not confirmed" after each answer. The fact is now one note line, `model_used: unknown (the ChatGPT page does not name the answering model)`. `model_used: "unknown"`, `picker_effort` and the missing `pro_verified` in the result and receipt are unchanged.

## 0.40.57

### Fixed
- Names the user gave to chats and projects could still stop a browser send as a blocker (`permission_required`, `usage_limit`, `captcha_required`, `cloudflare_check`), if they contained a phrase from the blocker checks, such as "권한" or "rate limit". Three paths are closed:
  - Sidebar links are controls, and the blocker check read every visible control's label, so one sidebar conversation titled with such a phrase blocked every send. The blocker check now reads only the labels of controls outside the sidebar and the messages, plus exact Log in / Sign up controls, as the container image has since September.
  - A project's home page, where a send into a project types its prompt, lists the project's conversations in the page body. Links to conversations, projects and GPTs are now left out of the blocker scan wherever they appear.
  - The home page is titled "ChatGPT - <project name>" and shows the name as its heading. The blocker scan now skips that name as it skips the conversation title.

## 0.40.56

### Fixed
- A browser send whose prompt contained a phrase from the blocker checks, such as "권한", stopped its own send as `permission_required` ("ChatGPT requires account verification or permission handling") about ten seconds in, although ChatGPT had taken the prompt and went on to answer it. Right after a send, ChatGPT shows the sent prompt as the conversation title in the page header and in the document title, and the blocker scan left out the sidebar but not the header. The blocker scan now skips the text that matches the conversation title, so the send waits for its answer; a real verification, captcha, usage-limit or login prompt elsewhere on the page is still reported.

## 0.40.55

### Fixed
- The test that a second browser send queues behind the machine-wide send lock gave the queued send 10 seconds from its start to say it was waiting, and failed CI on its macOS Intel runner once (run 43987836115) with nothing printed. Before it reaches the lock a send writes several records, and on macOS and Windows each record write runs in a child process, so on that runner getting there took longer than the window. The test and its sibling (which had a 20 second window) now wait until the send reports it is queued, and fail at once if it ends without queueing.

## 0.40.54

### Fixed
- When a requested model could not be applied, the `model_not_applied` warning said the picker's model rows "cannot be clicked" and that the power slider was "the only lever prodex has on the model". prodex chooses a model row by walking the menu with the keyboard before it tries a click, and the warning only appears once both have failed, so it sent people to `--effort` for a model that can be chosen. It now says the keyboard walk did not reach the model and its row cannot be clicked, and still names what the picker offers.
- On Windows, registering a bridge could silently leave it out of the machine-wide registry (`bridges.json`, which local indexers read) when another process was reading the registry at that moment: Windows refuses to rename over a file another handle has open, and the registry rename was not retried. It is now retried for up to 2 seconds while the file is in use, as record writes already are.

## 0.40.53

### Fixed
- Consult answers came back with `model_used` and `pro_verified` missing, so a Pro consult could not be told apart from one nobody checked. ChatGPT stopped tagging answers with the model that wrote them: measured 2026-11-17, the page had no `data-message-model-slug` anywhere, and neither the answer's buttons nor its More actions menu name a model. prodex reads rendered page content only, so the answering model cannot be read. `model_used` is now `"unknown"` in that case, a `model_unverified` warning says why `pro_verified` is left out, and the new `picker_effort` field (CLI JSON, MCP `pro_consult`, the receipt and a `picker_effort:` line) records the step the picker's effort slider read once prodex had set it, before the prompt was typed. That shows what was selected, not what answered. When ChatGPT names the model again, `model_used` and `pro_verified` are filled from it as before.

## 0.40.52

### Fixed
- `npm run release:verify` stopped `npm test` after 15 minutes and reported it as `release verification failed: npm test: > @youdie006/prodex@0.40.51 test`, npm's banner line, as if a test had failed. Found 2026-11-10, when this stopped the 0.40.51 publish run on its macOS Intel runner with no test failed; CI's macOS Intel runners had taken 10.5 to 14 minutes for the suite. The suite now gets 25 minutes, `PRODEX_RELEASE_CHECK_TEST_TIMEOUT_MS` sets another budget in milliseconds, and a check stopped at its budget is reported as stopped, with the budget.
- The test that a browser prodex cannot reach is closed waited a fixed 200 ms for the closed browser's exit to be reported, and failed the same publish run on its Windows runner, where the report came later. It now waits for the exit itself, up to 5 seconds.
- On macOS and Windows, reading bridge records started one process per record. Before a record is read, prodex removes a temporary hard link that an interrupted record write can leave beside it, and where the store has no descriptor directory to work through (macOS and Windows), that cleanup runs in a child process, which was started for every record read whether or not there was anything to clean. Found 2026-11-09 with the descriptor path switched off on Linux, as on macOS: listing 200 receipts took 1956 ms against 264 ms with it, and the follow-up budget check every follow-up runs (`--continue`, MCP `pro_consult` with `continue_task` or `continue_thread`) 1929 ms against 273 ms. The child process is now started only when the record has a second link, so reads start none and a record write still costs one.
- On Windows, replacing a bridge record failed with `EPERM` while another prodex process was reading it. Records are replaced by renaming a new file over them, and Windows refuses that rename while another handle has the old file open: found on CI 2026-11-09, a session rewritten while another store listed sessions failed this way, and the test for that race was then skipped on Windows. The rename is now tried again for up to 2 seconds while Windows reports the file in use (`EPERM`, `EACCES` or `EBUSY`), with the checks before it repeated, and then fails with the rename's own error. Other platforms are unchanged. The race test runs on Windows again.
- A record that could not be read was not named. With a task record at mode 000, `prodex tasks list` failed as `EACCES: permission denied, open '/proc/self/fd/20/task_...json'`, a descriptor path, and with a hard-linked record as "Target path is hard linked and cannot be used through safe file operations", naming no file. Found 2026-11-09. They now say `Task record is not readable: .bridge/tasks/<id>.json (EACCES)` and `Task record is hard linked: .bridge/tasks/<id>.json has another name on disk`, with what to do (give your user access to it, or remove the other name, or move it aside, then retry), the same for results, sessions and receipts. The path is the repo path, so MCP clients are not given the machine's absolute path.
- One untrusted result hid every other result from `prodex results show latest`, `prodex results artifact latest` and MCP `bridge_list_results`. Found 2026-11-09: with two finished tasks and the older one's `task_completed` receipt moved away, all three failed with "Result record is untrusted: .bridge/results/<older task>.json has no trusted task_completed receipt", while `prodex results show <newer task>` worked. `latest` now resolves to the newest trusted result, stepping past untrusted ones as `prodex pro latest` does, and fails with the untrusted record's reason only when no result is trusted. `bridge_list_results` lists the trusted results and adds `untrusted_skipped` (how many were left out) and `untrusted` (each one's task id and reason, with repo-relative paths). Showing or fetching an untrusted result by its task id still refuses it.
- `prodex pro blockers --cwd <repo>` reported a repo with one corrupt `.bridge/results/*.json` as having no consults at all. Found 2026-11-09: a repo reported as "3 of 3 consults" printed "No consults recorded in this repo." with rc=0 once the corrupt file was added, and `--json` said `"roots": 0`. The record's error was swallowed. The command now fails with "Result record is corrupt: .bridge/results/<file>.json. Move it aside or fix the JSON, then retry." Without `--cwd`, the other bridge roots are still reported and the one skipped is named on stderr with the same message.
- `prodex sessions cancel <id>` made the cancelled session the latest one. Cancelling stamped the session as just used: found 2026-11-09, after cancelling an older session by id, `prodex sessions show latest` showed that cancelled session, and `prodex sessions cancel latest` failed with "already blocked; it was cancelled before" while the newer session was still running. Cancelling now leaves the session's last-used time alone, so `latest` and the order of `sessions list` stay as they were; sending through a session still makes it the latest.
- `prodex pro blockers --since 2026-02-30` was read as 2026-03-02. A day the month does not have rolled over into the next month (found 2026-11-09). Such a date is now refused with "--since 2026-02-30 names a day that does not exist"; real dates, including 29 February in a leap year, dates with a time, and ages like `7d` or `24h` work as before.
- An option that takes one value, given twice, kept the first value without a word. Found 2026-11-09: `prodex tasks create --title First --title Second` saved the title "First", and `prodex ask --timeout-ms 300000 ... --timeout-ms 900000 --model Pro --model "GPT-5.6 Sol"` sent with a 300000 ms budget on Pro, so an agent that appended an override after its defaults got the default, and a long send could time out early. Every command now refuses the second one with "--timeout-ms was given twice; give it once, with the value you mean." The options meant to repeat (`--file`, `--attach`, `--tool`, `--command`, `--artifact`) still add one value each time.
- A value that starts with `--` was refused as missing: `prodex tasks create --title Fix --prompt "--dry-run should not write files"` said "--prompt requires a value", and `--prompt=x` was an unknown option with "Did you mean `--prompt`?". Found 2026-11-09. The first now says the value starts with `--`, which is read as an option, and to reword it so it does not (or to put `./` before a path); a value cannot start with `--` on any option. `--prompt=x` now says that options take their value as the next argument and shows `--prompt "x"`. A forgotten value followed by the next option (`--title --prompt ...`) still reads "--title requires a value".
- `prodex ui --help` failed with "Unknown option for ui: --help" and `prodex ui help` with "Unexpected argument for ui: help". Found 2026-11-09. Both, and `-h`, now print what `prodex ui` does.
- A help request carrying one of the command's own flags failed on that flag: `prodex tasks list --json --help` said "Unknown option for tasks list: --json". Found 2026-11-09. The help check listed the command's value options but not its switches, for `tasks list`, `receipts list`, `sessions list`, `pro blockers`, `pro list`, `pro latest`, `pro show` (`--json`) and `pro report-issue` (`--confirm`). Each now prints its help.
- `prodex version --bogus` printed the version and exited 0. Found 2026-11-09. `version` (and `--version`, `-v`) now refuses an argument it does not take, as every other command does, and `prodex version --help` prints its help.
- An argument that cannot be an option, such as `-` or `--`, was answered with advice for `prodex ask` whatever the command: `prodex tasks list -` said "If this is the prompt, put `--` before it: prodex ask -- "-"", and `prodex tasks create ... -- extra` the same. Found 2026-11-09. The hint is now given only by the commands that take a prompt, and names the one that was run (`prodex pro ask -- "-5"`, `prodex pro browser ask -- "-5"`, `prodex ask -- "-5"`); other commands say only that the option is unknown.
- `prodex setup --help` said the model rows "cannot be clicked", and `prodex pro browser help` that "no coordinate reaches them, so any other name warns"; `prodex pro help` said models such as GPT-5.6 Sol are rejected. Since 0.40.34 a model the picker lists is selected, and the 0.40.38 wording fix missed these lines. Found 2026-11-09. They now say that prodex picks the row with the keyboard, that a model the picker does not offer is a warning, and that a Chat step given as a model (`--model Pro`) moves the power slider.
- `prodex pro help` said "Creating a new project from the CLI is planned; for now create it in ChatGPT and pass --project", while the same help listed `--project-new "name"`, which has created projects since 0.40.3. Found 2026-11-09. The sentence is gone, and the selection options list `--project-new`.
- What `--effort max` means depends on its letter case: `Max` is the Work surface's Max rung, while `max` and `MAX` mean 매우 높음 (Extra High). The invalid-effort error and the `--effort` lines of `prodex pro help` and `prodex pro browser help` listed `max` among the aliases without saying so. Found 2026-11-09. They now say that max in any letter case but "Max" means 매우 높음, while "Max" is the Work rung; the mapping itself is unchanged.
- While `prodex ui` waited for an answer, its progress bar filled against a fixed 20 minutes, whatever the send's own budget was. Found 2026-11-09: the line read "0s / 20m  prompt sent, waiting for answer (budget 5m)", so a send with no model selected, which waits 5 minutes, timed out with a quarter of the bar filled. The bar now fills against the budget the send settles on, the one it names in "(budget ...)"; 20 minutes stands in only until the send has said.
- In `prodex ui`, a list longer than the terminal was printed whole and scrolled the top of the screen away. Found 2026-11-09 with 25 projects at 80x24: the screen started at "4 Project number 4", so the question, the settings panel and the cursor on row 1 were off screen; with colour on, the logo and the panel alone took 15 of the 24 rows. Rows from 10 on were also a column to the right of rows 1 to 9. The list is now a window that follows the cursor, with a line above and below it saying how many entries are out of view; on a short terminal the logo gives way first, then the panel; and the row numbers are right-aligned.
- The "attach files?" line of `prodex ui` split some paths it should have kept whole, and the send then refused them as missing files. Found 2026-11-09: `Bob's notes.pdf` dropped onto GNOME Terminal arrives as `'/home/u/repo/Bob'\''s notes.pdf'` and came back as three paths, `"My File".pdf` came back as `My File` and `.pdf`, and `C:\repo\#1\a.pdf` lost the backslash before `#1`. The line is now read the way a shell reads words, so quoted and unquoted parts next to each other make one path, and a path that starts with a drive letter or `\\` keeps every backslash. A backslash-escaped space (`My\ File.pdf`, from a macOS terminal) and an apostrophe inside a word (`it's.txt`) work as before.
- `prodex ui` counted some emoji one column wide that terminals draw two wide, so a row holding one overran the terminal by a column for each. Found 2026-11-09 with U+2705, U+2B50 and U+2764 U+FE0F. These and the other symbols Unicode lists as wide now count two columns, as does a symbol followed by U+FE0F. On a terminal narrower than 40 columns, rows were still cut at 40 and wrapped: at 32 columns every hint broke onto a line of its own, and the title and the footer wrapped too. Rows, titles and the footer are now cut to the terminal's width, down to 24 columns; a hint gives way before its label, and the logo is left out where it is wider than the terminal.
- `repo_write_file_apply` failed for a file whose name is longer than about 192 bytes, after `repo_write_file_dry_run` had accepted it. The new content is written to a hidden temporary file beside the target, whose name adds about 63 bytes to the target's, and a name may be at most 255 bytes: found 2026-11-09, a 203-byte name failed with `ENAMETOOLONG: name too long, open '/proc/self/fd/21/.aaaa....md.<pid>.<time>.<uuid>.tmp'`, naming an internal descriptor path. The temporary name now shortens its copy of the target's name, counted in UTF-8 bytes, so every name that fits can be written. A path with a name too long for the file system is refused, by the dry run and by the apply, as `Path <repo path> has a file or folder name too long for the file system`.
- The MCP bridge tools refused Korean text at about a third of the limit they advertise. `tools/list` gives each text field a `maxLength` in characters (10,000 for titles, ids and paths, 100,000 for prompts, summaries, commands and warnings), but the tools counted UTF-8 bytes, and a Korean character is three. Found 2026-11-09: a `bridge_create_task` title of 4,000 "가" was refused as "MCP title is too large (12000 bytes > 10000 bytes)", and a prompt of 40,000 as "(120000 bytes > 100000 bytes)". They now count characters, as the schemas do. `repo_write_file_dry_run` content stays limited to 1,000,000 bytes, the size of file the repo tools read and write: its schema now says so, and the refusal gives the size in bytes.
- `bridge_create_task` with `repo_id: ""` came back as the bridge store's raw validation dump (`[ { "code": "too_small", ... "path": [ "repo_id" ] } ]`). Found 2026-11-09: the tool schema allowed the empty string and the store requires at least one character. The schema now advertises `minLength: 1` for `repo_id`, so an empty one is refused as invalid arguments, as an empty title is.
- `prodex setup` printed a follow-up command that did not work in two cases. Found 2026-11-09: with a saved token that had expired, setup printed "Token expired: ...", then "it never expires" and `prodex status --show-token --url-only --unsafe-show-non-expiring-token`, which refuses an expired token; `--token-ttl-hours 1e-9` made such a token and exited 0. And `prodex setup --cwd <dir>` run from another directory printed the status command without `--cwd`, so running it as printed failed with "status requires local MCP setup". An expired token now gets `prodex setup --token-ttl-hours <hours>`, the commands setup prints carry the `--cwd` it was given, and a TTL too small to outlast the moment the token is made is refused, as a TTL of 0 is.
- Running `prodex setup` over a config with one invalid field replaced all of it. Found 2026-11-09: with `browser_defaults.effort` edited to "Extra High", `status` called the config corrupt, and `prodex setup --port 51241` then put a new random token in place of the saved one, dropped the valid `model` and `project` and the token's expiry, and reset `created_at`, without a word; every client holding the old URL was refused from then on. Setup now keeps every field that is still valid, names each one it dropped, and says whether the token was kept. A token whose saved expiry cannot be read is replaced rather than kept without one, and a file that cannot be read at all is reported as replaced, with the token changed.
- A non-loopback host in `.bridge/config.local.json` was a dead end. Found 2026-11-09: with `"host": "0.0.0.0"` edited in, `status`, `start` and plain `prodex setup` all printed only "HTTP MCP host must be loopback-only, such as 127.0.0.1 or localhost...", and nothing said that `prodex setup --host 127.0.0.1` replaces it. The message now names the host, says it came from the config file, and names that command, with `--cwd` when the command was given one (plain `prodex setup` when only `server_url` carries the host). prodex still serves loopback hosts only.
- `prodex setup --help` listed `--allow-model-fallback` among the browser defaults setup saves, and `prodex setup --allow-model-fallback` failed with "Unknown option for setup". It was never a saved default: since 0.39.5 it has been a choice made per send (`pro browser ask --allow-model-fallback`, or `allow_model_fallback` on `pro_consult`), and the line in the setup help was a mistake. The setup help no longer lists it.

## 0.40.51

### Fixed
- While `prodex ui` waited for an answer, its progress line was wider than the terminal, so it wrapped, and each redraw cleared only the wrapped row: found 2026-11-09 at 80 columns, the line for "prompt sent, waiting for answer (budget 5m)" was 102 columns, and a new row appeared every 250 ms until the answer came. The label is now cut to fit the terminal, counted in columns so Korean text fits as well, and the elapsed time, budget and "ctrl-c to stop" stay whole.
- `prodex tasks complete --artifact path=text` wrote the file before it looked at the task, so a completion that was then refused had already replaced it. Found 2026-11-09: completing a finished task again, or naming a task id that does not exist, overwrote that path's saved answer, and `prodex results artifact` for the task that owned it failed from then on with "Result artifact changed after finalization". Completing an open task with another task's artifact path replaced that task's answer and was accepted, and a path refused as not a result artifact was written anyway. The task and the paths are now checked first, a finished task's files are left alone, and a path that already holds other text is refused.
- The "Model hints" a consult saves with its answer (and the `model_hints:` line of `prodex pro browser status`) could carry the prompt instead of the model. They were read from the first model selector in the page and from every visible form, and a page can hold more than the composer: with a message open for editing ("Edit message"), each line of that message naming a word such as "Pro", "latest", "high" or "auto" was saved as a hint, and after a new chat the home page's hidden composer, still mounted ahead of the conversation's, supplied its own model. Text left typed in the composer was read the same way. Hints now come only from the visible composer outside the messages, without the text typed into it.
- Editing a file through the MCP repo tools (`repo_write_file_dry_run`, then `repo_write_file_apply`) reset its file mode. The new content is written to a new file that replaces the old one, and that file got the default mode: found 2026-11-09, an edited `build.sh` lost its executable bit (755 became 644), and `repo_stage_reviewed_paths` then staged `mode change 100755 => 100644`, so the commit broke the script. A file kept at 600 became readable by everyone. The replacement now takes the mode of the file it replaces.
- `repo_stage_reviewed_paths` passed the reviewed paths to git as patterns. Found 2026-11-09: with only `pages/[id].tsx` reviewed and applied, an unreviewed local edit of `pages/i.tsx` was staged too, while the receipt listed one path. A reviewed `x[0-9].txt` next to a modified `x1.txt` failed as "Staged content changed", and undoing the stage wrote x1.txt's content into the index under `x[0-9].txt`. A file named `:!draft.md` left every other modified and untracked file staged. Paths now reach git literally.
- Writing back a file read with `repo_read_file` dropped its final newline. The read returns the lines without a newline after the last one, so the written content had none, and the dry run's diff showed it only as a removed line that is easy to miss. A file that ends with a newline now keeps it (CRLF for a CRLF file) unless the new content is empty.
- A file that is not UTF-8 was corrupted by a repo write. It was read as UTF-8 with its other bytes replaced, then written back that way. Found 2026-11-09: in an EUC-KR file, editing only its last line destroyed the Korean text of the first, and the dry run's diff showed that line as unchanged. A UTF-16 file was rewritten as UTF-8 without its BOM. The dry run now refuses a file that is not UTF-8 text and says why.
- `repo_write_file_dry_run` accepted content that `repo_write_file_apply` then refused as too large, blaming the target file. The size limit (1,000,000 bytes) was checked before the CRLF endings and BOM the file keeps were restored, which add bytes. It is now checked on the content that will be written.
- MCP `repo_search` never searched hidden files: `.github/` workflows, `.eslintrc.cjs`, `.husky/` and the like came back with no matches, even with a glob such as `.github/**`, although `repo_read_file` reads them. Found 2026-11-09. They are now searched; `.env` files, `.git`, `.bridge` and key material stay out of the results as before.
- `repo_search` dropped a match on a line that is not UTF-8 (a Latin-1 `café`, say), and every match in a file whose name is not UTF-8. Such a line now comes back with the unreadable bytes shown as replacement characters.
- One directory `repo_search` could not read (a database volume owned by another user, for one) failed the whole search with the raw ripgrep command line, and the matches found everywhere else were thrown away. Those matches are now returned.
- A broad `repo_search` (a few thousand matching lines) failed as "returned too many matches" instead of returning its first 100 marked `truncated: true`. A query containing a line break failed with the raw ripgrep command line; it now says that a search matches one line at a time.
- `repo_read_file` and the repo write tools refused a top-level file whose name starts with two dots, such as `..notes.md`, as escaping the repository.
- Reading a task, session or receipt key while another prodex process updated it could fail as "Target path changed during read file operation", without naming the file. Records are replaced by renaming a new file over them, and the read refused when the file it had opened was no longer the one at the path. Found 2026-11-09: with one process rewriting a session, 171 of about 1,100 reads from another failed; `prodex tasks list`, `sessions show` and MCP `bridge_list_tasks` failed the same way while a consult was updating its records. Such a read is now made again, up to five times, with every check repeated; a file swapped for a symlink is still refused at once.
- A task claimed and completed at the same moment (`prodex tasks claim` next to `prodex tasks complete`, or the MCP `bridge_claim_task` and `bridge_complete_task`) could end up claimed with no result, although both reported success. Only claims took a lock, so a claim that had read the task as new wrote "claimed" over the completion: found 2026-11-09, 5 of 30 tasks with real processes. The task then sat in `tasks list --status claimed` next to a done result and its receipt, and its claimer could not complete it. A claim lock left behind by a crashed claimer also let two claimers both win, since each deleted it and made its own (6 of 15 rounds of four claimers). Claims and completions now share one lock per task, held by a live process; a crashed holder's lock is taken over safely.
- MCP `bridge_complete_task` naming an artifact that does not exist failed with the raw `ENOENT: no such file or directory, lstat '<absolute path>/.bridge/artifacts/results'`. Found 2026-11-09. The message named the parent directory rather than the missing file, and handed the machine's home and repo path to the MCP client, over HTTP as well. Reading a result whose artifact was deleted afterwards did the same. Both now say `Artifact not found: <repo path>`.
- Pasting a prompt of several lines into `prodex ui` sent only its first line. The prompt was read by a line reader that stops at the first line break, so a pasted "Explain this stack trace:" followed by the trace went out as `-- 'Explain this stack trace:'`, and the rest of the paste was dropped without a word. Found 2026-11-09 driving the picker in a pty. The prompt step now asks the terminal to mark pastes (bracketed paste), keeps a paste's line breaks in the prompt, and ends the prompt only on an Enter typed after the paste. The mode is switched off again once the prompt is answered, cancelled with ctrl-c or cut short by the end of input. A terminal that does not mark pastes sends one as if it were typed, so an Enter followed within 100 ms by more input is taken as a line break inside a paste; the paste's later lines stay in the prompt instead of being lost or read as file names by the attachment question. The echoed equivalent command quotes the whole prompt, line breaks included. Checked in tmux with a marked and an unmarked paste of a three-line stack trace: each sent all three lines.
- In `prodex ui`, "New chat in an existing project" listed recent conversations from outside the project when the sidebar's project ids could not be read. The project list then falls back to names alone, and a project without an id matched every conversation, so an unrelated chat appeared under the project's name and picking it sent the prompt there with `--target-url <that chat> --confirm-target`. Found 2026-11-09 reading the fallback. A project whose id is unknown now offers no chats and goes straight to a new chat in that project (`--new-chat --project <name>`).
- When `prodex ui` stopped before sending, the reason was written on the picker's alternate screen just before the picker left it, so it disappeared and the picker exited with nothing on screen. This hid "No recent conversations were readable. Start a new chat instead.", "No projects are visible in the ChatGPT sidebar.", "Nothing to ask." and "Cancelled.". Found 2026-11-09 with the conversation list failing to load. These messages are now printed on the normal screen after the picker leaves the alternate screen. Checked in tmux for all four.
- After a send from `prodex ui`, the shell prompt that followed was drawn over "Sending. Equivalent command:" and the command printed under it. The picker left its alternate screen before the send and again when it returned, and each exit puts the cursor back where the picker opened. Found 2026-11-09 in tmux. It now leaves once.
- A stdio MCP call the tool schemas accept could end the session without a word. The stdio server closed on any message over 1 MiB, while `repo_write_file_dry_run` takes 1,000,000 characters of content and JSON escaping makes such a call larger: measured 2026-11-09, content with a newline every 20 characters was a 1.05 MB message. Nothing was logged, and the server then either exited with code 0 or stayed running without answering, so the client waited out its tool timeout (about 28 hours in Claude Code). It stayed running when the oversize message had arrived whole: the server only paused its input, and the open pipe kept the process alive. A message may now be up to 128 MiB, which covers the largest call any tool accepts with every character escaped (`bridge_block_task` with full lists, about 127.3 MB); a test now checks every tool's schema against the limit. A message over it prints one line on stderr with its size and the limit, and the server exits with code 1, so the client sees it disconnect. A malformed message is still reported and skipped without closing the session.
- Cancelling a `pro_consult` (Esc in the client, or the client's tool timeout) did not stop it: the MCP request's cancellation never reached the send, so the prompt still went to ChatGPT afterwards. Measured 2026-11-09 with a stand-in browser: the prompt was "submitted" 1.5 seconds after the client cancelled. A cancelled consult now stops before its prompt is submitted: it is not started at all if cancelled first, leaves the queue if it is waiting for another send to finish, launches no browser recovery, and is checked once more right before the prompt is submitted. It is recorded as blocked with `consult_cancelled`, and a cancelled follow-up does not use up any of the follow-up budget. A consult cancelled after its prompt was submitted carries on as before, and its answer is saved.
- The HTTP MCP server (`prodex start`) never let go of a session: each initialize kept its MCP server and transport until the client sent DELETE, which clients rarely do, about 170 KB each. Measured 2026-11-09: memory grew from 92 MB to 1 GB over 5,000 initializes. A session with no request for 30 minutes and no stream open is now closed, and at most 100 sessions are kept, so initializing one more closes the least recently used. A request with a closed session's id gets `404`, as an unknown session does, which MCP clients answer by initializing a new session. The check runs on a timer that does not keep the process running and stops when the server does.
- `prodex doctor` printed `config: ok` when the configured port was held by a program `prodex start` could not share it with, so start then failed on the port doctor had called fine. Found 2026-11-09. Any server answering `/mcp` with 200, 400 or 401 was taken for prodex, which also covered another repo's `prodex start` on the default port 8787, and a program that does not speak HTTP, or accepts the connection and says nothing, was taken for a free port. Doctor now asks the holder's `/health` whether it is prodex and tries this repo's token on it; each of those cases prints a `config_warning:` naming what holds the port. A port where nothing accepts the connection still counts as free, including on WSL, where a free loopback port lets the attempt time out instead of refusing it.
- `prodex ask` (and `prodex pro ask`, `prodex pro browser ask`) took an unquoted prompt containing the word "help" for a help request: `prodex ask can you help me fix this` failed with "Unexpected argument for ask: can". Found 2026-11-09. Among a prompt's words, "help" now asks for help only on its own (`prodex ask help`); `--help` and `-h` still do anywhere before `--`.
- `prodex pro ask -- what does --project do` was refused with "--project only applies when sending", although every word after `--` is the prompt. The check for send-only options now looks only before `--`.

## 0.40.50

### Fixed
- An MCP follow-up (`pro_consult` with `continue_task` or `continue_thread`) used up one of the automatic follow-ups (`PRODEX_MAX_AUTO_FOLLOWUPS`, default 5) even when the browser refused it before anything was typed. Measured 2026-11-02 in the browser container: two follow-ups in one conversation refused as `composer_not_ready` were recorded as its follow-ups 3 and 4 of 5, so the agent had one left with no prompt sent. A follow-up is now reserved once its prompt is typed, right before it is submitted. A follow-up the budget no longer covers is still refused before any task is created or the browser is touched, and a send that fails or is uncertain after submitting still counts. If another follow-up uses the last of the budget while this one waits for the browser, it stops before submitting as `awaiting_user`.
- A follow-up with `--tool` (or MCP `pro_consult` `tools`) sent after a new chat in the same tab was refused as `Selected "Web search" but the composer never showed it as active.` although the tool was on, and the tool was left on in the composer. A new chat leaves the home page's composer mounted in a hidden workspace ahead of the conversation's composer, and the check read the first editor in the page, which was that hidden one. Measured 2026-11-03 in the browser container on a test conversation: the follow-up was refused as above with the tool showing in the visible composer; the same check reading the composer the prompt is typed into, built on the container branch, sent it. The tools button lookup also skips an open "Edit message" editor, as the model lookup now does.
- A follow-up that named a model or a reasoning step failed as `composer_not_ready` ("model selector button not found") for as long as a message in the conversation was open for editing, and the advice to retry could not help: only reloading the page did. "Edit message" on a user turn opens a form with its own editor inside the transcript, ahead of the composer, and the model lookup took the first editor on the page, whose form has no model selector. Found 2026-11-03 tracing four follow-ups the browser container refused on 2026-11-02 while new chats in between went through; reproduced on a test conversation by opening "Edit message", where this lookup from 0.40.49 refused as above. It now skips editors inside a message, as typing the prompt already did.
- A consult's session id carried the start of its prompt, lowercased: a prompt beginning "Reply with only the word" became `sess_<date>_<time>_<random>-reply-with-only-the-word-...`, its first 31 characters. The session record itself does not keep the prompt, but the id is listed by `prodex sessions`, written into receipts, and returned by MCP `bridge_list_sessions`, which the HTTP MCP server answers for any client holding its token. Found 2026-10-30 reading a session listing. A new session id is the date, the time and a random part only. Ids already recorded are read as before.

## 0.40.49

### Fixed
- When ChatGPT's page could not draw an answer, prodex saved the page's own error, "This response couldn’t load", as the answer, and the consult reported done with its request verified. `pro browser recover` saved the same sentence again, because the tab was already on the thread and was not loaded again. Found 2026-10-30 in the browser container: Chromium could not start threads there, and ChatGPT held the finished answer ("OK") while the page showed the error in its place. A send now stops as `answer_render_failed` and names the `recover` command. Recovery loads the thread once more when it finds the error, and returns the answer drawn after that. If the error is still there, recovery stops as `answer_render_failed` instead of saving it. Checked live on WSL by marking an answer the way the failed page did: 0.40.48 recovered the error text; the fix blocked the send, then recovered "PROBE7731" once the page could draw it.
- `--tool "  "` (a tool name of only spaces, such as an empty script variable) was accepted, and the prompt went out with no tool and no warning. Measured 2026-10-29. MCP `pro_consult` with a blank entry in `tools` did the same. Both now stop before the browser with "--tool is blank".
- `--continue` (and MCP `continue_thread`) matched the project by the end of a recorded thread's address, so `--project Notes` also accepted a conversation of a project called "My Notes" (`g-p-<id>-my-notes`). The project's id is read from the sidebar first; when the sidebar could not be read and no recorded thread carried exactly that name, the follow-up continued the other project's conversation. The thread it continues skips the project step, so the prompt went into that project. Found 2026-10-30 reading the matcher. The name must now be all of what follows the project id.
- `--project` could not reach a project that the ChatGPT sidebar keeps behind "Show more". The sidebar lists only its first projects, and the rest are not in the page until that button is pressed. Measured 2026-10-30: 9 of 25 projects listed. A send to any of the other 16 failed as "project not found in sidebar (9 projects visible)". `pro browser projects` listed the same 9, and `--continue` could not read the other projects' ids. A send now presses "Show more" once when the project is not among those listed. The listing does the same, so it shows all 25. The sidebar has no control to fold the list again, so it stays expanded. Checked live on WSL: 0.40.48 listed 9 projects and this build 25. In the page, a project that had been hidden went from "not found" to found once the list was shown. No message was sent to a real project.

## 0.40.48

### Fixed
- Answers lost their horizontal rules. ChatGPT's newer answer renderer draws a `---` rule as an empty `div[data-d-component=divider]`, and prodex read only `<hr>`, so an answer showing a rule between two sections came back with the sections run together. The rule now comes back as `---`. Found 2026-10-29 comparing a live answer with the page.
- In an answer's list, everything after an item's first line came back at the left margin: a code block under a numbered step, a table, a quote or a second paragraph inside an item, so in the returned markdown it was no longer part of the list (the steps after it started a new list), and a list nested under item 10 or later was indented three spaces where it needs four, so it was not nested. An item's later lines now sit under the item's text. Found 2026-10-29 comparing live answers with the page.
- Sends failed as "ChatGPT model menu did not open after clicking the selector" when the page ignored the press on the model selector. Measured 2026-10-29 on WSL with the machine under load (load average 10-19): a send that started from a conversation pressed the selector after the new chat loaded, the press reached it while it read closed, and nothing happened, so the consult was blocked; across five runs 9 of 23 sends failed this way, every one of them a send that started from a conversation. prodex now presses a selector that still reads closed once more after a second and a half (one that reads open is left alone, as a press would shut it). The same wait serves `prodex pro browser models` and setup's model listing. With the fix, 18 of 18 sends under the same load went through, 4 of them on the second press.
- Inline code that held a backtick came back as broken markdown. An answer showing the code ``a`b`` or ``echo `date` `` returned `` `a`b` `` and `` `echo `date` ` ``, which markdown reads as a different span followed by stray backticks. Inline code is now wrapped in a backtick run longer than any inside it, padded with a space where markdown needs one. Found 2026-10-29 comparing a live answer with the page.
- Tables in answers lost their column alignment: a column written `:---`, `:---:` or `---:` came back as `---`, so a right-aligned column of numbers returned left-aligned. ChatGPT's newer answer renderer marks the alignment on each cell (`data-d-align` start, center or end), and the separator row now carries it. Found 2026-10-29 comparing a live answer with the page.

## 0.40.47

### Fixed
- Links in answers carried a tracking parameter the answer never wrote. ChatGPT's link component appends `utm_source=chatgpt.com` to every link it renders, and prodex copied the rendered address: a link written as `https://example.com/page` came back as `https://example.com/page?utm_source=chatgpt.com`, and `https://example.com/b#sec` as `https://example.com/b?utm_source=chatgpt.com#sec`. Found 2026-10-28 by comparing a live answer's source with its rendered links. prodex now drops exactly that parameter from answer links and source links, keeping the rest of the query and the fragment. Two changes the page makes cannot be undone from the rendered link: it re-encodes the query (`%20` comes back as `+`), and it replaces a `utm_source` the answer wrote itself.
- Answers lost their italic and strikethrough. ChatGPT's newer answer renderer marks them as `span[data-d-font-style=italic]` and `span[data-d-text-decoration=line-through]`, and prodex read only that renderer's bold marker, so "*better*" and "~~old~~" came back as plain words and bold italic as bold. Found 2026-10-28 with live Instant sends; on the same answer prodex now returns "The ~~old~~ idea became a *better* and ***brilliant*** solution."
- A prompt containing a url with "&" in it (a query string such as `?q=a&page=2`, bare or inside a markdown link) was sent and answered, then refused as `request_mismatch` ("may belong to another session"), and the answer was not returned. The composer stores such a url as `[url](url)` and escapes the "&" only in the second half, and prodex undid only some markdown escapes before comparing, so the two halves never matched. Found 2026-10-28 with live Instant sends; a send with both forms now returns its answer. Every markdown escape is now undone before the comparison. The stricter check used to tell apart conversations that open the same way also undid escapes only after folding links, so it missed links whose halves the composer escaped differently; it now undoes them first.

## 0.40.46

### Fixed
- The interactive picker (`prodex ui`) measured rows in UTF-16 units, so a Korean conversation or project name took twice the room it was given and wrapped into the next row: measured at width 40, a row came out 94 columns wide. When a colored row was cut, the cut could fall inside the color and drop its reset, so the color ran on into the rows below; an emoji could be cut in half; and hints and the settings frame went out of line after wide names. Found 2026-10-28 rendering a Korean title. Rows are now measured in terminal columns, color codes are kept whole and closed after a cut, characters are never split, and hints and the frame line up.
- Answers lost every line break inside a paragraph. ChatGPT's newer answer renderer shows a paragraph's single newlines as line breaks (`white-space: pre-line`), and prodex collapsed them like source whitespace: an answer showing "alpha" and "beta" on two lines came back as "alpha beta", and a multi-line answer written without list markup came back as one line. Found 2026-10-28 with live Instant sends; the fixed reader returns "alpha\nbeta" from the same page. Text the page keeps on separate lines now stays on separate lines; spaces and tabs still collapse as before.

## 0.40.45

### Fixed
- Send pacing (one visible-browser send per ten seconds by default) was tracked per repo, in `.bridge/last-browser-send`, although every repo on the machine drives the same browser. Sends from two repos, or two worktrees of one, followed each other at machine speed. The pause also ran before the send lock: a send queued behind another posted the moment the lock freed. Found 2026-10-27 reading the pacing code; reproduced with a test that sends from two repos. The marker now sits beside the machine-wide send lock, and the pause runs once the lock is held, right before the send.
- A send that stopped because the browser tab was still generating another answer advised "A new topic can go to a new chat instead", even when it had been started with `--new-chat`. Every send waits for the shared tab, since leaving a thread mid-answer could lose that answer, so the advice sent callers into the same wait. Its recover command also read `--target-url <thread-url>` while the generating thread was on screen. Found 2026-10-27 when a `--new-chat` send waited five minutes behind another session's Pro answer. The advice now says that a new chat waits as well, and names the generating thread in the recover command.
- Records of a failed consult redact the project name, and the redaction replaced it as a plain substring: with a project called "Go", "Google" was recorded as "<project>ogle", and a blank default project saved before blank names were refused turned every space of a recorded blocker into "<project>" (seen in `prodex pro blockers` on 2026-10-27). A name is now redacted only where it stands as a word at an ASCII letter or digit, a name in a script like Korean is still redacted with the particles that attach to it, and a blank name is ignored.
- `prodex setup --host ::1` was refused with "HTTP MCP host must be loopback-only", although `::1` is the IPv6 loopback address. Found 2026-10-27 probing `setup`. The listener and every URL prodex prints are IPv4-shaped, so `::1` stays unsupported, and the refusal now says so and to use `127.0.0.1` or `localhost`.
- `prodex sessions cancel` rewrote any session as blocked and cancelled, including one whose consult had already answered, so the session record said cancelled while its task and result said done. `sessions cancel latest` did this to the newest session whatever its state. Found 2026-10-27 probing the ledger. A session that is already done or blocked is now left alone, with a message saying so; cancel marks only a session left running or a preview.
- A blank default project saved for a repo before 0.40.43 (`prodex setup --project "  "` was accepted then) was still used by every send from that repo: the send searched the shared browser's sidebar for a project with no name and failed as project_not_found. Found 2026-10-28 when a send from such a repo did exactly that. A send that would use a blank saved default now stops before the browser and says to clear it with `prodex setup --clear-project`; `--project` or `--no-project` still send.
- `prodex pro browser project-delete --name <project>` previewed the deletion and said "Re-run with --confirm-delete to go ahead", but prodex does not automate project deletion, so the confirmed run always failed as unsupported (the help line already said so). Found 2026-10-28 reading the command. The preview now says nothing was deleted and that the project is deleted from its menu in the ChatGPT UI.

## 0.40.44

### Fixed
- 0.40.43 could free a browser send lock that a live send still held, on WSL and in the Linux container. Its stale-lock check (added in 0.40.43) converted the holder's process start time to wall-clock time through the kernel's boot time, and on WSL2 that boot time keeps moving: measured 2026-10-27, about 3 to 4 seconds every 30 seconds, and 30 minutes over a day with the host sleeping. A few minutes into one send, the next send judged the holder's pid reused, removed its lock and drove the same tab mid-answer; a send of ours ran while another session's Pro consult was generating. Lock files now record the holder's start time in clock ticks since boot, and a holder counts as gone only when that pid's start ticks differ, which no clock step affects. A lock written by an older prodex is still freed only when it predates the last boot.
- In the interactive picker (`prodex ui`), a file dragged onto a macOS terminal at the "attach files?" prompt arrives with its spaces backslash-escaped (`My\ File.pdf`), and the line was split into `My\` and `File.pdf`, neither of which exists. Found 2026-10-27 reading the attachment parser. A backslash before a space or shell punctuation is now read as an escape; a backslash before a letter, as in a Windows path, is still part of the path.

## 0.40.43

### Fixed
- `prodex pro blockers --since 7`, with the unit forgotten, was read as the date 2001-06-30, so the report quietly covered every consult ever recorded instead of failing. An age too large to be a date (`--since 999999999d`) failed with only "Invalid time value". Found 2026-10-27 probing the flag. `--since` now takes an age (`7d`, `24h`) or a calendar date starting `YYYY-MM-DD`, and refuses anything else, including an oversized age, with a message showing both forms.
- `prodex pro blockers` counted a repo's consults once for every spelling of its path in the machine-wide bridge registry. On a case-insensitive drive (WSL `/mnt/d`, macOS) the same repo was registered as `/mnt/d/MyProject/x` and `/mnt/d/myproject/x`, because resolving the path keeps the letter case it was given. Measured 2026-10-27 on one machine: 1247 consults across 27 roots reported, where 648 consults in 21 repos exist. The registry is now read, and new repos added, by which directory a path names rather than by its spelling, so each repo is counted once.
- The HTTP MCP server (`prodex start`) answered `Authorization: bearer <token>` with 401 as if the token were wrong; only the exact spelling `Bearer` was accepted, though the scheme is case-insensitive. A request with a malformed `Host` header failed with a 500, because the header was used to parse the request path. Found 2026-10-27 probing a running server with curl. Any letter case of `Bearer` now works, the `Host` header is no longer read, and a request target that cannot be parsed gets a 400.
- `prodex tasks complete` (and MCP `bridge_complete_task` / `bridge_block_task`) accepted the same artifact path twice. On the CLI the second `--artifact` text silently overwrote the first, and the result listed the file twice, so `prodex results artifact <task>` refused with "multiple result artifacts" while naming one file twice. Found 2026-10-27 probing the ledger. A repeated artifact path is now refused before anything is written, naming the path.
- `prodex ask --project "  "` and `--project-new "  "` (and the same through MCP `pro_consult`) passed every check and went to the browser, where `--project-new` would type a blank name into ChatGPT's new-project dialog. `prodex setup --project "  "` saved a blank default project that every later send then tried to open. Found 2026-10-27 probing the flags. A project name that is only spaces is now refused before anything is saved or sent.
- A browser send lock left behind by a send that died with the machine, the WSL VM or its container (a crash, reboot, `wsl --shutdown`, `kill -9` or container restart) could block every later send. The lock named a pid, and once that pid was reused by an unrelated process the lock counted as held: each send waited out its whole budget and failed with "Another prodex browser send is in progress ... Retry once it finishes". Reproduced 2026-10-27 with a 2020 lock naming pid 1. The holder now counts as gone when the process behind its pid started after the lock was written (on Linux), or when the lock predates the last boot (elsewhere). A live holder still blocks as before. The same applies to the follow-up budget lock.
- Two prodex processes opening a repo with no ledger yet at the same moment (two agents' first consults, say) could fail one of them with ".bridge/receipt-key.local is corrupt. Move it aside and recreate write receipts.": the receipt key is created and then written, and the other process read it in between and found it empty. Following that advice would discard a good key. Seen 2026-10-27 as a CI failure on macOS and reproduced deterministically in a test. A key file that is still empty is now waited on briefly as a write in progress; one that stays empty is still reported as corrupt.
- With `PRODEX_BROWSER_DIAGNOSTICS=1`, a failed send left a screenshot of the ChatGPT page and a page snapshot with the thread URL and title under `.bridge/diagnostics/`, and nothing ignored that directory. The captures showed up in `git status` and went in with `git add -A`, though the help says they stay local. Found 2026-10-27 reading the capture code; reproduced in a scratch repo. `.bridge/.gitignore` now lists `diagnostics/`, and existing repos get the line the next time prodex opens their ledger.
- `prodex init` appended `node_modules/` and `dist/` to the root `.gitignore` of whatever repo it ran in, so in a project that commits `dist/` (a JavaScript GitHub Action, for one) new build output silently stopped being tracked. It also rewrote `.bridge/.gitignore` from an older list without `last-browser-send`, so the send-pacing marker showed up as untracked and went in with `git add -A`. Found 2026-10-27 running `init` in a repo that commits `dist/`. The root ignores are now added only in a prodex source checkout, as the docs already said, and `.bridge/.gitignore` keeps the full list.
- `prodex start`, `status --show-token` and `tunnel url` refused an expired token with the whole message lowercased, so the expiry printed as `2026-10-26t00:00:00.000z`, which is not an ISO time, and the advice read "create a new url". Found 2026-10-27 starting the server with an expired token. Only the first letter is lowercased now, so the time and the advice read as written.

## 0.40.42

### Fixed
- `--attach` (and MCP `pro_consult` `attach`) uploaded files that `--file` and `repo_read_file` refuse: `.env` files, `.git` contents and key files, and a symlink inside the repo pointing to a file outside it, whose target was uploaded. It only checked that the path was inside the repo and existed. Found 2026-10-26 reading the code; reproduced with a test against the send. Attachments now get the same sensitive-path and symlink checks before anything is sent, and the refusal names the file and the reason.

## 0.40.41

### Fixed
- `prodex pro browser recover` (and MCP `pro_recover`) accepted any chatgpt.com URL as the thread to recover: `--target-url "https://chatgpt.com/c/abc def"`, the home page or a project page took the send lock and moved the shared ChatGPT tab there, and a non-ChatGPT host was refused with "Resolve the visible browser issue manually", which was not the problem. Measured 2026-10-26. The target must now be a conversation URL (`https://chatgpt.com/c/<id>`, also inside a project); anything else is refused before the browser is touched, with a message saying what is expected.
- A prompt that mentions the same words both plainly and in backticks (`run npm test, then \`npm test\` again`) was sent, then refused as `request_mismatch` and its answer withheld. ChatGPT shows inline code in the sent turn without its backticks, and prodex put them back by searching the text, so they landed on the first plain occurrence and the turn no longer matched the prompt. Measured 2026-10-24: two sends of a 28k-character consult were refused although both had posted; reproduced 2026-10-25 with a one-line prompt. The backticks are now placed at the code spans themselves.
- `--model Instant` (or Medium, High, Extra High) was not applied: on the current picker those are steps of the effort slider, not models, so the send warned `model_not_applied` and went out on whatever step was saved - measured 2026-10-22, a request for a fast answer ran at the saved Pro step. Only `--model Pro` was moved to the slider. Every Chat step named as a model is now applied to the slider with the same `model_is_now_an_effort` warning, and, as `--model Pro` already did, it takes precedence over a saved effort default instead of being "ignored in favour of --effort Pro", a flag nobody typed. Max and Ultra stay model names because they are Work rungs.

## 0.40.40

### Fixed
- `repo_search` with a query that is not a valid regular expression, such as `(` when looking for a call, failed with "Command failed: <local rg path> --no-config ..." and ripgrep's parse error, and the tool did not say that its query is a regular expression (a literal `a(b)c` silently found nothing). Measured 2026-10-21 over MCP. The error now says the query is a regular expression, names the problem ("unclosed group"), and how to escape it; the tool description says so too.
- A prompt carrying a markdown link whose url has `_` or parentheses (`[docs](https://en.wikipedia.org/wiki/Function_(mathematics))`) was sent, then refused as `request_mismatch` ("The visible user turn does not match this prodex request") and its answer withheld. Measured 2026-10-21: the composer autolinks the url and escapes the copy in the link text (`Function\_(mathematics)`) differently from the copy in the href (`Function_\(mathematics\)`), so the two were not recognized as one autolink. Escapes are now undone before autolinks are collapsed.
- `prodex pro report-issue` stamped every report with the prodex version doing the filing, so a consult that failed weeks ago on an older release was reported as a failure of the current one. Found 2026-10-21: a 2026-09-29 failure previewed as `prodex 0.40.39`. Records do not store the version that ran a consult, so the report now says when the consult was blocked and labels the version row "prodex filing this report"; the time places the failure among releases.
- A relative `--file` that leaves the working directory (`--file ../x.md`) failed with the internal "Path must stay inside the repo-relative root", while the same file given as an absolute path got guidance naming the repo root and `--cwd`. A relative path that leaves and re-enters the repo (`../repo/x.md`) was refused although it points inside. Found 2026-10-21 probing 0.40.39. Relative paths are now resolved like absolute ones: inside the repo they are read, outside they get the same guidance, and `--file .` says it names the repo root itself. A file whose name starts with `..` (such as `..notes.md`) is no longer mistaken for an escape.
- `prodex ask --dry-run` points at `prodex pro ask` for previews, but `prodex pro ask --attach file` or `--tool web-search` stopped with a bare "Unknown option", and `prodex pro help` listed both flags on the preview line. Found 2026-10-21 probing 0.40.39. The preview now says each one only applies when sending and names `prodex pro browser ask`, and the help no longer lists them on the preview line.
- `prodex tasks create` was listed with `--attach` and `--tool`, which it never accepted (a task record has no place for either), so following the help ended in "Unknown option". A sweep of every help line against each command's accepted options on 2026-10-21 found only this and the `pro ask` line; both are corrected.
- Writing a file through the MCP repo tools turned a CRLF file into LF and dropped a UTF-8 BOM. `repo_read_file` hands an agent `\n` endings, so writing the edited text back changed every line of a CRLF file (measured 2026-10-21). `repo_write_file_dry_run` now keeps CRLF when the file uses it throughout and the new content carries no CR, and keeps a BOM the new content leaves out; the preview hash and the applied bytes are the kept form.
- `prodex setup --token-ttl-hours` with a value large enough to put the expiry past year 9999 (about 70 million hours or more) printed a raw schema dump (`"code": "invalid_string" ... token_expires_at`). Measured 2026-10-21. It now says the value is too large and suggests 8760 for a year; nothing is written.

## 0.40.39

### Fixed
- A mermaid diagram in an answer was dropped from the saved answer. Measured 2026-10-21 on ChatGPT build `9e0e8636`: ChatGPT draws it as an SVG preview whose page text is only the toolbar and node labels. Its source is now read from the preview's page state and saved as a ```` ```mermaid ```` block; when it cannot be read, a "[mermaid diagram - open the thread to see its source]" line marks the spot instead of nothing. Verified live: the saved answer kept the flowchart source.
- When `prodex pro browser login --background` handed a signed-in profile to headless Chrome and Cloudflare stopped it (`cloudflare_check`), the message only said to inspect the headless failure. Measured 2026-10-20 on M3: headless Chrome reports itself as `HeadlessChrome` and stays on Cloudflare's check right after a visible sign-in. It now says so, and names the way out: a virtual display on Linux (`--virtual-display`), or the browser container on macOS.
- `prodex pro browser login --background` (and `--recover-visible`) waited only 5 s for the browser lock, so while an agent sent consults back to back the handoff never got its turn, and the failure said to "raise --timeout-ms", which `login` does not accept. Measured 2026-10-20 on M3. They now queue for up to `--wait-timeout-ms`, and the message names that option.
- A prompt that starts with a dash, such as `prodex ask "-5 + 3, what is it?"`, failed with only "Unknown option". Anything that cannot be an option now says to put `--` before the prompt, with the exact command.
- `--file` refused a text file saved by Windows Notepad as "Unicode" (UTF-16 with a byte order mark) as "not a text file", because it was read as UTF-8. Files that start with a UTF-16 byte order mark are now decoded as UTF-16 when read through `--file` or the MCP `repo_read_file` tool; nothing is re-encoded on write. Verified live: a UTF-16 LE file answered with its value.

## 0.40.38

### Fixed
- Over MCP, a blocked `pro_consult` came back only as error text naming a CLI command (`prodex pro browser recover --target-url ... --request-id ...`). The structured record with its `thread` and `blocker` was dropped, so an agent without a shell could not follow it, and `pro_recover` asked for a `thread` field the agent never received. A blocked consult now returns `status: "blocked"` with `blocker`, `thread`, `message`, and, when the request reached ChatGPT, `request_id` and `recover: { tool: "pro_recover", arguments: { thread, request_id } }`. Verified live: a consult with a 15 s timeout returned `recover`, and `pro_recover` with those arguments returned the finished answer.
- The `--allow-model-fallback` help and the MCP description still said the picker's model rows "cannot be driven at all"; since 0.40.34 they can. The text now says a model the picker does not offer is a warning.

## 0.40.37

### Fixed
- A finished answer could be held as "still generating" for the whole budget, then returned as `answer_incomplete`, while any send queued behind it gave up waiting. Measured 2026-10-20: after a Pro answer, the composer kept a hidden, zero-size "Stop" button, and prodex counted it as streaming just because it existed. Only a displayed stop button or busy message counts now. Verified live: two sends started together had taken 311 s (incomplete) and failed after 306 s; with this change they finished in 35 s and 64 s, both complete.

## 0.40.36

### Fixed
- An answer's code block that itself shows a fenced example (e.g. a markdown block containing a ```` ```js ```` snippet) was saved broken: the block's toolbar label ("Markdown") leaked into the code, and the three-backtick fence was closed early by the backticks inside. Measured 2026-10-19: such a block keeps its text in a source element with no `<pre>`. The code is now read from that element, and the fence is longer than any backtick run inside. Verified live: the saved answer had a four-backtick fence around the nested block.

## 0.40.35

### Fixed
- A prompt containing HTML entities such as `&amp;` or `&lt;b&gt;` posted and was then refused as `request_mismatch`. Measured 2026-10-19: ChatGPT displays them decoded in the sent turn ("& <b>"). Both sides are now compared with entities decoded; any other difference is still refused. Verified live: a prompt mixing paths, HTML, markdown, `$`, tabs, a table and Korean text answered on the host.

## 0.40.34

### Fixed
- `--model "GPT-5.6 Sol"` (any model other than the current one) failed with "Refusing to click ... another element covers its click point". Measured 2026-10-19 on ChatGPT build `bfc3a09a`: the picker opens on its effort view, a "Pro ›" label over the slider, with the model rows hidden underneath. prodex now clicks that label to show the model list when the requested row is covered. Verified live: switched to GPT-5.6 Sol and back to GPT-6 at the Pro step, each answering its prompt.

## 0.40.33

### Fixed
- After a Windows restart, `prodex pro browser login` failed with "did not expose a reachable DevTools endpoint ... check the display, profile lock ..." and left the browser it had started running. Measured 2026-10-19: Windows had reserved TCP ports 9240-9339, and with WSL's mirrored networking Chrome could not bind 9333, so it ran without a control port. Every later automatic restart then refused that browser as wedged. Now the browser prodex started is closed when its control port never appears, and a port held by something else (a Windows reservation included) is named, with how to list reservations, free the port, or use another one.

## 0.40.32

### Fixed
- `--file` sent only the first 500 lines of a longer file, without saying so. Measured: a 2,400-line file went out as lines 1-500, and ChatGPT answered "Not found" about line 1777. A file over 500 lines is now refused with a pointer to `--attach`, which uploads it whole.
- A send of more than about 10 KB, such as a 500-line `--file`, posted and was then refused as `request_mismatch`. ChatGPT collapses a long sent message behind "Show more" and leaves the rest, including prodex's request marker, out of the page. prodex now expands the latest sent message and reads it again before judging it. Verified live: the same 12 KB `--file` send was refused by 0.40.31 and answered with this change.
- A prompt of about 57 KB failed with "Chrome DevTools command timed out: Runtime.evaluate" and left its text in the composer. Typing it into ChatGPT's editor now takes 63-126 s (it took about 20 s for 67 KB when this path was built), beyond the 60 s allowed. The allowance is now 5 ms per character. Verified live: a 57 KB prompt answered in 84 s.

## 0.40.31

### Fixed
- Web-search answers lost their bold text and showed their sources as loose words, e.g. "... is current. Node.js downloads+1". Since 2026-10-10, ChatGPT draws these answers with a newer renderer: bold is a `data-d-default-strong` span, and each source is a badge whose links only exist once it is opened. Bold now comes back as `**...**` and each source badge as `[label]`. Verified live: a formatted web-search answer kept its heading, numbered list with bold labels, code block, table and `[GitHub+1]` source marks.
- A `--file` send could post and then fail with "The latest visible user turn could not be verified against this prodex request". Measured 2026-10-10 in the browser container: ChatGPT now draws the sent turn as markdown, so the file's ```` ```text ```` fence line disappears and the inner fences move. Fence lines are now ignored when checking the sent turn; every other character, inline backticks included, must still match in order.

## 0.40.30

### Fixed
- `pro browser smoke` sent its test prompt into whatever conversation was open in the browser. Measured: it landed in an existing thread. It now always uses a fresh chat.
- Its 90-second budget timed out when the picker sat on a high effort. The default is now 5 minutes, and the smoke does not change the effort setting.

## 0.40.29

### Fixed
- A send with `--attach` could carry an attachment left in the composer by an earlier send. Measured: a message went out with `stale-chip(1).txt` next to the file asked for, and ChatGPT answered from both. prodex cleared leftovers by reloading the page, but ChatGPT now keeps a draft attachment across a reload. Leftovers are now removed with their own remove buttons; the reload remains a fallback. A send whose leftover cannot be removed stops with `leftover_attachment`, and nothing is sent. Verified live: with a leftover chip in the composer, only the requested file went out.
- `--continue` into a long conversation was refused with "ChatGPT did not finish opening the conversation to continue" before anything was sent. A thread with many turns took 13.9 s to finish loading, past a 12 s wait. Opening a thread may now take up to 30 s.
- On a Linux host that also runs the browser container, host-side prodex could take the container's Chromium for its own browser. The container's processes appear in the host's process list, run as the same user, and also pass `--remote-debugging-port=9333`, but that port is the container's own. With the host browser down, `pro browser reset` offered to end 12 processes, all of them the container's; with `--confirm` it would have stopped the container browser. A port-only search could also fail outright once both browsers were up. On Linux, prodex now ignores browser processes in another network namespace. Verified live: the same preview now says there is nothing to reset, and the container kept running.
- `prodex pro list` took 238 seconds in a repo with 260 consults and 969 receipts. Every consult re-read the whole receipt directory to find its own completion receipt. The list now reads the receipts once for all consults and applies the same checks: 4 seconds, with output identical entry for entry to the old command's.
- The `model_not_applied` warning for a model the picker does not offer listed the effort slider's row as a model ("It offers: Medium, Latest, ..."). Once fixed, it would have shown a model row's note ("Leaving on October 14") in place of the model's name. It now lists the model rows the way `pro browser models` reads them.
- `prodex setup` told users to print the server URL with `prodex status --show-token --url-only`, but setup's default token never expires, and that command refuses a non-expiring token. Following the printed advice always failed. For a non-expiring token, setup now names the command that works (`--unsafe-show-non-expiring-token`, local only), or says to rerun setup with `--token-ttl-hours`.
- When the tab was moved to another conversation while a consult waited, prodex correctly stopped (`thread_navigated_away`), but only said to "inspect" the thread. The answer keeps coming in that thread and can be recovered by its request id. The next step now gives the exact `prodex pro browser recover --target-url ... --request-id ...` command. Verified live: the tab was moved mid-answer, and the named command returned the whole answer.
- A send that posted and then ran out of time was recorded as `send_timeout` with `retryable: true`, while its own next step said "Do not resend automatically". An MCP client or agent that trusts the flag would ask the same question again in a second conversation. A timeout whose request landed in a thread is now `retryable: false`; the recover command it names still applies. Verified live: a 25 s Pro send timed out with the recover command, and that command later returned the whole 634-word answer.
- Every saved answer listed page text as "Model hints": sidebar project names, conversation titles, menu labels and the request marker. In one test repo, 179 saved answers carried a project name. The hints were every line on the whole page that loosely matched GPT/Pro/Auto. They now come only from the model selector and the visible composer, matched on word boundaries, and are filtered again before an answer is saved. Verified live: a project send and a Pro send saved only `Pro`.
- Prompts with inline code, or with a markdown link, could be sent and then have their answer thrown away as "The visible user turn does not match this prodex request". Two causes:
  - ChatGPT shows inline code in the sent turn without its backticks, so a prompt containing ``$HOME `x` `` read back as `$HOME x`. Every prompt with inline code was refused.
  - The composer sometimes autolinked a url before sending, storing `[link]\([https://example.com](https://example.com))` for `[link](https://example.com)`. This was measured on --file sends under load, two in six.

  The sent turn is now read back with its inline code backticked, and the comparison undoes an autolinked url. It stays exact otherwise.
- --file sends with a markdown link were refused before sending, about half the time, with "Composer text did not match the prompt after insertion". The composer had put a line break inside the autolinked url. The pre-send check now ignores whitespace altogether; leftover text still differs in other characters.
- `pro browser models` run right after a send failed with "model selector button not found: the composer has no form around it". It looked for the model selector once, while the composer was still rendering. It now waits for the selector, up to 30 s. Verified live: the listing worked right after a send, twice.
- A long code block in an answer came back cut short, with nothing to say so. Measured: a 150-line block returned 36 lines, because ChatGPT's code editor (CodeMirror) only renders the lines in view. The code is now read from the editor's own document, with the rendered lines as a fallback. Verified live: all 150 lines came back.
- Answers lost their markdown. prodex read the page's visible text, which drops it:
  - Headings lost their `#`, numbered lists their numbers, and bullets their markers.
  - Bold, italics and inline code went plain, and links lost their URLs.
  - A fenced code block came back as its toolbar text ("Python", "Run") followed by the bare code.
  - Tables became tab-separated lines.
  - Math came back one glyph per line, twice.

  Answers are now written as markdown from the rendered page, including task list boxes (`- [x]`, `- [ ]`): headings, numbered (with their start) and nested lists, emphasis, links, inline code, fenced code blocks with their language, tables, blockquotes, and math from its TeX source (`$...$`, `$$...$$`). The transcript API that held the markdown stays unused. Verified live: a formatted answer, a math answer, and a web-search answer with an attachment, a code block and a table all came back as markdown; Korean answers, attachments, projects, `--continue` and images were unchanged.

## 0.40.28

### Fixed
- On a heavily loaded machine, sends sent one after another were refused before anything was sent. One error was "ChatGPT's composer did not finish rendering its model selector", after an 8 s wait. The other was "The new-chat page did not become an empty conversation", after a 15 s wait. Both were measured with the host at load average 24-44 on 8 cores, while the page was still on its way. The new-chat page, the model selector, the tools button and the file input may now take up to 30 s each. These are only ceilings: a ready page continues at once. Verified live under that load: four back-to-back `--model Pro --pro-mode` new-chat sends all answered; before, the third of three failed.

## 0.40.27

### Fixed
- Answers ended with their sources as loose lines: an answer drawn from an attached file came back as "walnut-9" plus a line "cont-att", and a web-search answer ended with a bare "blog.rust-lang.org". ChatGPT renders each source as an inline pill, and prodex copied its label as text. A web source now comes back as a markdown link (`[blog.rust-lang.org](https://...)`), the same form the transcript reader writes, and a file source as `[cont-att]`.
- `pro browser recover` (and MCP `pro_recover`) refused its own request with "The recovered conversation's latest user turn does not match the requested prodex request" whenever the tab started on another conversation. It judged the thread right after navigating, while the page had the URL but no turns yet. It now waits for the turns. Verified live: with the tab moved away first, recovery returned the answer in 12 s, and an older request in the same thread was still refused.

## 0.40.26

### Fixed
- Every `--project` send was refused with "The fresh-chat destination changed to an existing conversation before typing". ChatGPT now keeps a previously opened conversation mounted but hidden, and prodex counted its messages on the new project chat. Messages that are not rendered no longer count.
- Attachments failed in several ways after ChatGPT changes measured on 2026-10-06. Each failure was either "composer has no file input" or a two-minute upload wait, and nothing was sent:
  - A repeated upload is now shown as `name(20261006-012426).txt` rather than `name(3).txt`, so prodex did not recognize its own file.
  - A project page carries a second, hidden composer form ahead of the visible one, and the file went into the hidden one. prodex now attaches to the form of the composer that is on screen.
  - A freshly loaded page shows its editor a couple of seconds before its file inputs exist. prodex now waits for the input (up to 15 s).
- A leftover attachment from a failed send is no longer missed. Its remove button changed from "Remove file 1: name" to "Remove name", so prodex stopped seeing it, and it would have gone out with the next prompt. When one is found, prodex waits for the reloaded page instead of a fixed six seconds.
- `--tool` sends could fail with "composer tools button not found: the composer has not rendered", or with "the composer tools menu has no Create image" while it had one. prodex looked for the tools button, or clicked it, before the page had wired it up. It now waits for the button and clicks it again when no menu opens.
- Verified live: attachments in a new chat, a continued thread (twice), a project, with web search and in a temporary chat; plain project, new-chat, continue, image, web-search, `--model Pro` and project with `--effort` sends.

## 0.40.25

### Fixed
- A send into an existing conversation from a tab that was on another one treated the new page as ready while it was still loading. It already had the conversation's URL and the server-rendered editor, but no file inputs and no messages yet. An attachment then failed with "The ChatGPT composer has no file input to attach to", and the answer baseline counted zero earlier messages. prodex now also waits for the page to finish loading (measured: about 6-7 s). Verified live: with the tab moved away first, `--continue --attach` answered twice and counted the thread's earlier messages.

## 0.40.24

### Fixed
- Attaching a file in an existing conversation (`--continue --attach`, `--continue-task`, `--target-url`) waited out the two-minute upload budget and sent nothing. A conversation page renders a second form without the prompt editor, earlier in the page and with its own file inputs, and prodex put the file into that one. It now uses the file input inside the form that holds the prompt editor. Verified live: an attachment on a continued thread and one on a new chat both answered.

## 0.40.23

### Fixed
- `--new-chat` with `--attach` failed every time the tab was already on a new chat, with "The ChatGPT composer has no file input to attach to", and nothing was sent. prodex checked for an empty chat right after starting the navigation, so the page being left - already empty - passed the check, and the attachment went into a page that was being replaced (measured: the page reloaded 1.9 s in and its file input came back at 4.5 s). prodex now marks the page before navigating and waits for the new page, up to 15 s instead of 8 s. Verified live on the shared browser: the same file attached twice in a row and a plain new chat all answered.

## 0.40.22

### Fixed
- Attaching a file whose name had been uploaded before failed every time after the first, with "did not finish accepting <file> within the upload budget". ChatGPT shows a repeated upload as "name(3).txt", and prodex only looked for the original name, so it waited out the two-minute budget and sent nothing. The renamed spelling now counts as the same file. Measured live in the browser container: the same file attached twice in a row, both answered.

## 0.40.21

### Fixed
- 0.40.20 fixed project sends and broke everything that starts on a fresh chat: a new chat, an attachment, a composer tool and a temporary chat all failed with "model menu did not open". Before the composer renders, the model-trigger lookup fell back to the whole document and took the first menu button with text in it - the sidebar's "Pinned" or "Explore" - so prodex clicked a sidebar menu in the user's session. The trigger is now looked for only inside the rendered composer's form, exact "Select ChatGPT model" control first, and an unrendered composer is waited out instead. The sibling branch had found and fixed the same fall-back on its own.
- The composer "+" control lost its test id, so every `--tool` send failed with "composer tools button not found". It is found by its new `data-composer-navigation-target="add-context"` attribute inside the composer.
- `--project-new` failed with "new-project name input did not appear": the sidebar's "Add new project" button sits under the composer's overlay, so the click landed on the overlay. prodex focuses the button and presses Enter, which opens the same "Create project" dialog regardless of what is drawn over it.
- An image answer was waited on for the whole budget and reported as a timeout again. The result is rendered outside every message and leaves no assistant message, and the page-only reader had no way to notice it. A generated image after the last prompt, with nothing generating, now comes back as a non-text answer pointing at the thread - measured: 32 seconds instead of a 6 m 40 s timeout.
- prodex could not tell a response was still being written. The stop control lost its test id and is a composer button labelled "Stop"; sampled through a streamed answer, prodex read "not generating" on every sample, so a pause mid-answer could end the wait and return a truncated answer as complete. The composer's Stop button now counts.

## 0.40.20

### Fixed
- Every project consult, and every consult on a machine with a pinned default project, failed after a ChatGPT redesign measured on 2026-09-29. Four things changed at once, and prodex read each of them wrong:
  - The sidebar's per-project "Open project options for <name>" button became "Project actions for <name>", so prodex found "0 projects visible" with nine on screen. It now reads each row's name and id from the row's own attributes, which also fixed `pro browser projects` listing one project of nine.
  - Clicking a project row now expands it instead of opening it. prodex enters through the row's "New chat in <name>" control, which is only revealed while the row is hovered, so it rests the pointer on the row first.
  - The model picker lost its test id, so a send died on "model menu did not open" with the menu open on screen. The picker is recognized as the menu that holds the effort slider.
  - Messages lost `data-message-author-role`, so prodex counted zero messages on a page holding a prompt and its answer: a posted, answered send timed out as "acceptance unconfirmed", a Pro reply sat in the thread for ten minutes unread, and nothing was resent. Turns are read from the new per-turn markup. The new markup carries no model tag, so `pro_verified` is now reported as unknown rather than guessed.
  The older markup is still read wherever it appears.
- "0 projects visible" was reported as a project name that does not exist and must not be retried. A sidebar with no readable projects is its own blocker now, `sidebar_projects_unreadable`, retryable, and tells the caller how to tell a missing name from an unreadable sidebar.

## 0.40.19

### Fixed
- An expired login on a browser with no window was answered with advice that could not be followed. Measured with a signed-out profile on a virtual display, the state an expired session leaves behind: `pro browser check` and every send, with or without `--auto-login`, reported `login_required` and said "Log in manually in the visible browser" - of a browser prodex had started with no window at all. The send itself behaved correctly (it stopped in about ten seconds, sent nothing, did not relaunch or loop, and recorded the blocker). The next step for `login_required`, `captcha_required` and `cloudflare_check` now depends on how the dedicated browser was launched, when the saved launch belongs to the port in use: a virtual-display browser is sent to close it and run `pro browser login --headed` for its own profile and port; a headless one to the guarded `--headed --recover-visible` switch. A headed browser keeps the original advice.
- Commands quoted inside guidance lost their flags when the CLI rewrote them for the caller's directory: only `--port` was rebuilt and everything else was dropped, so "`prodex pro browser login --background`" came out as a plain `login` and `--headed` vanished from the step whose purpose is a window. Following that advice relaunched the browser in the mode it said to leave. Flags other than `--port` are kept.

### Fixed
- A blocked `pro browser login --background` handoff now preserves the temporary authentication window's headless relaunch preference. Chrome account confirmation or other handoff failures no longer silently change the next launch to a visible browser. A verified headless replacement records its actual mode; an explicit ordinary `--headed` selection still clears the temporary preference.
- The browser login guide now explains Chrome's separate account-connection choice before authentication. If the same profile encounters an authentication or protection blocker after a verified signed-in headed handoff, readiness stops without directing the user into another login cycle. The observed blocker remains visible, and headless access is not claimed to work.

### Changed
- The two-history uncertain-continuation tests have a dedicated 60-second budget after macOS Intel CI exceeded the default 30 seconds. All wrong-topic, task-count and receipt assertions remain enabled; global test and production timeouts are unchanged.

## 0.40.18

### Fixed
- The observed Cloudflare 502 page is classified as `chatgpt_service_error`, not a lost login. Detection uses message-excluded page text and preserves genuine authentication/protection blockers; normal conversations discussing the error remain unaffected. An error after submission retains the non-retryable, no-automatic-resend guard. This reports the upstream failure; it does not repair the ChatGPT service or bypass Cloudflare.
- Browser product checks now report `browser_process_unverified` and finish the remaining diagnostics when OS process identity cannot be inspected. They leave the existing browser unchanged instead of crashing or recommending login/reset. Connection-refusal fixtures no longer depend on unrelated browser processes on the test host; strict ownership checks before shutdown remain unchanged.
- Windows npm environment overrides are deduplicated case-insensitively before resolving or spawning npm, so inherited `NPM_EXECPATH`/`Path` spellings cannot silently replace explicit overrides. Native test fixtures canonicalize Windows 8.3 temporary paths, keep Unix-mode assertions POSIX-only, and require real file-link creation before claiming swap protection passed.
- The npm command uses a uniquely named root entrypoint, `prodex.mjs`, so native Windows packing preserves executable archive permissions without accidentally marking `dist/cli.js` executable. Existing `node dist/cli.js` configurations still work, and strict packed-file mode validation remains enabled.
- Package smoke checks reserve an OS-assigned local port so simultaneous Windows and WSL verification runs cannot collide on a fixed endpoint. Browser-send contention tests use an explicit release barrier instead of assuming two operations overlap within a short timer on slower machines.
- Safe file operations compare the opened file identity with the current non-symlink path before reading, changing contents or applying file modes. Intentional hard-linked lock records keep their separate identity-only validation so lock ownership can still be read and released.
- Native Windows repository search discovers `rg.exe` and returns the same forward-slash repo-relative paths as other platforms. Windows alternate data streams are rejected by repo path policy; POSIX colon-containing file names remain supported. File-link security tests continue to fail when the host cannot create their fixtures instead of silently passing them.
- Native Windows npm operations invoke npm's JavaScript entrypoint through the current Node runtime instead of executing `npm.cmd` directly. Installation/package checks retain literal arguments, timeouts and credential-isolated dry runs. Generated Windows commands use PowerShell quoting; POSIX quoting remains unchanged.
- Browser process verification uses structured Windows CIM records as well as POSIX process listings. Handoff verifies the dedicated browser's executable, main PID, port and profile before shutdown; incomplete or ambiguous identity remains a blocker. Browser launch smoke uses a disposable, account-free headless profile and checks real CDP evaluation and owned-process cleanup.
- Concurrent Windows bridge initialization accepts a replacement conflict only after reading the exact completed gitignore from the competing initializer; missing, different, unsafe and permission-denied results still fail. The unchanged-file path checks that the ignore file still exists. POSIX artifact names containing colons can again be removed through the anchored writer; Windows alternate-stream syntax stays rejected.
- Native Windows file replacement closes its content-verification handle before atomic rename, retaining preimage checks and leaving late-created hard links unchanged. Repeated initialization stops rewriting an already complete bridge gitignore, avoiding concurrent Windows replacement failures. Anchored-writer fault injection now exercises rollback and directory-swap protection on macOS/Windows as well as Linux.
- Native Windows bridge initialization no longer fails with `EPERM` from POSIX directory-handle permission changes. Directory identity and junction rejection stay enforced; Windows storage uses inherited ACLs rather than claiming Unix modes make it private. The anchored writer rejects Windows separators, drive-relative paths and alternate-stream syntax.
- Continuing an already-ready conversation reuses its composer instead of forcing a full page reload. A slow continuation navigation now reports `thread_not_ready` without claiming the conversation was deleted or recommending a new conversation. Known authentication and protection blockers keep their own classification; no prompt is sent before the target is ready.

### Changed
- Independent project-warning and terminal-state cases now run as separate tests with unchanged assertions. The eight-task concurrent persistence check has a dedicated 60-second budget for native child-process-backed storage; the global timeout and production limits are unchanged.
- Native Windows test-file concurrency is bounded to four workers to avoid oversubscribing child-process-backed storage. The multi-consult approval-renewal test has a separate 60-second budget; production send and approval limits are unchanged.
- CI continues the isolated browser/runtime checks after a metadata failure when the build succeeded, while still failing the job and blocking publication. This prevents a packaging error from hiding native runtime test results.
- Publishing now depends on the same six-job native OS matrix as PR verification. CI preserves machine-readable test results and runs an account-free headless browser smoke. macOS temporary-path aliases and platform-specific test fixtures now exercise native behavior instead of assuming Linux paths, permissions or fault-injection backends.
- Platform documentation distinguishes native Windows from WSL browser discovery, states the inherited-ACL prerequisite, and separates local/package/browser-launch verification from a real authenticated Pro request. A durable platform verification record tracks failures and installation/runtime status.
- CI runs full release verification on Ubuntu 24.04 with Node 20/22/24, macOS 15 ARM and Intel with Node 22, and Windows Server 2025 with Node 22. Jobs install/check ripgrep, report their actual runtime, fail independently, and have a 40-minute deadline. Passing this matrix does not establish support for every historical OS, architecture or browser version.

### Verification And Limits
- PASS at `ba9551be75586b7ab603964a6cbf117483578766`: all six native CI jobs completed full release verification and account-free headless browser smoke. Ubuntu Node 20/22/24 each passed 1,614 tests with 3 platform exclusions; macOS ARM/Intel each passed 1,613 with 4 exclusions; Windows passed 1,615 with 4 exclusions. Every job had zero failures. See [CI evidence](https://github.com/youdie006/prodex/actions/runs/34980308069).
- PASS: full release verification on local WSL (1,614 tests) and physical M3 (1,613 tests), including typecheck, build, installed-package CLI/HTTP MCP/stdio MCP smoke and doctor. Native Windows also verified an actual installed `prodex.cmd` in a path containing spaces, a fresh non-tmux MCP with 20 tools, and explicit working-directory file reading.
- Earlier runs failed on native permissions, atomic replacement, package modes, npm environment casing, host process inspection and overloaded test cases. Focused regressions failed before correction, followed by the passing matrix above. The local Windows 11 host still lacks file-symlink fixture privileges; those local cases are not claimed as passed. Full Windows security coverage ran on the CI host. Detailed attempts and prerequisites are retained in [Platform Verification](docs/platform-verification.md).
- Before OS verification, saved-login WSL virtual-display Chrome returned a verified Pro answer and the corrected local continuation returned `43` from the prior answer's `42`, with exact request/thread and artifact checks. Virtual display is headed Chrome without a desktop window, not pure headless access. M3's earlier pure-headless Cloudflare blocker remains unresolved. The later OS and 502 tests used disposable or simulated data, not new account requests; no visible fallback or protection bypass occurred.
- The version-specific GitHub Release records the final tag/commit, npm publication and per-machine installation/runtime checks. A source or package update does not reconnect the existing MCP. No Codex/MCP restart was performed; service-side 502 errors are reported, not repaired by this release.

## 0.40.17

### Fixed
- Headless and virtual-display login dry runs preserve the requested no-window mode, selected profile and control port in their next command. They no longer tell users to close a browser or start visible authentication recovery before any readiness check has run. Actual launch, authentication and protection handling are unchanged.

### Verification And Limits
- PASS: 475 tests across the CLI, login readiness, browser adapter, background login, handoff and product-check suites; typecheck; build; Node 20 headless dry-run; and built CLI no-window previews. A separate read-only review found no blocking issue. The complete release verification runs in CI before publication.
- CLI connection-refusal checks now inject an actual refusal instead of assuming an unused fixed port will refuse connections on every host. The first broader WSL run had five failures because that port timed out; the production distinction between an uncertain control connection and a stopped browser is unchanged.
- The two no-window preview regressions failed before the correction. Live WSL launch reused the saved profile and verified an actual headless process, but ChatGPT displayed a Cloudflare verification page. M3 had the same headless readiness blocker in the previous check. No visible fallback, repeated login, prompt send or protection bypass was performed; this release does not claim authenticated headless Pro access. Final checks, publication and machine installation evidence are recorded in the version-specific GitHub Release.

## 0.40.16

### Fixed
- Closing a temporary visible authentication window on macOS can leave its Chrome process alive. Automatic missing-tab recovery now refuses to reopen a visible window when the next requested mode is headless, records a non-retryable `browser_mode_transition_required` blocker, and distinguishes fully quitting the dedicated browser from closing its window. Existing headless tab recovery and an explicit headed override retain their normal behavior.

### Release Record
- Supersedes the 0.40.15 candidate/publication. Its cancellation request arrived after npm publication and GitHub Release creation had already completed; the existing tag was not moved or deleted. The follow-up contains the missing-tab guard found during deployment review. Headless ChatGPT Pro operation still requires a successful live readiness check; this correction does not bypass authentication or Cloudflare.
- Local verification: Node 20 send/window-lifecycle regressions passed (148 tests), as did typecheck and normalized package build. The new blocked-window test first failed, then passed with the guard; its receipt is non-retryable, while existing headless and explicitly headed tab recovery remain covered. A full local run passed 1,543 tests but timed out in one existing HTTP-start test; that exact test passed on isolated rerun without a code change. The publication workflow reruns the full release verification before publishing.
- On macOS, the dedicated browser was verified to have zero targets and the exact saved profile, then closed gracefully under the shared send lock. Two seconds of sustained process/port absence confirmed shutdown. No window was opened, no prompt sent, no force termination used, and the headless relaunch preference was retained. WSL's active browser was not closed. Final npm/GitHub publication and machine installation checks are recorded in the version-specific GitHub Release.

## 0.40.15

### Added
- `pro browser login --headed --recover-visible` explicitly opens a blocked dedicated headless session in a visible window using the same profile and page. The transition shares the send lock, verifies actual process identity, and refuses other tabs, active work, unfinished input, dialogs, and uncertain shutdown. It never handles a security challenge or resends a prompt automatically.

### Fixed
- Recognize the Korean title-only verification screen observed on macOS, including Unicode ellipses, while keeping the composer-absent and exact-title checks that prevent ordinary conversation titles from becoming login blockers.
- Hidden login guidance distinguishes a guarded headless recovery from a virtual-display session instead of suggesting a mode switch that an already-running browser refuses. Reused-profile instructions ask for login only when ChatGPT actually requests it.
- Guarded browser transitions verify sustained process/port absence before relaunch rather than trusting a single refused connection during shutdown.
- Readiness failures recommend guarded visible recovery only for its supported authentication/protection blockers. Usage limits, active responses, missing composers, and unknown readiness retain their own next steps; virtual-display inspection explains the required manual close.
- A temporary visible authentication recovery no longer replaces the user's headless relaunch preference. Current-process mode remains accurate, reusing an open authentication window preserves the preference, and the next launch after that window closes is headless unless the user explicitly selects another mode. Saved launch metadata is replaced atomically with private file permissions so concurrent readers do not observe a partially written mode/profile record.
- Automatic browser restart now holds the same cross-process send lock as consultation and rechecks readiness after acquiring it. It reuses a browser that recovered while queued, refuses reachable authentication/protection or slow states without restarting, and keeps the saved-profile/control-port guard before any READY reuse. One session's recovery can no longer race another cooperating session's active send through this unlocked path.
- HTTP errors, malformed control replies and uncertain connection failures no longer count as a stopped browser or recommend another login/reset. Automatic restart requires refused-connection evidence; queued READY reuse verifies that the saved profile owns the actual dedicated process and rejects missing or mismatched identity, including partial records with another port.

### Verification And Limits
- Final local release components passed: the full 1,541-test suite, typecheck and build through `release:verify`, followed by the corrected `npm run smoke:package` and `node dist/cli.js doctor`. Node 20 focused regressions passed (92 tests); CLI/MCP send regressions passed separately (120 tests). Earlier runs exposed obsolete help/login expectations, four fixtures missing the pre-launch check, six fixtures missing refused-connection evidence, and one remaining installed-package login expectation for an HTTP 503 error. Those fixtures/assertions were corrected and the affected checks rerun. New preference, atomic-record, profile/port identity, control-error and misleading-reset regressions failed before their fixes and passed afterwards.
- Isolated WSL and macOS Chrome tests with fresh temporary profiles and only `about:blank` verified that a saved temporary-visible record launches an actual `--headless=new` process without a desktop window. Both test browsers exited and their temporary profiles were removed. This is launch-mode verification, not a logged-in ChatGPT or Pro test.
- Both deployment targets installed the final candidate and fresh non-tmux stdio MCP processes reported 0.40.15 with 20 tools including `pro_consult`; runtime hashes matched the local build. The headless relaunch preference was restored under the shared send lock without closing/opening the real browsers or touching their authentication data. Existing client-managed MCP processes were left intact.
- WSL's installed 0.40.14 produced a real `gpt-6-pro` answer with matching request identity and `pro_verified: true` in a non-tmux MCP session. This was headed operation, not headless verification.
- The macOS 0.40.15 candidate switched the blocked headless browser to the same profile/page in a visible window. A later status check observed READY. Its subsequent Pro request stopped when the tab left the original conversation; no answer was accepted or prompt resent. A bounded original-thread recovery then stopped at `login_required`. The reason for that authentication-state change is unresolved; do not present another login as a demonstrated fix.
- Live headless Pro operation remains unverified: the headless browser encountered Cloudflare. Visible-window recovery is explicit and optional, not successful headless operation. After the user objected to repeated windows, live window-opening and authentication attempts were stopped. No protection check was bypassed and no authentication data was extracted.
- Source/candidate verification is separate from public publication and installation. The version-specific GitHub Release records the final tag/commit, npm and GitHub workflow results, installed versions, and fresh-process verification on each deployment target. Existing client-managed MCP processes need reconnection to load an installed update; package installation alone does not replace them or restart Chrome.

## 0.40.14

### Fixed
- Missing logged-in UI signals no longer claim a lost session or instruct another login. Readiness waits distinguish browser startup, an unconfirmed session, a missing composer, and the actual reported blocker. Headless and virtual-display waits stop promptly when a visible manual authentication or protection step is required.
- Detect a title-only `Just a moment...` verification page when the composer is confirmed absent. A normal conversation title or an unchecked composer does not trigger this fallback.
- A guarded background handoff identifies Chrome's account-connection chooser separately from ChatGPT login only after a read-only check confirms its visible rendered surface. Hidden, unreadable, and extra targets still block closing the browser without guessing which choice the user must make.
- An unconfirmed prompt submission is non-retryable and retains the request marker instead of suggesting a larger timeout and another send, including a lost acknowledgement immediately after pressing Enter. Login or protection blockers after submission also stop resends; when acceptance already identified the conversation, the error preserves its thread and exact recovery command.

### Verification Limits
- These corrections do not bypass authentication or protective checks. Live WSL headless Chrome reached a Cloudflare page; the deployment host's visible Chrome account chooser required the user's choice. A successful unattended Pro response remains unverified on those blocked targets.

## 0.40.13

### Added
- `pro browser login --background` verifies interactive login and hands an idle dedicated browser to headless Chrome using the same profile and conversation. The close/relaunch transition is serialized with consults and refuses other tabs, browser confirmation surfaces, unfinished input, active responses, and incognito/guest sessions. Actual process mode and profile are verified instead of trusting a stale saved mode.

### Fixed
- A missing ChatGPT tab before an unsent, auto-login-enabled CLI/MCP request is reopened once in the existing browser and its saved login rechecked. This no longer immediately asks for login just because the window was closed; accepted or uncertain requests are never resent.
- Login guidance distinguishes closing a terminal, closing a headed window, and a verified headless handoff. A failed headless readiness check reports its blocker instead of claiming the saved profile is logged out.

### Verification Limits
- Headless operation is opt-in and requires an actual `background: READY` result. The deployment host's Chrome account confirmation currently blocks the live handoff; this release does not claim that an unattended Pro request has succeeded there. Authentication and protection prompts still require the user's visible action.
- A separate WSL headless startup reached a Cloudflare check rather than a ready ChatGPT composer. The bridge stopped without sending a prompt or bypassing the check; this does not establish that the saved login was lost.

## 0.40.12

### Fixed
- Detect Chrome renderer crashes through Inspector events instead of waiting for `Runtime.enable` to time out. Before typing, recover a confirmed crashed tab once at its original address; crashes after submission stop without resending and preserve the original request identity for recovery.
- Browser connections work on supported Node 20 installations without a native global WebSocket, using an explicit `ws` fallback while preserving the native Node 22 path.
- Implicit continuation treats a resolved project ID as authoritative and refuses ambiguous project names rather than selecting another project's newer thread. Incomplete or explicitly unverified answers stop implicit continuation without falling back to an older topic.
- Public issue reports omit title-derived task identifiers, which can contain private project or task details.
- Tag and manual publishing run the same release metadata check as CI before publishing with lifecycle scripts disabled.

### Changed
- Refresh vulnerable production and development dependencies, including the Vitest security minimum. Document non-tmux operation, foreground process lifetime, and independently expiring ChatGPT logins.

## 0.40.11

### Added
- MCP consult results include exact continuation arguments and structured parent, model, and request evidence so caller agents can answer clarifying questions and ask useful follow-ups in the same conversation.
- Automatic MCP follow-ups have a configurable approval checkpoint through `PRODEX_MAX_AUTO_FOLLOWUPS` (default 5; zero asks before each follow-up). Exhaustion returns `awaiting_user` without sending a prompt. Explicit user-approved continuation renews the budget; approval is never carried into the next call.
- Follow-up reservations persist across MCP restarts, session keys, and older task references, with cross-process locking and trusted receipts. Conversation identifiers are hashed before recording; uncertain or failed attempts still consume their reservation.

### Changed
- Caller guidance now prioritizes unresolved questions over a fixed round count, stops on sufficient or repetitive answers and blockers, and asks the user for unknown facts or additional approval. New topics remain separate; manual CLI continuation is unchanged.
- Update all MCP clients sharing a bridge and reconnect them after upgrading. Approval checkpoints are response-only (`task_id: null`), and the budget is a cooperative per-bridge conversation guard, not an account-wide quota or independent human-authentication mechanism.

## 0.40.10

### Fixed
- Request correlation accepts the rendered form of fenced inline-file context when ChatGPT removes the code fence delimiters. The complete request body and unique request marker are still checked; changed or missing file content is not accepted.

## 0.40.9

### Fixed
- Consults start in a fresh conversation by default. Follow-ups resolve within the caller's session key; an explicit task ID is required to deliberately continue another session's consult.
- Each browser send carries a unique visible request marker. Prompt acceptance and answer polling verify the complete corresponding user turn, and an old assistant answer cannot be paired with a newer question.
- A moved shared tab now stops the consult without returning another conversation's answer or navigating over another session. Busy checks run before new-chat navigation, and a fresh destination must actually be empty before typing.
- Recovery can verify a request ID, refusing a different turn in the same conversation. Recovery without an ID is explicitly marked unverified.
- Model selection waits for the effort slider to render before treating the menu as a legacy picker. Fresh-chat loading tolerates transient execution-context replacement without sending into stale content.
- Multi-process regression tests clean up their children on failure and allow bounded startup time under host load. Installed-package help checks cover session-key options.

## 0.40.8

### Changed
- Browser consults and recovery read rendered page content only. Hidden ChatGPT endpoints, session-token access, and persisted browser-state probes were removed. Deep-research sends and automatic conversation/project deletion now stop with explicit unsupported guidance; visible project/conversation lists are not a complete account-history listing.
- Legacy result artifacts without recorded hashes remain readable but carry an explicit unverified-integrity warning in CLI and MCP output. Session cancellation help now distinguishes stale metadata cleanup from stopping an active browser request.

### Fixed
- Package dry runs strip inherited CI identity and publishing credentials from their subprocess. They cannot request or exchange an OIDC token during verification; actual publishing retains its authentication environment.
- Test state isolation is restored before and after every test, including when a preceding case deletes its override. Registry, browser lock and launch-record fixtures cannot fall back to the user's default state in the next test.
- Repo applies serialize cooperating writers across processes and recheck the file preimage under ownership. Browser locks use acquisition-specific ownership and never evict a live request solely because it is old. Registry temporary files are exclusive and reject symlink targets.
- Browser recovery validates the saved control port and canonical profile path, recognizes supported Chromium/Edge/Brave process names, and refuses a relaunch when owned processes could not be terminated. Virtual-display allocation is serialized so simultaneous startups cannot overwrite the same authority cookie.
- Recovered answers must belong to the requested thread and remain stable and non-generating. Send metadata stays pinned to the accepted conversation.
- Interactive targets navigate inside the send lock, command previews quote shell arguments, and prompt input interruption restores terminal state.
- Public issue reports omit raw private diagnostics. Generic MCP metadata redacts nested thread/project context, including blocked summaries. Expired HTTP tokens give explicit renewal/restart instructions, and renewal preserves custom listener settings.
- Package publish dry runs use an isolated read-only loopback registry, independent of an already-published version. Package smoke uses a reserved non-CDP endpoint and isolated state, with automatic browser login disabled. PR checks combine paginated file/comment JSON before parsing.
- Login and CLI/MCP recovery share window-mode precedence: explicit mode flags, then non-empty environment settings (including false values), then the saved mode. `--headed` explicitly selects visible reauthentication, conflicting modes are rejected, and failed virtual-display setup no longer falls back to a desktop window.
- Login preserves the saved profile for the selected control port and the saved minimized preference. Reusing a running virtual browser no longer allocates another display or invents a default profile; new login/recovery launches record the actual display and mode.
- New virtual displays use authenticated Linux abstract Unix sockets instead of TCP. Legacy TCP displays are left untouched and skipped for new launches; existing browsers and X servers need a deliberate restart to migrate. Failed Xvfb startup reports its error and cleans up only the process started by that invocation.
- Browser loss while waiting for an answer no longer lets auto-recovery resend the same prompt. CLI and MCP consults preserve the blocked result and direct the caller to recover the original conversation; a missing thread URL asks for manual inspection before another send.
- A failed browser restart no longer records recovery as complete. The restart attempt is recorded separately, and `browser_recovered` is written only after the replacement browser is ready.
- CI runs the full release verification once instead of repeating it in the metadata step.
- GitHub Release notes recognize both current plain version headings and older bracketed headings, and stop at the next release regardless of its format.

## 0.40.7

Tagged at `678a02e` and never published to npm: the tag's publish workflow failed in its release verification step (run 34816390439, 2026-09-14). No GitHub Release was created. Its changes shipped in 0.40.8 and are listed there.

## 0.40.6

### Fixed
- A consult that had to restart the browser said nothing about it. Auto-recovery records what it did so the receipt can carry it, but only on the branch that ENDS a browser that stopped answering - and the commoner case, where the browser is simply gone and prodex starts one, pushed nothing. Measured by killing the dedicated browser and sending with `--auto-login`: recovered in three seconds, answered normally, and left `warnings: []` on the receipt, the result and the task, so nothing could say the answer came from a browser prodex had to start. Both halves are recorded now. The notes also survive a retry that then fails - they used to be attached to the answer, so a recovered browser whose retry died recorded neither the recovery nor the reason.
- A consult could return an older conversation's answer. When the page never reports the prompt posting, prodex finds where it landed by matching the prompt against the recent conversations - and identity is a PREFIX test, the first 120 normalized characters, because a composer tool prefixes the prompt and attachments append to it so neither end is reliable alone. Two consults that open the same way are indistinguishable to it, which is what an agent working from a template or a debate loop does every round. Measured on two prompts sharing a 125-character preamble and differing at character 142: sending the newer one picked the older conversation, whose answer would have come back as this send's. An ambiguous prefix is now resolved by the whole prompt, nothing is picked when that cannot single one out either, and the recorded sample of each conversation grew from 600 characters to 4000 so longer prompts can still be told apart.

## 0.40.5

### Fixed
- `--tool create-image` worked once per account and failed forever after. The lookup searches the document for the tool's name, and the first successful send leaves a conversation titled "Create Image" in the sidebar - so every send after it matched that chat row, clicked it, navigated to the old conversation, and then reported that the composer never showed the tool as active. The sidebar, the navigation and the message list are excluded from that search now. (Scoping it to an open menu was tried first and broke every tool, web-search included: this build's menu carries no menu role, no aria-controls and no floating popover node, so nothing matched it.)
- A send that started right after another one could die on "model selector button not found". The composer is a moment behind a page that has just navigated, and the poll allowed four seconds while the neighbouring waits for the same kind of render allow six to eight. Measured on the pattern this shared browser exists for - two agents sending one after the other, the second queued on the lock: it failed once in three attempts and succeeded either side of it. The budget matches its neighbours now, and the failure is named as the transient it is, asking for a retry instead of sending the caller to investigate a browser that is fine.
- `prodex start` reported a port clash as `listen EADDRINUSE: address already in use 127.0.0.1:8787` and nothing else. Measured here: the default port was held by an unrelated program, and the message named neither who had it nor the one flag that moves prodex off it. It says both now.
- `pro blockers` grouped old records by the code they were written with, and most recurring failures were recorded as the catch-all before they had names - so the report kept showing `browser_send_failed: ...` rows for causes the classifier now knows. Catch-all records are re-read through the current classifier when the report is built; a record that already had a code is left exactly as written, so a later classifier cannot change what an old failure was. The 30-day picture on this machine went from rows of quoted messages to `selection_not_applied` 14, `composer_not_ready` 7, `click_blocked` 5 and the rest by name.
- `pro show` printed a failed send's budget and not its request. With the selection now recorded on failures, it prints `asked_for: model=... effort=... project=...` beside the blocker, so a timeout can be read against what it was for.
- `--continue` could never find a project written in another script. It matched threads by the project's name as it appears in the URL, and four of this account's five projects have Korean names: the slug prodex derived is "" for two of them, and ChatGPT romanizes the name in the URL anyway (a project called `prodex-probe-한글` answers on `.../g-p-<id>-prodex-probe-hangeul/c/...`), so no follow-up into such a project would ever have matched, first consult or hundredth. The project's id is read off the live sidebar now - exact name first, then a case-insensitive match when it is the only one - and threads are matched by that id, which every thread URL carries. Verified live: a Korean-named project created, sent into, and continued by name in the same conversation.
- prodex's own test runs filled the user's bridge registry with throwaway directories. The registry is what `pro blockers` scans, and it read "across 77 bridge roots" on a machine with 19 real ones: 54 were `/tmp/prodex-mcp-target-*` from one vitest test that spawns `prodex mcp` as a child process - the MCP SDK hands a child only a short allowlist of variables unless told otherwise, so the isolation the test setup puts in the environment never reached it, and every `npm test` registered one more. `doctor` added a dead entry per run the same way, through the temp bridges its smoke checks build and delete, and `release:verify` added nine per run through the package smoke. Bridges prodex builds for itself can now say they are throwaway (`registerRoot: false`), the doctor smokes do, the vitest test asserts its root landed in the isolated registry and nowhere else, and the package smoke points every child at its own registry and login record. The browser send lock is deliberately left shared: the smoke sends through the real browser, and that lock is what keeps it from typing into another session's consult.
- A send that failed did not record what it had asked for. All 57 `send_timeout` blockers in this machine's ledger carry no selection at all, because the model, effort and project were only ever written into the ANSWER receipt - and a timeout never writes one. So the ledger cannot answer the first question anyone asks of a timeout: was this a Pro run, and was the budget right for it. Failed sends now record the selection alongside the blocker, with the project name scrubbed the way the rest of that record already is.
- Most of what actually fails was reported as "resolve the visible browser issue manually". Auditing the ledger on this machine - 296 recorded blockers across 77 bridge roots - showed 178 of them in the catch-all, and replaying their messages through the classifier showed 109 still landing there. The recurring, still-reachable ones now carry their own code and their own next step: a control something was covering (`click_blocked`), a composer that did not end up holding the prompt (`composer_text_mismatch`), a picker that had not rendered (`composer_not_ready`), a tool that never turned on (`tool_not_applied`) or is not offered at all (`tool_not_offered`), a project name the sidebar does not have (`project_not_found`), a sidebar click that did not move the tab (`project_navigation_failed`), and an attachment still uploading when the budget ran out (`attachment_upload_timeout`). Each says that nothing was sent, which is a fact on all of these - they all fail before the prompt is submitted. Replayed against the same ledger, 141 of the 178 now classify; the rest are failures whose code paths no longer exist.
- A send that failed dropped everything it had already noticed. Warnings ride out with the RESULT, so a throw discarded them - including the ones that would explain the failure, like having just moved the browser off ChatGPT's Work surface or having recovered it, collected moments before the step that died. Every caller saw `warnings: []` on a blocked send. They now travel out with the error the way the thread already does, and reach stderr, the `--json` output and the blocked record.
- An answer whose recording failed reached a person but not an agent. The send prints `consult_answer_received_but_not_saved`, the thread and the answer before throwing, so a terminal still has the text; the MCP path rethrew and discarded the collected output - losing exactly the answer that cost the most to get, a Pro run someone waited minutes for, because a receipt could not be written. `pro_consult` now returns it with `status: "answered_not_saved"` and the failure in the notes.
- `--allow-model-fallback` promised something it does not do. Its description said a send whose model could not be applied stops unless the flag is passed; measured, `--model "GPT-4 Turbo"` without the flag sends anyway with a warning. That is the right behaviour and it is deliberate - this picker's model rows carry `pointer-events: none`, so refusing would block every `--model` send on every account - but the flag gates the EFFORT step only, and the description now says so, and points at `model_used` and `pro_verified` for what actually replied.
- `--file` inlined a binary's bytes into the prompt. It puts a file's TEXT into the prompt while `--attach` uploads the file itself, and pointing it at an executable produced a preview carrying an ELF header and NUL bytes inside a text fence - 535 control bytes out of 798 - which costs tokens, answers nothing, and pushes control characters through the composer and the prompt-identity check. It now refuses and points at `--attach`.
- `doctor` reported `config: ok` for an endpoint that could never be served. Measured here: the configured port was held by an unrelated program, so `prodex start` failed with EADDRINUSE every time while the one line someone reads before believing the setup said it was fine. It now checks whether the port answers as a prodex server, and says so when a stranger holds it.
- A follow-up could pick the provisional conversation id ChatGPT shows between the prompt posting and the server naming the thread (measured as `/c/WEB:<uuid>`). The id parser used for navigation already refused it, so the two disagreed: `--continue` would accept such a record and then fail to open it with a complaint about the URL rather than about the conversation.

## 0.40.4

### Fixed
- `--continue` only worked when the browser tab happened to already be on the thread it resolved - which is the shared-tab guesswork the whole feature exists to remove. `--target-url` means "the person looked at this tab and confirmed it", so the send refuses to move the browser; a thread prodex resolved from its OWN records is the opposite, and requiring the tab to be there refused the follow-up with "No open ChatGPT tab matches the confirmed target URL" for nothing but the tab having moved on. A resolved thread is navigated to now. Found by calling `pro_consult` over MCP rather than trusting the CLI runs, which had passed only because each one left the tab on the thread the next one wanted.
- A follow-up could be sent into a temporary chat. Six of this machine's recorded consult threads are `https://chatgpt.com/?temporary-chat=true` - a temporary chat is never saved, so returning to that URL opens a fresh empty one, and the "continuation" would have carried none of the conversation. Only a real `/c/` conversation is continued now, and naming one of those consults says why it cannot be.
- A project thread whose URL carries only the project id and not its name was invisible to `--continue` (three of this machine's records are that shape), so a follow-up would skip the NEWEST conversation and quietly continue an older one. The id-to-name mapping is learned from the records that do carry both, which also makes the match survive a project being renamed.
- A conversation that cannot be opened arrived wearing the catch-all. Measured on a thread whose project had been deleted: the message said "It may have been deleted" and the next step underneath said "resolve the visible browser issue manually" - about a browser that was working, with a retry suggestion for something retrying cannot fix. It has its own blocker now, not retryable, naming the two ways forward.
- The composer of a plain new chat read as a label prodex could not parse. Measured on a live root: the hidden fallback textarea says "Ask ChatGPT" while the editor prodex actually reads says "Chat with ChatGPT", and only the first was known - so the clearest case of "this composer is not the project's" was reported as a label that could not be read.
- A turn that finished without writing text was waited on forever. Measured with `--tool create-image`: the image was generated and rendered, its assistant message came back from the transcript finished with an empty part (the image lives in a separate tool message), and prodex spent six and a half minutes "stabilizing" before reporting a timeout for a result already sitting in the thread - which `recover` then could not read either. The transcript only reports an empty answer AFTER checking the turn ended, so it never meant "still being written". Such a turn now comes back promptly, saying the answer is not text and pointing at the thread.
- The corrupt-config refusal offered a way out that does not exist. It told the caller to pass the defaults explicitly instead, and the config is read before any flag is looked at, so that hits the same error - advice that does not work is worse than none. It names the one that does: move the file aside if the repo does not need the HTTP MCP surface.
- Callers were never told where the answer landed or which conversation it continued. Both were in the receipt and in a progress line, and MCP notes drop progress lines, so an agent asking for a follow-up could not tell which thread it got - or whether the answer is in the project it asked for. `destination` and `continued_from` now come back in the `--json` output and in the notes beside `model_used`.

## 0.40.3

### Added
- `--continue` (and `continue_thread` on `pro_consult`) sends a follow-up into the conversation a previous consult is already in, resolved from this repo's own `.bridge` records - the newest FINISHED consult of the same project - rather than from whatever the shared browser tab is showing. `--continue-task <task_id>` names one exactly. It refuses instead of guessing when the project has no finished consult yet, and the receipt records `continued_from`, so a chain of follow-ups is auditable.

### Fixed
- The consult tool told agents that follow-ups stay in one conversation by default. On any machine with a project pinned they never did: entering a project navigates away from the open thread and starts a new chat there, so every consult was a fresh thread. Measured - two consecutive sends into one project landed in two different `/c/` threads, and the follow-up answered correctly only because ChatGPT's project memory carried it, which is why nobody noticed. The description now says what actually happens, and `--continue` is the way to follow up on purpose.
- **0.40.2 refused every send into a project.** The binding check reads the label the composer names its project with, and it read only `data-placeholder` - which is null on the editor prodex actually types into. Measured on a live project home: the contenteditable div carries the label as `aria-label`, and the only element with a `placeholder` attribute is the hidden 0x0 textarea the composer finder rejects on size, correctly. So the label was on the page, prodex could not see it, and the fail-closed branch added in 0.40.2 did exactly what it was built to do on a page that was fine. The label is read from either attribute now. Verified live end to end: a `--project-new` send and a cross-project `--project` send both bind and post into the right project.
- A logged-in Pro account on a working page was told to go and log in. The login check reads the page text for the sidebar furniture - "New chat", "Projects", the plan hint - and it read a filtered sample that keeps only text whose own parent element has a box. Measured live on a project home: that sample was 111 characters of a promotional banner while `document.body.innerText` carried the whole sidebar, so a send onto a page with a working composer refused with "missing a clear logged-in ChatGPT session. Log in manually". Reproduced twice in a row; four of the last thirty days of recorded blockers carry that message. The two halves of the verdict now read the text each needs: whether the app is here is answered from either sample, while whether this is a login screen keeps the message-excluded one, so an old chat quoting a signup page still cannot fake a logout.
- A send into the project the tab was ALREADY in still clicked the sidebar row, which can only fail: measured, the click refused with "another element covers its click point" on a page that was ready to accept the prompt. The composer is asked first, and a composer that already belongs to the requested project needs no navigation.
- Receipts record where the answer actually IS, not only where the send aimed. The project id the composer was confirmed bound to before typing is compared against the project the answered thread belongs to, and the result is recorded as `destination: { observed, verified }` - with `verified: false` for a landing nothing could check, because a receipt that certifies what nobody checked is how a misdelivery goes unnoticed. The comparison uses the project id rather than the URL slug: measured within one send, the same project renders as both `/g/g-p-<id>/project` and `/g/g-p-<id>-<name>/c/<id>`, and comparing those whole would report two different projects. A thread that lands in another project, or outside every project, says so and leaves the other project's name out of the record.
- `--model Pro` lost to a saved `effort` default. Pro is not a model row but the top step of the effort slider, so setting any other step deselects it: the send ran at the saved effort, the answer came from a lesser model, and the warning that noticed it told the caller to clear a saved MODEL default, which had never been involved. Asking for Pro on the model axis now suppresses a saved effort, exactly as `--effort` already suppressed a saved model. A saved `pro_mode` survives, because it only refines Pro.
- A local config that existed and could not be read was reported as having no defaults at all. The pinned project and model then stopped applying with nothing said, and a consult that should have landed in a project landed in the general chat looking like a success. Having no config stays silent - browser sends work without one - but a config that cannot be parsed now fails the send and names what stops applying until it is fixed.
- The global `PRODEX_DEFAULT_*` defaults and a repo's were merged field by field, which built a selection neither side asked for: a repo pinning `model: Pro` beside `PRODEX_DEFAULT_EFFORT` ran at the effort and dropped Pro. The model and the two reasoning fields are one control, so whichever side names any of them now provides all of them. The project is still merged on its own, because it is nobody else's axis.
- Switching the browser back from ChatGPT's Work surface hard-reloaded the page when no surface toggle was rendered - and on a project home that load comes back as the error page, leaving the send on a document with no sidebar, after which the project step reported the project missing from a sidebar that was never drawn. A send that is going to navigate anyway now takes the site root, which loads. A continuation or a pinned tab still reloads in place: that page is the destination.
- A tab that stopped answering was reported as a project that would not bind. The poll that reads the composer's placeholder swallowed every failure, including the command timeout that means the browser is gone, so a dead tab spent the project budget and the recovery's before refusing with "the composer's placeholder could not be read" - the one diagnosis that sends the caller looking at ChatGPT rather than at the browser.
- A send that created its project kept that project's real name in the record it wrote. Blocker text quotes the project, and the persisted task and session are scrubbed because they cross the MCP boundary, but only the REQUESTED name was ever scrubbed - and a `--project-new` send has no requested name. Both are scrubbed now, longest first, so a name that contains another cannot leave the rest behind.
- `prodex pro blockers` printed a cause's oldest wording next to its newest date. The example was whichever record was read first, while the timestamp tracked the newest, so a cause holding a fixed failure and a current one showed the fixed one as what is failing now - measured here: a picker failure from before the 0.39 fix was displayed with a date from a week after it.
- The fallback that finds a project row when its options button cannot be read still matched by substring, so asking for "Codex" took "Codex Review" - the exact wrong-project send the equality check on the primary path exists to prevent. It compares the row's name now and refuses when two rows carry it.
- Refusing to post into a project prodex cannot confirm was a plain error whose English prose a regex recovered the code from, so a reworded message would have quietly become an unclassified send failure. It carries its own blocker, with the reason kept apart from the sentence; the wording still holds the phrase the text classifier keys on, for the paths that reach it as text.
- A browser send lock that could not be removed spun the waiting process with no sleep and no deadline - a hot loop that neither returned nor timed out. It waits like any other contended lock now, and says which file to delete when the budget runs out.

## 0.40.2

### Fixed
- Every send into a project failed. Entering a project by clicking the sidebar leaves the composer bound to the previous project's conversation, so prodex rebound it by hard-loading the project home - and that stopped working: measured live on two different projects, every hard load of a project home, `Page.reload` and `location.assign` alike, comes back as ChatGPT's error page with no composer after twenty seconds, while the sidebar navigation that got there renders in under two. The binding is now read instead of forced. The composer's own placeholder names the project it will post into ("New chat in <name>"), so the project step waits for it to name the project that was asked for, and re-enters the project once from a fresh site root if the composer still offers a chat that belongs somewhere else. A send that cannot bind is refused, because a prompt that lands in another project is recorded against the project the caller asked for and the answer ends up where nobody looks for it.
- A tab left on ChatGPT's error page stayed there, and every later send reported "missing a clear logged-in ChatGPT session" - on a browser whose session was fine. That page carries no composer and none of the logged-in furniture, so the readiness check read it as a logout, which is also exactly what the retry it asks for runs into. The error page is now its own blocker with its own next step, and a send that finds the tab there opens the site root first, because the error page holds nothing worth keeping and does not come back on a reload.
- A send that created its project (`--project-new`) went through none of the binding checks: the project step returned as soon as the project existed, and the re-read before typing only knew about a pinned project name. Both ways into a project now share the gate, the recovery and the refusal. Record correction (2026-09-29): this shipped in 0.40.2 - the published 0.40.2 package contains it - and was first listed under 0.40.3. Because of the label defect below, it made `--project-new` refuse in 0.40.2 as well.

### Known defect in this version
- Every project send refuses in 0.40.2: `--project`, a saved default project, and `--project-new`. The binding check read the composer's label only from `data-placeholder`, which is null on the editor it reads; the label is in `aria-label`. Fixed in 0.40.3. Verified 2026-09-10 by installing the published 0.40.2 and sending into a real project: refused with `project_not_bound`.

## 0.40.1

### Fixed
- `--temporary` and a project were attempted together, and the send died inside the project step with "ChatGPT composer did not rebind after entering project" - four words naming neither cause nor cure. A temporary chat is never saved and a chat inside a project is, so entering a project leaves temporary mode: the two cannot both hold. A pinned default project is now suppressed by `--temporary`, the way `--target-url` and `--project-new` already suppress it, and an explicit `--project` with `--temporary` is refused up front with both ways out. This was one of the two occurrences of that blocker in the whole ledger.
- The rebind check compared the whole URL, including the query string that carries mode - the very thing that differs across the reload it was checking. It compares the project the tab is in instead, which is what the check exists to confirm, and a failure now reports which project the tab actually landed in and whether a composer was there at all.

## 0.40.0

### Added
- `prodex pro blockers` ranks what actually blocks consults, across every bridge root on the machine. Half of every consult here ends in a blocker, and asking which failure dominates meant writing a throwaway script: `pro list` reads one repo, and the registry that knows where the others are was write-only until now. It also splits the catch-all code by cause, because `browser_send_failed` held 165 of 267 blockers and counting it whole reports that the catch-all is biggest and names nothing to fix; the split normalises the varying parts, so `has no "Pro" step` and `has no "GPT-5.6 Sol" step` are one cause. `--since 7d` (or `24h`, or a date) is how you ask whether a fix landed, `--cwd` narrows it to one repo, `--limit` and `--json` do the obvious. Blocker messages were already redacted when they were written, and the report prints only the cause, the count, when it was last seen and a clipped example - never a prompt or an answer.

## 0.39.5

### Fixed
- A Pro request made with `--effort Pro` was budgeted like an ordinary send. The raised budget keyed off `--model` and `--pro-mode` only, so the form the README recommends for reaching Pro got five minutes for reasoning this code's own comment calls "6-20 minutes", and cut good answers off as timeouts. Measured across 236 bridge roots: `send_timeout` is 55 of the 267 blockers. Pro is now recognised on either axis, in both locales.
- The answer's model tag was only ever checked against `--model`, so an `--effort Pro` request answered by a lesser model passed without a word. Both axes are checked now.

### Changed
- A picker that cannot provide the requested model or effort now stops the send instead of sending at whatever step the slider was on. Measured: a consult that asked for Pro was answered by gpt-5-6-thinking, recorded as a clean success, and thrown away by the caller who could not cite it as a Pro review - minutes and quota spent on an answer nobody could use. That is reported as `selection_not_applied` (not retryable: the same picker will answer the same way) and nothing is sent. A caller that would rather have any answer passes `--allow-model-fallback`, or `allow_model_fallback: true` on `pro_consult`.

### Added
- A consult that asked for Pro records whether Pro actually answered, as `pro_verified` on the receipt and a `pro_verified: yes|no` line on stderr. The receipt already carried the request and the answering model separately and left the comparison to whoever read it later; the question a caller has is whether the answer counts as a Pro review.

## 0.39.4

### Added
- A consult now says when the MCP server answering it is older than the prodex installed on the machine. Node reads a module once, at startup, so upgrading the package changes nothing for a server that is already running - and nothing said so. Measured on one machine: 32 servers were up, most started weeks earlier, and the three that had served the blocked consults dated from August 16, August 28 and September 7, serving code that predated two releases of fixes. The fixes looked like they had not worked. `pro_consult` and `pro_recover` results now carry `server_outdated: ... is running X, but Y is installed ... restart the agent session that launched it`, so the next caller sees the cause instead of re-hitting a bug that was already fixed.

## 0.39.3

### Fixed
- The power slider walk pressed arrow keys that did nothing. On a page built moments earlier - a project or chat created seconds before the send - the slider takes focus before its key handler is attached, so every press was swallowed and the walk never left rung 1. Two consults were blocked with "has no Pro step. It showed: Instant, 1 of 5" for a step that was right there, and the person who opened the browser moved the slider on the first try. Worse, a build that treats "no such step" as the picker declining would have sent at Instant when Pro was asked for, with only a warning. A press that changes nothing with room to move is now recognised as swallowed and waited out (about six seconds of grace, then one more walk after reopening the picker), a slider that never moves is reported as `picker_not_responding` - retryable, nothing sent - rather than as a missing step, and only a slider that moved and still never showed the step counts as the picker declining.

## 0.39.2

### Fixed
- The power slider was looked for in the whole document while only its PRESENCE was checked inside the picker, so any other slider on the page became the one prodex focused and sent arrow keys to - in a real logged-in session. Both now look inside the picker, with a document-wide fallback only where there is no picker to look in.
- Narrowing the model listing to radios emptied it on the picker that keeps models behind submenu rows, which are menuitems. Radios and submenu rows are both listed; the power slider's own rows - its track and the pair naming the live model and effort - are what gets left out.
- Reading which surface is live went through the click-point helper, which scrolls the element into view and writes an attribute. That ran on every send, and up to fourteen more times while confirming a switch, scrolling the page to answer a question. The read is now a read.
- Switching surfaces only worked where the toggle is drawn, which is the home screen alone. A send into a project or onto a thread found no toggle and gave up with a warning, on exactly the pages where the drift matters most.
- `--effort Max` and `--effort Ultra` were advertised and then made impossible: sends put the browser back on Chat, and those two are rungs of Work's slider. Asking for one now keeps the send on Work; everything else goes to Chat, whose top step is Pro.
- A thread could be left rendered with no composer at all - measured after a send, zero contenteditables and zero textareas - and every retry hit the same dead page with the same "missing a visible prompt composer". One reload is spent before reporting it, which recovered the send that had been blocked.
- The usage lines never mentioned Max, Ultra or Pro among the effort values, so nothing in the help led to the steps the parser accepts.
- The composer reload could hit a thread still writing its answer. A streaming thread hides its composer too, so the reload meant for a dead page was reloading a live one - tearing down the answer being written, and doing so before the busy check that should have queued behind it. Gating it on the page's generating flag alone would have refused the reload on exactly the page it was written for: a finished thread keeps its stop button for thirty seconds (measured), and that flag reads it as generating. The reload is now decided after the busy check, from the transcript-checked verdict, and a page waiting for a response choice is never reloaded. It also runs on a connection held open through the navigation - the throwaway connection it used before closed right after asking, which would have left a beforeunload prompt to a client the browser will not let dismiss it - and any dialog answered there is on the receipt.
- Switching surfaces through the persisted value confirmed itself by reading back the value it had just written, so a send could proceed against a page still mid-reload. Polling readyState and the composer instead is not enough either: both are already "complete" and present on the document being left, for as long as the reload takes to commit. The document about to be reloaded is now stamped, and only a document without the stamp - the new one - that has rendered its composer counts as the switch having taken. The project rebind reload had the same hole: it polled with no delay after asking for the reload, and a poll that ran before the reload committed found the old document's composer and URL still matching. Measured live, a reload commits within about 260ms, so the window is narrow rather than absent. It uses the same stamp, and the new document showed its composer 3.2s in.
- A command timeout inside the surface probe - the first command of most sends - was swallowed as "surface unknown", and the next command then reported a closed socket, which named neither the stalled tab nor the dialog cure the timeout guidance carries. The probe now fails the send on a timeout, and a socket closed by a timeout says which timeout when a later command finds it closed. A connection that closed with no timeout behind it - the tab closed or navigated from outside, or the browser gone - is reported as `browser_connection_lost` with its own guidance, where it used to be the generic "resolve the visible browser issue manually".
- `pro browser models` on a thread or project page said nothing about which surface it read, because those pages draw no toggle; the persisted choice, which is what the app itself reads there, now answers.
- `prodex setup` lingered after finishing. The pinned-default check races the picker listing against a 15s deadline, and the deadline timer was never cleared; the CLI exits through the exit code, so the live timer held the process open for the whole budget after the listing had answered. Measured after the fix, a pinned setup returns as soon as the listing does (8.7s against a live browser). When the deadline wins instead, the listing is abandoned at its next step - its browser connection closed as soon as it holds one, and the send lock released with it - rather than left running to completion behind the prompt. The steps before that connection (finding the page, settling its status) are bounded by their own ceilings and finish on their own.
- A send refused by the browser lock was reported as a browser issue to resolve by hand. It is another prodex send holding the window, and the guidance now says so.
- Warnings recommended `prodex setup --model ""` to clear a saved model; that command fails with "--model requires a value". They now name `--clear-model`, which works.
- A stored surface value prodex did not recognise was treated as Work, which would have rewritten the preference and reloaded the page on every send. Only a value naming Work moves the browser.
- A slow browser was mistaken for a dead one, and then ended. The page lookup mapped every failure to "No Chrome DevTools endpoint is reachable" - a timed-out answer included - and the silence check that decides whether to end a browser counted three 2s timeouts on a loaded machine as three signs of death, which its own comment had warned about. What followed was SIGTERM to a live browser mid-answer. A timeout is now reported as `browser_slow` ("running but busy"), only after a raw TCP connect to the port is accepted - measured on WSL2, a closed loopback port does not refuse, it times out, so a timeout alone proves nothing - and only a refused or unanswered port counts as evidence of death.
- Ending someone's browser was narrated only as a progress line. A send that ended and relaunched the dedicated browser now carries `browser_recovered: ... prodex ended it (pid N) and started a fresh one` on the receipt, where `pro latest` and the MCP result show it.
- A JavaScript dialog wedged prodex permanently. A dialog halts the page's main thread, so every `Runtime.evaluate` after it waits forever - measured against the live browser, and `Page.enable` stops answering too, which means a client that had not enabled the Page domain BEFORE the dialog appeared is told "no dialog is showing" when it tries to dismiss one. There is no recovery after the fact, only prevention. It surfaced as `Chrome DevTools command timed out: Runtime.enable`, which names neither the cause nor the cure, and it took a browser restart every time. Every connection now arms dialog handling as its first act: beforeunload is accepted, because that is the page questioning a navigation prodex itself asked for, and anything the page raised on its own is declined rather than agreed to in someone's real session. Verified live - with a dialog open, an armed connection still evaluates.
- A send now says when a dialog was answered on the caller's behalf, rather than pressing a button in someone's session quietly. Verified live: with a beforeunload handler on the page, a send carries `dialog_answered: ... (beforeunload) and prodex accepted the page's leave prompt`, and finishes - where it used to hang for good.
- `Chrome DevTools command timed out` blamed a very long thread and advised a retry. A dialog produces the same timeout and no retry can get past it, so the guidance now names both causes and the cure that works for the second: close the dialog in the visible window, or reopen it.
- `pro browser recover` navigated the tab without holding the browser send lock, so recovering an answer could walk the browser off a thread another consult was streaming into - and recovery is exactly what gets run after a send appears to hang, so the two meeting is a when rather than an if. Its MCP tool description also called it safe to retry because it sends nothing, which skipped over the navigation.
- `model_not_applied` said the picker "does not offer" a model and then listed that same model in the next clause. Measured on both surfaces, the model rows carry pointer-events: none and no coordinate reaches them, so a listed row that refuses the click now reads as exactly that, and the help no longer implies `--model` can pick anything but Pro.
- Reading the model list did not hold the browser send lock, so `pro browser models` could open the picker and walk the slider underneath a consult that was streaming in the same window - two processes driving one browser, with the listing free to change the model the send was about to use. It now waits for a send in flight, and `setup`'s check gives up immediately rather than opening a menu under one.
- `prodex setup` walked the live power slider. Saving a config file connected to the browser and stepped the control from end to end to check what the picker offers, which moved someone's setting and left it moved if the walk was interrupted. The check compares model names, so it no longer walks anything - and it is raced against a deadline, because the timeout it was given covers finding the page and not what happens in the picker afterwards.

### Changed
- The README is rewritten around what the tool does for someone reading it for the first time: a recorded terminal demo (`docs/demo-cli.webp`, rendered by `scripts/make-demo.py` from a real Pro run, timings included), a real console transcript, and sections that follow the questions people ask in order. The release process moved to `docs/releasing.md`. The old demo GIF showed output the CLI never printed and is gone.

### Internal
- Two tests set the DevTools port variable and then deleted it, which sent every test after them in that file back to the real default port - a hole in the isolation that a full run still walked through. They now put the isolation value back. The isolation itself is set unconditionally, so a port exported in a developer's shell cannot route the suite at a real window.
- The test suite drove the real browser. `prodex setup` verifies a pinned default through the DevTools port, and 9333 is where a developer's own logged-in window listens - measured, a full run made five requests to `/json/list` there, each going on to open the picker and, once the listing learned to walk the slider, to step it end to end. It surfaced only as a 30s timeout. Runs now default that port to one nothing listens on; the handful of tests that are about default-port guidance take the variable back for their own duration.

### Added
- The surface can be set where the toggle is not drawn, by writing the choice ChatGPT itself persists (`oai/apps/tpp/chat-surface-mode`, and a host-only `oai-chat-surface-mode` cookie) and reloading onto it. The cookie is read by name rather than by suffix, and written host-only the way the app writes it - a domain-wide copy would sit alongside the app's own, with no telling which one won.

## 0.39.1

### Fixed
- prodex could be driving a picker that has no Pro in it without anything saying so. ChatGPT grew a Chat/Work toggle and the two surfaces carry different pickers - measured on one account minutes apart, Chat offers Latest / GPT-5.6 Sol / GPT-5.5 with Pro at the top of a five-step slider, while Work offers Default / GPT-6 Astra / GPT-5.6 Sol / Terra / Luna / GPT-5.5 with a six-step slider whose top is Ultra and which contains no Pro at all. A browser that had drifted onto Work is what convinced two machines that Pro had been removed from the account. Sends now put the browser back on Chat before looking for a model or an effort, and say so in the receipt; `pro browser models` names the surface it read rather than switching, because it is read-only.
- Reading the ladder walks the slider, and the walk was put back by replaying a precomputed number of presses - which an interruption skipped, leaving the setting wherever the walk stopped. One run left a slider on High that had been on Pro. It is now returned by measuring the position and correcting until it matches, so a walk that dies part way still ends where it started.

### Changed
- The Max and Ultra steps added in 0.39.0 are Work's slider, not Chat's. They stay in the vocabulary because that surface is real and reachable, but Chat's top step is Pro and that is what `--effort Pro` selects.

## 0.39.0

### Fixed
- The composer picker was read wrong after ChatGPT replaced it. One slider now walks a ladder of model-and-effort pairs together, and the row naming the current pick sits beside the slider rather than owning it, so prodex read that row's first line - the model - as the effort. `pro browser models` announced "Extra High" as a model, listed a model named "Latest" that does not exist, and missed GPT-6 Astra, GPT-5.6 Terra and GPT-5.6 Luna entirely. The pick is now read from the pair row, models are listed from the radios alone, and the walk records every rung instead of collapsing repeats - measured live, six positions carrying only three distinct effort names, which the old listing reported as three steps.
- `--effort` reached for a menu item that is now a slider position, which dragged the control to the bottom of the ladder. Measured after one send: the slider sat at 1 of 6 (GPT-5.6 Terra, Light) when Extra High had been asked for.
- Clicking the picker's trigger toggles it, so a picker that was already open was shut by the click meant to open it, and the next step reported "power slider not found" about a control that had been on screen. The trigger is only clicked when the slider is not already there.

### Added
- `pro browser models` prints the ladder by position - `4/6  GPT-6 Astra  -  Extra High` - because the same effort name appears at more than one rung with a different model behind it, and bare names hid which model a rung would send with.
- `--effort` accepts `Max` and `Ultra`, the two rungs above Extra High. They appear once a model row is chosen rather than the recommended set: with the set active the slider walks a short mixed ladder that ends at Extra High, and choosing the model swaps in that model's own ladder, which continues past it. Verified live at the top: `thinking_effort: ultra` on `gpt-6-astra-wm`. Those rungs are not in every rollout - a second profile on the same account tops out at 매우 높음 with a step named 6-pro instead - so `max` still means 매우 높음 for anyone already typing it, `Max` and `Ultra` reach the new rungs by name, and `Pro` matches 6-pro and GPT-6 Pro as well.
- A test that every expression prodex evaluates in the page parses as JavaScript. One built with `\n` inside a comment shipped and turned the rest of the sentence into code, and every `pro browser models` run died with a bare "Runtime.evaluate failed" that named neither the expression nor the error.

### Known limitation
- Choosing a model row is still not possible from prodex. The rows carry `pointer-events: none`, sit outside the menu's box, refuse `.focus()`, and ignore a synthesised pointer sequence; menu focus entered from the trigger cycles the slider row's own widgets without ever reaching them. Since the top rungs only exist under an explicitly chosen model, reaching them needs that model picked in the browser once by hand - after which `--effort Ultra` drives the slider to it.

## 0.38.1

### Fixed
- The bridge ledger could not be written at all on macOS. Every write - tasks, results, receipts - died with `ENOENT: no such file or directory, open '/dev/fd/11/tasks'`, and `prodex doctor` failed both `mcp_write_smoke` and `http_mcp_smoke` there while passing on Linux. The store writes through an open directory handle rendered as a path, so a record lands in the directory that was validated rather than in one a symlink swap redirected, and it picked that path by asking only whether `/proc/self/fd` or `/dev/fd` exists. macOS has `/dev/fd`, so the check accepted it, but `/dev/fd/N` there stands in for the descriptor and not for a walkable directory. Measured on two Macs: `/proc/self/fd` absent, `/dev/fd` present and not traversable. The base is now chosen by traversing it.
- Writes work on platforms with no traversable descriptor directory, instead of refusing. The record operation runs in a child process started in the target directory, which refuses to continue unless `.` is the inode the parent validated through a no-symlink handle and then descends one non-symlink segment at a time, re-checking the inode after each step. The kernel pins the working directory, so relative paths cannot be redirected afterwards - the same guarantee the descriptor path gives elsewhere. Verified on macOS: the ledger writes, both doctor smokes pass with all 18 tools, and a storage directory swapped for a symlink to somewhere else is still refused with nothing written outside. It costs a process per record write - measured at 286ms against 51ms for the descriptor path - which buys re-validation against the filesystem as it is at each write, and is spent only where the descriptor path is unavailable.

## 0.38.0

### Added
- `pro browser models` lists every step of the effort slider, not just the one it happens to show. The slider reveals a single step at a time, and that lone label was the whole listing - which is how a machine on this account concluded "Pro does not exist here" from five listings that each read Instant / GPT-5.6 Sol / GPT-5.5 with the slider parked on Instant, and how prodex's own pinned-default check cried about a Pro the very next send used to answer. The listing now walks the control and puts it back, so the answer is definite. Live: `Instant / Medium / High / Extra High / Pro`. The model rows above it read "Pro" while the slider sits there and "Instant" when it does not, which is the mechanism that misled both readers. Walking someone's setting is only acceptable if it is returned, so the walk always ends where it started, and bounds that do not look like this control are refused rather than turned into thousands of keystrokes.

## 0.37.1

### Fixed
- `--effort` could not name Pro, the step it was meant to set. The picker's slider has five steps and prodex knew four names for them - measured at both ends of the live control, position 0 of 4 reads "Instant, 1 of 5" and position 4 reads "Pro, 5 of 5". The top was reachable only through `--model Pro`, which answered with a warning advising `--effort Pro`, and that command failed on the spot. Pro is now an effort value in the parser, its aliases, the menu labels, the saved-config schema and the usage lines, so `setup --clear-model --effort Pro` pins it with no warning on any send.
- The pinned-default check warned about settings it had no way to judge. `setup --effort Pro` reported that Pro "was not among what the picker listed" - about a value the very next send used to answer from gpt-5-6-pro - because the slider shows one step at a time and happened to be on Extra High. Values already known to be slider steps are exempt; anything unexpected is still named.

### Added
- Documentation for what 0.37.0 shipped. `pro report-issue` appeared in no help output at all, and the diagnostics variable and the watchdog script were mentioned nowhere. The README now covers reporting from a receipt, capturing the page, noticing a break before a person does, and what a temporary chat costs; the notes agents read at onboarding name the report command and the diagnostics variable.

## 0.37.0

### Added
- A repository bot, in three parts. `pro report-issue` builds a bug report from a blocked consult's receipt - blocker, version, platform, the next step it gave - and never carries the prompt, the answer or the summary; filing is `--confirm` only and goes through `gh`, so prodex stores no token. An issue-triage workflow labels a new issue and asks for exactly the repro fields it is missing. A PR first-pass workflow says what a change touches, whether it carries tests, and which paths deserve a careful read; it never approves. Filing is deduplicated by blocker code, so something that stays broken adds to one issue instead of opening another every run.
- `scripts/ui-watchdog.mjs` notices when ChatGPT's UI stops working, by sending a token and checking the reply rather than inspecting the picker's shape - shape is a proxy, and this project was bitten by a picker that looked right and could not be driven. It needs the logged-in browser, so it runs on a machine that has one, not in CI.
- `PRODEX_BROWSER_DIAGNOSTICS=1` leaves a screenshot and a shape snapshot behind when a send fails: roles, testids, rects, aria-value* and pointer-events for the picker and composer - the last two are what identified an inert row and an unreadable slider step. Captures stay local and are never attached to a report.
- `--temporary` sends into a ChatGPT Temporary Chat, which leaves the account's chat list byte-identical. It warns what that costs: the transcript API does not hold an unsaved chat, so the answer is read from the page, where tables and citation links can be lost, and it cannot be recovered later. It requires `--new-chat`, because a throwaway chat cannot be continued.
- `setup` now asks the picker whether it can provide the default being pinned. Pinning something it cannot is how prodex broke for someone else for weeks. It reports only what it saw: the effort slider shows one step at a time, and reading the others would mean moving it.

### Fixed
- A step the slider does not have warns instead of blocking the send, matching the rule the model path already followed. One account's picker has no "Pro" step at all, so a pinned default of model=Pro killed every plain send there.

## 0.36.5

### Fixed
- A model the picker cannot offer no longer kills the send. ChatGPT's picker stopped listing "Pro" as a model and made its remaining model rows inert (measured: `pointer-events: none`, and laid out outside the menu's own box, so no coordinate reaches them) - while `model=Pro` is the pinned default in every repo configured before that. The result was that a plain `prodex ask` failed in those repos every time, for a selection the UI no longer supports. `--model Pro` is now applied where Pro actually lives, the effort slider, and answers from `gpt-5-6-pro`; any other model the picker will not offer warns and the send proceeds with whatever the composer had. A menu that will not open, or a click that will not land, is still an error - only "this picker has no such thing" is not.
- `--effort` works again. The slider state was read by scanning for the line after "Model"/"Effort", which the current picker does not produce, so it returned nothing and the step walk could never match its own position. It now reads the checked model radio and the menu item that owns the slider: `--effort 즉시` / `중간` / `매우 높음` send and answer where they failed with "did not commit".

## 0.36.4

### Fixed
- A model name was sent to the effort slider. ChatGPT's composer picker holds two controls - a `role="slider"` for effort (Instant..Pro) and `menuitemradio` rows for the models - and selection drove both through the slider, so a model name walked every step looking for one it could never be. Reported from another machine and reproduced here word for word: `--model "GPT-5.6 Sol"` failed with `has no "GPT-5.6 Sol" step. It showed: Instant / Instant, 1 of 5. / ... / GPT-5.6 Sol / GPT-5.5`, which reads as if the name were selectable - it was in the slider's text, not among its steps. `--model Pro` appeared to work only while the slider happened to sit on its top step. An effort now drives the slider and a model clicks its radio; `Pro`, which became that top step rather than a model, is honoured there with a warning instead of failing every repo that has it pinned. This fixes the routing only - clicking a model radio and committing a slider step are still refused by the current UI, and remain open.
- `pro latest` - the command every send prints as its follow-up - took 17s in a repo with real history, and grew with it. Store records were read one file at a time (`await` per file inside a loop), so the cost was the file count times the filesystem's latency: 505 receipts took 12.0s, 146 tasks 4.8s, and verifying a single result reads every receipt. The records are independent, so they are now read 32 at a time: the same work takes 2.1s and 0.4s, and the whole latest-consult path went from ~15s to 1.5-2.0s. What a caller is told is unchanged - the sequential loop reported the earliest corrupt record, and so does this.
- `npm run release:verify` failed on a clean tree for anyone whose umask is 002. The packaging gate asserted an exact 644/755 on installed files, which encodes the INSTALLING user's umask rather than anything about the package, so a developer saw "installed release-pack tarball LICENSE expected mode 644, got 664" while CI at umask 022 passed. It now checks the execute bit, which is the contract the rest of the repo already states.

## 0.36.3

### Fixed
- A saved answer could lose a sentence to a citation marker. Caught by diffing a receipt against the thread it came from: a web-search reply ended at a dangling "Source:", because the line had been `Source: <E200>url<E202>Timeanddate.com — World Clock<E202>turn0search0<E201>` - a marker whose reference carried type `url` and an empty `items` array. Replacements were built only out of `items`, so an empty list became an empty string and took the visible title with it, silently. A marker with nothing to link to now leaves the words it was wrapping. Segments are sorted by shape rather than position, so a `cite` marker carrying several reference ids still resolves to nothing (there is no prose in it) while a title survives - including a title from a marker kind not seen yet.

## 0.36.2

### Fixed
- A requested Pro sub-mode was dropped without a word. The current picker is one five-step power slider (measured `{ok:true, position:4, max:4, model:"GPT-5.6 Sol", effort:"Pro"}`) where Pro is the top EFFORT rather than a model, and selection takes that branch and returns before the sub-mode code runs. A `--model Pro --pro-mode 확장` send finished clean, recorded `gpt-5-6-pro` and an empty warnings list, having never applied 확장 - while the older picker still live on another machine refuses the same request out loud. It now warns, in the receipt as well as on stderr, naming the slider step the send actually used.
- `--model` and `--effort` together silently discarded the model. One slider carries both, so naming each asks for two positions of it, and the send took the effort: measured, `--model Pro --effort 중간` answered from `gpt-5-6-thinking` with no warning at all. Asking for Pro and quietly getting a cheaper model now produces a `model_ignored` warning that says which one was used.

## 0.36.1

### Fixed
- `pro browser models` said the model picker could not be used, while selection through it was working. ChatGPT stopped listing models there: the picker now has an "Advanced" row, a "Model" row reading GPT-5.6 Sol and an "Effort" row reading Pro, with the last two opening a submenu - and Pro moved from being a model to being an effort. The listing read only each row's first line, so it printed the bare word "Model" and appended "not selectable via --model yet" to both. Measured against that same picker, `--model Pro`, `--effort 즉시` and `--pro-mode 확장` all selected and answered; selection walks into the submenu even though the listing could not. It now reads the value line and prints it after an arrow.

### Added
- An FAQ entry for the blocker that needs a person: ChatGPT sometimes parks a thread on "which response do you prefer?", and the two places that enumerate what a send stops on now name `response_choice_pending` alongside login, captcha and the rest.

## 0.36.0

### Fixed
- A shared tab could jam so that every send failed with "still generating" while nothing was generating. ChatGPT parks a thread on "which response do you prefer?" after some answers, and the composer keeps its stop control while it waits - measured unchanged over twenty seconds, and it never clears without a click. That state is now recognized by the testids on the panel (so it survives a UI in any language) and reported as what it is, with the button to press; a send that navigates away (a fresh chat, a project home) is not held back by it at all.
- The same stop control also outlives an ordinary answer. Sampled every two seconds through a real generation: the transcript reports the turn finished about five seconds before the control disappears, and refuses to call it finished while the answer streams. The transcript now decides whether the tab is busy - and only a transcript that can be read AND says the turn ended clears the way. Before this, two concurrent sends into a project both waited five minutes and failed; now both answer.
- Recovery could kill another browser's processes. The scan matched the main process by port but its helpers by a profile path the caller guessed at, using a plain substring test - so a second profile whose name merely starts with the first (`-alt`, `-2`) had its renderers swept into the list that receives SIGKILL, and the unattended path scanned the default profile even for someone running a custom one. The profile is now read off the browser that answered to the port.
- The picker's progress bar promised "ctrl-c to stop" while the terminal was still in the raw mode its pickers needed, which disables the terminal's own ctrl-c. Verified against a real pty: the send could not be interrupted for the whole ten minutes a deep research run takes. The terminal is handed back before the send.
- `prodex ui` with stdin redirected painted the alternate screen, hid the cursor and waited forever for a key that could not arrive, leaving a terminal that needed `reset`. It now says what it needs and names the flag-driven command to use instead.

## 0.22.0

### Added
- `--tool deep-research` now returns the finished report. Deep research renders as a widget app inside an iframe, so the thread looks empty in the DOM no matter how long you wait or how hard you reload - which is why the previous release could only hand back a link. prodex now reads the run from the conversation transcript (`chatgpt_sdk.widget_state`), waits for `status: completed`, and returns `report_message` as the answer. Verified against three finished runs (13k-47k characters).
- `pro browser recover --target-url <thread>` recovers deep research reports too, so a run that outlives its timeout is not lost.
- A run still going when the budget expires blocks with `deep_research_still_running` and the thread to recover from, instead of an unexplained timeout.## 0.23.1

### Fixed
- Onboarding taught none of the capabilities added since it was written. It now covers `--attach` (the only way ChatGPT can open a pdf, pptx, xlsx or image) next to `--file`, `--tool web-search` and `--tool deep-research` with its real cost (~10 minutes, 30-minute budget), and `pro browser recover --target-url`, so a send that outlives its budget is not treated as a lost answer.
- `pro browser help` was missing `projects` and `recover` entirely - the same help onboarding tells agents to read.## 0.25.0

### Fixed
- prodex told ChatGPT that every real send was a preview. The visible-browser send reused the dry-run bundle, so each consult arrived headed "# prodex consult dry run / This preview was not sent anywhere." above the actual prompt - verified from a thread's own transcript. Sends now carry the prompt (and any `--file` contents) with no preview framing, and the receipt records what was really sent.
- A composer tool's progress panel was returned as the answer. A `--tool web-search` consult came back with the 28 characters "Searching the web / Answer now" while the real reply was still being written. The transcript now decides when an answer is finished: if it can read the conversation and says the message is unfinished, the wait continues even when the page looks settled. The page reader also recognizes that panel as a placeholder for when the transcript is unreachable.
- The transcript reader could latch onto the wrong conversation. It re-derived the conversation id from the tab's url on every poll, so a tab that wandered mid-wait would have handed back a stranger's answer - the accident thread pinning exists to prevent. The id is now fixed once, and every transcript read is checked against the prompt that was actually sent (tolerating the `@Tool` prefix a composer tool adds).## 0.26.0

### Fixed
- A send whose browser died sat silent for the rest of its budget. Chrome went away mid deep-research run, every poll threw, the loop swallowed each failure, and nothing was reported for the remaining half hour. Five failed reads in a row now end the wait with `browser_unreachable` carrying the thread, so the answer can be collected; measured live, a killed browser is reported in 7 seconds instead of 20 minutes.
- `pro browser login` ignored how the browser was last opened, so anyone who set up a virtual display got a visible window back every time they followed the `browser_unreachable` advice - the surprise window they went to that trouble to avoid. It now reopens in the saved mode unless a flag or environment variable says otherwise.
- `pro browser recover` read only the page for ordinary answers, inheriting everything the page loses (flattened tables, dropped citation urls) and once saving ChatGPT's "Connection interrupted" notice as the recovered answer. It reads the transcript first now, and that notice is recognized as a placeholder for when the transcript is unreachable.## 0.27.0

### Added
- `prodex ui`, and plain `prodex` in a terminal, now open an interactive consult instead of a wall of commands. It asks for the prompt, where the consult should land (the open chat, an existing project, a new project, or no project), which composer tools to enable, and whether to start a fresh thread - then runs the send with a progress bar that fills against the send's own budget and names what it is waiting on, including queueing behind another agent's send. Piped and scripted callers still get the banner and command list unchanged.
- `--no-project` on `ask` / `pro browser ask`, so a single send can skip a pinned default project. Without it "no project" was unsayable once a repo had one pinned.## 0.27.2

### Fixed
- Keys pressed while the picker was not actively reading were dropped, because a listener was attached per read. Anything typed during a redraw, or across the seconds it takes to read the project list out of the browser, vanished - found by using it: the row number typed first was swallowed and the next key landed on the wrong choice. Keys are queued now.
- The interactive prompt appeared a second or two late, because the context panel's browser check ran before the question. Anything typed into that gap was lost, prompt included. The check now runs while the prompt is being typed, and the panel leads every question after it - which is where it earns its place.## 0.28.0

### Fixed
- A prompt that posted but was not seen to post no longer fails the send. Acceptance was read only off the page, so a change in the ChatGPT DOM would report "ChatGPT never registered the prompt" for a prompt sitting in a conversation - and a caller that retried asked the same question twice. The send now checks the transcript for a conversation holding the prompt it sent, and continues there, warning `prompt_acceptance_unreadable`.
- That check runs 20 seconds in rather than at the deadline. Acceptance ran on the whole send budget, so an unreadable page cost the full twenty minutes before anything was reported. Verified by disabling acceptance detection in a local build: the send recovered and answered in 30 seconds, where it previously spun for the entire budget and failed.## 0.29.0

### Changed
- The interactive picker asks in the order the request is actually formed: what kind of send (normal chat, deep research, web search, create image), then where it goes, then the prompt. Asking for the prompt first was backwards - whether this is an ordinary chat or a ten-minute research run changes what you would type - and it also hid ordinary chat behind a tools multi-select instead of naming it. The seconds spent choosing are now used to fetch the project and conversation lists, so no step waits on the network.
- The logo leads the picker, and the settings panel sits under it.
- Destination is one question instead of two, and it can continue an existing conversation: recent chats are listed by title, and picking one moves the dedicated tab there before the send confirms it with `--target-url`. Continuing was previously unreachable from the picker, and `--target-url` alone does not navigate - it confirms a tab that is already on the thread.## 0.31.0

### Added
- Opening a project now lists the conversations inside it, so a session can be resumed where it lives instead of only starting yet another chat there. Conversations carry the project id they belong to, and the project list now carries that id too - the sidebar gives names only, which is enough to enter a project but not to tell which chats are in it.

### Changed
- The reasoning list reads down from the pinned model: Keep, then Extra high, High, Medium, Instant. Climbing up from Instant put the levels closest to Pro furthest from it.## 0.32.0

### Added
- The picker asks for attachments. Uploading a file is the only way ChatGPT can open a pdf, pptx, xlsx or image, and the interactive path had no way to say so - the capability existed only as a flag. It is asked after the prompt and skipped with enter, so the common case costs one keystroke; quoted paths are accepted because file names have spaces in them.## 0.34.0

### Added
- `pro browser chats` lists recent conversations with their ids, and `pro browser chat-delete` removes one. Same shape as project deletion: a preview by default that deletes nothing, `--confirm-delete` to act, exact titles only, and a title shared by two chats refused with both ids - titles are written by ChatGPT and repeat far more often than project names do.## 0.35.1

### Fixed
- `pro browser login` gave up after one silent attempt at opening the missing ChatGPT tab. Seen on a real machine: the wait sat for a minute reporting "no chatgpt.com tab is open" and ended not-ready, with no way to tell whether prodex had even tried - it opened once, ignored the result, and said nothing. It now retries while the tab is still missing and says so when an attempt fails.

## 0.35.0

### Added
- A wedged browser now heals itself. Reporting it was not enough: nobody ran a check for four days, and the point of an unattended path is that nobody is watching. When a send finds the browser silent and a prodex-launched Chrome still running, it confirms the silence across several probes, ends that browser, waits for the profile lock to clear, launches a fresh one and retries. Verified by freezing the local browser: the send recovered on its own and answered. `PRODEX_NO_AUTO_CLEAR=1` keeps the old report-only behaviour.

### Fixed
- Recovery no longer stacks a second browser on a wedged one. When a consult found the port unreachable, the unattended path - the one agents use - launched another Chrome onto the same profile, which joins the wedged instance rather than replacing it and leaves it burning CPU. Both that path and `pro browser login` now stop and name `pro browser reset` instead.
- A port was matched as a substring, so a check on port 9 claimed the browser listening on 9333 and refused to launch.
- Ending a wedged browser now wakes it first. A process held in a stopped state cannot act on SIGTERM, so it kept the profile lock and the replacement launch failed with "no reachable DevTools endpoint" - measured, on exactly that. It is continued, asked to quit, and only forced if it will not go.

### Added
- prodex now notices a browser it launched that is running but no longer answering. Found on a real machine: a Chrome prodex started sat for four days with two renderers pinned near 100% and the window server burning 75% CPU on its zombie window, while `check` reported it as simply not running - prodex only ever asked whether the debug port replied, and a dead browser answers exactly like an absent one. `check` now reports `browser_wedged` with the pids, and `pro browser reset` ends it: a preview by default, `--confirm` to act, and it refuses while the browser still answers, since that would take an in-flight consult with it.

## 0.33.0

### Added
- `pro browser project-delete` removes a project from the account. It previews by default - naming exactly what would go and deleting nothing - and only acts with `--confirm-delete`. Names must match exactly, and a name shared by two projects is refused with both ids rather than resolved by guessing, because the deletion cannot be undone from here. `--id` picks one in that case.
- `pro browser projects` now prints each project's id alongside its name, which is what `project-delete --id` needs.

### Fixed
- `pro browser projects` read the rendered sidebar, which lags the account: it still listed a project that had just been deleted. It now prints the account's own listing when that is readable and falls back to the sidebar otherwise.

## 0.31.1

### Fixed
- A send that created a project could fail with "power slider not found". The model menu paints a moment after it opens, and on a page built seconds earlier - a project just created - that moment is longer than the single look prodex gave it. It now waits a few beats for the slider before giving up; measured on the failing path, the same send goes through.
- The picker's step numbers follow the path actually walked. A normal chat asks four questions and a tool kind three, but every screen claimed "of 3", and the reasoning question had no number at all. The first screen no longer states a total, because how many remain depends on the answer being given.

## 0.30.0

### Added
- The picker asks how much reasoning an ordinary chat should get: keep the pinned model, or Instant / Medium / High / Extra high. prodex is named for Pro, but the same signed-in browser runs the standard reasoning levels, and a one-line question does not want minutes of Pro reasoning. Verified end to end: the receipt records `gpt-5-6` for an Instant send where the previous sends recorded `gpt-5-6-pro`.

### Fixed
- `--effort` now overrides a pinned Pro model instead of being applied after it. ChatGPT deselects Pro the moment an effort is set, so a repo with `model: Pro` pinned was selecting Pro only to undo it. `--pro-mode` still keeps the pinned Pro, since it refines that selection rather than replacing it.
- Two tests wrote their fixture config to `.bridge/config.json`, which prodex does not read, so they passed without ever loading the defaults they claimed to test. They now write `.bridge/config.local.json` and first assert the pinned value is really in effect.

## 0.28.1

### Added
- `--json` on `pro latest` and `pro show`. Every other read path was already machine-readable, so an agent that wanted the thread, the recorded warnings, or the model that actually answered had to scrape a human-facing rendering. The JSON carries `task_id`, `status`, `thread`, `created_at`, `answer`, `warnings`, `model_used` when the receipt recorded one, and the blocker when there is one.

## 0.27.3

### Changed
- The waiting line no longer prints the clock twice. A deep research run read `[###---] 2m 58s / 30m  waiting 2m 57s (deep research researching (1m 48s))` - the same elapsed time in two places, with the part worth reading pushed to the end. The label now carries only the detail.

## 0.27.1

### Changed
- The interactive picker reads the way the terminal tools it sits beside do. It runs on the alternate screen so the shell's scrollback comes back untouched, opens with a framed panel naming the repo, model, pinned project and browser state (choosing a project without knowing the browser is down wasted every question that followed), numbers each row so a choice can be typed instead of arrowed to, marks the cursor with a left bar that survives coloring, labels each question with its step, truncates to the terminal instead of wrapping, and dims hints and key help rather than competing with the choices. The wait line gained a spinner, so a still frame no longer reads as a hang, and says how to stop.

## 0.26.1

### Fixed
- `pro browser login` could block forever on a Chrome it was reusing. When the dedicated Chrome was already running but had no chatgpt.com tab, login reported "reusing it (no new window opened)", told the user to finish logging in "in the opened window", and then waited on `chatgpt_page_missing` - a tab nobody was going to create. It now opens the ChatGPT tab in that browser (once, not once per poll) and the wait proceeds; reproduced and verified locally, READY in 2 seconds where the old build waited out the whole budget.
- The wait no longer refers to "the opened window" when it reused a running browser.

## 0.25.1

### Fixed
- The page reader could invent an answer. With no assistant message it returned the last 4000 characters of the page - sidebar and navigation text - as the answer, and a fallback added in 0.21.3 counted any conversation turn without a user message as an assistant reply, which is how a tool's progress panel became a 28-character result. Deep research, the case that fallback existed for, is read from the transcript now, so both are gone: no assistant message means no answer.
- Thread identity was rejected for every prompt containing markdown. The composer stores what was typed with markdown escaped (`## File` as `\## File`, fences as escaped backticks), so a `--file` consult never matched and silently fell back to reading the page. Comparison now unescapes first; verified live, a `--file` send returns through the transcript.
- The navigation guard pinned whatever page the send started on. A `--new-chat` send into a project pinned the project page, then read its own conversation as a stray tab and navigated back - away from the answer it was waiting for. It now only guards a real conversation url, and only while the transcript cannot answer.
- The release-pack test asserted an exact file mode, which depends on the installing user's umask: green under CI's 022, red under a local 002. It now asserts the actual contract - no execute bit on non-bin files, execute kept on the bin entry - and the suite is green under both.

## 0.24.0

### Fixed
- Citation resolution ate every space in a cited answer. A `sources_footnote` reference carries `matched_text: " "` - a single space - and 0.23.0 substituted on it blindly, so a 47k-character report came back with its words fused together. Substitution now requires text that actually contains a citation delimiter. Anyone on 0.23.0 or 0.23.1 should upgrade.

### Added
- `pro_recover` MCP tool. A consult that outlives its budget already handed back the thread it landed in, but acting on that meant running a shell command - which an agent reaching prodex over MCP may not be able to do. Recovery is now reachable the same way the consult was, and it is how a deep research report gets collected when the run outlasts the send.

### Changed
- The `tools` parameter description caught up with what deep research actually does now: prodex presses start, waits out the roughly ten-minute run, and returns the full report; if the budget still runs out, the blocker carries the thread for `pro_recover`.

## 0.23.0

### Changed
- Answers are now read from the conversation transcript, with the rendered page as fallback. The transcript is the same data the UI draws, minus the drawing: markdown tables and fenced code survive instead of being flattened by innerText, citations come back as real links (the DOM drops their urls entirely), completion is an explicit `finished_successfully`/`end_turn` rather than a caret heuristic, and `model_used` comes from ChatGPT's own tag on the message.
- The wait now pins the conversation id instead of the tab. Measured live: a send whose tab drifted back to the project page left the DOM reader reporting zero assistant messages for over ten minutes while the finished answer had been sitting in the transcript since 52 seconds in. Reading by conversation id is immune to where the tab wandered.
- Deep research reports and `pro browser recover` resolve their citation markers the same way, so a saved report carries source links instead of private-use characters.

## 0.21.3

### Changed
- `--tool deep-research` now returns the thread URL immediately instead of waiting out a 30-minute budget for a report it cannot read. A run the user finished themselves was measured from prodex's browser: the same thread, same account, after a real navigation and a cache-ignoring reload, renders only the prompt turn and an empty result turn - while their own browser shows the finished report. prodex starts the run and tells you where to read it (`deep_research_not_readable`).
- README no longer claims deep research reports come back through prodex.
- Blocked sends now report the thread the prompt actually landed in (`thread`, also on the blocker), instead of `null` whenever the send used `--new-chat`.

### Fixed
- The answer reader falls back to `conversation-turn` sections when a thread renders no `data-message-author-role` nodes, so answers in that shape are no longer read as empty.
- Tests no longer write the real `~/.local/share/prodex/last-login.json`; the login registry is isolated per run.

## [0.21.2] - 2026-08-09

### Fixed
- A consult can no longer answer with a DIFFERENT conversation. The browser is
  shared - other agents, the user, tooling - and while prodex waited for an
  answer, something navigated the tab to another thread; prodex read that
  thread and saved it as this consult's answer, silently, with a receipt
  (caught live: a research prompt came back with an unrelated email draft).
  The wait now pins the conversation the prompt landed in, navigates back if
  the tab moves, and fails with `thread_navigated_away` (carrying the thread
  URL for `pro browser recover`) rather than returning someone else's text.

## [0.21.1] - 2026-08-07

### Fixed
- A composer tool is found by its title OR its description. ChatGPT stopped
  rendering the visible "Deep research" title and left only "Get a detailed
  report", so a title-only lookup started failing with `Selected "Deep
  research" but the composer never showed it as active` (measured live, twice).
  Each known tool now carries every string its menu row is known to render, and
  the activation check accepts any of them.
- The deep research start control is pressed without ever hitting the
  microphone. "Start dictation" and "Start Voice" sit in the same composer and
  matched the old start-button pattern, so the click could land on dictation
  instead of the run.

### Known limitation
- `--tool deep-research` still cannot be called working. The tool enables, the
  prompt posts, and prodex presses the start control, but no run has yet
  produced an assistant message in these tests. Everything else in `--tool`
  (web search) and the model/effort slider is verified live. If you need a deep
  research report today, let prodex post the prompt and press start in the
  browser yourself - the thread is a normal one.

## [0.21.0] - 2026-08-07

### Fixed
- Model and effort selection works against ChatGPT's new picker. The radio list
  is gone: the picker is now a single power slider whose five positions render,
  on GPT-5.6 Sol, as Instant / Medium / High / Extra High / Pro - so "Pro" is
  the top EFFORT, not a model, and every `--model Pro` send had been failing
  with "Pro option not found in the model menu". prodex focuses the slider and
  steps it until the readout matches the requested label (Korean and English
  names both resolve), and falls back to the old radio path when a browser
  still renders one. Verified live: `--effort 높음` moved the picker to High,
  `--model Pro` moved it back to Pro.
  (The picker header's "Pro, 5 of 5." is the slider POSITION, not a remaining
  -runs quota - it reads "Instant, 1 of 5." at the other end. An earlier draft
  of this release mistook it for a quota; nothing ships that reads it that way.)

### Added
- `--tool <name>` (and `tools: [...]` on `pro_consult`) turns on a ChatGPT
  composer tool for a send: `web-search`, `deep-research`, `create-image`, or
  any label the tools menu shows - an unknown name is passed through, so a tool
  ChatGPT adds later needs no prodex release, and a name the menu does not have
  fails with the actual menu contents listed. Aliases (`deep`, `research`,
  `search`, `image`) resolve to the rendered labels.
  `web-search` is verified live end to end (a current-rate question came back
  with the figure, the date and a source).
  `deep-research` raises the default timeout to 30 minutes automatically. It is
  NOT verified end to end: on this account the tool enables, the prompt posts,
  and ChatGPT then produced no assistant message at all for 30+ minutes, with
  no activity indicator. Treat it as available but unproven until that is
  understood.
- Enabling a tool had to be sequenced around a discovery: a tool is not a chip
  beside the composer, it is a token INSIDE the ProseMirror editor. It is
  therefore enabled after the composer is cleared (clearing removes it), the
  prompt/composer match check ignores the token, and because the toggle
  survives a page reload, prodex clearing the composer on every send is what
  keeps a tool from leaking into the next one.

## [0.20.0] - 2026-08-06

### Added
- `--attach <path>` (and `attach: [...]` on the `pro_consult` MCP tool) uploads
  a real file to ChatGPT instead of inlining its text. This is the only way to
  hand ChatGPT a pdf, pptx, xlsx or image and let it parse the original;
  `--file` still inlines a text file's contents into the prompt, which cannot
  carry a binary and bloats the prompt. The upload goes through the composer's
  file input over CDP (no file dialog, no OS automation), runs BEFORE the
  prompt is submitted, and waits until ChatGPT has finished accepting every
  file - a send that fires mid-upload posts a prompt ChatGPT cannot see the
  file for. `--attach` carries the same escape guard as `--file`: a path
  outside the repo root is refused, so an agent cannot upload `~/.ssh` by
  asking nicely. The browser process reads the path, so the file must live on
  the machine running the browser; when it does not, the attachment never
  appears and prodex says exactly that.
  Verified live end to end: an image attachment came back with the product name
  read off the banner, and a document attachment came back with the marker
  string from inside the file.

### Fixed
- `--model Pro` works again. ChatGPT moved the models behind a "Model" submenu
  (the picker's top level is now Advanced / Model / Effort), so the flat radio
  lookup failed every send with "Pro option not found in the model menu" -
  while the picker button itself already read "Pro, 5 of 5". prodex now skips
  the menu entirely when the button already shows the requested model, which
  is both the same end state and immune to the menu being reshuffled again.
- A send carrying an attachment waits up to 2 minutes for the composer to
  become submit-ready instead of 3 seconds. ChatGPT keeps the send control
  disabled while it ingests an uploaded document, and the old budget expired
  mid-ingest: the prompt sat in the composer and the send timed out with
  "ChatGPT never registered the prompt".
- Attachments left by a previous failed send are cleared by reloading the tab,
  not by clicking their remove buttons. Measured live: after a removal the file
  input still accepts files (input.files becomes 1) while the composer never
  renders the chip again, and every later attach in that tab silently does
  nothing - a wedge that outlives the command that caused it.

## [0.19.2] - 2026-08-05

### Fixed
- Long prompts and `--file` attachments send again. 0.17.0 split a large prompt
  into 4,000-character `Input.insertText` chunks to dodge the CDP command
  timeout, but the chunks corrupt the text at their boundaries: measured live
  on a 95 KB prompt, the composer ended up the right LENGTH with content
  shifted from the first boundary on (first divergence at 3,938 characters),
  which surfaced as "Composer text did not match after insertion" and blocked
  every long consult - including any `--file` attachment, whose contents make
  the prompt long. A prompt above the chunk size now goes in as ONE in-page
  `execCommand("insertText")`, where nothing can interleave, on a connection
  whose budget scales with the text (a 67 KB insert takes ~20s in the page).
  Verified live end to end: the same 95 KB prompt and a large `--file`
  attachment both send and answer.

## [0.19.1] - 2026-07-28

### Fixed
- A bridge root that is not a usable repo directory now fails with a diagnosis
  instead of a raw ENOENT. Field report (macOS): an agent harness started
  `prodex mcp` with a working directory of `/dev/fd/<n>` - a file-descriptor
  path - so every call died on `<root>/tasks`, `/sessions`, `/receipts` with a
  different number each time, and the operator had no way to see what prodex
  had resolved. The error now names the resolved path, says it is a
  descriptor/device path, and gives both ways out.
- `PRODEX_CWD` (absolute paths only) pins the repo prodex operates on. The MCP
  server takes no flags, so when a harness spawns it from a pipe path or a
  deleted directory this is the only way to fix it without changing the
  harness; `--cwd` still wins where a command accepts it.

### Security
- The local MCP token is stored ONCE. It used to be persisted twice in
  `.bridge/config.local.json` - as `token` and again inside `server_url` - so
  an operator's redaction that masked the `token` key still leaked the same
  secret from the URL (field report). `server_url` now holds the token-free
  endpoint, the token-bearing URL is composed only where it is actually needed
  (`prodex status --show-token --url-only`), and a config written before this
  change is repaired in place the first time any command reads it: the
  duplicate leaves the file, not just the output. Verified on a real config
  (token occurrences 2 -> 1, saved browser defaults preserved).
- Unchanged, for the record: the file is mode 0600 and gitignored, prodex masks
  the token on every surface it prints, and `prodex setup --token-ttl-hours
  <hours>` rotates it while preserving saved browser defaults (verified).

## [0.19.0] - 2026-07-28

### Added
- Every consult now records the model that ACTUALLY answered. ChatGPT tags each
  message with `data-message-model-slug`; prodex reads it, prints
  `model_used: gpt-5-6-pro` on stderr and stores it on the consult receipt.
  Until now prodex recorded only what it ASKED for, so a model click that
  silently did not take - or a repo with no default at all - was invisible, and
  you could believe you were getting Pro reasoning when you were not. Verified
  live end to end.
- `model_mismatch` warning when Pro was requested but a non-Pro model answered,
  and the existing `model_selection_warning` (nothing pinned) now names the
  model that answered instead of leaving it to guesswork.
- A timed-out consult records the thread URL it landed in, and its next step
  spells out `pro browser recover --target-url <thread>`. recover was built for
  exactly this case but the blocked record kept no URL, so the thread had to be
  hunted down by hand (hit live).

## [0.18.1] - 2026-07-28

### Fixed
- Onboarding taught superseded behavior. It still told users to pass
  `--busy-wait-ms 600000` to queue behind a busy browser (automatic since
  0.16.33), still called the Pro default a 15-minute timeout (it is 20), and
  said nothing about the no-window modes that landed in 0.18.0 - the login
  step is exactly where that choice belongs. It now offers
  `--virtual-display` and `--minimized` right after the first headed login,
  and says plainly that `--headless` is not an option for ChatGPT.
- The README's "just don't minimize it" rule is gone: minimizing is now a
  supported mode, and the Pro default timeout there said 15 minutes too.

## [0.18.0] - 2026-07-27

### Added
- `pro browser login --virtual-display` (or `PRODEX_VIRTUAL_DISPLAY=1`, which
  also covers the MCP server and its auto-recovery) runs the dedicated browser
  on an X virtual framebuffer: log in headed once, and after that no window
  appears anywhere - not on the desktop, not in the taskbar. It stays a REAL
  headed Chrome, which is the whole point, because Cloudflare rejects headless
  browsers and accepts headed ones. Verified end to end: the signed-in profile
  loaded chatgpt.com with no challenge and a real Pro send returned in 31s with
  no window. Needs Xvfb and xauth (prodex names the package when they are
  missing); Linux and WSL only. The display is served over loopback TCP
  (WSLg mounts /tmp/.X11-unix read-only) and protected by a per-display xauth
  cookie under ~/.local/share/prodex/xvfb - never -ac, so no other local
  process can watch the signed-in window. A browser already running on your
  desktop cannot be moved onto a virtual display by reuse, so prodex refuses
  the switch instead of silently leaving the window where it was.
- `pro browser login --minimized` (or `PRODEX_MINIMIZE_WINDOW=1`) launches the
  dedicated browser and minimizes it, so nothing sits on your desktop while it
  stays a REAL headed Chrome - which is the point, because Cloudflare admits
  headed browsers and rejects headless ones. Verified live under WSLg: a
  minimized Chrome still reports visibilityState "visible" and a real Pro send
  completed in 26 seconds with no window on screen. On a desktop that marks
  minimized windows hidden, prodex restores the window and says so instead of
  leaving a browser it cannot send into. MCP auto-recovery re-applies the mode.

### Fixed
- The dedicated browser launches with renderer backgrounding disabled
  (`--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`,
  `--disable-background-timer-throttling`). Chrome throttles the renderer of an
  occluded window, and prodex's own advice is to keep that window behind your
  editor - a throttled renderer makes ChatGPT stream slowly or stall, which
  reaches the user as an unexplained send timeout.
- A headless login that Cloudflare blocks now says so. It reported "the
  profile is not signed in", sending users to re-login over and over, when
  the real cause is that Cloudflare rejects headless browsers by design. The
  message now names the challenge and points at the alternatives (run headed,
  or run a real headed Chrome on a virtual display).
- Cloudflare interstitial detection matches what the page actually renders:
  the body says "Verifying you are human." and "<site> needs to review the
  security of your connection", while only the title says "Just a moment...".
  The old pattern only matched "verify you are human", so the live page went
  undetected.
- `pro browser login --headless` honors `--wait-timeout-ms` for its
  signed-in verification instead of a fixed 30 seconds.

## [0.17.0] - 2026-07-27

### Added
- Headless mode: `pro browser login --headless`, or `PRODEX_HEADLESS=1` for
  every entry point including the MCP server. The dedicated browser runs with
  no visible window, pinned to a 1440x900 window because headless Chrome's
  800x600 default collapses the ChatGPT sidebar - and the sidebar carries the
  logged-in signals, so a narrow headless session would read as logged out.
  Headless requires a profile that is already signed in (the login verifies
  the session and says so if it is missing), and refuses to switch modes while
  an instance of the other mode is running on the same profile.
  Measured caveat, documented in the README: against ChatGPT today, headless
  draws a Cloudflare "Just a moment..." challenge that does not clear (>60s)
  even with a real signed-in profile, so the flag ships as available but
  unproven for ChatGPT rather than as the recommended mode.
- MCP consults recover a closed browser by themselves. The auto-recovery gate
  only fired for interactive terminals, and an MCP caller has none - so a
  closed browser made every `pro_consult` fail with a step the agent had to
  shell out for (tied for the most common field failure). Recovery reuses the
  saved profile AND the saved window mode; `PRODEX_NO_AUTO_LOGIN=1` disables it.

### Fixed
- Long prompts no longer freeze the send. The whole prompt went to ChatGPT in
  one `Input.insertText`, whose single huge ProseMirror transaction stalls a
  heavy thread past the 20s CDP command timeout - the send then died with
  "Chrome DevTools command timed out: Input.insertText" (observed twice in one
  field session on long inputs). Text is inserted in 4,000-character chunks,
  split on code points so an emoji or other astral character is never cut in
  half.
- A CDP command timeout reports as `browser_cdp_timeout` with a usable next
  step (retry with `--new-chat`, or reload the tab) instead of the generic
  "resolve the visible browser issue manually".
- `pro browser check` no longer takes a minute on a repo with real consult
  history. Reporting the single newest consult verified EVERY recorded one,
  and each verification is a full receipt scan: measured live, latest_pro
  alone took 42 of the check's 46 seconds. It now verifies newest-first and
  stops at the first trusted record (65s -> 9s on the same repo). `pro list`
  still verifies everything, because it displays everything.
- The browser status read honors the caller's `--timeout-ms` instead of the
  20s default CDP command budget.

## [0.16.33] - 2026-07-23

### Fixed
Agent-misuse batch, derived from auditing 177 real prodex invocations across
other repos' sessions (41 failed). Each item is a failure an AI caller could
not recover from on its own:
- `pro browser check` reports an in-flight response as `chatgpt: busy` with
  "no action needed" instead of `chatgpt: blocked`, and stops counting it as a
  browser fault. Agents read "blocked" as "the browser is broken" and went off
  relaunching or re-logging in when ChatGPT was simply mid-answer.
- A held machine-global send lock now queues by default (budget = the send
  timeout) instead of failing instantly. `pro_consult` cannot pass
  `--busy-wait-ms`, so the old advice to "pass --busy-wait-ms" was
  un-followable from MCP; `--busy-wait-ms 0` opts back into failing fast.
- `pro_consult` no longer advertises `pro_mode` (ChatGPT removed Pro
  sub-modes). Agents that saw the field passed `pro_mode: "true"` and got a
  hard "must be one of 기본, 확장" error instead of an answer; a stale caller
  that still sends it is now ignored rather than rejected.
- Retired subcommands point at a command that exists: `pro status` said "use
  `pro browser status`", which itself errored with "use `pro browser check`" -
  a two-hop dead end.
- The default send timeout with NO model selection is 5 minutes instead of 90
  seconds. Repos with no saved defaults chronically hit "Timed out after
  90000ms" because the UI's current model is unknown and may be Pro.
- `browser_unreachable` guidance states that `pro browser login` reopens the
  window with the saved session and returns immediately for non-interactive
  callers, so agents stop treating it as a blocking human login step.
- `config: missing` is labelled optional (only the HTTP MCP surface needs it),
  since it appeared in nearly every healthy browser-only check and sent agents
  chasing `prodex setup`.

## [0.16.32] - 2026-07-23

### Fixed
- A thread still generating a previous answer is now diagnosed as
  `response_in_progress` instead of "missing a visible prompt composer".
  Field bug: consults continue the current thread by default, so a follow-up
  landing while the previous (often timed-out Pro) answer was still streaming
  hit the composer-readiness assert BEFORE the busy check - the composer locks
  during generation, so the send failed with a misleading not-ready error and
  agents had to diagnose the busy thread themselves.
- Busy threads now queue by default: the send waits for the in-flight response
  to finish (up to the send timeout budget, with "tab busy" progress) and then
  proceeds. `--busy-wait-ms` tunes the budget and now accepts `0` to fail fast
  with the `response_in_progress` blocker, whose guidance now points at
  `--busy-wait-ms`, `pro browser recover`, and starting a new chat.
- Browser auto-detection no longer opens blank Windows Edge/Chrome windows.
  Root cause (trap-logged live): Windows chrome.exe/msedge.exe do not implement
  a console `--version` - they open a blank window - and the candidate walk
  probed the /mnt/c install paths by exec whenever the earlier PATH probes
  failed (e.g. `google-chrome --version` stalling past its old 3s timeout on a
  loaded machine, or a test PATH without a real chrome). Windows-host browsers
  are no longer auto-candidates under WSL at all (opt-in via PRODEX_CHROME
  only), `.exe` paths are validated by file existence instead of exec
  everywhere (also fixes the same blank-window probe for native Windows), and
  the version probe timeout is 10s.

## [0.16.31] - 2026-07-22

### Added
- `pro browser recover --target-url <thread-url>` recovers a FINISHED answer from
  a ChatGPT thread whose send timed out. Field bug: when a consult's send times
  out (send_timeout) but ChatGPT completes the answer afterwards, the task is
  stuck "blocked", a re-send is refused as "still generating", and the completed
  answer sits unreachable in the thread the operator can see. recover navigates
  the visible tab to the thread, waits for a stable finished assistant answer (a
  real message, not answerExpression's page-chrome fallback), prints it, and
  records it as a done consult so `prodex pro latest` re-prints it. Verified live
  by recovering a real 9.9 KB answer from a timed-out consult thread.

## [0.16.30] - 2026-07-22

### Fixed
Agent-ergonomics batch: four separate points where a reasonable consult
invocation bounced (each observed live as an agent retried different flags).
prodex is now liberal in what it accepts:
- `--file` accepts an absolute path that points inside the repo (converted to the
  repo-relative path the reader needs); an absolute path OUTSIDE the repo now
  gives a clear "outside the repo root" error instead of the generic
  "must be repo-relative, not absolute". Agents naturally pass absolute paths.
- `--stdin` no longer requires a positional prompt: `git diff | prodex ask
  --stdin` uses the piped text as the whole prompt (a positional instruction, if
  given, still goes above the piped data).
- `--project` acceptance when already inside the project is now case-insensitive,
  matching the case-insensitive sidebar-row lookup - `--project codex` while
  sitting on "Codex" no longer fails with "did not navigate the visible tab".
- `--pro-mode` on a ChatGPT UI that does not expose Pro sub-modes yet (staged
  rollout) now degrades to a plain Pro send with a `pro_mode_unavailable` warning
  instead of hard-failing the whole consult (Pro itself is already selected).

## [0.16.29] - 2026-07-16

### Documentation
- onboard and README now document the `PRODEX_DEFAULT_PROJECT` /
  `PRODEX_DEFAULT_MODEL` / `PRODEX_DEFAULT_PRO_MODE` / `PRODEX_DEFAULT_EFFORT`
  global env defaults (added in 0.16.28): why an agent's `prodex mcp` (no --cwd)
  misses a per-repo default, how to set a directory-independent default to your
  own project, and that with no project set consults just go to the general chat.

## [0.16.28] - 2026-07-16

### Added
- Global browser-selection defaults via `PRODEX_DEFAULT_PROJECT`,
  `PRODEX_DEFAULT_MODEL`, `PRODEX_DEFAULT_PRO_MODE`, `PRODEX_DEFAULT_EFFORT` env
  vars. The MCP server (pro_consult) usually runs as `prodex mcp` with no
  `--cwd`, so it reads whatever directory the agent launched in - a per-repo
  default project set elsewhere was missed and consults landed in the general
  chat. These env vars are a global fallback applied from any cwd; a per-repo
  config still wins field-by-field.

### Changed
- pro_consult now documents that it CONTINUES the currently-open thread by
  default and that `new_chat:true` should be passed only to start a fresh thread
  for a genuinely new topic. Consecutive follow-ups on one topic stay in a single
  conversation instead of spawning a new thread each time (less sidebar clutter,
  kept context). `project`/`model` should be left to saved/global defaults rather
  than passed per-call.

## [0.16.27] - 2026-07-16

### Changed
- Timeout guidance is now human-readable. Timeout messages and progress lines
  render durations as "20 min" / "1m 30s" instead of raw milliseconds (the raw
  ms is kept in parentheses so the send_timeout blocker can still parse a budget
  to double). A send announces its budget ("prompt sent, waiting for answer
  (budget 20 min)"), long waits show elapsed as "waiting 3m 20s (generating)",
  and a send_timeout suggests "Rerun with a bigger budget (40 min): `prodex pro
  browser ask --timeout-ms 2400000 ...`".

## [0.16.26] - 2026-07-16

### Changed
- A Pro selection now defaults `--timeout-ms` to 20 minutes (was 15). Pro
  reasoning routinely runs 6-20 minutes, and 15 minutes was still cutting long
  answers off with a `send_timeout` (field report), forcing a manual
  `--timeout-ms 1200000` on every consult. An explicit `--timeout-ms` still wins.

### Fixed
- A ChatGPT session that expires mid-send used to surface as a cryptic
  acceptance timeout ("raise --timeout-ms"), hiding that a re-login was needed.
  On an acceptance timeout, prodex now re-checks the login state and, if the
  session is gone, fails with `session_expired` and "Run `prodex pro browser
  login`, log in, then retry." instead.

## [0.16.25] - 2026-07-15

### Fixed
- Switching from one project to another could send into the WRONG project. The
  sidebar SPA navigation moved the URL to the requested project, but ChatGPT's
  composer stayed bound to the previous project's conversation target, so the
  prompt silently created its thread in the project the tab came from
  (reproduced live via PRODEX_DEBUG_SEND: baseline URL on the requested project,
  yet the prompt posted into the old one). After actually switching projects,
  `selectProject` now hard-reloads the project home so the composer rebinds to
  the target project before sending. Verified live: a codex -> prodex-smoke
  cross-project send now lands in prodex-smoke.

## [0.16.24] - 2026-07-15

### Fixed
- An acceptance timeout on a slow or undetected answer was misreported as
  "ChatGPT web UI may have changed... update prodex" (send_ui_changed), even
  though the send button was fine. Root cause: `submitButtonFound` was only set
  true inside the fallback click loop, which is skipped whenever the Enter-key
  submit succeeds - so a normal send followed by a slow answer left it false and
  tripped the UI-changed diagnosis. prodex now polls `submitExpression` right
  after typing to record whether the send control actually exists (verified live:
  the current button is still `data-testid="send-button"` / `aria-label="Send
  prompt"`), so a slow answer now correctly says "Raise --timeout-ms". The poll
  also waits for the composer to be submit-ready before pressing Enter, reducing
  the new-chat/project-home submit race.

## [0.16.23] - 2026-07-15

### Added
- `pro list --json` emits the consult list as structured JSON (task_id, status,
  summary; empty is a valid `[]`), matching the human tab output and the existing
  `tasks/receipts/sessions list --json`. An agent enumerating past consults no
  longer gets "Unknown option for pro list: --json".

## [0.16.22] - 2026-07-15

### Fixed
- `pro browser projects` and `pro browser models` rejected `--cwd` with "Unknown
  option", while their sibling `pro browser` subcommands (ask/check/smoke) accept
  it. An agent that passes `--cwd` uniformly on every prodex call broke on these
  two repo-independent sidebar/picker reads. Both now accept (and ignore) `--cwd`.

## [0.16.21] - 2026-07-14

Firefighting-code review batch (findings from a parallel review of v0.16.3..HEAD,
each verified in the code before fixing).

### Fixed
- Concurrency: the machine-global browser send lock could let two clients send at
  once. It created the lock file and wrote the pid in two separate steps, and a
  concurrent waiter reaped the momentarily-empty file as a dead lock - so both
  clients proceeded. The lock now publishes atomically (write a temp file, then
  hard-link it into place) so it is never observed empty; reaping re-verifies the
  same holder still owns the file before removing it; release removes only our own
  lock; and EPERM (a live process owned by another user) is treated as alive, not
  dead.
- A live-but-wedged holder is now reaped after a generous stale timeout (default
  60 min, override PRODEX_SEND_LOCK_STALE_MS) so a hung browser cannot block every
  send on the machine forever.
- Project selection matched sidebar projects by substring: `--project "Codex"`
  could select "Codex Review" and silently send into the wrong project. Both the
  sidebar-row match and the already-in-project (navigation-stall) acceptance now
  match by name equality, with a unique case-insensitive fallback and a loud error
  on ambiguity.
- A "project not found" (or other) blocked send recorded the requested/default
  project name into the persisted task summary and blocker, which cross the MCP
  boundary unredacted. The persisted records now redact the project name; local
  stdout/stderr still show it.
- `pro ask --busy-wait-ms` reported "Unknown option" instead of the intended
  "only applies when sending" guidance.
- Help text still described the pre-July 300000 ms pro-mode timeout; corrected to
  900000 ms (a Pro selection raises the default timeout).

### Internal
- Send-lock tests restore the isolated PRODEX_SEND_LOCK_FILE instead of deleting
  it; a bare delete leaked later tests onto the real machine lock.

## [0.16.20] - 2026-07-14

### Fixed
- README no longer tells new users to pass `--pro-mode 확장` in the quickstart
  (that errors under the GPT-5.6 picker) and no longer claims the old 90s/300s
  timeout defaults. The flags reference now explains that Pro sub-modes belong
  to the GPT-5.5 generation picker, and that any Pro selection defaults to a
  15-minute timeout. Quickstart teaches defaults-first
  (`setup --model Pro --project`), project-name discovery, and
  `--busy-wait-ms` for shared browsers.

## [0.16.19] - 2026-07-14

### Changed
- Onboarding now teaches the three lessons a week of real usage surfaced:
  pin per-repo defaults first (`prodex setup --model Pro --project "..."` -
  otherwise sends silently use whatever the ChatGPT UI last had selected),
  discover exact project names with `pro browser projects`, and use
  `--busy-wait-ms` when multiple agents share the browser. Also notes that
  saved defaults apply to agent consults.

## [0.16.18] - 2026-07-14

### Changed
- `--pro-mode` is forward-compatible with OpenAI's staged rollout of the new
  picker: per the July release notes Pro Standard/Extended still exist, but
  some browsers (including the dedicated one here) receive a picker that
  renders Pro as a single row. Selection now first tries the keyboard path
  (focus the Pro row, ArrowRight - how Radix submenus open) with the
  documented labels (Pro Standard/Extended, 기본/확장), then the legacy hover
  chevron, and only then fails - with a message that correctly describes the
  staged rollout instead of claiming the feature was removed.

## [0.16.17] - 2026-07-14

### Fixed
- Transiently-covered clicks now retry with fresh coordinates everywhere in
  the selection flow (menu items, the Pro radio, the sub-mode expander,
  project rows) - not just the model-selector button. A hover-verified click
  refused during a menu/modal animation or right after project navigation
  aborted the whole send (field failure: the Pro menu item refused once
  mid-animation). Persistent covers still fail with the refusal message.

## [0.16.16] - 2026-07-14

### Fixed
- `--model Pro` sends now default to a 15-minute timeout. The elevated default
  (previously 5 minutes) was keyed to the removed `--pro-mode`, so Pro sends
  fell back to the 90-second default and chronically timed out mid-reasoning
  (field failure; a real Pro consult measured ~13 minutes). An explicit
  `--timeout-ms` still wins; non-Pro sends keep the fast default.

## [0.16.15] - 2026-07-14

### Changed
- A persisted default project (prodex setup --project "X") now APPLIES under
  --new-chat, producing a fresh thread INSIDE the project. It used to be
  suppressed (old semantics: new-chat = root chat), which sent every
  default-projected consult to the general chat list - the opposite of why a
  default project is pinned. --target-url and --project-new still suppress it;
  an explicit --project still wins.

## [0.16.14] - 2026-07-14

### Fixed
- Concurrent prodex clients no longer corrupt each other's sends. Two sessions
  sharing the one dedicated browser tab interleaved composer input and
  navigation - measured live: one client's test prompt landed inside the other
  client's consult thread, and a 15-minute consult never actually posted (its
  acceptance signal came from the other client's activity). Visible-browser
  sends now hold a machine-global lock (~/.local/share/prodex/browser-send.lock,
  pid-liveness stale reaping): a second send queues behind the holder within
  its --busy-wait-ms budget, or fails fast naming the holder pid. Applies to
  ask and smoke.

## [0.16.13] - 2026-07-14

Shared-tab contention and post-creation transients, from a live sweep of the
remaining real-usage flows.

### Added
- `--busy-wait-ms <ms>` on visible-browser asks: when the tab is busy with
  another response (another agent or the user mid-generation), wait up to the
  given bound for it to finish instead of failing immediately. Progress shows
  the wait; a mid-wait page blocker (usage limit etc.) still fails fast.
  Verified against a genuine in-flight generation.

### Fixed
- `--project-new` aborted right after creating the project: the create-modal's
  closing overlay transiently covered the model selector, and a single
  hover-verify refusal failed the whole send. The selector click now retries
  briefly with fresh coordinates on a transient refusal (persistent covers
  still fail). Verified live end to end: create, select, send, and the thread
  URL carries the new project's slug.

### Tests
- In-page menu match predicate pinned in parity with menuItemLabelMatches
  across the full label matrix (badges, cross-match refusals, Korean labels).
- True key rotation pinned: receipts written after rotate verify under the new
  key alone; pre-rotation receipts do not.

## [0.16.12] - 2026-07-13

Project management usability: stop guessing names, notice wrong landings.

### Added
- `prodex pro browser projects` - read-only list of the sidebar project names
  exactly as ChatGPT renders them, so `--project` / `setup --project` never
  have to guess spelling or case. Polls briefly for sidebar hydration; failures
  carry port-aware guidance like `models`.
- `project_landing_warning`: when a project was requested but the answered
  thread's URL is a root `/c/` thread (in-project threads carry
  `/g/g-p-<project>/c/`), the send now warns on stderr and in the recorded
  result instead of leaving the mis-landing to a manual sidebar audit.

### Changed
- The `--project` not-found error now points at `prodex pro browser projects`.

## [0.16.11] - 2026-07-13

### Fixed
- `--new-chat --project` silently created the thread at ROOT instead of inside
  the project: the root new-chat navigation left the SPA composer bound to the
  root conversation target even after entering the project. When a project is
  requested, the root navigation is now skipped - the project home the
  selection step opens IS the fresh composer for "a new chat in this project".
  Verified live: the thread URL now carries the project slug
  (`/g/g-p-<project>/c/<thread>`), where broken runs produced a bare
  `/c/<thread>` root URL. Plain `--new-chat` (no project) is unchanged.

## [0.16.10] - 2026-07-13

### Fixed
- `--new-chat --project` failed with "project not found in sidebar (0 projects
  visible)": right after the new-chat navigation the sidebar's Projects section
  has not hydrated yet, and project selection checked it exactly once. The
  project row is now polled (up to 6s) - the same race class as the
  model-selector button after new-chat (0.15.7). Reproduced and verified live
  with the failing combination.

## [0.16.9] - 2026-07-13

### Fixed
- `--project` matching now falls back to a case-insensitive match when the
  exact name is not in the sidebar (an agent asking for "codex" resolves the
  sidebar's "Codex" when unambiguous; multiple case-insensitive matches fail
  loudly instead of guessing). The not-found error also says how matching
  works and how many projects were visible, without listing their names
  (sidebar project names are personal context and error text is persisted).

## [0.16.8] - 2026-07-13

Field report: a harness consult meant for GPT Pro silently ran on the
medium-effort thinking model, because the 2026-07 ChatGPT update reset the
UI's selected model and nothing pinned one.

### Fixed
- A send with NO model selection at all (no per-ask flag, no saved default)
  now emits and records `model_selection_warning`, naming the fix
  (`prodex setup --model Pro` or --model/--effort) - it previously used
  whatever the ChatGPT UI last had selected without any indication.
- Re-running `prodex setup` only to change browser-send defaults (e.g.
  `setup --model Pro`) no longer rotates the MCP token - rotation would
  silently 401 every client holding the old URL. The token now rotates only
  when explicitly requested via `--token` or `--token-ttl-hours`.

## [0.16.7] - 2026-07-13

Fixes from an xhigh multi-agent review of the 0.16.4-0.16.6 firefight range
(15 verified findings).

### Fixed
- `--project`: a stalled cross-project navigation could be silently accepted
  while the tab was still inside the OLD project (any `/g/g-p-` URL passed the
  already-inside check), sending the prompt into the wrong project. The
  unchanged-URL acceptance now also requires the REQUESTED project's name in
  the page title or heading (both carry it, measured live).
- Dialog auto-dismiss safety: Escape is no longer sent when the open dialog is
  itself the evidence of a real blocker (usage limit, verification, captcha) -
  the precise blocker is reported instead; a websocket failure during the
  dismiss no longer aborts the flow (connect is inside the best-effort guard);
  only a VISIBLE dialog is sampled; and when Escape cannot close the dialog,
  the not-ready error now names the dialog instead of suggesting a re-login.
- `--pro-mode` guidance: no longer swallows the real reason (a Plus plan with
  no Pro entry now says "Pro option not found" instead of claiming the UI
  removed sub-modes), and names `prodex setup --clear-pro-mode` for users whose
  saved default injects pro_mode into every plain ask. The submenu-model
  rejection text also stopped recommending the removed --pro-mode.
- `pro browser models`: a flag-validation error (e.g. `--timeout-ms abc`) is a
  plain usage error again instead of being dressed as a browser blocker, and
  port-aware guidance now reflects the resolved port (PRODEX_CDP_PORT
  included), not just the raw --port flag.
- `pro browser check`: an invalid PRODEX_CDP_PORT/--port/--timeout-ms is
  reported as the config/usage error it is (not "check failed"); a probe
  failure no longer skips the independent latest_pro section; and the
  check-failed next step is rewritten port/source-cli-aware like every other
  next step.

## [0.16.6] - 2026-07-10

### Fixed
- A retried `repo_write_file_apply` after a successful apply now says the write
  "was already applied" instead of the generic "File preimage changed" - a
  client retry after a lost response can tell "already done" from a real
  concurrent-modification conflict.
- `pro browser models --port <custom>` failures now suggest the login command
  with that port instead of the default-port command that would not fix the
  setup.
- `pro browser check` reports a failing in-page probe as a check failure with a
  next step (like doctor) instead of crashing with an internal
  "Runtime.evaluate failed".

### Tests
- The in-page answer extractor (`answerExpression`) is now behaviorally tested
  against a fake DOM (message counts, last-assistant answer, thinking
  placeholder, empty-message and no-message fallbacks) - previously the send
  loop's only data producer had no test.
- Added the fresh-preimage bypass test: an apply whose preimage matches the
  concurrently-changed file but not the reviewed receipt is rejected.

## [0.16.5] - 2026-07-10

More 2026-07 ChatGPT update compatibility, found by live-sweeping the
remaining selection paths.

### Fixed
- `--project` selection: the update made the sidebar project row a plain list
  item (no longer a link), so clicking it never navigated. Navigation now uses
  the row's "Open project home" button (verified live from both outside and
  inside the project), with the old row click kept as a fallback. An unchanged
  URL is also accepted when the tab is already on the project's home instead
  of failing with "did not navigate".
- `--pro-mode`: the update removed the Pro sub-mode submenu from the model
  picker entirely (verified live, including on hover) - Pro is a single mode
  now. The flag now fails with guidance to use `--model Pro` instead of a bare
  "expander not found".

## [0.16.4] - 2026-07-10

Compatibility with the 2026-07 ChatGPT web update (measured live).

### Fixed
- Model/effort menu matching survives label badges: the update renders a
  version chip next to a label (e.g. "Instant" + a "5.5" chip), which
  concatenates in textContent ("Instant5.5") and broke both exact and
  first-line matching. Menu predicates (and the Pro radio finder, the
  "available" error listing, and `pro browser models` output) now read
  innerText - where the badge stays on its own line - so the existing
  first-line tolerant match handles it. Verified live: `--effort 즉시`
  selects Instant and answers on the new UI.
- The update ships a "ChatGPT for Work" onboarding modal that puts the app
  behind aria-hidden, hiding the composer and the logged-in signals, so every
  send/models run reported "not ready". The page-settle path now detects an
  open dialog blocking the composer and dismisses it with Escape (bounded,
  only when the composer is actually blocked). Verified live.

### Fixed (release tooling)
- npm 12 changed `npm pack --json` from an array to an object keyed by package
  name, which broke `release pack`/`release status` (and the publish
  workflow's verification, which installs npm@latest). All pack-output parsing
  now accepts both shapes. Release verification failures also print a tail of
  the captured output instead of hiding the real error behind npm warnings.

### Changed
- Refreshed stale model-name examples in help text (GPT-5.5 -> GPT-5.6 Sol).

## [0.16.3] - 2026-07-08

Fixes from a second multi-angle audit (docs, dependencies/packaging, error-UX,
test coverage, MCP protocol, browser/CDP lifecycle).

### Fixed
- `prodex pro browser login` no longer opens a second Chrome window when the
  dedicated browser is already running: it detects the reachable instance and
  reuses it (Chrome's singleton otherwise honored `--new-window` and spawned a
  duplicate, which then blocked sends as `ambiguous_chatgpt_tabs`). This is the
  recurring "extra windows" problem.
- The MCP stdio transport no longer tears down the whole session on a single
  malformed frame - it reports the parse error and keeps processing the rest of
  the buffer (matching the SDK), so a valid pipelined message after a bad one is
  still delivered. Oversize frames remain fatal.
- `ask` with no prompt now shows an example (and the `--stdin` pipe form)
  instead of a bare "requires a prompt".
- The HTTP MCP `401` now returns a `hint` explaining how to authorize (no
  token-specific detail leaked).

### Changed
- The published package no longer ships source maps or `.d.ts` declarations
  (the package is bin-only, so they were dead weight) - roughly halves the
  unpacked install size.
- Documented `sessions cancel` in the top-level `--help`.

### Tests
- Added the previously-missing security reject-path tests: a wrong HTTP token
  (URL and bearer) returns 401, and a receipt whose signed body is tampered
  while the key is intact is rejected as untrusted.

## [0.16.2] - 2026-07-08

### Changed
- `bridge_list_results` / `listFinalizedResultsReadOnly` now reads the receipts
  directory once and indexes completion receipts by task id, instead of
  re-reading and re-parsing every receipt for each result (was O(results x
  receipts) on the list/completion path). Trust behavior is unchanged.
- Documented existing but previously unlisted flags: `tasks create --repo-id`
  / `--file` and `tasks block --command`.

## [0.16.1] - 2026-07-08

Second pass of the multi-angle audit backlog.

### Fixed
- An assistant message that posted with empty text (image-only reply, tool
  card, or a render-lag frame) no longer causes the send to return page chrome
  (sidebar + echoed prompt) as the "answer" - the page-tail fallback now applies
  only when there is no assistant message at all.
- Receipt integrity-key initialization is now exclusive-create: if two processes
  race to create it, the loser adopts the winner's key instead of clobbering it
  (a clobber would silently untrust every receipt already signed with the
  overwritten key).
- The CDP client now keeps a persistent websocket "error" listener, so a second
  post-open socket error can no longer surface as an unhandled event and crash
  the process.
- `prodex pro ask` (a dry-run preview) now rejects send-only flags (`--model`,
  `--effort`, `--port`, `--target-url`, `--project`, `--new-chat`, ...) with
  guidance to `pro browser ask`, instead of silently accepting and ignoring
  them (their values were not even validated).
- `prodex pro debate-prompt` no longer accepts a meaningless `--cwd` (it prints
  a prompt and never touches the ledger).

## [0.16.0] - 2026-07-08

Fixes from a multi-angle audit (concurrency, resource/error paths, security,
answer-extraction, CLI).

### Fixed
- The in-page "still generating" placeholder test over-matched any answer
  starting with "Thinking"/"Thought for"/"Thought about" (the twin of the
  0.15.7 `isUsableChatGptAnswer` fix, left behind in the page expressions). A
  real answer beginning with those words could cause a false "response in
  progress" send refusal or a false timeout with a bogus truncation warning.
  Both expressions now share one snippet kept in sync with the TS check.
- A crashed claim holder left a `.<task>.claim.lock` that nothing cleaned up,
  permanently wedging all future claims of that task. A lock older than the
  claim window (60s) is now reaped and the claim retried.
- The MCP stdio `send()` could hang forever (and leak a `drain` listener) if the
  reader died while the ~100KB write was backpressured; it now also settles on
  the stream's `error`/`close`.
- The answer acceptance/stability poll loops aborted the whole send on a
  transient CDP evaluate failure, discarding an already-streamed partial answer
  and skipping the salvage path; transient failures now retry.
- `--pro-mode` combined with a non-Pro `--model` was silently dropped; it now
  fails with a clear message.

### Security
- The ChatGPT conversation URL and project name no longer cross the MCP boundary
  via receipts (`metadata.thread`) or tasks (`provenance.thread`/`project`) -
  they are now redacted the same way sessions already were.

## [0.15.8] - 2026-07-08

### Added
- `prodex sessions cancel <session-id|latest>` marks a session blocked - clears a
  session left stuck in "running"/"preview" by an interrupted send (UX audit F15).
- `--json` on `tasks list`, `receipts list`, and `sessions list` emits the full
  records as JSON (empty list is a valid `[]`) for scripting (UX audit F6/F7).

## [0.15.7] - 2026-07-08

### Fixed
- Model/reasoning selection right after `--new-chat` intermittently failed with
  "model selector button not found": the selector lives in the composer form,
  which has not finished rendering immediately after the new-chat navigation.
  The selector button is now polled (up to 4s) instead of checked once
  (verified live: `--new-chat --effort High` now selects and answers). Found
  during live verification of this release.

### Changed
- Model/reasoning menu items are matched tolerantly - exact text OR first line -
  so a description or badge rendered on a second line (e.g. "High\nBalanced
  speed") no longer breaks selection. First-line (not prefix) matching still
  refuses to cross-match "High" with "Extra High" or "Pro" with "Pro Standard".
- `isUsableChatGptAnswer` no longer misclassifies a real answer that merely
  starts with "Thinking" (e.g. "Thinking about it, yes.") as a reasoning
  placeholder; only a single line that IS the reasoning header is treated as a
  placeholder.
- `init` reports ".bridge receipt ledger already initialized (no changes)." when
  re-run against an existing ledger instead of always claiming it initialized.

## [0.15.6] - 2026-07-08

### Changed
- Empty list commands now print a clear message instead of blank output:
  `tasks list`, `receipts list`, `sessions list`, and `pro list` say "No tasks
  yet." / "No receipts yet." / "No sessions yet." / "No GPT Pro consults yet."
  (with the status qualifier when `--status` is given), so a fresh or
  wrong-directory ledger is no longer indistinguishable from a crash.

## [0.15.5] - 2026-07-08

### Added
- `PRODEX_DEBUG_SEND=1` prints send diagnostics to stderr (baseline message
  counts, whether the prompt posted, and per-poll acceptance counts) for
  field-debugging send/acceptance issues. Off by default, no user-facing
  effect.

### Notes
- Follow-up on the 0.15.4 send fix: with the Enter-first submit, visible-browser
  sends are reliable under normal human-paced use (verified 6/6 at the default
  ~10s pacing). The residual failures seen during 0.15.4 debugging were
  reproduced only with pacing disabled (machine-speed back-to-back sends),
  which degrades the ChatGPT session - exactly what the built-in send pacing
  (`PRODEX_MIN_SEND_INTERVAL_MS`, default 10s) exists to prevent. Not a code
  defect.

## [0.15.4] - 2026-07-08

### Fixed
- Intermittent "ChatGPT never registered the prompt" failures, root-caused with
  live instrumentation to two issues in the send path:
  - The composer clear used an in-page Selection API select-all +
    `execCommand("delete")`, which desyncs ProseMirror's internal state so the
    prompt shows and the send button enables but a click never submits
    (confirmed with an A/B repro). prepare now only focuses; leftover text is
    cleared submit-safely via native CDP keyboard events (Ctrl+A, Backspace).
  - Submit is now sent with the Enter key (which targets the focused composer
    and is coordinate-free) instead of a click at captured coordinates. After
    the prompt lands the composer grows and the send button moves ~100px, so a
    click at the captured position missed the button entirely (measured live:
    captured y=583 while the button had moved to y=693). Clicking the send
    button, re-reading fresh coordinates and verifying the post each attempt,
    remains as a fallback for configs where Enter inserts a newline.

## [0.15.3] - 2026-07-08

### Fixed
- `--new-chat` no longer risks a false "ChatGPT never registered the prompt"
  timeout on a slow navigation. It previously navigated to a fresh chat then
  waited a fixed 1.5s; if the old thread was still rendered when the answer-
  count baseline was captured, acceptance (which needs the fresh thread's
  lower counts to exceed the old counts) could never trigger. It now waits for
  the tab to actually reach the fresh empty chat (root URL, zero messages)
  before baselining (`isFreshChatGptPage` / condition-based wait).
- Submit is now polled for up to 2s instead of a single check after a fixed
  300ms sleep. The send button reliably appears within ~200ms of the prompt
  landing (measured live), but a slow render moment could leave it briefly
  absent, and a single miss fell back to Enter and risked the prompt never
  posting.

## [0.15.2] - 2026-07-07

### Fixed
- Streaming detection no longer relies only on the stop-button's label text.
  During generation ChatGPT's send control becomes an icon-only stop button
  (`data-testid="stop-button"`) and the active assistant message carries
  `aria-busy="true"` (both measured live); the previous label regex could miss
  an icon-only/relabeled control and accept a mid-stream pause as the final
  answer, silently truncating it. `generating` now also checks these
  structural signals. Live-verified: a 40-line answer streams as `generating`
  and is captured complete.

## [0.15.1] - 2026-07-07

### Fixed
- Regression from 0.15.0: excluding the sidebar `nav` from the blocker-text
  scan also stripped it from the login/status text and button signals, so a
  logged-in Pro session was misdetected as "missing a clear logged-in ChatGPT
  session" and every send was falsely blocked (the logged-in signals - "New
  chat", "Projects", the profile button, the plan hint - live in the sidebar).
  Blocker detection and login detection now use separate text samples: blocker
  scanning stays nav-excluded (a sidebar chat title still cannot fake a
  blocker), while login/status detection keeps the sidebar. Live-verified: a
  real send that failed under 0.15.0 succeeds again.

## [0.15.0] - 2026-07-07

### Security
- Secret-file blocklist: the service-account guard was anchored
  (`^service-account.json$`) and trivially bypassed by any prefix - Firebase's
  `serviceAccountKey.json`, `<name>-service-account.json`, and
  `firebase-adminsdk-*.json` were readable/searchable through the ChatGPT HTTP
  MCP tools. It now blocks any filename containing service-account / adminsdk
  with a data extension, plus `secrets.{json,yaml,...}`, `.p8`, `.ovpn`, and
  `.tfvars`. Source modules (`secrets.ts`, `service-account.ts`,
  `credentials.ts`) stay readable. Found by a security audit with live PoCs.
- The `bridge_get_session` / `bridge_list_sessions` MCP tools no longer return
  the ChatGPT project name or thread URL - the same personal context receipts
  already redact - so a client on the semi-trusted HTTP MCP surface cannot
  enumerate them. The raw session file keeps them for local CLI inspection.

### Fixed
- Blocker detection no longer scans the ChatGPT sidebar: a past-chat title like
  "usage limit reset" or "verify human" in the history list used to match the
  blocker patterns and abort an otherwise valid send on every poll. The runtime
  blocker-text scan now excludes `nav`/`aside`/navigation (verified live: chat
  titles live inside the sidebar `<nav>`).
- Composer insertion now verifies the composer holds exactly the prompt
  (whitespace-normalized), not merely that it is non-empty. A failed clear that
  left stale text would otherwise silently submit a contaminated prompt.
- Concurrent `claimTask` calls can no longer both succeed: the claim is
  serialized behind an O_EXCL lock file, so a multi-agent bridge gets exactly
  one winner instead of a silent double-claim.
- `connectCdp` guards the message-listener `JSON.parse` (a malformed/binary
  frame is dropped instead of throwing uncaught) and fails fast if the socket
  closes during connect instead of waiting the full timeout.

### Changed
- UX polish from a breadth audit: `prodex ask` typos now suggest `ask` (it was
  missing from the suggestion table); `pro --help` lists `debate-prompt`;
  `--effort`/`--pro-mode` errors include the English aliases; and `pro ask`
  validation errors say `pro ask`, not the internal `ask-pro`.

## [0.14.0] - 2026-07-07

### Fixed
- Auto-recovery now relaunches the profile you last logged in with, not the
  fixed default. `pro browser login` records its profile dir + port
  (`~/.local/share/prodex/last-login.json`, `PRODEX_LAST_LOGIN_FILE` override),
  and `ask` recovery reads it back - a custom-profile user could otherwise be
  silently sent to a different account (or wait 2 minutes on a logged-out
  default profile). Found by an adversarial audit.
- `--json` now stays valid JSON on the blocked path: a login/captcha/limit/
  timeout blocker prints `{status:"blocked", blocker:{...}}` to stdout (the
  human error still goes to stderr), so a script can branch on the case it
  most needs to. Previously only the `done` path was JSON.
- `--new-chat` no longer silently enters a persisted default project; a fresh
  root chat is used (an explicit `--project` still wins). The pointless
  double navigation (root, then into the project) is gone.

### Changed
- Bridge registry hardening (on top of the 0.11.1 concurrency fix):
  roots are canonicalized with `realpath` so one bridge has one entry even
  via symlinked/relative spellings; roots whose directory no longer exists
  are pruned when a new root is registered; total entries are capped at 2000
  (newest kept). Registry work remains fully best-effort.

## [0.13.0] - 2026-07-07

### Added
- One-command recovery: when `prodex ask` / `pro browser ask` fails because no
  browser is running (`browser_unreachable`), an interactive terminal now
  launches the dedicated browser, waits until the saved session is READY, and
  retries the send once - no separate `pro browser login` step. `--auto-login`
  forces it for scripts, `--no-auto-login` disables it, and non-interactive
  runs stay off by default so a window never pops up unattended. Only
  `browser_unreachable` triggers recovery; every other blocker (login, captcha,
  usage limit, ...) reports as before. Live-verified: with the browser killed,
  a single `ask --auto-login` relaunched it, reached READY in 7s on the saved
  session, and returned the answer.

### Changed
- Terminal interactivity is now threaded through `CliIO.isInteractive`
  (defaults to `process.stdout.isTTY`) instead of read directly, so guided
  login and auto-recovery gate deterministically.

## [0.12.0] - 2026-07-07

### Added
- Pipe input into asks: `git diff | prodex ask --stdin "Review this diff"`
  appends piped stdin to the prompt (guarded: errors when nothing was piped
  or input exceeds 200k chars). Live-verified with a real diff summarized
  correctly through the browser.
- `--json` on visible-browser asks prints one structured object (task_id,
  status, thread, answer, warnings) to stdout instead of the tab header
  format, for script consumers; progress and the saved-artifact footer stay
  on stderr. Rejected on the dry-run preview path.
- `onboard` now opens with the standalone terminal flow (guided login,
  `ask --new-chat`, re-print), then the agent MCP section (including
  pro_consult and `pro debate-prompt`), then bridge health, then the
  ChatGPT Project HTTP MCP - matching the README narrative instead of the
  old bridge-first ordering.

### Fixed
- `pro browser ask` validation errors now name `pro browser ask` instead of
  the internal `ask-pro`; the `prodex ask` alias maps both spellings to
  `ask` (including the dry-run guidance sentence).

## [0.11.1] - 2026-07-07

### Fixed
- Bridge registry: concurrent registrations can no longer lose a root. Writes
  from one process are serialized, and a bounded verify-retry re-merges after
  a cross-process rename race (the registry also still self-heals on every
  later `ensure()`). Found by an adversarial audit (30 concurrent first
  registrations used to record 1).

## [0.11.0] - 2026-07-07

### Added
- Machine-wide bridge registry: every `BridgeStore.ensure()` records its
  bridge root in `~/.local/share/prodex/bridges.json` (absolute paths only -
  no task contents, no secrets), so local indexers can find scattered
  per-repo `.bridge` directories from one well-known file. The first
  consumer is sessionwiki's prodex adapter, which turns every bridge task
  (prompt + answer) into a searchable session. Best-effort by design: a
  registry failure never breaks a bridge operation; a corrupt registry is
  rebuilt; writes are atomic. `PRODEX_BRIDGES_REGISTRY` overrides the
  location (used by the hermetic test setup).

## [0.10.0] - 2026-07-07

### Added
- `--new-chat` for `prodex ask` / `pro browser ask` and `new_chat` for the
  `pro_consult` MCP tool: navigate to a fresh chat before sending. Long
  accumulated threads eventually break prompt-acceptance detection (measured
  live during a debate run), so agent loops and repeated consults should send
  each ask into a fresh chat. Incompatible with `--target-url`. Live-verified:
  a send parked on a polluted 11-message thread escaped to a new thread.
- `prodex pro debate-prompt [--topic "..."] [--rounds N]`: prints a
  paste-into-agent orchestration prompt for a structured debate between the
  agent (Claude/Codex) and the user's ChatGPT Pro via `pro_consult` - one
  self-contained consult per round, `new_chat: true` + `timeout_ms: 240000`
  reliability guidance baked in, blocked-consult retry loops forbidden, and a
  final synthesis that cites each round's receipt task_id. Rounds are capped
  at 5 to keep Pro usage low-volume. Validated live with a two-round debate.

## [0.9.1] - 2026-07-06

### Fixed
- Truncated Pro answers are no longer silent at runtime: `answer_incomplete`
  (and any other send warnings) now print to stderr and reach the MCP
  `pro_consult` notes, instead of living only inside the persisted receipt.
  An adversarial review found an agent calling `pro_consult` with a short
  `timeout_ms` would receive a cut-off answer marked `status:"done"` with no
  truncation signal.
- The Windows-host browser fallback under WSL keyed only on
  `WSL_DISTRO_NAME`, which real WSL non-login shells do not export (measured
  live), so it never activated where it mattered. Detection now also accepts
  `WSL_INTEROP` and a `/proc/version` kernel probe.
- The `prodex ask` alias no longer leaks the internal `ask-pro` command name
  in validation errors ("ask requires a prompt", not "ask-pro requires a
  prompt").
- The answer-stability caret guard now trims trailing whitespace before the
  suspect-tail check, so a streaming caret followed by a newline cannot slip
  through with only two confirmations.
- Millisecond flags (`--timeout-ms`, `--launch-timeout-ms`,
  `--wait-timeout-ms`) reject fractional values instead of silently treating
  `1.5` as 1.5ms; `--token-ttl-hours` keeps accepting fractions.

### Added
- `pro_consult` bridges send progress to MCP progress notifications when the
  client requests them (progressToken), so SDK-default clients that reset
  their request timeout on progress survive multi-minute consults. Verified
  end to end against a live browser through a real stdio MCP client.
- `pro browser check` echoes saved `browser_defaults` (model / pro-mode /
  effort / project) next to the live model hints.
- docs/clients.md: Codex needs `tool_timeout_sec` (its default tool timeout
  races prodex's Pro extended budget and it ignores progress notifications);
  Claude Code stdio needs no change (~28h default).

## [0.9.0] - 2026-07-06

### Added
- `prodex ask "..."` top-level shortcut for `prodex pro browser ask` with
  identical flags, and a restructured `--help` that opens with the flagship
  ask examples and groups commands into ask/consult, bridge ledger, agent/MCP
  integration, and maintenance sections.
- Live progress for visible-browser sends: connecting / tab ready / applying
  selection / prompt sent phases plus a throttled waiting heartbeat (elapsed
  seconds, generating|stabilizing) on stderr, so multi-minute Pro consults no
  longer look frozen. Applies to `pro browser ask` and `pro browser smoke`.
- Guided login: `pro browser login` in an interactive terminal now waits
  (default 5 minutes) until a logged-in ChatGPT tab with a visible composer is
  detected, narrating which manual step is still missing, and exits nonzero if
  readiness never arrives. `--wait` forces it for scripts, `--no-wait` skips,
  `--wait-timeout-ms` tunes the budget; non-TTY runs keep the old immediate
  return.
- `pro_consult` tool on the local stdio MCP server so Claude/Codex can ask
  ChatGPT directly through the same explicit visible-browser flow (pacing,
  receipts, artifacts identical to the CLI). The HTTP MCP surface never
  registers it, so nothing reachable through a tunnel or ChatGPT itself can
  drive the browser.
- `PRODEX_CDP_PORT` environment override for the DevTools port (explicit
  --port still wins), replacing ten scattered hardcoded 9333 fallbacks.
- Browser discovery now also probes macOS app bundles, Windows Program
  Files/LOCALAPPDATA installs, and Windows-host browsers under WSL; on Linux
  shells without DISPLAY/WAYLAND_DISPLAY, a present WSLg X socket injects
  DISPLAY=:0 so the browser launch does not die instantly in WSL.
- `doctor` reports an informational `chatgpt:` line (ok / not connected /
  partial with blocker code), so an all-green doctor no longer hides a missing
  browser setup; the line never fails doctor.

### Fixed
- Short answers no longer capture ChatGPT's streaming caret: the current UI
  renders the caret as a literal trailing underscore in the message text, and
  it can outlive the stop button, so a fast answer could be recorded as
  "TOKEN_" instead of "TOKEN" (measured live). Caret-suspect tails now require
  extra stable polls, converging on the finalized text; answers that genuinely
  end with an underscore are still accepted after the extra wait.

### Changed
- After a successful ask, a stderr footer names the saved artifact path and
  the `pro latest` re-print command. `send_timeout` blockers now suggest a
  paste-ready rerun command with a concrete doubled `--timeout-ms` value.
- README: the terminal quickstart uses `prodex ask` and documents the guided
  login and progress output; the MCP section is reframed as the optional
  "Agent Bridge Quick Start" instead of a second competing onboarding path.

## [0.8.3] - 2026-07-06

### Fixed
- Package `bin` path is now `dist/cli.js` (was `./dist/cli.js`). npm 11 rejects
  the `./` prefix and silently drops the bin entry on publish, which would ship
  a package with no `prodex` command. Older releases published under npm 10
  (which kept the `./` form) were unaffected, but the CI auto-publish uses the
  latest npm, so this is required for the tokenless release path. (0.8.2 was
  never published to npm — its CI publish surfaced this before it completed.)

## [0.8.2] - 2026-07-04

### Changed
- Releases now publish to npm from CI via npm trusted publishing (OIDC) with
  provenance, instead of a manually pasted token. A `v*.*.*` tag triggers
  `.github/workflows/publish.yml`, which verifies the tag matches
  `package.json`, runs `release:verify`, and runs
  `npm publish --provenance --access public`. No `NPM_TOKEN` is stored or
  exposed anywhere. One-time owner setup: add a GitHub Actions trusted
  publisher for this repo + `publish.yml` in the npmjs.com package settings,
  then revoke any old automation tokens.

## [0.8.1] - 2026-07-04

### Added
- Selector-rot diagnostic: when a send times out before the prompt ever posts
  (the composer still holds the text, or no send button was found), prodex now
  reports a `send_ui_changed` blocker — "the ChatGPT web UI may have changed" —
  with an update/report next step, instead of the misleading "raise
  --timeout-ms" latency message. The acceptance phase waits for the prompt to
  post, so a timeout there signals a broken submit (a UI change), not a slow
  model. A genuinely clean-but-slow submit still gets the timeout hint.

## [0.8.0] - 2026-07-03

### Fixed
- Restore visible-browser sends after a ChatGPT composer/editor change that
  had silently broken them. Three compounding causes, each fixed and
  live-verified end-to-end in a fresh chat:
  - Composer detection now requires real on-screen size (getBoundingClientRect
    width/height), so the hidden 0x0 fallback `<textarea>` that precedes the
    real ProseMirror editor is no longer picked (it had accepted a `.value`
    write as a false success while the real editor stayed empty).
  - The prompt is now typed with native CDP `Input.insertText` into the focused
    editor instead of in-page `execCommand`/value writes, which ProseMirror
    ignores for its internal model (so the send posted an empty message).
  - Submit performs a real CDP mouse click on the send button (from a fresh
    `getBoundingClientRect`) instead of a synthetic `button.click()`, which
    ChatGPT's React handler ignores; prepare no longer writes a marker
    attribute onto the composer form (that re-rendered/reset the editor).
- `connectCdp` now bounds every connect and command with a default 20s timeout
  even when the caller passes none, so a frozen/half-open browser socket makes
  the poll loop error out instead of hanging indefinitely.

## [0.7.4] - 2026-07-03

### Fixed
- Tighten the 0.7.3 secret-file blocklist to remove false positives found in an
  adversarial regression review: a directory or module named `credentials`/
  `service-account` (e.g. `credentials.ts`, `src/credentials/oauth.ts`,
  `service_account.py`) is no longer blocked — those names now require a
  data/config extension (`credentials.json`, `service-account.json` stay
  blocked). Secret extensions match only as the final extension, so
  `foo.key.ts` / `using.gpg.md` are allowed while `server.pem` / `tls.key`
  stay blocked; `.asc` (public GPG signatures / AsciiDoc) is no longer treated
  as secret; `*.tfstate.backup` remains blocked explicitly.

## [0.7.3] - 2026-07-03

### Fixed
- CI/release: `npm run build` now marks the packaged bin `dist/cli.js`
  executable (new `postbuild` step), so `release:check` and `npm publish` no
  longer need a manual `chmod +x`. This fixes the GitHub Actions
  release-verify job, which failed on every push with "package bin entries
  must be executable: dist/cli.js".
- Visible-browser sends that time out while the answer is still streaming now
  salvage the partial text and return it with an `answer_incomplete` warning
  instead of discarding minutes of Pro reasoning; the answer is saved as a
  normal done consult with the warning recorded on the receipt.

### Changed
- Timeouts now surface as a dedicated `send_timeout` blocker with a
  "raise --timeout-ms" next step instead of the generic `browser_send_failed`
  bucket, and the timeout error messages include the elapsed budget.

## [0.7.2] - 2026-07-03

### Security
- Broaden the repo tool sensitive-path blocklist beyond `.env`/`.git`/
  `.bridge`/`node_modules`/`dist` to cover common in-repo credential and key
  material — `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `id_rsa`/
  `id_ed25519` and friends, `*.pem`/`*.key`/`*.p12`/`*.pfx`/`*.jks`/`*.ppk`/
  `*.kdbx`, `*.tfstate`, `*.gpg`/`*.asc`, `credentials.*`, `service-account.*`,
  and the `.ssh`/`.aws`/`.gnupg`/`.gcloud`/`.azure`/`.kube`/`.docker`
  directories. Applies to `repo_read_file`, `repo_search` (path filter + rg
  excludes), and the `repo_write_file_*` flow, so a remote MCP caller can no
  longer read or overwrite these in-repo secret files. Traversal/symlink
  escape outside the repo was already blocked. Matching is conservative so
  ordinary files (e.g. `keyboard.ts`, `notes/secretsanta.md`) are unaffected;
  it is defense in depth, not an exhaustive secret scanner. README wording
  corrected accordingly.

## [0.7.1] - 2026-07-03

### Changed
- Tab activation is now opt-in (`PRODEX_ACTIVATE_TAB=1`) instead of on by
  default. Bringing the window to the front steals OS focus, which disrupts
  background/agent-loop use; since a non-minimized window (even behind other
  windows) already counts as visible, the default now sends without touching
  window focus and reports the tab_not_visible blocker only when the window is
  minimized or on another tab. This matches how comparable bridges
  (browser-use, OpenCLI) avoid moving the user's visible window.

## [0.7.0] - 2026-07-03

### Added
- Visible-browser sends now bring the ChatGPT tab to the front automatically
  (DevTools activate) before enforcing the visible-tab requirement, so a tab
  merely covered by another recovers instead of failing; a fully minimized
  window still stops with `tab_not_visible`.
- Human-pacing for visible-browser sends: consecutive sends are auto-throttled
  to one per `PRODEX_MIN_SEND_INTERVAL_MS` (default 10000 ms; `0` disables),
  tracked per repo in `.bridge/last-browser-send`, to keep an agent loop from
  hammering ChatGPT at machine speed.
- README: standalone "Pro second opinion" quickstart and an FAQ covering
  visibility, pacing, UI language, and account considerations.

### Changed
- Page status is now read with a short settle-and-retry so a transient SPA
  re-render right after a project hop is not misreported as "no composer".
- Answer completion now requires two consecutive stable, non-generating polls
  (was one), so a mid-stream pause is not mistaken for the final answer.

## [0.6.1] - 2026-07-03

### Changed
- Internal: second pass of the cli.ts decomposition. Command handlers move
  into cli-ledger.ts (tasks/results/receipts/sessions), cli-server.ts
  (init/setup/start/status/tunnel), and cli-pro.ts (pro/ask-pro/legacy
  chatgpt), with shared source-aware messaging in cli-shared.ts; cli.ts
  shrinks from ~4,100 to ~1,700 lines. No behavior change: help output
  verified byte-identical, full test suite and package smoke green.

## [0.6.0] - 2026-07-03

### Added
- English (US) ChatGPT UI support for the selection flags: efforts, Pro
  sub-modes, project rows, and the new-project button match both locales'
  labels (Instant/Medium/High/Extra High, Pro Standard/Extended, "Open
  project options for", "New project"), captured and verified live.
  `parseReasoningEffort` also accepts the English menu labels as input.

### Changed
- Internal: cli.ts split into cli-args.ts (argument parsing) and
  cli-help.ts (help text, CLI version); no behavior change, help output
  verified byte-identical.
- Model-prefixed English thinking placeholders are treated as still
  generating, matching the Korean behavior.

## [0.5.0] - 2026-07-03

### Added
- `--project-new "name"` creates a ChatGPT project from the sidebar popover
  (name typed, committed with Enter, navigation verified) and sends inside it.
  It cannot be combined with `--target-url` and never comes from saved
  defaults.
- `setup --interactive`: a short wizard that collects the browser-send
  defaults (model, Pro sub-mode or effort, project) instead of flags.
- `receipts rotate-key`: rotates the local receipt-integrity HMAC key. The key
  file now holds one key per line — the first signs new receipts, the rest are
  kept so receipts signed before a rotation still verify.

### Changed
- Non-Korean ChatGPT UIs get a documented escape hatch: `--model "<exact
  label>"` clicks any radio entry in the picker, and the composer-button
  detection now also excludes common English control labels.

## [0.4.0] - 2026-07-02

### Added
- `pro browser models`: read-only listing of the model menu options the visible
  ChatGPT tab currently shows (opens the menu, reads labels, presses Escape).
- `setup --clear-model / --clear-pro-mode / --clear-effort / --clear-project`
  to remove individual saved browser-send defaults.
- `status` output now includes `browser_defaults`.

### Changed
- `--pro-mode 확장` raises the default send timeout from 90000 ms to 300000 ms
  (an explicit `--timeout-ms` still wins).
- Selection clicks are now guarded: targets are scrolled into view and refused
  when covered by another element, menu open/close is polled instead of fixed
  sleeps, and a menu that stays open after a pick is treated as a failed
  selection. On any selection error the menu is closed with Escape before the
  blocker is reported.
- Selecting a model whose menu entry opens a submenu of variants (for example
  GPT-5.5) now fails fast with a clear error instead of silently keeping the
  previous model.
- `--project` now verifies that the sidebar click actually navigated and that
  the composer is ready before sending.
- Receipt display output (`receipts list/show`, MCP receipt tools) redacts the
  ChatGPT project name from `metadata.selection`; the raw receipt file keeps it
  for local inspection.

### Fixed
- `--target-url --confirm-target` can no longer be combined with `--project`,
  which could navigate away from the confirmed tab after the check; a saved
  default project is likewise ignored when `--target-url` is used.
- The Pro radio is matched by prefix: its visible label carries the active
  sub-mode (for example "Pro 확장"), which broke exact-text matching for
  `--pro-mode` and `--model Pro` whenever a sub-mode was already selected.
- Model-prefixed thinking placeholders (for example "Pro 생각 중") are no
  longer accepted as the final answer; the poll keeps waiting for the real
  response.

## [0.3.0] - 2026-07-02

### Added
- Model, reasoning-effort, and project selection for visible-browser sends:
  `pro browser ask --model / --pro-mode 기본|확장 / --effort 즉시|중간|높음|"매우 높음" /
  --project "name"` (English effort aliases instant/medium/high/max).
- `setup --model/--pro-mode/--effort/--project` persists browser-send defaults
  in `.bridge/config.local.json` (`browser_defaults`); per-ask flags override
  them.
- Applied selections are recorded on the consult receipt
  (`metadata.selection`).
- `--project-new` is reserved and fails fast until new-project automation is
  verified live.

### Fixed
- Pro sub-mode selection uses the chevron expander next to the Pro radio
  (clicking the Pro radio itself commits Pro and closes the menu).
- `repo_search` resolves ripgrep via absolute-path fallbacks when the MCP
  server is spawned with a narrowed PATH.

## [0.2.0] - 2026-07-01

### Added
- Initial public release as `@youdie006/prodex`: local CLI + MCP bridge
  (stdio and loopback HTTP) that coordinates coding agents with a logged-in
  ChatGPT Pro browser session over raw CDP, with HMAC-signed durable receipts
  under `.bridge/`.
