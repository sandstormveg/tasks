// Joy's suggestion inbox (tasks-data/joy-inbox/<id>.json), shared with desktop Joy's Studio.
// Desktop Joy writes suggestions; the app may only turn a pending one into approved or denied.
// Desktop Joy then starts approved ones when it's free. Pure, so the rules are testable.

export const INBOX_NAME = /^\d{8}-\d{6}-[0-9a-f]{8}\.json$/;
export const DECISIONS = ["approved", "denied"];

/** The decided copy of a pending item, or null if it can't be decided (already decided, bad status). */
export function decideItem(item, status, now = new Date()) {
  if (!item || item.status !== "pending" || !DECISIONS.includes(status)) return null;
  return { ...item, status, decidedAt: now.toISOString().slice(0, 19), decidedBy: "phone" };
}

/** Pending first (newest first), then anything decided in the last day; older decided ones drop off. */
export function visibleItems(items, now = new Date()) {
  const day = 864e5;
  const recent = (i) => now - Date.parse(i.decidedAt || i.startedAt || i.created) < day;
  const byNew = (a, b) => String(b.id).localeCompare(String(a.id));
  return [
    ...items.filter((i) => i.status === "pending").sort(byNew),
    ...items.filter((i) => i.status !== "pending" && recent(i)).sort(byNew),
  ];
}
