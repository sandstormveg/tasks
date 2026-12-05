// Develop a piece by talking it through (Research › Writing). An interviewer asks one question at a
// time; you answer by typing or speaking; at the end your side of the conversation is arranged into a
// draft — your sentences, reordered and joined, never the AI's — which you review before it joins the
// piece. What the interviewer is still curious about goes on the piece's corkboard as its own pins.
//
// Why this shape: the Journal's "Talk it through" already proves the pattern (D7, A17), and Research's
// rule is that the draft is only ever your words (docs/RESEARCH.md). So the AI may question, arrange
// and point at gaps; it never supplies content. This module is the pure part: what the AI may read
// (through aiReadable, the one gate), whose words are whose, and what gets saved where.

import { aiReadable } from "./model.js";
import { makePin, placeNear } from "./boards.js";

const DRAFT_LIMIT = 8000; // characters of the existing draft the interviewer sees (the end, where you're up to)

/**
 * What the interviewer may read about the piece: its title, the draft so far, linked sources' titles
 * and your own notes on why you saved them, and an open question you chose to pick up. Records that
 * aren't AI-readable are left out and counted, so the screen can say so.
 */
export function developContext(piece, { sources = [], question = null } = {}) {
  const parts = [];
  const excluded = { piece: false, sources: 0 };
  if (piece && aiReadable(piece)) {
    parts.push(`The piece: "${piece.title || "Untitled piece"}"`);
    const body = String(piece.body || "").trim();
    if (body) parts.push(`Their draft so far${body.length > DRAFT_LIMIT ? " (the latest part)" : ""}:\n${body.length > DRAFT_LIMIT ? "…" + body.slice(-DRAFT_LIMIT) : body}`);
  } else if (piece) excluded.piece = true;
  const readable = sources.filter((s) => { const ok = aiReadable(s); if (!ok) excluded.sources++; return ok; });
  if (readable.length) parts.push(`Sources they linked:\n${readable.map((s) => `- ${s.title || s.url || "untitled"}${s.why ? ` (why they saved it: ${s.why})` : ""}`).join("\n")}`);
  if (question && aiReadable(question)) parts.push(`They chose to pick up this open question from their corkboard: "${pinQuestion(question)}"`);
  return { text: parts.join("\n\n"), excluded };
}

/** Your side of the conversation, as you said it. */
export const myWords = (turns = []) => turns.filter((t) => t.role === "self").map((t) => String(t.text || "").trim()).filter(Boolean).join("\n\n");

/** The text of an open-question pin. */
export const pinQuestion = (pin) => String(pin?.body || pin?.title || "").trim();

/** Open questions the interviewer left on this board earlier: AI-authored note pins titled "Open question". */
export function openQuestions(pins = []) {
  return pins.filter((p) => !p.deleted && p.kind === "note" && p.title === OPEN_TITLE && String(p.author || "").startsWith("ai:"));
}
export const OPEN_TITLE = "Open question";
export const SOURCE_TITLE = "Needs a source";

/**
 * The interviewer's leftovers as pins on the piece's board, marked as its own (author ai:<model>), placed
 * clear of what's already there. threads: [{ kind: "question"|"source", text, why? }].
 */
export function threadPins(threads, { board, pins = [], now, model }) {
  const placed = [...pins.filter((p) => !p.deleted)];
  const out = [];
  for (const t of threads) {
    const text = String(t.text || "").trim();
    if (!text) continue;
    const spot = placeNear(placed, { w: 220, h: 150 });
    const pin = makePin({
      board, kind: "note", title: t.kind === "source" ? SOURCE_TITLE : OPEN_TITLE,
      text: t.why ? `${text}\n\n${t.why}` : text, x: spot.x, y: spot.y, color: t.kind === "source" ? "blue" : "yellow",
    }, { now, author: `ai:${model}` });
    placed.push(pin);
    out.push(pin);
  }
  return out;
}

/** The draft with the new part added at the end — never replacing what's there (never lose writing). */
export function appendDraft(body, addition) {
  const a = String(addition || "").trim();
  const b = String(body || "").replace(/\s+$/, "");
  if (!a) return String(body || "");
  return b ? `${b}\n\n${a}\n` : `${a}\n`;
}

/** The conversation as it's kept on the piece: each voice labelled, the model named, who arranged the draft. */
export function talkRecord(session, { now, model, draftedBy } = {}) {
  return {
    started: session.started,
    ended: now,
    model,
    drafted_by: draftedBy || undefined,
    question: session.questionId || undefined,
    turns: (session.turns || []).map(({ role, text, at, via }) => ({ role, text, at, via: via || undefined })),
  };
}
