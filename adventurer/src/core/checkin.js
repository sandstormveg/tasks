// Automatic check-ins (Android app): the phone watches each quest place still to visit
// and notes when Silica gets there, even with the app closed. This file is the pure part:
// which places to watch, and how a reached place is credited when the app next opens.
// Only quest places (public spots) go to the phone, never Silica's position.

import { hasObjectives, isDone, markDone, ready } from "./objectives.js";
import { complete } from "./quests.js";

/** Places to watch: [{key, lat, lng, radius, place, title}] for accepted quests with a check-in still to do. */
export function checkinTargets(quests) {
  const out = [];
  const add = (key, t, place, title) => {
    if (!Number.isFinite(t?.lat) || !Number.isFinite(t?.lng)) return;
    out.push({ key, lat: t.lat, lng: t.lng, radius: Math.max(Number(t.radius) || 60, 100), place: place || "the marked spot", title });
  };
  for (const q of quests) {
    if (q.status !== "accepted") continue;
    if (hasObjectives(q)) {
      for (const o of q.objectives) if (o.link?.system === "gps" && !isDone(q, o)) add(`${q.id}#${o.id}`, o.link.target, o.link.target.place || o.text, q.title);
    } else if (q.proof?.type === "gps") add(q.id, q.proof.target, q.proof.target?.place, q.title);
  }
  return out.slice(0, 95); // Android allows 100 geofences per app
}

/**
 * Credits places reached: {key, at}. A check-in objective ticks (by "auto", via the phone);
 * a plain check-in quest is turned in with gps proof. Returns the quests that changed.
 */
export function applyHits(quests, hits) {
  const byId = new Map(quests.map((q) => [q.id, q]));
  const changed = new Map();
  for (const h of hits || []) {
    const [id, objId] = String(h.key || "").split("#");
    const q = changed.get(id) || byId.get(id);
    if (!q || q.status !== "accepted") continue;
    if (objId) {
      const o = (q.objectives || []).find((x) => x.id === objId);
      if (!o || isDone(q, o)) continue;
      const next = markDone(q, objId, { at: h.at });
      next.progress[objId] = { ...next.progress[objId], by: "auto", via: "phone" };
      changed.set(id, next);
    } else if (!hasObjectives(q) && q.proof?.type === "gps") {
      changed.set(id, complete(q, { proofType: "gps", evidence: { auto: true }, at: h.at }));
    }
  }
  return [...changed.values()];
}

export const nowReady = (before, after) => hasObjectives(after) && ready(after) && !ready(before);
