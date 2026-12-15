// The Broker (14 Dec 2026, with aworlddirector): a stall where XP is spent on wares for Another World.
// One wallet across the Guild app and the game: lifetime XP minus every spend in tasks-data's append-only
// ledger/xp_spent.jsonl (both surfaces append; a spend id never repeats, so a resumed spend can't charge twice).
// The weekly stall (broker/stall.json) is stocked by the guild master; the game reports owned wares
// (anotherworld/owned.json) and delivered parcels (ledger/parcels.json). Fixed prices, known contents:
// nothing random, no timers. Pure, so it's tested in Node.

const KINDS = new Set(["game", "curio"]);

/** Spend rows from the ledger text, first of each id only; bad lines are skipped. */
export function parseLedger(text = "") {
  const seen = new Set(), rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row.id !== "string" || !Number.isFinite(row.xp) || row.xp < 0 || seen.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return rows;
}

export const spent = (rows) => rows.reduce((s, r) => s + Math.round(r.xp), 0);

/** What's left to spend. Never below zero; lifetime XP and rank are never touched. */
export const wallet = (lifetime, rows) => Math.max(0, Math.round(lifetime || 0) - spent(rows));

/** The week's wares, validated: {id, name, kind, xp, line, art}. */
export function parseStall(json) {
  const wares = Array.isArray(json?.wares) ? json.wares : [];
  return {
    week: typeof json?.week === "string" ? json.week : "",
    wares: wares.filter((w) => w && /^[a-z0-9-]{1,40}$/.test(w.id) && typeof w.name === "string" && Number.isInteger(w.xp) && w.xp > 0)
      .map((w) => ({ id: w.id, name: w.name.slice(0, 60), kind: KINDS.has(w.kind) ? w.kind : "game", xp: w.xp,
        line: typeof w.line === "string" ? w.line.slice(0, 160) : "", art: typeof w.art === "string" ? w.art : "",
        coming: w.coming === true })),
  };
}

export const ownedIds = (json) => new Set((Array.isArray(json?.owned) ? json.owned : []).filter((x) => typeof x === "string"));
export const deliveredIds = (json) => new Set((Array.isArray(json?.delivered) ? json.delivered : []).filter((x) => typeof x === "string"));

/** Can this ware be bought now? {ok, why}. Owned or already bought (and not yet delivered) wares can't be. */
export function canBuy(ware, { purse, owned = new Set(), rows = [] }) {
  if (ware.coming) return { ok: false, why: "Coming soon" };
  if (owned.has(ware.id)) return { ok: false, why: "Owned" };
  if (rows.some((r) => r.ware === ware.id)) return { ok: false, why: "Bought" };
  if (purse < ware.xp) return { ok: false, why: `Needs ${ware.xp - purse} more XP` };
  return { ok: true, why: "" };
}

/** The ledger line for a purchase made here. `rand` is 4 lowercase letters/digits. */
export function spendRow(ware, now, rand) {
  const stamp = now.replace(/[-:T]/g, "").slice(0, 14);
  return { id: `adventurer-${stamp}-${rand}`, at: now, surface: "adventurer", ware: ware.id, xp: ware.xp, note: ware.name };
}

/** Append a row to the ledger text (one JSON object per line, newline-terminated). */
export function appendRow(text, row) {
  const base = String(text || "");
  return base + (base && !base.endsWith("\n") ? "\n" : "") + JSON.stringify(row) + "\n";
}

/** A purchase's parcel, as the stall shows it. */
export function parcelState(row, delivered) {
  return delivered.has(row.id) ? "Waiting on Joy's letter tray in Another World" : "On its way: at Joy's desk next time you play";
}
