// Marginalia's desk: what on the boards is waiting on you, and what you've answered that nobody has
// done yet. Worked out from the board records alone (no AI), so it runs in Node too.
//
//   Waiting on you      question cards with no answer yet, newest boards first, with the ones that
//                       arrived since you last looked marked new
//   Answered, not done  a question you answered with a go-ahead whose work shows no sign of being done
//
// "Done" is read from the board itself, never guessed from time:
//   - a question about a pull request: done once that PR is merged or closed (GitHub's word, from the
//     last board sync or from a live check, see src/research/desk.js)
//   - "Remove this?" answered yes: done once the note it's about is gone from the board
//   - "Build this?" / "Greenlight this?" answered yes: done once its note turns yellow (in a draft PR)
//     or green (built), or is tagged built
//   - anything else: done once someone marks it done. `acted` on the question card says when, `acted_by`
//     who (you, from the desk, or an agent with `research.mjs acted`), `acted_note` what was done.
// A no, a "keep" or a "later" asks nothing of anyone, so it never shows; "later" is counted as parked.

const LATER = /^(later|not now|not yet|wait|park)/i;
const NO = /^(no\b|nope|keep|leave|skip|don'?t|do not|cancel)/i;
const CHANGES = /^changes/i;
const MERGE = /^(approve|merge|ship|lgtm)/i;
const REMOVE = /\b(remove|delete|drop|prune)\b/i;
const DONE_COLORS = new Set(["yellow", "green"]);
const DONE_TAGS = new Set(["built", "done", "merged", "shipped"]);
const live = (r) => r && !r.deleted;

/** What kind of answer this is: later | no | changes | approve | other | yes. */
export function answerKind(answer) {
  const a = String(answer || "").trim();
  if (!a) return "";
  if (LATER.test(a)) return "later";
  if (CHANGES.test(a)) return "changes";
  if (NO.test(a)) return "no";
  if (MERGE.test(a)) return "approve";
  if (/^other$/i.test(a)) return "other";
  return "yes";
}

/** The question's first line, cut to fit a list. */
export const questionText = (q, n = 90) => {
  const t = String(q.body || q.title || "").split("\n").find((l) => l.trim())?.trim() || "A question";
  return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : t;
};

/** A pr pin's state, with a live check (by "owner/repo#n") laid over what the last sync wrote. */
function prState(pin, pulls) {
  const k = pin?.repo && pin?.number ? `${pin.repo}#${pin.number}` : "";
  const now = k && pulls?.[k];
  return { state: now?.state || pin.pr_state || "", updated: now?.updated_at || "", live: !!now?.state, key: k };
}

/**
 * Has the work this answer asked for been done? Returns null when it has (or nothing was asked),
 * else { why, you } — why in plain words, and whether the next step is yours rather than an agent's.
 */
export function stillToDo(q, about, kind, { pulls } = {}) {
  if (q.acted) return null;
  if (kind === "no" || kind === "later" || !kind) return null;
  if (q.about && !live(about)) return null; // the note it was about is gone: nothing left to do there
  if (about?.kind === "pr") {
    const pr = prState(about, pulls);
    if (pr.state === "merged" || pr.state === "closed") return null;
    const n = about.number ? `#${about.number}` : "it";
    if (kind === "changes") {
      return pr.updated && Date.parse(pr.updated) > Date.parse(q.answered || 0)
        ? { why: `You asked for changes and ${n} has moved since. Worth another look.`, you: true }
        : { why: `You asked for changes on ${n}. Not back yet.`, you: false };
    }
    return kind === "approve"
      ? { why: `You approved ${n}. It isn't merged yet.`, you: true }
      : { why: `You answered "${q.answer}" on ${n}. It isn't merged yet.`, you: true };
  }
  if (about) {
    const removeAsked = REMOVE.test(q.answer) || (REMOVE.test(q.body || "") && kind === "yes");
    if (removeAsked) return { why: "You said remove it. It's still on the board.", you: false };
    if (DONE_COLORS.has(about.color) || (about.tags || []).some((t) => DONE_TAGS.has(String(t).toLowerCase()))) return null;
    return kind === "other"
      ? { why: "You wrote your own answer. No sign yet that it was taken up.", you: false }
      : { why: `You said ${q.answer.toLowerCase()}. Not started yet.`, you: false };
  }
  return kind === "other"
    ? { why: "You wrote your own answer. No sign yet that it was taken up.", you: false }
    : { why: `You said ${q.answer.toLowerCase()}. No sign yet that it was done.`, you: false };
}

/**
 * The desk, from every record: { open, undone, parked, fresh, pulls }.
 * `seen` (ISO time) is when you last looked: open questions made after it are `fresh`.
 * `pulls` is a live check's answers by "owner/repo#n"; `pulls` in the result lists the PRs worth
 * checking live (questions about a PR that isn't merged or closed yet).
 */
export function boardDesk(records, { seen = "", pulls = {} } = {}) {
  const boards = new Map(records.filter((r) => r.type === "board" && live(r)).map((b) => [b.id, b]));
  const pins = new Map(records.filter((r) => r.type === "pin").map((p) => [p.id, p]));
  const seenAt = Date.parse(seen) || 0;
  const open = [];
  const undone = [];
  const toCheck = new Set();
  let parked = 0;
  for (const q of pins.values()) {
    if (q.kind !== "question" || !live(q) || !boards.has(q.board)) continue;
    const board = boards.get(q.board);
    const about = q.about ? pins.get(q.about) : null;
    // "Build this?" says little on its own: a short question about a note names the note too.
    const aboutTitle = live(about) ? String(about.title || "").trim() : "";
    const short = questionText(q);
    const named = aboutTitle && short.length <= 30;
    const base = { id: q.id, board: q.board, boardTitle: board.title || "a board", text: named ? `${short} “${questionText({ body: aboutTitle }, 70)}”` : short, about: named ? "" : aboutTitle, href: `#/board/${q.board}?focus=${q.id}` };
    if (about?.kind === "pr" && about.repo && about.number && !["merged", "closed"].includes(about.pr_state)) toCheck.add(`${about.repo}#${about.number}`);
    if (!q.answer) {
      open.push({ ...base, created: q.created || "", fresh: !!seenAt && (Date.parse(q.created) || 0) > seenAt });
      continue;
    }
    const kind = answerKind(q.answer);
    if (kind === "later" && !q.acted) parked++;
    const todo = stillToDo(q, about, kind, { pulls });
    if (todo) undone.push({ ...base, answer: q.answer, answered: q.answered || "", ...todo });
  }
  // Newest first within a board; boards with something new first, then the busiest.
  const byBoard = (list, when) => {
    const groups = new Map();
    for (const it of list) groups.set(it.board, [...(groups.get(it.board) || []), it]);
    for (const g of groups.values()) g.sort((a, b) => String(b[when]).localeCompare(String(a[when])) || a.id.localeCompare(b.id));
    return [...groups.values()].sort((a, b) => (b.some((x) => x.fresh) - a.some((x) => x.fresh)) || b.length - a.length).flat();
  };
  const openSorted = byBoard(open, "created");
  return {
    open: openSorted,
    fresh: openSorted.filter((q) => q.fresh).length,
    undone: byBoard(undone, "answered").sort((a, b) => b.you - a.you),
    parked,
    pulls: [...toCheck],
  };
}

/** Boards in the order they come up in a list, with how many of the list's items each holds. */
export function boardsIn(list) {
  const out = new Map();
  for (const it of list) out.set(it.board, { board: it.board, title: it.boardTitle, n: (out.get(it.board)?.n || 0) + 1, first: out.get(it.board)?.first || it });
  return [...out.values()];
}

/** The patch that marks an answered question done: by you from the desk, or by an agent. */
export const actedPatch = ({ now, by = "self", note = "" }) => ({ acted: now, acted_by: by, acted_note: String(note || "").trim() || undefined, updated: now });
