# Obsidian Daily Widget

A single-file [Scriptable](https://scriptable.app) script for iOS that turns an Obsidian daily note's "Day planner" checklist into:

- a home-screen widget showing today's tasks and a 7-day habit-completion heatmap,
- a set of local notifications that nag you back on track when you drift, and
- an optional "speed bump" alert you can wire to a distraction app via Shortcuts.

It reads your Obsidian vault directly off disk (via a Scriptable file bookmark) — there's no sync service, network call, or account involved.

## Requirements

- iPhone with the [Scriptable](https://apps.apple.com/app/scriptable/id1405459188) app installed (free).
- An Obsidian vault stored locally on the device (e.g. via the Obsidian iOS app, or synced into Files by iCloud/another sync tool) with a daily-notes folder.
- Daily notes named `YYYY-MM-DD.md`, containing a "Day planner" section written as a standard Markdown task list.

## One-time setup

1. Open **Scriptable → Settings → Bookmarks → +**.
2. Name the bookmark exactly `Vault` (or change `BOOKMARK_NAME` in the script if you want a different name).
3. In the file picker, browse to your vault's root folder — the one that directly contains your daily-notes folder (`00_Daily` by default).
4. Paste `ObsidianDailyWidget.js` into a new script in Scriptable.
5. Add a widget to your Home Screen, long-press it, and set its **Script** to this one. Medium or large widget sizes also show the habit heatmap; small only shows tasks.
6. The first time a notification fires, iOS will ask permission to notify from Scriptable — allow it, or none of the reminder features below will work.

There is no build step, package manager, or dependency install — it's a plain script that runs entirely inside Scriptable's JS runtime.

## Daily note format

The script only looks inside a heading matching `Day planner` (case-insensitive, any `#` level), up to the next heading:

```md
## Day planner

- [ ] 9:00 - 10:30h Deep work on report #timp #twrk
- [x] Reply to emails #tprsn
- [ ] [[Project X]] planning #tprj
```

Per task line, it parses:

| Element | Syntax | Notes |
|---|---|---|
| Completion | `- [ ]` / `- [x]` / `- [X]` | drives strikethrough + widget ordering (open tasks first) |
| Time range | leading `` H:MM - H:MM `` or `` H:MM - H:MMh `` | shown as a badge; also drives time-block nudges and overdue highlighting (below) |
| Tags | `#tagname` anywhere in the line | stripped from display text; first tag sets the widget's colored dot |
| Wikilinks | `[[Target]]` or `[[Target\|Alias]]` | rendered as plain text (alias, or link target's last path segment) |

Task text wraps up to 2 lines rather than truncating with an ellipsis.

### Tag colors

```js
tstrt → purple    twrk  → blue    tprj → orange    tuniv → teal
timp  → red       tprsn → green   tdeep → indigo   trest → mint
(anything else → gray)
```

`timp` (important) is the one tag with logic behind it, not just color — every reminder function below prioritizes `#timp` tasks when deciding what to name or how urgently to nag.

### Overdue tasks

A task with a time range is marked overdue once that range ends and it's still unchecked — the same moment the time-block "ended, still open" nudge (below) fires. Overdue tasks get a red checkbox ring, time badge, and label. Toggle with `OVERDUE_HIGHLIGHT_ENABLED`; color is `OVERDUE_COLOR`. Untimed tasks are never marked overdue, and a task can't be both overdue and done. Since the widget only redraws on refresh (no on-screen animation API for home-screen widgets), this is a steady highlight — there's no flashing variant here the way a persistent desktop process could do.

### Habit tracking

Independent of the task list: any YAML frontmatter key whose value is literally `true` or `false` is treated as a habit toggle for that day —

```yaml
---
exercised: true
read: false
---
```

The ratio of `true` keys drives the color intensity of that day's cell in the habit heatmap — 7 plain colored squares, oldest to newest, with no title or weekday labels (empty/gray if the note doesn't exist or has no boolean keys).

### Rest days

Add `day_off: true` to a daily note's frontmatter to mark it as a deliberate day off:

```yaml
---
day_off: true
---
```

- On **today's** note: silences the focus reminder, morning kickoff, evening summary, undone-tasks nag, and time-block nudges for that day. The widget itself still renders normally.
- On **tomorrow's** note: the planning nag won't treat it as a missing plan.
- If yesterday or the day before is marked a rest day, the streak-break alert won't fire — a deliberate day off is never counted as evidence of a broken streak.

Weekly review is unaffected — it's a factual recap of the trailing 7 days, not a nag.

## Notifications

Every notification feature piggybacks on the widget's own refresh cycle — Scriptable widgets have no native repeating-timer API, so there's no background process. Each time iOS redraws the widget (`refreshAfterDate` asks for ~15 minutes, but the OS throttles actual cadence based on usage, so it's "roughly" not exact), the script checks every rule below and fires whichever ones are due. State (last-sent timestamps, once-per-day flags) is stored in the iOS Keychain so it survives across refreshes and even if the vault briefly can't be read.

If you need *guaranteed* exact timing instead of "roughly, whenever the widget happens to refresh," the reliable alternative is a Shortcuts **Personal Automation** (Time of Day, repeating) that runs this script directly — the script behaves the same either way.

Every notification also links directly to the relevant daily note via Obsidian's `obsidian://` URI scheme — tapping one opens that note in Obsidian instead of just opening Scriptable. This requires `OBSIDIAN_VAULT_NAME` in the script to match your vault's actual name *inside the Obsidian app* (which may differ from the Scriptable bookmark name or the on-disk folder name).

### Focus reminders

Nudges you back to work during working hours.

- Active `WORK_START_HOUR`–`WORK_END_HOUR` (default **9–18**) on `WORK_DAYS` (default **Mon–Fri**).
- Base interval `REMINDER_INTERVAL_MINUTES` (default **30**), but it adapts:
  - 2+ open `#timp` tasks → fires every ~15 min
  - 1 open `#timp` task → fires every ~20 min
  - nothing pending → stops firing for the rest of the day
- Random message each time, plus your current top pending task.
- Toggle off entirely with `REMINDERS_ENABLED = false`.

### Morning kickoff

Once per day, in a 2-hour window starting at `MORNING_KICKOFF_HOUR` (default **8am**): "Start here: `<top pending task>`" (prioritizing `#timp`). Skipped if there's nothing pending.

### Evening summary

Once per day, in a 2-hour window starting at `EVENING_SUMMARY_HOUR` (default **7pm**): a done/pending recap, e.g. `4/6 tasks done today. Still open: Finish report`.

### Planning nag

From `PLANNING_NAG_HOUR` onward (default **10pm**), if **tomorrow's** daily note doesn't exist yet, or exists but has zero tasks in its Day planner section, you get a notification every `PLANNING_NAG_INTERVAL_MINUTES` (default **10**) — using the louder `alarm` notification sound instead of the default one — until you actually write tomorrow's plan.

### Undone-tasks nag

Same treatment for **today**: from `UNDONE_NAG_HOUR` onward (default **10pm**), if any of today's tasks are still unchecked, you get an `alarm`-sound notification every `UNDONE_NAG_INTERVAL_MINUTES` (default **10**) naming up to 3 leftover tasks, until every box is checked.

### Time-block nudges

Uses the time range on each task line (the same one shown as a badge in the widget). For every task with a time range:

- fires once when that block **starts**,
- fires again if it **ends** while the task is still unchecked.

Tolerant of a ~20-minute (`TIME_BLOCK_CATCH_UP_MINUTES`) refresh gap so a missed widget refresh doesn't silently skip the nudge. Toggle off with `TIME_BLOCK_NUDGES_ENABLED = false`.

### Weekly review

Once per week, in a 2-hour window starting at `WEEKLY_REVIEW_HOUR` on `WEEKLY_REVIEW_DAY` (default **8pm Sunday**): a summary of the trailing 7 days' habit completion, e.g. `Habits this week: 71% (10/14). 1 day(s) at zero.`

### Streak-break alert

Checked on every refresh, fires at most once per day: if **yesterday** and the **day before** both show 0% habit completion, you get a one-off "Streak broken. Habits hit zero two days running. Don't make it three." — not repeated like the nags above, just a single heads-up per day it's detected.

## Distraction guard (optional — requires manual Shortcuts setup)

Scriptable can't configure iOS Screen Time or register an "app opened" trigger itself — those are OS-level hooks that need to be wired up once in the **Shortcuts** app. Everything else in this README works with zero extra setup; this section is opt-in.

**Setup A — auto-enable Focus/Downtime at the start of the work day**

1. Shortcuts → **Automation** tab → **+** → **Time of Day** → set to your `WORK_START_HOUR`, repeat daily, turn off "Ask Before Running".
2. Add action **Set Focus** (or **Set Downtime**) → your Work focus → Turn On.
3. In **Settings → Screen Time → Focus → Work**, add App Limits for whatever apps you consider distractions, so they're blocked while that focus is active. Pure iOS Settings — no script involved.

**Setup B — speed bump before opening a distraction app**

1. Shortcuts → **Automation** tab → **+** → **App** → pick Instagram/TikTok/YouTube/etc. → "Is Opened".
2. Turn off "Ask Before Running" if you want it silent.
3. Add action **Run Script** → this script → set Shortcut Input to **Text**, value exactly: `distraction-guard`

That routes into `runDistractionGuard()`, which reads today's note fresh and — **only if today actually needs attention** — shows a blocking alert with **Back to work** / **Open anyway** buttons before you continue into the app. Two things count as needing attention:

| Condition | Constant | What the alert says |
|---|---|---|
| Today has no daily note | `GUARD_ON_MISSING_DAILY_NOTE` | Names that as the problem — you haven't decided what today is for |
| A task is past its time block, unchecked | `GUARD_ON_OVERDUE_TASK` | Lists exactly those tasks with their time ranges |

Otherwise the script exits silently and you go straight into the app. A rest day (`day_off: true`) silences it entirely, same as every other nag — turn that off with `GUARD_RESPECTS_REST_DAY`.

**The gate is the point.** This automation fires on every single launch of the app you wired it to. An alert that appears unconditionally shows up dozens of times a week, including on days you're perfectly on track, which is exactly how a speed bump becomes wallpaper you tap through without reading. Gated, it fires rarely — and therefore still registers when it does.

An unreadable vault is silent too, rather than being reported as a missing note: being scolded for not planning your day when the real problem is a broken bookmark is both wrong and unfixable from inside an alert. The widget itself already surfaces vault errors where you can act on them.

## Configuration reference

All tunable constants live near the top of `ObsidianDailyWidget.js`, grouped by feature:

| Constant | Default | Purpose |
|---|---|---|
| `BOOKMARK_NAME` | `"Vault"` | Scriptable bookmark pointing at the vault root |
| `DAILY_FOLDER` | `"00_Daily"` | subfolder containing `YYYY-MM-DD.md` notes |
| `REST_DAY_FRONTMATTER_KEY` | `"day_off"` | frontmatter key marking a rest day |
| `OBSIDIAN_VAULT_NAME` | `"RemoteKnowledgeBase"` | vault name as known to the Obsidian app, for tap-to-open links |
| `OVERDUE_HIGHLIGHT_ENABLED` | `true` | master toggle for overdue-task red highlighting |
| `OVERDUE_COLOR` | `#ff453a` | color used for overdue tasks |
| `REMINDERS_ENABLED` | `true` | master toggle for focus reminders |
| `REMINDER_INTERVAL_MINUTES` | `30` | base focus-reminder cadence |
| `WORK_START_HOUR` / `WORK_END_HOUR` | `9` / `18` | focus-reminder active window |
| `WORK_DAYS` | Mon–Fri | focus-reminder active days (`0` = Sunday) |
| `MORNING_KICKOFF_HOUR` | `8` | morning kickoff window start |
| `EVENING_SUMMARY_HOUR` | `19` | evening summary window start |
| `CATCH_UP_WINDOW_HOURS` | `2` | tolerance window for once-per-day/week notifications |
| `PLANNING_NAG_HOUR` | `22` | planning nag start hour |
| `PLANNING_NAG_INTERVAL_MINUTES` | `10` | planning nag repeat interval |
| `UNDONE_NAG_HOUR` | `22` | undone-tasks nag start hour |
| `UNDONE_NAG_INTERVAL_MINUTES` | `10` | undone-tasks nag repeat interval |
| `TIME_BLOCK_NUDGES_ENABLED` | `true` | master toggle for time-block nudges |
| `TIME_BLOCK_CATCH_UP_MINUTES` | `20` | tolerance window for time-block nudges |
| `WEEKLY_REVIEW_DAY` / `WEEKLY_REVIEW_HOUR` | Sunday / `20` | weekly review timing |
| `GUARD_ON_OVERDUE_TASK` | `true` | distraction guard fires when a task is past its time block |
| `GUARD_ON_MISSING_DAILY_NOTE` | `true` | distraction guard fires when today has no daily note |
| `GUARD_RESPECTS_REST_DAY` | `true` | distraction guard stays silent on a `day_off: true` day |

## Known limitations

- **Timing is approximate, not exact.** Every notification above depends on iOS deciding to refresh the widget, which is usage-based and not guaranteed on a fixed schedule. Expect "roughly every 30 minutes," not a metronome.
- **Not a Critical Alert.** The `alarm` sound used by the harsher nags is a louder-than-default local notification, not Apple's Critical Alerts feature (which requires a special entitlement unavailable to third-party apps like Scriptable) — it won't override Silent mode or a Focus mode that blocks notifications.
- **No Screen Time API.** Scriptable cannot enable/disable Screen Time or Focus modes itself; the distraction guard's Setup A/B rely entirely on native Shortcuts automations for that half of the behavior.

## Verifying changes

There's no test suite. After editing the script, run a syntax check locally:

```sh
node --check ObsidianDailyWidget.js
```

Scriptable-only globals (`FileManager`, `Notification`, `Keychain`, `Widget`, `config`, `args`, etc.) are undefined under plain Node, so this only catches syntax errors — actual behavior needs to be verified on-device in the Scriptable app.
