// Project boards: a corkboard tied to one or more repositories, where everyone working on the project
// (you and every agent) sees the same four columns:
//
//   Planned      what's coming: notes you or agents add (`research.mjs plan`), never touched by sync
//   In progress  pull requests being built (drafts, or open with checks still running or failing)
//   Needs you    pull requests ready for review or approval, each with a question card for you to answer
//   Done         merged in the last two weeks
//
// The board's record names its repos (`repos: [owner/name]`). `research.mjs sync-prs <board>` reads
// GitHub and updates one `pr` pin per pull request: what it says comes from GitHub, where it sits is
// the column, and a card you moved inside its column keeps its place. Your answers on the question
// cards ("Approve", "Changes needed", "Later") are yours: sync never writes or clears one, and agents
// read them with `research.mjs answers <board>`. Sync never merges, approves or comments on GitHub.
//
// Pure logic: the caller fetches the pull requests and writes the records.

import { makePin } from "./boards.js";

export const COLUMNS = [
  { id: "planned", title: "Planned", color: "blue" },
  { id: "progress", title: "In progress", color: "yellow" },
  { id: "review", title: "Needs you", color: "pink" },
  { id: "done", title: "Done", color: "green" },
];
export const REVIEW_OPTIONS = ["Approve", "Changes needed", "Later"];
const CARD = { w: 280, h: 150 };
const COL = { w: 340, gap: 60, head: 80, pad: 30, gapY: 24 };
const DONE_DAYS = 14;
const DONE_MAX = 20; // the most recent merges; older ones leave the board

/**
 * Which column a pull request belongs in, from what GitHub says about it. On a board where agents open
 * everything as a draft for you to review (`review_drafts: true` on the board), an open pull request
 * waits for you once its checks have finished, pass or fail (the card shows which); only while they
 * run is it still in progress.
 */
export function columnOf(pr, { now = new Date().toISOString(), reviewDrafts = false } = {}) {
  if (pr.merged_at) return (Date.parse(now) - Date.parse(pr.merged_at)) / 864e5 <= DONE_DAYS ? "done" : null;
  if (pr.state === "closed") return null;
  if (reviewDrafts) return pr.checks === "pending" ? "progress" : "review";
  if (pr.draft) return "progress";
  if (pr.checks === "failure" || pr.checks === "pending") return "progress";
  return "review";
}

/** A short line for the card: checks and review state, in plain words. */
export function prLine(pr) {
  const bits = [];
  if (pr.merged_at) bits.push(`Merged ${String(pr.merged_at).slice(0, 10)}`);
  else if (pr.draft) bits.push("Draft");
  else bits.push("Open");
  if (!pr.merged_at && pr.checks) bits.push({ success: "checks pass", failure: "checks fail", pending: "checks running" }[pr.checks] || "");
  if (!pr.merged_at && pr.review) bits.push({ APPROVED: "approved", CHANGES_REQUESTED: "changes asked", REVIEW_REQUIRED: "review needed" }[pr.review] || "");
  if (pr.user) bits.push(`by ${pr.user}`);
  return bits.filter(Boolean).join(" · ");
}

const frameId = (board, col) => `p-proj-${board.slice(-4)}-${col}`;
export const prPinId = (board, repo, n) => `p-pr-${board.slice(-4)}-${repo.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${n}`;

/**
 * What sync should write: the four column frames (made once), one pr pin per pull request in its
 * column, and a question card on each one that needs you. Returns { put, remove, summary }.
 * `existing` is every record on the board; `prs` is [{repo, number, title, url, state, draft,
 * merged_at, user, checks, review, updated_at}].
 */
