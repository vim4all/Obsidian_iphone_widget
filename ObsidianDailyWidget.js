// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: calendar-day;
//
// Shows today's Obsidian daily note "Day planner" checklist as a home screen widget.
//
// ONE-TIME SETUP (in the Scriptable app on your iPhone):
// 1. Open Scriptable > Settings > Bookmarks > tap "+".
// 2. Name the bookmark exactly "Vault" (or change BOOKMARK_NAME below to match).
// 3. In the file picker, browse to: On My iPhone > Obsidian > RemoteKnowledgeBase
//    (pick the vault's root folder, the one containing "00_Daily").
// 4. Save this script in Scriptable, add a widget to your Home Screen, and
//    set the widget's "Script" to this file.
//
// Focus reminders: every time the widget refreshes (roughly every 15-30 min,
// iOS-dependent) during WORK_START_HOUR-WORK_END_HOUR on WORK_DAYS, it will
// send a local notification nudging you back to work if REMINDER_INTERVAL_
// MINUTES have passed since the last one. The interval tightens automatically
// the more #timp tasks are still open, and switches off for the day once
// everything's done. First run will prompt you to allow notifications for
// Scriptable — accept it. Tune or disable via the REMINDERS_ENABLED /
// REMINDER_INTERVAL_MINUTES / WORK_START_HOUR / WORK_END_HOUR / WORK_DAYS
// constants below.
//
// Morning kickoff / evening summary: also piggyback on the same refresh
// cycle. Around MORNING_KICKOFF_HOUR you get a "start here" notification for
// your top pending task; around EVENING_SUMMARY_HOUR you get a done/pending
// recap. Each fires at most once per day (tracked in Keychain).
//
// Distraction guard (OPTIONAL, needs manual one-time Shortcuts setup — see
// "Distraction guard" section further down for the two automations this
// enables: auto Focus/Screen-Time at day start, and a speed-bump prompt when
// you open a named distraction app). Scriptable cannot register OS-level
// triggers itself, so those two hooks require a few minutes of setup in the
// Shortcuts app; everything else above works with zero extra setup.
//
// Planning nag: from PLANNING_NAG_HOUR onward, if tomorrow's daily note
// doesn't exist yet or has zero tasks in its "Day planner" section, you get
// a loud (alarm-sound) notification every PLANNING_NAG_INTERVAL_MINUTES —
// deliberately more frequent and harsher than the other reminders — until
// you actually create tomorrow's plan.
//
// Undone-tasks nag: same treatment for TODAY — from UNDONE_NAG_HOUR onward,
// if any of today's tasks are still unchecked, you get the same alarm-sound
// notification every UNDONE_NAG_INTERVAL_MINUTES, naming the leftover tasks,
// until every box is checked.
//
// Time-block nudges: if a task line starts with a time range (e.g.
// "9:00 - 10:30h ...") you get a notification when that block starts, and
// another if it ends while the task is still unchecked. Each fires at most
// once per block per day.
//
// Weekly review / streak break: around WEEKLY_REVIEW_HOUR on
// WEEKLY_REVIEW_DAY (Sunday by default) you get a habit-completion % recap
// for the trailing 7 days. Independently, any day you have two days running
// at 0% habit completion, you get a one-off streak-break alert (not
// repeated like the nags above — just once per day it's detected). A day
// marked as a rest day (see below) is never used as evidence of a broken
// streak.
//
// Rest days: add `day_off: true` to a daily note's frontmatter to mark it
// as a deliberate day off. All of today's reminders/nags go silent for that
// note, and if tomorrow's note is marked this way the planning nag won't
// fire about it being "missing" a plan.
//
// Tap-to-open: every notification links to the relevant daily note via
// Obsidian's obsidian:// URI scheme, so tapping one jumps straight to the
// note instead of just opening Scriptable. Requires OBSIDIAN_VAULT_NAME
// below to match your vault's actual name inside the Obsidian app.

const BOOKMARK_NAME = "Vault"
const DAILY_FOLDER = "00_Daily"
const HEADING_REGEX = /^#+\s*Day planner/i
const REST_DAY_FRONTMATTER_KEY = "day_off"

// Must match the vault's name as it appears inside the Obsidian app itself —
// not necessarily the same as BOOKMARK_NAME or the on-disk folder name.
// Used to build tap-to-open links on notifications (obsidian:// URI scheme).
const OBSIDIAN_VAULT_NAME = "RemoteKnowledgeBase"

