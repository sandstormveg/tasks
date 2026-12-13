// The status screen's maths: where a value sits in a population (percentile),
// what tier that earns, and the XP, level and guild rank built from evidence —
// finished quests and finished tasks. Pure; the data lives in norms.js.
//
// The XP is reflexive: it only comes from things that happened (a turned-in
// quest, a completed task), and verified proof pays more than your word. A
// measurement you type in moves a tier but never pays XP, so tiers say where
// you are and XP says what you've done.
//
// Missing is not zero: an attribute with no measurement and no evidence shows
// as unranked, never as F.

import { METRICS, ATTRIBUTES } from "./norms.js";
import { localDay } from "./quests.js";
import { vitFromSteps, activeMinutesFromSteps } from "./steps.js";
import { sha256, canonical } from "./sha256.js";
import * as PERMIT from "./permit.js";

export const TIERS = [
  { id: "F", min: 0, label: "Unawakened" },
  { id: "E", min: 10, label: "Novice" },
  { id: "D", min: 30, label: "Apprentice" },
  { id: "C", min: 50, label: "Adept" },
  { id: "B", min: 70, label: "Veteran" },
  { id: "A", min: 85, label: "Elite" },
  { id: "S", min: 95, label: "Hero" },
  { id: "SS", min: 99, label: "Legend" },
];

/** GeoGuild's guild ranks, by total XP. */
export const RANKS = [
  { id: "E", title: "Novice Pathfinder", min: 0 },
  { id: "D", title: "Iron Wayfarer", min: 200 },
  { id: "C", title: "Bronze Vanguard", min: 600 },
  { id: "B", title: "Silver Scoutmaster", min: 1400 },
  { id: "A", title: "Golden Sovereign", min: 2800 },
  { id: "S", title: "Mythic Vanguard", min: 5000 },
];

/** XP for a finished task, by the tracker's own record. */
export const TASK_XP = 15;

export function percentile(value, cdf) {
  if (!Number.isFinite(value) || !cdf.length) return null;
  if (value <= cdf[0][0]) return cdf[0][1];
  for (let i = 1; i < cdf.length; i++) {
    const [x1, p1] = cdf[i];
    if (value <= x1) {
      const [x0, p0] = cdf[i - 1];
      return x1 === x0 ? p1 : p0 + ((value - x0) / (x1 - x0)) * (p1 - p0);
    }
  }
  return cdf[cdf.length - 1][1];
}

/** The value at a percentile: how far to the next tier. */
export function valueAt(p, cdf) {
  if (p <= cdf[0][1]) return cdf[0][0];
  for (let i = 1; i < cdf.length; i++) {
    const [x1, p1] = cdf[i];
    if (p <= p1) {
      const [x0, p0] = cdf[i - 1];
      return p1 === p0 ? x1 : x0 + ((p - p0) / (p1 - p0)) * (x1 - x0);
    }
  }
  return cdf[cdf.length - 1][0];
}

export function tierOf(p) {
  if (p == null) return null;
  let t = TIERS[0];
  for (const x of TIERS) if (p >= x.min) t = x;
  return t;
}

export function nextTier(t) {
  const i = TIERS.findIndex((x) => x.id === t?.id);
  return i >= 0 && i < TIERS.length - 1 ? TIERS[i + 1] : null;
}

// Levels: quick at first, then each a little dearer — +40 XP a level (60, 100, 140…), so the
// first few come from a quest or two and Lv 20 takes months. Steady growth, never a wall.
export const levelNeed = (level) => 20 + 40 * level;
/** An attribute's own level, from the XP earned in it: the same shape, cheaper (15, 25, 35…). */
export const attrNeed = (level) => 5 + 10 * level;
export const LEVEL_NOTE = "Levels come quick at first, then each costs a bit more: 60 XP to Lv 2, then +40 XP a level (attributes: 15, then +10). Tiers are separate: where you stand against people your age.";

function climb(xp, need) {
  let level = 1, floor = 0;
  while (xp >= floor + need(level)) { floor += need(level); level++; }
  return { level, into: xp - floor, need: need(level) };
}
export const levelOf = (xp) => climb(xp, levelNeed);
export const attrLevel = (xp) => climb(xp, attrNeed);

export function rankOf(xp) {
  let r = RANKS[0];
  for (const x of RANKS) if (xp >= x.min) r = x;
  const next = RANKS[RANKS.indexOf(r) + 1] || null;
  return { ...r, next };
}

