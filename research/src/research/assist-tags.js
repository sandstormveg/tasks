// Assist tags on the corkboard: a note marked as something for Joy or another helper to do
// (Silica, 23 Dec: "add assist tag/note on board notes, and maybe even able to assign who it is for").
// Saved on the pin itself: assist_for (who), assist_at (when it was asked), assist_done (when it was done).
// Pure: no DOM.

export const ASSIST_WHO = [
  { id: "anyone", name: "Anyone" },
  { id: "joy", name: "Joy" },
  { id: "world-director", name: "World Director" },
  { id: "sentaur", name: "Sentaur" },
  { id: "joydot", name: "JoyDot" },
];
const NOT_FOR = new Set(["frame", "question", "pr"]);

/** Notes, sources, quotes, links, cards and diagrams can be tagged; frames, questions and PR cards can't. */
export const canAssist = (pin) => !!pin && !NOT_FOR.has(pin.kind);

/** The tag as shown, or null: { id, name, done }. A name this version doesn't know is shown as written. */
export function assistTag(pin) {
  const id = typeof pin?.assist_for === "string" ? pin.assist_for.trim() : "";
  if (!id || !canAssist(pin)) return null;
  return { id, name: ASSIST_WHO.find((w) => w.id === id)?.name || id.slice(0, 40), done: !!pin.assist_done };
}

/** A typed name as a tag id: lowercase, letters, digits and dashes (Silica, 30 Dec: tag anyone by name). */
export const customWho = (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

/** What to save for a choice: someone's id, "done", "open" (not done after all) or "" (no tag). */
export function assistPatch(pin, choice, now) {
  if (choice === "done") return { assist_done: now };
  if (choice === "open") return { assist_done: undefined };
  if (!choice) return { assist_for: undefined, assist_at: undefined, assist_done: undefined };
  if (choice === pin?.assist_for && !pin.assist_done) return {};
  return { assist_for: choice, assist_at: now, assist_done: undefined };
}