const TAG_COLORS = {
  tstrt: new Color("#af52de"),
  twrk: new Color("#0a84ff"),
  tprj: new Color("#ff9f0a"),
  timp: new Color("#ff453a"),
  tprsn: new Color("#30d158"),
  tuniv: new Color("#64d2ff"),
  tdeep: new Color("#5e5ce6"),
  trest: new Color("#00c7be"),
}
const DEFAULT_TAG_COLOR = new Color("#8e8e93")

// --- Overdue tasks ------------------------------------------------------
// A task counts as overdue once its own time range has ended and it's still
// unchecked — the same condition maybeSendTimeBlockNudges' "block ended,
// still open" nudge fires on, just re-derived here for display. Widgets are
// static snapshots redrawn only on refresh, with no on-screen animation API,
// so only a steady highlight is possible (unlike a persistent process, which
// could also pulse/flash it).
const OVERDUE_HIGHLIGHT_ENABLED = true
const OVERDUE_COLOR = new Color("#ff453a")

const WEEK_DAYS = 7
const GREEN_LEVELS = ["#9be9a8", "#40c463", "#30a14e", "#216e39"]

// --- Focus reminders ---------------------------------------------------
// Piggybacks on the widget's own refresh cycle (see refreshAfterDate below)
// to nag you back to work roughly every REMINDER_INTERVAL_MINUTES, instead
// of requiring a separate Shortcuts automation. Caveat: iOS throttles widget
// refreshes based on usage, so cadence is "about" every 30 min, not exact —
// if you need guaranteed timing, schedule a Personal Automation in Shortcuts
// (Time of Day, hourly, "Run Script") to call runFocusReminderCheck() instead.
const REMINDERS_ENABLED = true
const REMINDER_INTERVAL_MINUTES = 30
const WORK_START_HOUR = 9
const WORK_END_HOUR = 18
const WORK_DAYS = [1, 2, 3, 4, 5] // 0 = Sunday ... 6 = Saturday
const LAST_REMINDER_KEY = "obsidianWidget.lastFocusReminder"
const REMINDER_MESSAGES = [
  "Stay off the reels — future you will thank you.",
  "Quick check: is what you're doing right now moving the needle?",
  "Close the distraction. Open the task list.",
  "30 focused minutes beat 30 scrolled ones.",
  "Still here? Good. Back to the plan.",
]

const MORNING_KICKOFF_HOUR = 8
const EVENING_SUMMARY_HOUR = 19
const CATCH_UP_WINDOW_HOURS = 2 // widget refresh timing is inexact; tolerate a miss
const LAST_MORNING_KEY = "obsidianWidget.lastMorningDate"
const LAST_EVENING_KEY = "obsidianWidget.lastEveningDate"

// --- Distraction guard (optional, requires one-time Shortcuts setup) ---
// Scriptable can't configure Screen Time or register "app opened" triggers
// itself — those are OS-level and must be wired up once in the Shortcuts
// app. This script provides the logic those automations call into.
//
// SETUP A — auto-enable Focus/Downtime at the start of the work day:
// 1. Shortcuts app > Automation tab > + > Time of Day > set to WORK_START_HOUR,
//    repeat daily, turn OFF "Ask Before Running".
// 2. Add action "Set Focus" (or "Set Downtime") > your Work focus > Turn On.
// 3. In Settings > Screen Time > Focus > Work, add App Limits for whatever
//    apps you consider reels/distractions, so they're blocked while that
//    focus is active. This step is pure iOS Settings, no script involved.
//
// SETUP B — speed bump before opening a distraction app:
// 1. Shortcuts app > Automation tab > + > App > pick Instagram/TikTok/
//    YouTube/etc. > "Is Opened".
// 2. Turn OFF "Ask Before Running" if you want it silent.
// 3. Add action "Run Script" > this file > set Shortcut Input to Text,
//    value exactly: distraction-guard
// That calls runDistractionGuard() below, which asks you to confirm before
// continuing into the app — but only when today actually needs attention.
//
// The gate is the point. This automation fires on every single launch of
// the app you wired it to, so an alert that appears unconditionally shows
// up dozens of times a week including on days you're perfectly on track —
// which is exactly how a speed bump turns into wallpaper you tap through
// without reading. Gated on the two conditions below it fires rarely, and
// therefore still registers when it does. When nothing is wrong the script
// exits silently and you go straight into the app.
const DISTRACTION_GUARD_PARAM = "distraction-guard"
// Same two conditions as ../obsidian_browser_widget's blockOnOverdueTask /
// blockOnMissingDailyNote (named GUARD_ON_* here because this platform
// can't actually block anything — iOS gives no app-blocking API to a
// Scriptable script, only this speed bump).
const GUARD_ON_OVERDUE_TASK = true
const GUARD_ON_MISSING_DAILY_NOTE = true
const GUARD_RESPECTS_REST_DAY = true

