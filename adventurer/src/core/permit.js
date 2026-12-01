// The Guild Adventurer Permit: rank, class, title and epithet, all worked out from one
// stats snapshot (core/stats.js `snapshot`). The card, and later the watch, the cube and
// the game, read the same result instead of recomputing it. Pure and deterministic.
// The holder's name is a device setting (Settings › Guild card), never in code or synced files.
//
// Lore: the holder is a "traveller". Never "the Answer", chosen or summoned.
//
// Future: a Companion Permit (for assistants) lives in its own namespace, not here, and
// its XP never counts toward the traveller's rank.

export const PERMIT_ISSUER = "Guild Master Sentaur";
export const PERMIT_ISSUED_BY = "the Adventurer Guild, Sandstorm Chapter";
export const PERMIT_REGISTERED = "Registered at the Canal Hall";
export const HOLDER_NOUN = "traveller";
export const CARD_STYLES = [
  { id: "neon", label: "Neon (default)" },
  { id: "parchment", label: "Parchment" },
  { id: "pixel", label: "8-bit" },
];

export const ATTR_IDS = ["str", "vit", "agi", "int", "wis", "cha", "wil"];

// ---------- rank ----------

export const RANK_ORDER = ["F", "E", "D", "C", "B", "A", "S"];
export const SEAL_METAL = { F: "Copper", E: "Iron", D: "Bronze", C: "Silver", B: "Gold", A: "Mithril", S: "Adamant" };

/** Rank the level allows: F under 5, E 5–9, D 10–19, C 20–29, B 30–44, A 45–59, S 60+. */
export function permitRank(level) {
  const lv = Number(level) || 0;
  if (lv >= 60) return "S";
  if (lv >= 45) return "A";
  if (lv >= 30) return "B";
  if (lv >= 20) return "C";
  if (lv >= 10) return "D";
  if (lv >= 5) return "E";
  return "F";
}

const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 864e5);

/**
 * Deeds each rank from C up asks for, besides the level. Each returns what's still
 * missing ("" when met). Ranks are cumulative: B also needs C's deed, and so on.
 */
export const DEED_GATES = {
  C: (d) => ((d.chainsDone || 0) >= 1 ? "" : "quest chain pending"),
  B: (d) => ((d.chainsDone || 0) >= 3 && (d.chainAttrs || 0) >= 2 ? "" : "chains pending"),
  A: (d) => (d.trialDone ? "" : "trial pending"),
  S: (d, asOf) => (d.firstQuest && asOf && daysBetween(`${d.firstQuest}-01`, asOf) >= 365 ? "" : "a year since certification pending"),
};

/**
 * {letter, metal, eligible, pending, trialPending}. If the level allows a rank whose deed
 * isn't met, the permit shows the highest rank that is met, and `eligible`/`pending` carry
 * a quiet note ("Eligible for C: quest chain pending"). Never a nag, never a demotion for time.
 */
export function rankOf(level, deeds = {}, asOf = "") {
  const byLevel = permitRank(level);
  let letter = "D", eligible = null, pending = "";
  if (RANK_ORDER.indexOf(byLevel) <= RANK_ORDER.indexOf("D")) letter = byLevel;
  else {
    for (const r of RANK_ORDER.slice(3, RANK_ORDER.indexOf(byLevel) + 1)) {
      const miss = DEED_GATES[r](deeds, asOf);
      if (miss) { eligible = r; pending = miss; break; }
      letter = r;
    }
  }
  return { letter, metal: SEAL_METAL[letter], eligible, pending, trialPending: pending === "trial pending" };
}

// ---------- class ----------

export const CLASS_NAMES = { str: "Vanguard", vit: "Warden", agi: "Skirmisher", int: "Scholar", wis: "Seer", cha: "Envoy", wil: "Ironheart" };

/**
 * One class from the attribute with the most XP, or two ("Seer-Skirmisher") when the
 * runner-up is within 10% of the top. [] when no attribute has XP yet.
 */
export function classOf(attr = {}) {
  const ranked = ATTR_IDS.map((id) => [id, Number(attr[id]) || 0]).filter(([, xp]) => xp > 0)
    .sort((a, b) => b[1] - a[1] || ATTR_IDS.indexOf(a[0]) - ATTR_IDS.indexOf(b[0]));
  if (!ranked.length) return [];
  const [top, second] = ranked;
  return second && second[1] >= top[1] * 0.9 ? [CLASS_NAMES[top[0]], CLASS_NAMES[second[0]]] : [CLASS_NAMES[top[0]]];
}

// ---------- titles ----------