export function planSync(board, existing, prs, { now }) {
  const byId = new Map(existing.map((r) => [r.id, r]));
  const put = [];
  const remove = [];
  const frames = {};
  // On a board that already has things on it, the columns go in below them, so they never cover
  // what was there; on an empty board they start at the top left.
  const others = existing.filter((r) => r.type !== "string" && r.type !== "arrow" && !r.deleted && Number.isFinite(r.y) && !/^p-(proj|pr)-/.test(String(r.id)));
  const origin = others.length
    ? { x: Math.min(...others.map((r) => r.x)), y: Math.max(...others.map((r) => r.y + (r.h || 0))) + 160 }
    : { x: 0, y: 0 };
  COLUMNS.forEach((c, i) => {
    const id = frameId(board.id, c.id);
    const have = byId.get(id);
    // Done starts folded: it's the longest column and the least looked at.
    frames[c.id] = have || { ...makePin({ id, board: board.id, kind: "frame", title: c.title, x: origin.x + i * (COL.w + COL.gap), y: origin.y, w: COL.w, h: 600 }, { now, author: "claude" }), ...(c.id === "done" ? { collapsed: true } : {}) };
    if (!have) put.push(frames[c.id]);
  });
  const inFrame = (p, f) => p.x + p.w / 2 >= f.x && p.x + p.w / 2 <= f.x + f.w && p.y + p.h / 2 >= f.y && p.y + p.h / 2 <= f.y + f.h;
  // Next free slot in a column: under the lowest card already there.
  const bottom = {};
  for (const c of COLUMNS) {
    const f = frames[c.id];
    const inside = existing.filter((r) => r.type === "pin" && r.kind !== "frame" && inFrame(r, f));
    bottom[c.id] = inside.length ? Math.max(...inside.map((r) => r.y + r.h)) + COL.gapY : f.y + COL.head;
  }
  const seen = new Set();
  const recentDone = new Set(prs.filter((p) => p.merged_at).sort((a, b) => String(b.merged_at).localeCompare(String(a.merged_at))).slice(0, DONE_MAX).map((p) => `${p.repo}#${p.number}`));
  const summary = { added: 0, moved: 0, updated: 0, asked: 0, removed: 0 };
  for (const pr of prs) {
    let col = columnOf(pr, { now, reviewDrafts: board.review_drafts === true });
    if (col === "done" && !recentDone.has(`${pr.repo}#${pr.number}`)) col = null;
    const id = prPinId(board.id, pr.repo, pr.number);
    seen.add(id);
    const have = byId.get(id);
    if (!col) {
      if (have && !have.deleted) { remove.push(id); summary.removed++; }
      const oldQ = byId.get(`${id}-q`);
      if (oldQ && !oldQ.answer) remove.push(oldQ.id);
      continue;
    }
    const f = frames[col];
    const fields = {
      title: `#${pr.number} ${pr.title}`, url: pr.url, repo: pr.repo, number: pr.number, pr_state: pr.merged_at ? "merged" : pr.draft ? "draft" : pr.state,
      checks: pr.checks || undefined, review: pr.review || undefined, column: col, body: prLine(pr),
      color: COLUMNS.find((c) => c.id === col).color,
    };
    let rec, cardMoved = false;
    if (have) {
      const stays = inFrame(have, f);
      cardMoved = !stays;
      rec = { ...have, ...fields, ...(stays ? {} : { x: f.x + COL.pad, y: bottom[col] }), updated: now };
      if (!stays) { bottom[col] += CARD.h + COL.gapY; summary.moved++; }
      const same = ["title", "url", "pr_state", "checks", "review", "column", "body", "color", "x", "y"].every((k) => rec[k] === have[k]);
      if (same) rec = null; else if (stays) summary.updated++;
    } else {
      rec = { ...makePin({ id, board: board.id, kind: "pr", x: f.x + COL.pad, y: bottom[col], w: CARD.w, h: CARD.h }, { now, author: "claude" }), ...fields };
      bottom[col] += CARD.h + COL.gapY;
      summary.added++;
    }
    if (rec) put.push(rec);
    const pin = rec || have;
    // Needs you: a question card on the pull request, once. Your answer stays yours.
    const qid = `${id}-q`;
    const q = byId.get(qid);
    if (q && col !== "review" && !q.answer) {
      // It left Needs you (merged, closed, back to draft) before you answered: the question goes.
      remove.push(qid); summary.removed++;
    } else if (q && (q.x !== pin.x || q.y !== pin.y + pin.h + 8)) {
      // The question card stays under its pull request when sync moves it.
      put.push({ ...q, x: pin.x, y: pin.y + pin.h + 8, updated: now });
      if (cardMoved) bottom[col] += (q.h || 120) + 8;
    }
    if (col === "review" && !q) {
      put.push(makePin({ id: qid, board: board.id, kind: "question", text: `Review #${pr.number}?`, options: REVIEW_OPTIONS, about: id,
        x: pin.x, y: pin.y + pin.h + 8, w: pin.w, h: 120 }, { now, author: "claude" }));
      bottom[col] += 120 + 8;
      summary.asked++;
    }
  }
  // Each column grows to hold its cards.
  const finalById = new Map(existing.filter((r) => !remove.includes(r.id)).map((r) => [r.id, r]));
  for (const r of put) finalById.set(r.id, r);
  for (const c of COLUMNS) {
    const f = finalById.get(frames[c.id].id);
    const inside = [...finalById.values()].filter((r) => r.type === "pin" && r.kind !== "frame" && inFrame(r, { ...f, h: 1e9 }) && r.y >= f.y);
    const need = Math.max(600, (inside.length ? Math.max(...inside.map((r) => r.y + r.h)) : f.y) - f.y + COL.pad);
    if (need > f.h) {
      const grown = { ...f, h: need, updated: now };
      const i = put.findIndex((r) => r.id === f.id);
      if (i >= 0) put[i] = grown; else put.push(grown);
    }
  }
  return { put, remove, summary };
}

/** GitHub's REST answer for a pull request, plus its checks and review state, as planSync wants it. */
export function fromGitHub(repo, pr, { checks, review } = {}) {
  return {
    repo, number: pr.number, title: pr.title, url: pr.html_url, state: pr.state, draft: !!pr.draft,
    merged_at: pr.merged_at || null, user: pr.user?.login, updated_at: pr.updated_at, checks, review,
  };
}

/** The overall state of a commit's check runs: success, failure or pending (none: undefined). */
export function rollupChecks(runs = []) {
  if (!runs.length) return undefined;
  if (runs.some((r) => r.status !== "completed")) return "pending";
  if (runs.some((r) => ["failure", "timed_out", "cancelled", "action_required"].includes(r.conclusion))) return "failure";
  return "success";
}