/** The finished-task history from both repos, deduped by id. */
export function tasksPerWeek(history, today, weeks = 8) {
  const from = new Date(Date.parse(today) - weeks * 7 * 864e5).toISOString().slice(0, 10);
  const n = new Set(history.filter((h) => (h.completedDate || "") >= from && (h.completedDate || "") <= today).map((h) => h.id)).size;
  return n / weeks;
}

/** Sum of attribute weight over finished quests that lean on it. */
function questWeight(quests, attr) {
  return quests.filter((q) => q.status === "done").reduce((s, q) => s + (Number(q.attributes?.[attr]) || 0), 0);
}

/**
 * Every attribute's current value, percentile and tier.
 * `measurements`: [{metric, value, date}] typed in or verified (latest wins, except
 * pushups where the best verified set within a year counts).
 * `stepsDays`: the watch's daily totals; each 1000 steps is one VIT point of XP,
 * added on top of the quest XP, while the value/tier still comes from active minutes.
 */
export function attributeStats({ quests = [], history = [], measurements = [], profile = {}, today, stepsDays = {} }) {
  const done = quests.filter((q) => q.status === "done");
  const latest = (metric) => measurements.filter((m) => m.metric === metric).sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
  const yearAgo = new Date(Date.parse(today) - 365 * 864e5).toISOString().slice(0, 10);
  const derived = {
    pushups: () => {
      const reps = done.filter((q) => q.evidence?.type === "reps" && q.evidence.exercise === "pushup" && (q.completed || "") >= yearAgo).map((q) => q.evidence.reps || 0);
      // A push-up quest turned in without the camera is your word for the set, like a typed measurement.
      const word = done.filter((q) => q.evidence?.type !== "reps" && q.proof?.type === "reps" && q.proof.exercise === "pushup" && (q.completed || "") >= yearAgo).map((q) => Number(q.proof.count) || 0);
      const typed = [...measurements.filter((m) => m.metric === "pushups" && (m.date || "") >= yearAgo).map((m) => m.value), ...word];
      const all = [...reps, ...typed];
      return all.length ? { value: Math.max(...all), from: reps.length && Math.max(...reps) >= Math.max(...typed, 0) ? "verified" : "typed" } : null;
    },
    places: () => {
      const n = new Set(done.filter((q) => q.evidence?.type === "gps").map((q) => q.id)).size;
      return n ? { value: n, from: "quests" } : null;
    },
    reflections: () => { const v = questWeight(quests, "wis"); return v ? { value: v, from: "quests" } : null; },
    // Minutes of watch workouts and tracked jogs in the last 7 days (the endurance mission itself isn't counted twice),
    // or the week's steps turned into brisk minutes, whichever is more (a jog's steps are in both, so never add them).
    activeMinutes: () => {
      const weekAgo = new Date(Date.parse(today) - 7 * 864e5).toISOString().slice(0, 10);
      const mins = done.filter((q) => q.evidence?.type === "jog" && q.origin !== "endurance" && localDay(q.evidence.started || q.completed) > weekAgo)
        .reduce((s, q) => s + (Number(q.evidence.minutes) || 0), 0);
      const fromSteps = activeMinutesFromSteps(stepsDays, today);
      const typed = latest("activeMinutes");
      const recentTyped = typed && (typed.date || "") > weekAgo ? Number(typed.value) || 0 : null;
      const best = [[mins || null, "workouts"], [recentTyped, "typed"], [fromSteps, "steps"]]
        .filter(([v]) => v != null).sort((x, y) => y[0] - x[0])[0];
      return best ? { value: Math.round(best[0]), from: best[1], ...(best[1] === "typed" ? { date: typed.date } : {}) } : null;
    },
    learning: () => {
      const v = questWeight(quests, "int") + (Number(latest("books")?.value) || 0);
      return v ? { value: Math.round(v * 10) / 10, from: "quests" } : null;
    },
    social: () => { const v = questWeight(quests, "cha"); return v ? { value: v, from: "quests" } : null; },
    tasksPerWeek: () => (history.length ? { value: Math.round(tasksPerWeek(history, today) * 10) / 10, from: "tasks" } : null),
  };
  const stepPoints = vitFromSteps(stepsDays).total;
  return ATTRIBUTES.map((a0) => {
    // INT uses books read once you've entered some; until then, the guild's learning ladder.
    const a = a0.id === "int" && !latest("books") ? { ...a0, metric: "learning" } : a0;
    const m = METRICS[a.metric];
    const cdf = m.cdf(profile);
    const got = derived[a.metric]?.() || (latest(a.metric) ? { value: latest(a.metric).value, from: "typed", date: latest(a.metric).date } : null);
    const p = got ? percentile(got.value, cdf) : null;
    const tier = tierOf(p);
    const nt = nextTier(tier);
    const xp = Math.round(done.reduce((s, q) => s + (q.xp || 0) * (Number(q.attributes?.[a.id]) || 0), 0)) + (a.id === "vit" ? stepPoints : 0);
    return {
      ...a, metric: a.metric, xp, level: attrLevel(xp), unit: m.unit, scale: m.scale, cdf,
      value: got?.value ?? null, from: got?.from ?? null, percentile: p == null ? null : Math.round(p * 10) / 10,
      tier, next: nt, toNext: nt && got ? Math.max(0, Math.ceil(valueAt(nt.min, cdf) - got.value)) : null,
    };
  });
}