const PLANNING_NAG_HOUR = 22
const PLANNING_NAG_INTERVAL_MINUTES = 10
const LAST_PLANNING_NAG_KEY = "obsidianWidget.lastPlanningNag"
const PLANNING_NAG_MESSAGES = [
  "Tomorrow doesn't plan itself. Go write it. NOW.",
  "Still no plan for tomorrow. This will keep buzzing until you fix it.",
  "You know exactly what to do. Open the vault.",
  "No tasks, no tomorrow. This is your problem right now.",
  "Every ten minutes until tomorrow has a plan. Your call how long that takes.",
]

const UNDONE_NAG_HOUR = 22
const UNDONE_NAG_INTERVAL_MINUTES = 10
const LAST_UNDONE_NAG_KEY = "obsidianWidget.lastUndoneNag"
const UNDONE_NAG_MESSAGES = [
  "The day isn't over and neither is your list.",
  "Unchecked boxes don't check themselves.",
  "This keeps buzzing every ten minutes until these are done.",
  "Still open. Still yours. Go.",
]

const TIME_BLOCK_NUDGES_ENABLED = true
const TIME_BLOCK_CATCH_UP_MINUTES = 20 // widget refresh timing is inexact; tolerate a miss

const WEEKLY_REVIEW_DAY = 0 // Sunday
const WEEKLY_REVIEW_HOUR = 20
const LAST_WEEKLY_REVIEW_KEY = "obsidianWidget.lastWeeklyReview"

const LAST_STREAK_BREAK_KEY = "obsidianWidget.lastStreakBreakAlert"

function palette() {
  const isDark = Device.isUsingDarkAppearance()
  return isDark
    ? {
        bgTop: "#1c1c1e",
        bgBottom: "#2c2c2e",
        text: Color.white(),
        subtext: new Color("#9b9b9f"),
        divider: new Color("#3a3a3c"),
        accent: new Color("#0a84ff"),
      }
    : {
        bgTop: "#ffffff",
        bgBottom: "#f2f2f7",
        text: Color.black(),
        subtext: new Color("#6e6e73"),
        divider: new Color("#e5e5ea"),
        accent: new Color("#007aff"),
      }
}

function todayId() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, "0")
  const d = String(now.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function vaultPath(fm) {
  if (!fm.bookmarkExists(BOOKMARK_NAME)) {
    throw new Error(`Missing bookmark "${BOOKMARK_NAME}". Add it in Scriptable Settings > Bookmarks.`)
  }
  return fm.bookmarkedPath(BOOKMARK_NAME)
}

function readTodayNote(fm) {
  const path = fm.joinPath(fm.joinPath(vaultPath(fm), DAILY_FOLDER), `${todayId()}.md`)
  if (!fm.fileExists(path)) return null
  return fm.readString(path)
}

function wikiLinkToText(s) {
  return s.replace(/\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_, target, _full, alias) => {
    if (alias) return alias
    const parts = target.split("/")
    return parts[parts.length - 1]
  })
}

