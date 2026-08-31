# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`ObsidianDailyWidget.js` is a single-file [Scriptable](https://scriptable.app) script (an iOS JS automation app, not Node/browser). It runs in two contexts:

1. **As an iOS home-screen widget** — reads today's Obsidian daily note from the vault, parses its "Day planner" checklist, and renders it as a `ListWidget`. Also renders a 7-day habit-completion heatmap for medium/large widget sizes.
2. **As a Shortcuts automation target** — when invoked with `shortcutParameter === "distraction-guard"`, it skips widget rendering entirely and shows a blocking `Alert` instead (see `runDistractionGuard`).

There is no build step, package manager, or test runner — it's a plain script you paste into the Scriptable app on an iPhone. The only way to "run" it is on-device in Scriptable, or via `node --check ObsidianDailyWidget.js` for a syntax sanity check (Scriptable globals like `FileManager`, `Notification`, `Keychain`, `Widget`, `config`, `args` are undefined under plain Node, so nothing beyond a parse check works there).

## Commands

- Syntax check: `node --check ObsidianDailyWidget.js`
- There is no lint/test/build config in this repo — don't assume one exists.

## Architecture

### Obsidian vault access
The script reads files from an iOS-local bookmark, not a networked API. `vaultPath()` resolves the `"Vault"` Scriptable bookmark (set up once by the user in Scriptable > Settings > Bookmarks, pointing at the Obsidian vault root containing `00_Daily/`). All file reads go through `FileManager.local()` + `fm.joinPath(...)`, keyed by date-stamped filenames (`YYYY-MM-DD.md`) in `DAILY_FOLDER`.

### Daily note parsing (`parseTasks`)
Only lines between a `## Day planner`-style heading (`HEADING_REGEX`) and the next heading are considered. Each task line matches `- [ ]` / `- [x]`; parsing extracts, in order: completion state, `#tag` hashtags (stripped from display text), `[[wikilinks]]` (converted to plain text via `wikiLinkToText`), and a leading `HH:MM - HH:MM` time range badge. Tag coloring is a fixed lookup (`TAG_COLORS`) with `timp` (important) treated as a priority signal used throughout the notification logic below — this is the one tag with special meaning beyond display color. Task labels wrap up to 2 lines (`label.lineLimit = 2`) rather than truncating to one — the widget's height is otherwise OS-determined per size class, so this is a soft cap, not a hard content-fit guarantee the way a resizable window would give you.

### Overdue tasks (`isTaskOverdue`)
A task counts as overdue once its own `HH:MM - HH:MM` range has ended and it's still unchecked — this reuses the exact same `parseTimeRange` condition `maybeSendTimeBlockNudges` (below) already checks for its "block ended, still open" nudge, just re-derived for display instead of triggering a notification. Gated by `OVERDUE_HIGHLIGHT_ENABLED`, colored via `OVERDUE_COLOR`, applied to the checkbox ring, time badge, and label in `createWidget()`. There is no flashing/pulsing variant here — widgets are static images redrawn only on `refreshAfterDate`, with no on-screen animation API, so "overdue" can only ever be a steady highlight, not a pulse. Don't try to fake animation with rapid `refreshAfterDate` scheduling; iOS throttles widget refresh far too coarsely for that to read as a pulse.

### Habit heatmap (`buildWeekHabitData` / `habitCompletion`)
Frontmatter-only, independent of the task parser: any frontmatter key whose value is literally `"true"`/`"false"` is treated as a habit toggle, and the ratio of `true` keys drives the green intensity (`GREEN_LEVELS`) of that day's cell, over the trailing 7 days (including days whose note doesn't exist, shown as empty). Rendered as plain colored squares only — no "Last 7 Days" title, no weekday-letter labels, no divider above it; all three were deliberately cut for the vertical space they cost relative to what they added, since the square's color already carries the information. Don't re-add them without being asked; if you do, `weekdayInitial()`/`addDivider()` (removed) are the ones to bring back.

