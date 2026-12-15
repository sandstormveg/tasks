// The Rift Cache (15 Dec 2026, JoyDot's design in tasks-data design/rift-cache/, contract agreed with AWorldDirector).
// One hand-authored cache at a time (rift/cache.json). The Guild only appends lines to rift/actions.jsonl:
// open | save | send. The game delivers a "send" once per cache + reward and lists every send id in
// ledger/parcels.json "delivered"; after the quest is answered in-game it writes anotherworld/curios.json.
// The first open is free: no XP, no ledger line. Pure, so it's tested in Node.

export const ACTIONS = ["open", "save", "send"];

export function parseCache(raw) {
  const c = raw && typeof raw === "object" ? raw : null;
  const r = c?.reward;
  if (!c || typeof c.id !== "string" || !r || typeof r.id !== "string" || typeof r.title !== "string") return null;
  const back = r.back && typeof r.back === "object" ? r.back : {};
  return { id: c.id, category: String(c.category || "Curio"), clue: String(c.clue || "Something is humming nearby."),
    reward: { id: r.id, title: r.title, quest: String(r.quest || ""), front: String(r.front || ""), lede: String(r.lede || ""),
      back: { claim: String(back.claim || ""), source: String(back.source || ""), caveat: String(back.caveat || ""), provenance: String(back.provenance || "") } } };
}

export function parseActions(text) {
  return String(text || "").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((r) => r && typeof r.id === "string" && ACTIONS.includes(r.action) && typeof r.cache === "string");
}

/** Where this cache stands: {opened, saved, sent, delivered, curio}. */
export function riftState(cache, rows, parcels, curios) {
  if (!cache) return null;
  const mine = rows.filter((r) => r.cache === cache.id);
  const has = (a) => mine.some((r) => r.action === a);
  const delivered = new Set(Array.isArray(parcels?.delivered) ? parcels.delivered : []);
  const curio = (Array.isArray(curios?.curios) ? curios.curios : []).find((c) => c && c.from === cache.id) || null;
  return { opened: has("open"), saved: has("save"), sent: has("send"),
    delivered: mine.some((r) => r.action === "send" && delivered.has(r.id)), curio };
}

export function actionRow(action, cache, when = new Date(), rand = "0000") {
  if (!ACTIONS.includes(action)) throw new Error("Unknown Rift action");
  const now = when instanceof Date ? when : new Date(when);   // ctx.now() gives an ISO string
  if (Number.isNaN(now.getTime())) throw new Error("Bad time for a Rift action");
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return { id: `adventurer-${stamp}-${rand}`, at: now.toISOString(), cache: cache.id, action, reward: cache.reward.id };
}

/** Append one line; returns the text unchanged if this action was already taken (open/save/send are once each). */
export function appendAction(text, row) {
  if (parseActions(text).some((r) => r.cache === row.cache && r.action === row.action)) return text;
  const base = String(text || "");
  return base + (base && !base.endsWith("\n") ? "\n" : "") + JSON.stringify(row) + "\n";
}

export const curioLine = (st) => !st ? "" : st.curio ? "Answered in Another World: on your shelf."
  : st.delivered ? "In your pack: ready to play in Another World. Hold the card and ask Marginalia." : st.sent ? "On its way: in your pack next time you play." : "";