function parseTasks(markdown) {
  const lines = markdown.split("\n")
  let inPlanner = false
  const tasks = []
  for (const raw of lines) {
    const line = raw.trim()
    if (HEADING_REGEX.test(line)) {
      inPlanner = true
      continue
    }
    if (inPlanner && /^#+\s/.test(line) && !HEADING_REGEX.test(line)) break
    if (!inPlanner) continue

    const m = line.match(/^- \[( |x|X)\]\s*(.*)$/)
    if (!m) continue

    const done = m[1].toLowerCase() === "x"
    let text = m[2].trim()
    if (!text) continue

    // \w+ alone stops at "/", so a project-key tag like #p/dcr would be
    // captured as bare "p" and leave a dangling "/dcr" in the display text.
    // Obsidian tags allow "/" for nesting and "-", so the tag body matches
    // both.
    const tags = [...text.matchAll(/#([\w][\w/-]*)/g)].map((mm) => mm[1])
    text = text.replace(/#[\w][\w/-]*/g, "").trim()
    text = wikiLinkToText(text)

    const timeMatch = text.match(/^(\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}h?)\s*/)
    let time = null
    if (timeMatch) {
      time = timeMatch[1]
      text = text.slice(timeMatch[0].length).trim()
    }

    tasks.push({ done, time, text, tags })
  }
  return tasks
}

function maxTasksForFamily(family) {
  if (family === "small") return 4
  if (family === "medium") return 4
  return 10
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\n([\s\S]*?)\n---/)
  if (!match) return {}
  const result = {}
  for (const line of match[1].split("\n")) {
    const m = line.match(/^([A-Za-z0-9_]+):\s*(.+)$/)
    if (m) result[m[1]] = m[2].trim()
  }
  return result
}

function habitCompletion(frontmatter) {
  const habitKeys = Object.keys(frontmatter).filter(
    (k) => frontmatter[k] === "true" || frontmatter[k] === "false"
  )
  if (habitKeys.length === 0) return null
  const done = habitKeys.filter((k) => frontmatter[k] === "true").length
  return { done, total: habitKeys.length }
}

function isRestDay(frontmatter) {
  return frontmatter[REST_DAY_FRONTMATTER_KEY] === "true"
}

function obsidianNoteURL(noteDateId) {
  const filePath = `${DAILY_FOLDER}/${noteDateId}`
  return `obsidian://open?vault=${encodeURIComponent(OBSIDIAN_VAULT_NAME)}&file=${encodeURIComponent(filePath)}`
}

function getKeychainTimestamp(key) {
  if (!Keychain.contains(key)) return 0
  return Number(Keychain.get(key))
}

function setKeychainTimestamp(key, ts) {
  Keychain.set(key, String(ts))
}

function keychainDateEquals(key, id) {
  return Keychain.contains(key) && Keychain.get(key) === id
}

function setKeychainDate(key, id) {
  Keychain.set(key, id)
}

async function sendNotification(title, body, threadIdentifier, options = {}) {
  const n = new Notification()
  n.title = title
  n.body = body
  n.sound = options.sound || "default"
  n.threadIdentifier = threadIdentifier
  if (options.openURL) n.openURL = options.openURL
  n.setTriggerDate(new Date(Date.now() + 2000))
  await n.schedule()
}

function focusReminderMessage(tasks) {
  const base = REMINDER_MESSAGES[Math.floor(Math.random() * REMINDER_MESSAGES.length)]
  const pending = tasks.filter((t) => !t.done)
  if (pending.length === 0) return base
  const priority = pending.find((t) => t.tags.includes("timp")) || pending[0]
  return `${base}\nNext up: ${priority.text}`
}

// Nags harder the more important work is still open; goes quiet once
// everything's done instead of pestering you for the rest of the day.
function computeReminderInterval(tasks) {
  const pending = tasks.filter((t) => !t.done)
  if (pending.length === 0) return Infinity
  const importantPending = pending.filter((t) => t.tags.includes("timp")).length
  if (importantPending >= 2) return Math.max(10, REMINDER_INTERVAL_MINUTES / 2)
  if (importantPending === 1) return Math.max(15, (REMINDER_INTERVAL_MINUTES * 2) / 3)
  return REMINDER_INTERVAL_MINUTES
}

async function maybeSendFocusReminder(tasks, isRestDayToday) {
  if (!REMINDERS_ENABLED || isRestDayToday) return
  const now = new Date()
  if (!WORK_DAYS.includes(now.getDay())) return
  if (now.getHours() < WORK_START_HOUR || now.getHours() >= WORK_END_HOUR) return

  const interval = computeReminderInterval(tasks)
  if (!Number.isFinite(interval)) return

  const elapsedMin = (Date.now() - getKeychainTimestamp(LAST_REMINDER_KEY)) / 60000
  if (elapsedMin < interval) return

  await sendNotification("Stick to the plan", focusReminderMessage(tasks), "focus-reminder", {
    openURL: obsidianNoteURL(todayId()),
  })
  setKeychainTimestamp(LAST_REMINDER_KEY, Date.now())
}

async function maybeSendMorningKickoff(tasks, isRestDayToday) {
  if (isRestDayToday) return
  const now = new Date()
  if (
    now.getHours() < MORNING_KICKOFF_HOUR ||
    now.getHours() >= MORNING_KICKOFF_HOUR + CATCH_UP_WINDOW_HOURS
  )
    return
  const today = todayId()
  if (keychainDateEquals(LAST_MORNING_KEY, today)) return

  const pending = tasks.filter((t) => !t.done)
  if (pending.length === 0) return
  const top = pending.find((t) => t.tags.includes("timp")) || pending[0]

  await sendNotification("First move", `Start here: ${top.text}`, "morning-kickoff", {
    openURL: obsidianNoteURL(today),
  })
  setKeychainDate(LAST_MORNING_KEY, today)
}

async function maybeSendEveningSummary(tasks, isRestDayToday) {
  if (isRestDayToday) return
  const now = new Date()
  if (
    now.getHours() < EVENING_SUMMARY_HOUR ||
    now.getHours() >= EVENING_SUMMARY_HOUR + CATCH_UP_WINDOW_HOURS
  )
    return
  const today = todayId()
  if (keychainDateEquals(LAST_EVENING_KEY, today)) return
  if (tasks.length === 0) return

  const done = tasks.filter((t) => t.done).length
  const pending = tasks.filter((t) => !t.done)
  const pendingImportant = pending.filter((t) => t.tags.includes("timp"))

  let body = `${done}/${tasks.length} tasks done today.`
  if (pendingImportant.length > 0) {
    body += ` Still open: ${pendingImportant.map((t) => t.text).join(", ")}`
  } else if (pending.length > 0) {
    body += ` ${pending.length} minor task(s) left.`
  } else {
    body += " Everything's closed out — nice."
  }

  await sendNotification("Day wrap-up", body, "evening-summary", { openURL: obsidianNoteURL(today) })
  setKeychainDate(LAST_EVENING_KEY, today)
}

// Decides whether today actually needs attention. Mirrors evaluateGuard()
// in ../obsidian_browser_widget/src/distractionGuard.js and
// ../obsidian_windows_widget/src/distractionGuard.js — same two conditions,
// same rest-day escape — so the three stay easy to diff.
function evaluateGuard(noteExists, tasks, isRestDayToday) {
  const reasons = []
  let overdueTasks = []

  if (GUARD_RESPECTS_REST_DAY && isRestDayToday) {
    return { needsAttention: false, reasons, overdueTasks }
  }

  if (GUARD_ON_MISSING_DAILY_NOTE && !noteExists) {
    reasons.push("no-daily-note")
  }

  if (GUARD_ON_OVERDUE_TASK && noteExists) {
    overdueTasks = tasks.filter((t) => isTaskOverdue(t))
    if (overdueTasks.length > 0) reasons.push("overdue-tasks")
  }

  return { needsAttention: reasons.length > 0, reasons, overdueTasks }
}

async function runDistractionGuard() {
  const fm = FileManager.local()
  let noteExists = false
  let tasks = []
  let isRestDayToday = false

  try {
    const note = readTodayNote(fm)
    noteExists = note !== null
    if (note) {
      tasks = parseTasks(note)
      isRestDayToday = isRestDay(parseFrontmatter(note))
    }
  } catch (e) {
    // Deliberate reversal of this function's old behavior, which showed the
    // alert even on an unreadable vault. That was safe when the alert was
    // unconditional, but now an unreadable vault can't be told apart from a
    // missing note — and scolding you for not planning your day when the
    // real problem is a broken bookmark is both wrong and unfixable from
    // inside an alert. Stay silent instead; the widget itself already
    // surfaces vault errors where they can actually be acted on.
    return
  }

  const state = evaluateGuard(noteExists, tasks, isRestDayToday)
  if (!state.needsAttention) return // on track — straight into the app, no interruption

  const alert = new Alert()
  alert.title = "Before you scroll..."
  if (state.reasons.includes("no-daily-note")) {
    alert.message =
      "There's no daily note for today yet.\n\nYou haven't decided what today is for — that's the thing to fix, not the scrolling."
  } else {
    const lines = state.overdueTasks.map((t) => `- ${t.time ? `${t.time}  ` : ""}${t.text}`)
    alert.message = `Past their time block, still unchecked:\n${lines.join("\n")}`
  }
  alert.addAction("Back to work")
  alert.addDestructiveAction("Open anyway")
  await alert.presentAlert()
}

function tomorrowNotePath(fm) {
  const root = vaultPath(fm)
  const tomorrow = dateForOffset(-1)
  return fm.joinPath(fm.joinPath(root, DAILY_FOLDER), `${dateId(tomorrow)}.md`)
}

function tomorrowPlanStatus(fm) {
  const path = tomorrowNotePath(fm)
  if (!fm.fileExists(path)) return { missing: true, restDay: false }
  const content = fm.readString(path)
  return {
    missing: parseTasks(content).length === 0,
    restDay: isRestDay(parseFrontmatter(content)),
  }
}

async function maybeSendPlanningNag(fm) {
  const now = new Date()
  if (now.getHours() < PLANNING_NAG_HOUR) return

  let status
  try {
    status = tomorrowPlanStatus(fm)
  } catch (e) {
    return // can't reach the vault right now — don't nag about something unverifiable
  }
  if (status.restDay || !status.missing) return

  const elapsedMin = (Date.now() - getKeychainTimestamp(LAST_PLANNING_NAG_KEY)) / 60000
  if (elapsedMin < PLANNING_NAG_INTERVAL_MINUTES) return

  const message = PLANNING_NAG_MESSAGES[Math.floor(Math.random() * PLANNING_NAG_MESSAGES.length)]
  await sendNotification("⚠️ No plan for tomorrow", message, "planning-nag", {
    sound: "alarm",
    openURL: obsidianNoteURL(dateId(dateForOffset(-1))),
  })

  setKeychainTimestamp(LAST_PLANNING_NAG_KEY, Date.now())
}

async function maybeSendUndoneTasksNag(tasks, isRestDayToday) {
  if (isRestDayToday) return
  const now = new Date()
  if (now.getHours() < UNDONE_NAG_HOUR) return

  const pending = tasks.filter((t) => !t.done)
  if (pending.length === 0) return

  const elapsedMin = (Date.now() - getKeychainTimestamp(LAST_UNDONE_NAG_KEY)) / 60000
  if (elapsedMin < UNDONE_NAG_INTERVAL_MINUTES) return

  const base = UNDONE_NAG_MESSAGES[Math.floor(Math.random() * UNDONE_NAG_MESSAGES.length)]
  const listed = pending.slice(0, 3).map((t) => t.text)
  const more = pending.length > listed.length ? ` (+${pending.length - listed.length} more)` : ""
  const title = `⚠️ ${pending.length} task${pending.length === 1 ? "" : "s"} still undone`

  await sendNotification(title, `${base}\n${listed.join(", ")}${more}`, "undone-nag", {
    sound: "alarm",
    openURL: obsidianNoteURL(todayId()),
  })

  setKeychainTimestamp(LAST_UNDONE_NAG_KEY, Date.now())
}

function hashString(s) {
  let h = 5381
  for (let i = 0; i < s.length; i++) {
    h = (h * 33) ^ s.charCodeAt(i)
  }
  return (h >>> 0).toString(36)
}

function parseTimeRange(timeStr) {
  const cleaned = timeStr.replace(/h\s*$/i, "").trim()
  const parts = cleaned.split("-").map((s) => s.trim())
  if (parts.length !== 2) return null
  const [startStr, endStr] = parts
  const toDate = (t) => {
    const m = t.match(/^(\d{1,2}):(\d{2})$/)
    if (!m) return null
    const d = new Date()
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    return d
  }
  const start = toDate(startStr)
  const end = toDate(endStr)
  if (!start || !end) return null
  return { start, end }
}

function isTaskOverdue(task) {
  if (task.done || !task.time) return false
  const range = parseTimeRange(task.time)
  if (!range) return false
  return new Date() > range.end
}

// Fires when a task's own scheduled time range starts, and again if it ends
// with the task still unchecked. Dedup key is a hash of time+text so it
// resets naturally when tomorrow's note reuses the same time slot with
// different (or no) text.
async function maybeSendTimeBlockNudges(tasks, isRestDayToday) {
  if (!TIME_BLOCK_NUDGES_ENABLED || isRestDayToday) return
  const now = new Date()
  const today = todayId()
  const catchUpMs = TIME_BLOCK_CATCH_UP_MINUTES * 60000
  const noteURL = obsidianNoteURL(today)

  for (const task of tasks) {
    if (!task.time) continue
    const range = parseTimeRange(task.time)
    if (!range) continue

    const id = hashString(`${task.time}|${task.text}`)
    const startKey = `obsidianWidget.blockStart.${id}`
    const endKey = `obsidianWidget.blockEnd.${id}`

    const startDue = now >= range.start && now.getTime() < range.start.getTime() + catchUpMs
    if (startDue && !keychainDateEquals(startKey, today)) {
      await sendNotification("Block starting", task.text, "time-block-start", { openURL: noteURL })
      setKeychainDate(startKey, today)
    }

    if (!task.done) {
      const endDue = now >= range.end && now.getTime() < range.end.getTime() + catchUpMs
      if (endDue && !keychainDateEquals(endKey, today)) {
        await sendNotification("Block ended, still open", task.text, "time-block-end", {
          openURL: noteURL,
        })
        setKeychainDate(endKey, today)
      }
    }
  }
}

async function maybeSendWeeklyReview(fm) {
  const now = new Date()
  if (now.getDay() !== WEEKLY_REVIEW_DAY) return
  if (
    now.getHours() < WEEKLY_REVIEW_HOUR ||
    now.getHours() >= WEEKLY_REVIEW_HOUR + CATCH_UP_WINDOW_HOURS
  )
    return
  const today = todayId()
  if (keychainDateEquals(LAST_WEEKLY_REVIEW_KEY, today)) return

  let weekData
  try {
    weekData = buildWeekHabitData(fm)
  } catch (e) {
    return // vault not reachable right now
  }

  const withData = weekData.filter((d) => d.completion && d.completion.total > 0)
  if (withData.length === 0) return

  const totalDone = withData.reduce((sum, d) => sum + d.completion.done, 0)
  const totalPossible = withData.reduce((sum, d) => sum + d.completion.total, 0)
  const pct = Math.round((totalDone / totalPossible) * 100)
  const zeroDays = withData.filter((d) => d.completion.done === 0).length

  let body = `Habits this week: ${pct}% (${totalDone}/${totalPossible}).`
  body += zeroDays > 0 ? ` ${zeroDays} day(s) at zero.` : " No zero days — keep it up."

  await sendNotification("Weekly review", body, "weekly-review", { openURL: obsidianNoteURL(today) })
  setKeychainDate(LAST_WEEKLY_REVIEW_KEY, today)
}

async function maybeSendStreakBreakAlert(fm) {
  const today = todayId()
  if (keychainDateEquals(LAST_STREAK_BREAK_KEY, today)) return

  let yesterday, dayBefore
  try {
    const root = vaultPath(fm)
    const dayInfoForOffset = (offset) => {
      const path = fm.joinPath(fm.joinPath(root, DAILY_FOLDER), `${dateId(dateForOffset(offset))}.md`)
      if (!fm.fileExists(path)) return null
      const content = fm.readString(path)
      const frontmatter = parseFrontmatter(content)
      return { completion: habitCompletion(frontmatter), restDay: isRestDay(frontmatter) }
    }
    yesterday = dayInfoForOffset(1)
    dayBefore = dayInfoForOffset(2)
  } catch (e) {
    return // vault not reachable right now
  }

  // A deliberate rest day is never evidence of a broken streak.
  if ((yesterday && yesterday.restDay) || (dayBefore && dayBefore.restDay)) return

  const brokenBothDays =
    yesterday &&
    dayBefore &&
    yesterday.completion &&
    dayBefore.completion &&
    yesterday.completion.total > 0 &&
    yesterday.completion.done === 0 &&
    dayBefore.completion.total > 0 &&
    dayBefore.completion.done === 0
  if (!brokenBothDays) return

  await sendNotification(
    "Streak broken",
    "Habits hit zero two days running. Don't make it three.",
    "streak-break",
    { openURL: obsidianNoteURL(today) }
  )
  setKeychainDate(LAST_STREAK_BREAK_KEY, today)
}

function dateForOffset(offsetDays) {
  const d = new Date()
  d.setDate(d.getDate() - offsetDays)
  return d
}

function dateId(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function buildWeekHabitData(fm) {
  const root = vaultPath(fm)
  const days = []
  for (let offset = WEEK_DAYS - 1; offset >= 0; offset--) {
    const date = dateForOffset(offset)
    const id = dateId(date)
    const path = fm.joinPath(fm.joinPath(root, DAILY_FOLDER), `${id}.md`)
    let completion = null
    if (fm.fileExists(path)) {
      completion = habitCompletion(parseFrontmatter(fm.readString(path)))
    }
    days.push({ date, completion })
  }
  return days
}

function levelColorForDay(day, p) {
  if (!day.completion || day.completion.total === 0) return p.divider
  const ratio = day.completion.done / day.completion.total
  if (ratio === 0) {
    return Device.isUsingDarkAppearance() ? new Color("#48484a") : new Color("#c7c7cc")
  }
  const idx = Math.min(GREEN_LEVELS.length - 1, Math.ceil(ratio * GREEN_LEVELS.length) - 1)
  return new Color(GREEN_LEVELS[idx])
}

function addSymbol(container, name, size, color) {
  const sym = SFSymbol.named(name)
  sym.applyFont(Font.systemFont(size))
  const img = container.addImage(sym.image)
  img.imageSize = new Size(size, size)
  img.tintColor = color
  return img
}

function strikethrough(text) {
  return text
    .split("")
    .map((ch) => ch + "\u0336")
    .join("")
}

async function createWidget() {
  const p = palette()
  const widget = new ListWidget()
  const gradient = new LinearGradient()
  gradient.colors = [new Color(p.bgTop), new Color(p.bgBottom)]
  gradient.locations = [0, 1]
  widget.backgroundGradient = gradient
  widget.setPadding(10, 14, 10, 14)

  const fm = FileManager.local()
  let tasks = []
  let todayIsRestDay = false
  let errorMessage = null
  try {
    const note = readTodayNote(fm)
    if (note === null) {
      errorMessage = "No daily note for today."
    } else {
      tasks = parseTasks(note)
      todayIsRestDay = isRestDay(parseFrontmatter(note))
    }
  } catch (e) {
    errorMessage = String(e.message || e)
  }

  if (config.runsInWidget) {
    const notifiers = [
      () => maybeSendFocusReminder(tasks, todayIsRestDay),
      () => maybeSendMorningKickoff(tasks, todayIsRestDay),
      () => maybeSendEveningSummary(tasks, todayIsRestDay),
      () => maybeSendPlanningNag(fm),
      () => maybeSendUndoneTasksNag(tasks, todayIsRestDay),
      () => maybeSendTimeBlockNudges(tasks, todayIsRestDay),
      () => maybeSendWeeklyReview(fm),
      () => maybeSendStreakBreakAlert(fm),
    ]
    for (const notify of notifiers) {
      try {
        await notify()
      } catch (e) {
        // Never let one notifier's failure block the others or widget rendering.
      }
    }
  }

  if (errorMessage) {
    const row = widget.addStack()
    row.centerAlignContent()
    addSymbol(row, "exclamationmark.triangle.fill", 13, new Color("#ff9f0a"))
    row.addSpacer(6)
    const t = row.addText(errorMessage)
    t.font = Font.systemFont(11)
    t.textColor = p.subtext
  } else if (tasks.length === 0) {
    const row = widget.addStack()
    row.centerAlignContent()
    addSymbol(row, "checkmark.seal", 13, p.subtext)
    row.addSpacer(6)
    const t = row.addText("No tasks in Day planner.")
    t.font = Font.systemFont(12)
    t.textColor = p.subtext
  } else {
    const ordered = [...tasks].sort((a, b) => Number(a.done) - Number(b.done))
    const limit = maxTasksForFamily(config.widgetFamily)
    const visible = ordered.slice(0, limit)
    for (let i = 0; i < visible.length; i++) {
      const task = visible[i]
      const overdue = OVERDUE_HIGHLIGHT_ENABLED && isTaskOverdue(task)
      const row = widget.addStack()
      row.centerAlignContent()

      addSymbol(
        row,
        task.done ? "checkmark.circle.fill" : "circle",
        14,
        task.done ? p.accent : overdue ? OVERDUE_COLOR : p.divider
      )
      row.addSpacer(6)

      const textCol = row.addStack()
      textCol.layoutVertically()
      const mainLine = textCol.addStack()
      mainLine.centerAlignContent()

      if (task.time) {
        const timeBadge = mainLine.addText(task.time)
        timeBadge.font = Font.mediumSystemFont(10)
        timeBadge.textColor = overdue ? OVERDUE_COLOR : p.accent
        mainLine.addSpacer(5)
      }
      const label = mainLine.addText(task.done ? strikethrough(task.text) : task.text)
      label.font = Font.systemFont(12)
      label.textColor = task.done ? p.subtext : overdue ? OVERDUE_COLOR : p.text
      label.lineLimit = 2

      row.addSpacer()
      if (task.tags.length > 0) {
        const dotColor = TAG_COLORS[task.tags[0]] || DEFAULT_TAG_COLOR
        addSymbol(row, "circle.fill", 6, dotColor)
      }

      if (i < visible.length - 1) widget.addSpacer(3)
    }
    if (tasks.length > limit) {
      widget.addSpacer(4)
      const more = widget.addText(`+${tasks.length - limit} more`)
      more.font = Font.italicSystemFont(10)
      more.textColor = p.subtext
    }
  }

  if (config.widgetFamily !== "small") {
    let weekData = []
    try {
      weekData = buildWeekHabitData(fm)
    } catch (e) {
      weekData = []
    }

    // Deliberately just the colored squares — no "Last 7 Days" title, no
    // weekday-letter labels underneath, no divider above. All three were cut
    // for taking up vertical space the color alone doesn't need.
    if (weekData.length > 0) {
      widget.addSpacer(7)

      const gridRow = widget.addStack()
      gridRow.addSpacer()
      const grid = gridRow.addStack()
      grid.spacing = 6
      for (const day of weekData) {
        const square = grid.addStack()
        square.size = new Size(16, 16)
        square.cornerRadius = 4
        square.backgroundColor = levelColorForDay(day, p)
      }
      gridRow.addSpacer()
    }
  }

  widget.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000)
  return widget
}

if (args.shortcutParameter === DISTRACTION_GUARD_PARAM) {
  await runDistractionGuard()
} else {
  const widget = await createWidget()
  if (config.runsInWidget) {
    Script.setWidget(widget)
  } else {
    await widget.presentMedium()
  }
}
Script.complete()