export const TITLE_TIERS = [25, 150, 600];
// Title names, three per attribute, lightly encoded so they stay a surprise when reading the code.
// Spoiler rule: only titles already earned are ever shown (no previews, no locked names).
const TITLE_DATA = "eyJzdHIiOlsiU3Ryb25nIEJhY2siLCJIYW5kcyBsaWtlIGEgRG9ja2hhbmQiLCJDYXJyaWVzIHRoZSBRdWF5Il0sInZpdCI6WyJVcCB3aXRoIHRoZSBMYW1wbGlnaHRlcnMiLCJEb2Vzbid0IFRpcmUiLCJXYWxrcyBUaHJvdWdoIFdlYXRoZXIiXSwiYWdpIjpbIlF1aWNrIG9uIHRoZSBTdGVwcyIsIkNhbmFsIFN3aWZ0IiwiQmVmb3JlIHRoZSBOZXdzIl0sImludCI6WyJVbnRhbmdsZXIiLCJSZWFkcyB0aGUgV3JhY2siLCJLbm90LUJyZWFrZXIiXSwid2lzIjpbIlNpdHMgd2l0aCBRdWVzdGlvbnMiLCJMaXN0ZW5zIEZpcnN0IiwiUXVpZXQgTGFudGVybiJdLCJjaGEiOlsiS25vd24gYXQgdGhlIFN0YWxscyIsIk1ha2VzIFN0cmFuZ2VycyBGcmllbmRzIiwiVm9pY2Ugb2YgdGhlIFBsYXphIl0sIndpbCI6WyJLZXB0IEF0IEl0IiwiU3R1YmJvcm4gYXMgdGhlIFRpZGUiLCJVbmJlbmRpbmcgUmVlZCJdfQ==";
export const TITLE_NAMES = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(TITLE_DATA), (c) => c.charCodeAt(0))));

/** Every title earned, best first: {attr, tier (1–3), title, xp}. Titles never decay. */
export function titlesOf(attr = {}) {
  const out = [];
  for (const id of ATTR_IDS) {
    const xp = Number(attr[id]) || 0;
    const tier = TITLE_TIERS.filter((t) => xp >= t).length;
    if (tier) out.push({ attr: id, tier, title: TITLE_NAMES[id][tier - 1], xp });
  }
  return out.sort((a, b) => b.tier - a.tier || b.xp - a.xp || ATTR_IDS.indexOf(a.attr) - ATTR_IDS.indexOf(b.attr));
}

// ---------- epithets ----------

/**
 * Epithets come from patterns in what was done, never chosen and never negative.
 * `stat` names a counter in snapshot.deeds; snapshot.deeds.reachedOn[stat][at] is the day it got there.
 */
export const EPITHETS = [
  { id: "long-road", name: "of the Long Road", stat: "fieldQuests", at: 10, why: "10 quests proved in the field (GPS or a tracked jog)" },
  { id: "unbroken", name: "the Unbroken", stat: "bestStreak", at: 14, why: "a 14-day streak" },
  { id: "lamplighter", name: "Lamplighter", stat: "lateQuests", at: 10, why: "10 quests turned in after 20:00" },
];

/** Earned epithets, oldest first, each with the day it was earned. The card shows the last. */
export function epithetsOf(deeds = {}) {
  const on = deeds.reachedOn || {};
  return EPITHETS.filter((e) => on[e.stat]?.[e.at]).map((e) => ({ id: e.id, name: e.name, why: e.why, on: on[e.stat][e.at] }))
    .sort((a, b) => a.on.localeCompare(b.on) || EPITHETS.findIndex((x) => x.id === a.id) - EPITHETS.findIndex((x) => x.id === b.id));
}

/** The permit part of a snapshot: rank, class, titles, epithets. */
export function permitOfSnapshot({ level, deeds, asOf }, attr) {
  return { rank: rankOf(level, deeds, asOf), class: classOf(attr), titles: titlesOf(attr), epithets: epithetsOf(deeds) };
}

// ---------- the card ----------

export const cardStyle = (s) => (CARD_STYLES.some((c) => c.id === s) ? s : "neon");

/** Up to two initials: first and last word ("Ada Byron King" → "AK"); "" for no name. */
export function initials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const first = [...words[0]][0], last = words.length > 1 ? [...words[words.length - 1]][0] : "";
  return (first + last).toUpperCase();
}

function hash(s) {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/** Sigil geometry for the portrait frame: star points, step, turn and ring count, stable per name. */
export function sigilOf(name) {
  const h = hash(String(name || "").trim().toLowerCase() || "adventurer");
  const points = 5 + (h % 4);
  let step = 2 + ((h >>> 3) % Math.max(1, Math.floor((points - 1) / 2)));
  if (gcd(points, step) !== 1) step = 2;
  if (gcd(points, step) !== 1) step = 1;
  return { points, step, turn: (h >>> 7) % 360, rings: 1 + ((h >>> 11) % 3) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Nov 2026" from "2026-11", an ISO date or a timestamp; null if there isn't one. */
export function monthYear(iso) {
  const m = /^(\d{4})-(\d{2})/.exec(String(iso || ""));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}

/**
 * What the card shows, read from a snapshot. `skills` (best first) is only the fallback
 * class while no attribute has XP yet.
 */
export function cardOf(snap, { name = "", skills = [] } = {}) {
  const top = skills.find((s) => s.level > 0) || null;
  const holder = String(name || "").trim();
  const title = snap.titles[0] || null;
  const epithet = snap.epithets[snap.epithets.length - 1] || null;
  return {
    rank: snap.rank.letter,
    metal: snap.rank.metal,
    eligible: snap.rank.eligible ? `Eligible for ${snap.rank.eligible}: ${snap.rank.pending}` : "",
    level: snap.level,
    name: holder,
    initials: initials(holder),
    className: snap.class.length ? snap.class.join("-") : top ? top.name : "Unclassed",
    classLevel: snap.class.length ? null : top ? top.level : null,
    title: title ? title.title : "",
    epithet: epithet ? epithet.name : "",
    titles: snap.titles,
    epithets: snap.epithets,
    issuedBy: PERMIT_ISSUED_BY,
    issuer: PERMIT_ISSUER,
    registered: PERMIT_REGISTERED,
    certified: monthYear(snap.deeds.firstQuest),
    cleared: snap.deeds.questsDone,
  };
}