/** What a turn-in did to each attribute: XP earned there, and any tier change. For the turn-in toast. */
export function attributeGains(before, after) {
  return after.map((a) => {
    const b = before.find((x) => x.id === a.id) || {};
    return { id: a.id, name: a.name, xp: (a.xp || 0) - (b.xp || 0), from: b.tier?.id || null, to: a.tier?.id || null };
  }).filter((g) => g.xp > 0 || g.from !== g.to);
}

/** Total XP from evidence only. */
export function totalXp({ quests = [], history = [] }) {
  const q = quests.filter((x) => x.status === "done").reduce((s, x) => s + (x.xp || 0), 0);
  return q + new Set(history.map((h) => h.id)).size * TASK_XP;
}

/** Days in a row (ending today or yesterday) with a quest turned in or a task finished. */
export function streak({ quests = [], history = [], today }) {
  const days = new Set([
    ...quests.filter((q) => q.status === "done" && q.completed).map((q) => localDay(q.completed)),
    ...history.map((h) => h.completedDate).filter(Boolean),
  ]);
  let d = new Date(today + "T12:00:00Z");
  if (!days.has(today)) d = new Date(d - 864e5);
  let n = 0;
  while (days.has(d.toISOString().slice(0, 10))) { n++; d = new Date(d - 864e5); }
  return n;
}

/**
 * Where an attribute sits on the radar (0–100). Ranked: its percentile, or its level's
 * share if that's higher, so a high level never draws as a dent. Unranked but with XP:
 * plotted by level alone (marked hollow). No XP and no rank: the centre.
 */
export function radarPoint(a) {
  const byLevel = a?.xp > 0 ? Math.min(100, (a.level?.level || 1) * 10) : 0;
  if (a?.percentile != null) return { value: Math.max(a.percentile, byLevel), ranked: true };
  return { value: byLevel, ranked: false };
}

// ---------- the shared stats snapshot (schema 1) ----------
// One pure summary the card, the watch, the cube and the game all read; tools/stats.mjs is the
// only writer of guild/stats.json. Rank, class, titles and epithets come from core/permit.js.

const ATTR_KEYS = ["str", "vit", "agi", "int", "wis", "cha", "wil"];
const FIELD_PROOFS = new Set(["gps", "jog"]);

/** "2026-W48" for a YYYY-MM-DD day (ISO 8601 week). */
export function isoWeek(day) {
  const d = new Date(`${String(day).slice(0, 10)}T00:00:00Z`);
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const y = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(y, 0, 1)) / 864e5 + 1) / 7);
  return `${y}-W${String(week).padStart(2, "0")}`;
}

/**
 * Chains of quests: STUB. The quest format has no chain concept yet, so this is always 0
 * (and so is chainAttrs), which holds ranks C and up at D until chains exist. Replace here.
 */
export function questChains(/* quests */) { return { chainsDone: 0, chainAttrs: 0 }; }

/** Trial quest the traveller picked for rank A: STUB, no trial concept in the quest format yet. */
export function trialDone(/* quests */) { return false; }

/** A quest's XP split across its attribute weights (weights sum to its XP). */
export function splitXp(q) {
  const w = Object.entries(q.attributes || {}).filter(([k, v]) => ATTR_KEYS.includes(k) && Number(v) > 0);
  const sum = w.reduce((s, [, v]) => s + Number(v), 0);
  return sum ? Object.fromEntries(w.map(([k, v]) => [k, ((q.xp || 0) * Number(v)) / sum])) : {};
}