### Notification system (the "anti-distraction" layer)
This is the part most likely to need editing and is intentionally piggybacked on the widget's own refresh cycle rather than a separate scheduled process — Scriptable widgets have no native repeating-timer API, so every notification feature below is gated inside `if (config.runsInWidget) { ... }` in `createWidget()` and fires opportunistically whenever iOS redraws the widget (`widget.refreshAfterDate` requests ~15 min, but actual cadence is OS-throttled and not exact). Each nag/reminder is independently rate-limited via `Keychain` (not `FileManager` — deliberately chosen so state survives even if the vault bookmark becomes briefly unreadable), using either a raw timestamp (`getKeychainTimestamp`/`setKeychainTimestamp`, for "at most every N minutes" nags) or a date-string equality check (`keychainDateEquals`/`setKeychainDate`, for "at most once per calendar day" nags).

Eight independent nag/reminder functions are collected into a `notifiers` array and run in a loop inside `createWidget()`, **each with its own `try/catch`** — this matters: an earlier version wrapped all of them in one shared `try/catch`, so a throw from any single notifier silently skipped every notifier after it in the list for that refresh. Keep the per-notifier wrapping when adding a new one. Each function is fully responsible for its own gating:
- `maybeSendFocusReminder` — periodic anti-distraction nudge during `WORK_START_HOUR`–`WORK_END_HOUR` on `WORK_DAYS`. Interval is dynamic (`computeReminderInterval`): tightens the more `#timp` tasks are open, goes silent (`Infinity`) once nothing's pending.
- `maybeSendMorningKickoff` — once/day, points at the single top pending task around `MORNING_KICKOFF_HOUR`.
- `maybeSendEveningSummary` — once/day, done/pending recap around `EVENING_SUMMARY_HOUR`.
- `maybeSendPlanningNag` — from `PLANNING_NAG_HOUR` onward, repeats every `PLANNING_NAG_INTERVAL_MINUTES` using the harsher `alarm` notification sound (vs. `default` elsewhere) until tomorrow's daily note exists with ≥1 task. Reads `tomorrowPlanStatus(fm)` (checks `tomorrowNotePath`), not today's note; also suppressed if tomorrow's note is marked a rest day (see below).
- `maybeSendUndoneTasksNag` — same treatment, but for today: from `UNDONE_NAG_HOUR` onward, repeats every `UNDONE_NAG_INTERVAL_MINUTES` (also `alarm` sound) until every task in today's list is checked off.
- `maybeSendTimeBlockNudges` — the one nag not gated by a fixed hour: for every task with a `HH:MM - HH:MM` time prefix (parsed by `parseTimeRange`), fires once when that block starts and again if it ends with the task still unchecked. Dedup key is `hashString(time + text)` combined with a per-day Keychain value, so it resets automatically day to day without growing unboundedly.
- `maybeSendWeeklyReview` — once/week (gated to `WEEKLY_REVIEW_DAY`, default Sunday, around `WEEKLY_REVIEW_HOUR`), summarizes the trailing 7 days' habit-completion percentage from `buildWeekHabitData`.
- `maybeSendStreakBreakAlert` — checked every refresh, fires at most once/day if yesterday and the day before both show 0% habit completion; reads two days' frontmatter directly rather than going through `buildWeekHabitData`. Suppressed if either of those two days is marked a rest day — a deliberate day off must never read as a broken streak.

The "once/day" and "once/week" functions use `CATCH_UP_WINDOW_HOURS` (a 2-hour tolerance window) rather than an exact-hour check, because widget refresh timing is inexact and an exact-hour match could be skipped entirely.

### Rest days and tap-to-open (cross-cutting, not separate notifiers)

Two features layer on top of the notifiers above rather than being notifiers themselves:

