// Joy's welcome-back note on the desktop: what finished and what's waiting since the last visit.
// Pure. Facts only: counts, quest titles and dates. It never grades, praises or nudges, and it
// never names a permit title (it reads only level and XP from the snapshot).
//
// The level comes from tasks-data guild/stats.json (schema 1) while that file is fresh, and
// otherwise from a snapshot the app computes from the board, so the note says which one it used.

import { localDay } from "./quests.js";

export const AWAY_MS = 4 * 3600e3;   // shorter gaps than this get no note
export const STALE_MS = 6 * 3600e3;  // a stats file older than this is passed over for the board

const N = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const t = (iso) => { const x = Date.parse(iso || ""); return Number.isNaN(x) ? null : x; };

/** "Tue 3 Dec" for a YYYY-MM-DD day. */
export function dayLabel(day) {
  const d = new Date(`${String(day).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(day);
  return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");
}

/** "14:02 today", "14:02 yesterday" or "14:02 Tue 3 Dec": local time. */
export function timeLabel(iso, now) {
  const d = new Date(iso);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = localDay(iso), today = localDay(now);
  const yesterday = localDay(new Date(t(now) - 864e5).toISOString());
  return `${hm} ${day === today ? "today" : day === yesterday ? "yesterday" : dayLabel(day)}`;
}

/** The parsed guild/stats.json when it's schema 1, else null. */
export function guildStatsDoc(text) {
  if (!text) return null;
  try {
    const doc = JSON.parse(text);
    return doc && doc.schema === 1 && Number.isFinite(doc.level) && t(doc.asOf) != null ? doc : null;
  } catch { return null; }
}

/** Which snapshot to read: the file while fresh, else the board's. {snap, from: "file"|"board", fileAsOf} */
export function pickStats(file, board, now) {
  const age = file ? t(now) - t(file.asOf) : Infinity;
  if (file && age >= 0 && age <= STALE_MS) return { snap: file, from: "file", fileAsOf: file.asOf };
  return { snap: board, from: "board", fileAsOf: file ? file.asOf : null };
}

/**
 * The note, or null when there's nothing to welcome back from (first visit, or a short gap).
 * quests: normalized quests; history: finished tasks ({id, title, completedDate});
 * lastSeen: ISO time of the previous visit; stats: pickStats(); soonDays: how far ahead "closes" looks.
 * Returns {lines, source}: lines for Joy's box, source for the small print under it.
 */
export function welcomeBack({ quests = [], history = [], lastSeen, now, stats, soonDays = 2 }) {
  const since = t(lastSeen), at = t(now);
  if (since == null || at == null || at - since < AWAY_MS) return null;
  const sinceDay = localDay(lastSeen), today = localDay(now);

  // Finished: tasks by day (history has no time, so the day of the last visit counts in full), quests by time.
  const tasks = history.filter((h) => h.completedDate && h.completedDate >= sinceDay);
  const turnedIn = quests.filter((q) => q.status === "done" && t(q.completed) > since);
  const finished = [];
  if (tasks.length) finished.push(N(tasks.length, "task") + " finished");
  if (turnedIn.length) finished.push(N(turnedIn.length, "quest") + " turned in" + (turnedIn.length === 1 ? ` (“${turnedIn[0].title}”)` : ""));
  const lines = [`Welcome back. Since ${dayLabel(sinceDay)}: ${finished.length ? finished.join(", ") : "nothing finished"}.`];

  // Waiting: what's on the board and on the go, and what closes soon. Posted since the last visit is "new".
  const posted = quests.filter((q) => q.status === "posted");
  const fresh = posted.filter((q) => t(q.posted) > since);
  const accepted = quests.filter((q) => q.status === "accepted");
  const waiting = [];
  if (accepted.length) waiting.push(N(accepted.length, "quest") + " accepted");
  if (posted.length) waiting.push(`${posted.length} on the board${fresh.length ? ` (${fresh.length} new)` : ""}`);
  const soon = new Date(Date.parse(`${today}T12:00:00Z`) + soonDays * 864e5).toISOString().slice(0, 10);
  const closing = [...accepted, ...posted].filter((q) => q.expires && q.expires >= today && q.expires <= soon)
    .sort((a, b) => a.expires.localeCompare(b.expires));
  if (waiting.length || closing.length) {
    const close = closing.slice(0, 2).map((q) => `“${q.title}” closes ${q.expires === today ? "today" : dayLabel(q.expires)}`);
    lines.push(`Waiting: ${[waiting.join(", "), ...close].filter(Boolean).join(". ")}.`);
  } else lines.push("Nothing waiting on the board.");

  const snap = stats?.snap;
  if (snap && Number.isFinite(snap.level)) lines.push(`Level ${snap.level}${Number.isFinite(snap.xpToNext) ? `, ${snap.xpToNext} XP to the next` : ""}.`);

  const source = stats?.from === "file"
    ? `Stats as of ${timeLabel(stats.fileAsOf, now)}.`
    : stats?.fileAsOf ? `Read from the board just now (the stats file is from ${timeLabel(stats.fileAsOf, now)}).`
      : "Read from the board just now.";
  return { lines, source };
}