const zeroAttr = () => Object.fromEntries(ATTR_KEYS.map((k) => [k, 0]));
const roundAttr = (a) => Object.fromEntries(ATTR_KEYS.map((k) => [k, Math.round(a[k] || 0)]));

/** The day a running count first reached each threshold: {threshold: day}. Days must be sorted. */
function reached(days, thresholds) {
  const out = {};
  for (const t of thresholds) if (days.length >= t) out[t] = days[t - 1];
  return out;
}

/** Longest run of consecutive days, and the day each threshold run length was first reached. */
function bestStreak(daySet, thresholds) {
  const days = [...daySet].sort();
  let best = 0, run = 0, prev = null;
  const on = {};
  for (const d of days) {
    run = prev && Date.parse(d) - Date.parse(prev) === 864e5 ? run + 1 : 1;
    prev = d;
    if (run > best) best = run;
    for (const t of thresholds) if (run >= t && !on[t]) on[t] = d;
  }
  return { best, on };
}

/**
 * The snapshot. `now` is an ISO time; everything date-based uses its local day.
 * xp/level are the app's total (done-quest XP + 15 per finished task); attr sums only done-quest XP split by attribute weights.
 */
export function snapshot(quests = [], history = [], now = new Date().toISOString()) {
  const today = localDay(now);
  const done = quests.filter((q) => q.status === "done");
  const xp = totalXp({ quests, history });
  const lv = levelOf(xp);
  const attr = zeroAttr();
  for (const q of done) for (const [k, v] of Object.entries(splitXp(q))) attr[k] += v;

  // The last 12 ISO weeks, oldest first.
  const weeks = {};
  for (let i = 11; i >= 0; i--) weeks[isoWeek(new Date(Date.parse(`${today}T12:00:00Z`) - i * 7 * 864e5).toISOString())] = { xp: 0, done: 0, attr: zeroAttr() };
  for (const q of done) {
    const w = weeks[isoWeek(localDay(q.completed || q.accepted || q.posted))];
    if (!w) continue;
    w.xp += q.xp || 0; w.done += 1;
    for (const [k, v] of Object.entries(splitXp(q))) w.attr[k] += v;
  }
  for (const w of Object.values(weeks)) w.attr = roundAttr(w.attr);

  const doneDay = (q) => localDay(q.completed || q.accepted || q.posted);
  const field = done.filter((q) => FIELD_PROOFS.has(q.evidence?.type)).map(doneDay).filter(Boolean).sort();
  const late = done.filter((q) => q.completed && new Date(q.completed).getHours() >= 20).map(doneDay).sort();
  const activeDays = new Set([...done.map(doneDay), ...history.map((h) => h.completedDate)].filter(Boolean));
  const streakOn = bestStreak(activeDays, [...new Set(PERMIT.EPITHETS.filter((e) => e.stat === "bestStreak").map((e) => e.at))]);
  const at = (stat) => [...new Set(PERMIT.EPITHETS.filter((e) => e.stat === stat).map((e) => e.at))];
  const first = done.map(doneDay).filter(Boolean).sort()[0];
  const deeds = {
    questsDone: done.length,
    ...questChains(quests),
    trialDone: trialDone(quests),
    streakDays: streak({ quests, history, today }),
    bestStreak: streakOn.best,
    fieldQuests: field.length,
    lateQuests: late.length,
    firstQuest: first ? first.slice(0, 7) : null,
    reachedOn: { fieldQuests: reached(field, at("fieldQuests")), lateQuests: reached(late, at("lateQuests")), bestStreak: streakOn.on },
  };
  const open = quests.filter((q) => q.status === "accepted").sort((a, b) => String(b.accepted || "").localeCompare(String(a.accepted || "")))[0];
  const inputs = {
    day: today,
    quests: quests.map((q) => ({ id: q.id, status: q.status, xp: q.xp, attributes: q.attributes, completed: q.completed, accepted: q.accepted, posted: q.posted, evidence: q.evidence?.type, title: q.title })).sort((a, b) => a.id.localeCompare(b.id)),
    history: history.map((h) => ({ id: h.id, completedDate: h.completedDate })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
  };
  const roundedAttr = roundAttr(attr);
  const base = { schema: 1, asOf: now, hash: sha256(canonical(inputs)), level: lv.level, xp, xpToNext: lv.need - lv.into, attr: roundedAttr, weeks, deeds };
  return { ...base, ...PERMIT.permitOfSnapshot({ level: lv.level, deeds, asOf: today }, roundedAttr), quest: open ? open.title : null };
}