- **Rest days** — `isRestDay(frontmatter)` checks `frontmatter[REST_DAY_FRONTMATTER_KEY] === "true"` (i.e. a `day_off: true` frontmatter key). `createWidget()` computes `todayIsRestDay` once, from today's note, and threads it as a second argument into every today-scoped notifier (`maybeSendFocusReminder`, `maybeSendMorningKickoff`, `maybeSendEveningSummary`, `maybeSendUndoneTasksNag`, `maybeSendTimeBlockNudges`) — each just early-returns on it. `maybeSendPlanningNag` checks *tomorrow's* rest-day flag instead (via `tomorrowPlanStatus`), and `maybeSendStreakBreakAlert` checks yesterday's/the day before's flags directly since it doesn't take a `tasks` argument at all. `maybeSendWeeklyReview` deliberately ignores rest days — it's a factual recap, not a nag, so it's unaffected by the frontmatter flag. When adding a new today-scoped notifier, follow the same pattern: take `isRestDayToday` as a parameter and return before doing anything else.
- **Tap-to-open** — `obsidianNoteURL(dateId)` builds an `obsidian://open?vault=...&file=...` URI; `sendNotification`'s third parameter is now an `options` object (`{ sound, openURL }`) rather than nothing, so every call site passes `openURL: obsidianNoteURL(...)` pointing at whichever note is relevant (today's, for most; tomorrow's, for the planning nag). This requires `OBSIDIAN_VAULT_NAME` to match the vault's display name inside the Obsidian app — it is *not* guaranteed to equal `BOOKMARK_NAME` or the on-disk folder name, since those are independent naming choices (Scriptable bookmark vs. Obsidian's own vault registry).

`runDistractionGuard()` is the one entry point that does *not* go through `createWidget()` — it's meant to be invoked from a separate Shortcuts "App Opened" personal automation (see the SETUP B comment near `DISTRACTION_GUARD_PARAM`), reading today's tasks fresh and presenting a blocking `Alert` before the user opens a named distraction app.

It presents that alert **only when `evaluateGuard()` says today needs attention** (a task past its time block, or no daily note at all), and otherwise returns silently. This gate is load-bearing, not an optimization: the automation fires on every launch of the target app, so an unconditional alert appears dozens of times a week and gets tapped through unread. `evaluateGuard()` mirrors the function of the same name in [`../obsidian_browser_widget/src/distractionGuard.js`](../obsidian_browser_widget/src/distractionGuard.js) and [`../obsidian_windows_widget/src/distractionGuard.js`](../obsidian_windows_widget/src/distractionGuard.js) — keep the three in sync when changing what counts. Note the Windows sibling applies the same conditions to the alert's *content* rather than to whether it opens, because its trigger is a deliberate hotkey press rather than an automation.

An unreadable vault returns silently too, rather than falling through to the "no daily note" branch — a deliberate reversal of this function's older behavior of always showing the alert, which stopped being safe once a missing note became an accusation. `SETUP A` (auto-enabling iOS Focus/Screen Time at day start) is pure iOS Settings/Shortcuts configuration with no corresponding code — Scriptable has no API for Screen Time, so don't look for one.

### Entry point dispatch
The bottom of the file (`if (args.shortcutParameter === DISTRACTION_GUARD_PARAM) ...`) is the only place execution branches between "render widget" and "run distraction guard." When adding a new non-widget entry point, branch here the same way, on a new `args.shortcutParameter` value — don't add a second top-level `Script.complete()` or the script will error.

## Conventions to preserve when editing

- All new Keychain keys should follow the `obsidianWidget.<name>` naming used by existing keys, to avoid colliding with anything else stored under the same Scriptable Keychain namespace.
- Every notifier is wrapped individually in the `notifiers` loop (`createWidget`'s `config.runsInWidget` block) — a notification failure must never break widget rendering or block sibling notifiers. Keep new nag functions async and let them throw for unexpected errors; only add ad-hoc try/catch inside a notifier itself when guarding a specific *expected* failure it needs to recover from internally (e.g. `maybeSendPlanningNag`'s vault-read guard, which returns early rather than throwing so a temporarily-unreadable vault doesn't read as "plan exists").
- Constants controlling hours/intervals/messages live in flat `const` blocks near the top of the file, grouped by feature with a `// --- Feature name ---` comment header, followed by numbered `SETUP A/B` instructions for anything requiring manual Shortcuts/iOS configuration. Follow this pattern rather than inlining magic numbers into the functions themselves.
