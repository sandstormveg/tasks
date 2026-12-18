// Commissions (18 Dec 2026, with aworlddirector): quest proposals for Another World, bought with XP. Buying one
// tells the game's director "build this one next"; once built it goes on the Guild notice board in the game.
// The game publishes the proposals (tasks-data anotherworld/commissions.json, schema 1, read-only here) and the app
// commissions one by appending a line to the shared ledger/xp_spent.jsonl with ware "commission:<id>", the same
// ledger and wallet as the Broker's stall. Contract: Design/commission_interface.md in the game's repo. Pure.

const ID = /^[a-z0-9_]{2,40}$/;
const STATUS = new Set(["open", "commissioned", "built"]);
const SIZE = { short: "A short job", standard: "An evening's quest", grand: "A grand quest" };
export const PREFIX = "commission:";

/** The game's proposals, validated: [{id, title, giver, kind, size, sizeLabel, xp, pitch, status}]. Unknown schema → none. */
export function parseCommissions(json) {
  if (!json || json.schema !== 1 || !Array.isArray(json.proposals)) return [];
  const seen = new Set();
  return json.proposals.filter((p) => p && ID.test(p.id) && !seen.has(p.id) && seen.add(p.id) && typeof p.title === "string"
      && typeof p.pitch === "string" && Number.isInteger(p.xp) && p.xp > 0)
    .map((p) => ({ id: p.id, title: p.title.slice(0, 80), giver: typeof p.giver === "string" ? p.giver.slice(0, 40) : "",
      kind: typeof p.kind === "string" ? p.kind.slice(0, 24) : "", size: SIZE[p.size] ? p.size : "",
      sizeLabel: SIZE[p.size] || "", xp: p.xp, pitch: p.pitch.slice(0, 240), status: STATUS.has(p.status) ? p.status : "open" }));
}

/** Is this ledger row a commission? */
export const isCommission = (row) => typeof row?.ware === "string" && row.ware.startsWith(PREFIX);

/** Can this proposal be commissioned now? {ok, why}. The ledger is checked as well as the game's status, so a
 *  commission made here counts before the game has caught up. */
export function canCommission(p, { purse, rows = [] }) {
  if (p.status === "built") return { ok: false, why: "On the notice board" };
  if (p.status === "commissioned" || rows.some((r) => r.ware === PREFIX + p.id)) return { ok: false, why: "Being built" };
  if (purse < p.xp) return { ok: false, why: `Needs ${p.xp - purse} more XP` };
  return { ok: true, why: "" };
}

/** The ledger line for a commission made here. `rand` is 4 lowercase letters/digits. */
export function commissionRow(p, now, rand) {
  const stamp = now.replace(/[-:T]/g, "").slice(0, 14);
  return { id: `adventurer-${stamp}-${rand}`, at: now, surface: "adventurer", ware: PREFIX + p.id, xp: p.xp, note: p.title };
}
