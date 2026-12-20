// Undo and redo for a board: every change you make there is kept as "what the record was
// before, and what it became", grouped into one step per action (moving three pins is one
// undo, not three). Undo puts the old versions back; a record that didn't exist before is
// removed again, and one that was removed comes back.
//
// It never undoes over someone else's work: if a record has changed since (another device,
// a routine, the sync), that record is left alone and the step says so. It lives in memory
// only — leaving the board forgets it, as in any whiteboard.
//
// Pure logic: the caller passes in how to read, put and remove records.

const strip = (r) => (r ? structuredClone({ ...r, _sync: undefined }) : null);
// Whether two copies of a record say the same thing. Bookkeeping is left out: the revision
// counter and sync state change when sync re-saves a record, and `updated` has one-second
// steps, so neither tells "someone changed it" from "it was saved again".
const BOOKKEEPING = new Set(["_rev", "_sync", "updated", "deleted"]);
const content = (r) => JSON.stringify(Object.keys(r).filter((k) => !BOOKKEEPING.has(k) && r[k] !== undefined).sort().map((k) => [k, r[k]]));
const sameVersion = (a, b) => content(a) === content(b);

export function createHistory({ limit = 100, groupMs = 400, clock = () => Date.now() } = {}) {
  const undos = [];
  const redos = [];
  let open = null; // the step still collecting changes
  let lastAt = 0;
  let paused = 0; // while undoing or redoing, changes aren't recorded as new steps

  const current = () => {
    const t = clock();
    if (!open || t - lastAt > groupMs) {
      open = { changes: new Map(), label: "" };
      undos.push(open);
      if (undos.length > limit) undos.shift();
      redos.length = 0;
    }
    lastAt = t;
    return open;
  };

  return {
    /** Note a change: the record before (null if new) and after (null if removed). */
    record(id, before, after, label) {
      if (paused) return;
      const step = current();
      if (label && !step.label) step.label = label;
      const had = step.changes.get(id);
      // Within one step the first "before" and the last "after" are what count.
      step.changes.set(id, { id, before: had ? had.before : strip(before), after: strip(after) });
    },
    /** Close the step now, so the next change starts a new one. */
    cut() { open = null; },
    canUndo: () => undos.some((s) => s.changes.size),
    canRedo: () => redos.length > 0,
    async undo(io) { return move(undos, redos, io, "before", "after"); },
    async redo(io) { return move(redos, undos, io, "after", "before"); },
    get size() { return undos.filter((s) => s.changes.size).length; },
  };

  // Take the newest step off one stack, apply its `to` side, and push it on the other.
  async function move(from, to, io, want, was) {
    open = null;
    let step = from.pop();
    while (step && !step.changes.size) step = from.pop();
    if (!step) return null;
    const skipped = [];
    paused++;
    try {
      for (const c of [...step.changes.values()].reverse()) {
        const now = io.get(c.id);
        const expected = c[was];
        // Someone else changed it since: leave theirs.
        const same = expected ? !!now && !now.deleted && sameVersion(now, expected) : !now || now.deleted;
        if (!same) { skipped.push(c.id); continue; }
        const target = c[want];
        if (target) await io.put({ ...target, _rev: undefined, updated: io.now() });
        else await io.remove(c.id);
      }
    } finally { paused--; }
    // What was put back has a new `updated`. Every step that remembers the old version of
    // that record (this one, and the older steps it sits on) now compares against the new one,
    // so undoing twice in a row doesn't mistake its own work for someone else's.
    for (const c of step.changes.values()) {
      const now = io.get(c.id);
      const old = c[want];
      if (!old || !now || skipped.includes(c.id)) continue;
      const fresh = strip(now);
      for (const st of [...undos, ...redos, step]) {
        const other = st.changes.get(c.id);
        if (!other) continue;
        for (const side of ["before", "after"]) if (other[side] && sameVersion(other[side], old)) other[side] = fresh;
      }
    }
    to.push(step);
    return { label: step.label, count: step.changes.size, skipped };
  }
}
