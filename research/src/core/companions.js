// The companions: Marginalia, Research's archive automaton, and Quicksilver, the
// Journal's bard-alchemist (the character bible is docs/COMPANIONS.md). Like the
// Guild's Relay, every line is a template filled from what's already in the app,
// with a few variants per slot and a seed per day, so they don't repeat themselves.
// No AI call happens when you open an app. Pure functions; nothing here reads the DOM.
//
// What they may look at: Marginalia sees counts, titles, tags and board names from the
// library. Quicksilver sees only when you last wrote, how many entries today, and,
// if you turn "notice themes" on, the #tags of recent entries that aren't sealed.
// Neither one quotes your words back to you.

export const COMPANIONS = {
  marginalia: {
    id: "marginalia", name: "Marginalia", short: "Margin", app: "Research",
    question: "What can we discover?",
    // Older, measured, a little theatrical: a British voice, slower and lower.
    voice: { kind: "older", rate: 0.88, pitch: 0.8 },
  },
  quicksilver: {
    id: "quicksilver", name: "Quicksilver", short: "Silver", app: "Journal",
    question: "What does this reveal?",
    // Lighter and expressive: a warm British voice, a touch quicker.
    voice: { kind: "warm", rate: 1.05, pitch: 1.1 },
  },
};

export const CHATTINESS = { quiet: "Quiet", normal: "Normal", chatty: "Chatty" };

/** Device settings for one companion, with defaults: shown, voice off, normal chattiness, themes off. */
export function companionSettings(s = {}) {
  const c = s.companion || {};
  return {
    on: c.on !== false,
    chattiness: CHATTINESS[c.chattiness] ? c.chattiness : "normal",
    name: String(c.name || "").trim().slice(0, 24),
    voice: c.voice === true,
    voiceName: c.voiceName || "",
    // The rendered voice (core/voicepack.js): null for the companion's first, "" for the device's own.
    voicePack: typeof c.voicePack === "string" ? c.voicePack : null,
    voiceRate: Number.isFinite(Number(c.voiceRate)) && c.voiceRate !== "" && c.voiceRate != null ? Number(c.voiceRate) : null,
    voicePitch: Number.isFinite(Number(c.voicePitch)) && c.voicePitch !== "" && c.voicePitch != null ? Number(c.voicePitch) : null,
    voiceVolume: Number.isFinite(Number(c.voiceVolume)) && c.voiceVolume !== "" && c.voiceVolume != null ? Math.min(1, Math.max(0, Number(c.voiceVolume))) : null,
    themes: c.themes === true,
    // Quicksilver only: "on" is Today; "reflect" is the Reflect tabs (on unless turned off).
    reflect: c.reflect !== false,
    // The day you last marked Quicksilver's week review done (Reflect › Review).
    weekReviewed: /^\d{4}-\d\d-\d\d$/.test(c.weekReviewed || "") ? c.weekReviewed : "",
  };
}

/** A small stable number from a string, so the same day gets the same lines. */
export function seedOf(s) {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}
const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];
const N = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const cut = (s, n = 60) => { const t = String(s || "").trim(); return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : t; };
const limit = (lines, chattiness) => (chattiness === "quiet" ? lines.slice(0, 1) : lines.slice(0, chattiness === "chatty" ? 4 : 3));

// ---------- Marginalia (Research) ----------

/**
 * What Marginalia can see, from the research records: counts, what's next to read,
 * the board with the most unexplained red string, and assist prompts.
 */
export function libraryState(records, { now = "" } = {}) {
  const live = records.filter((r) => !r.deleted);
  const sources = live.filter((r) => r.type === "source");
  const by = (st) => sources.filter((s) => s.status === st);
  const boards = new Map(live.filter((r) => r.type === "board").map((b) => [b.id, b]));
  const red = new Map();
  for (const s of live) if (s.type === "string" && s.state !== "synthesised" && boards.has(s.board)) red.set(s.board, (red.get(s.board) || 0) + 1);
  const [redBoard, redCount] = [...red.entries()].sort((a, b) => b[1] - a[1])[0] || [];
  const toRead = by("to-read").sort((a, b) => String(a.added || "").localeCompare(String(b.added || "")));
  const reading = by("reading").sort((a, b) => String(b.started || b.added || "").localeCompare(String(a.started || a.added || "")));
  const since = Date.parse(now) - 3 * 864e5;
  const answered = sources.filter((s) => (s.agent_notes || []).some((n) => Date.parse(n.date) >= since));
  const surprised = sources.filter((s) => String(s.surprised || "").trim()).sort((a, b) => String(b.finished || b.updated || "").localeCompare(String(a.finished || a.updated || "")));
  const day = String(now).slice(0, 10);
  return {
    total: sources.length,
    deposit: by("inbox").length,
    newToday: by("inbox").filter((s) => String(s.added || "").startsWith(day)).length,
    toRead: toRead.length,
    reading: reading.length,
    read: by("read").length,
    next: reading[0] ? { id: reading[0].id, title: reading[0].title, status: "reading" } : toRead[0] ? { id: toRead[0].id, title: toRead[0].title, status: "to-read" } : null,
    red: redBoard ? { board: redBoard, title: boards.get(redBoard).title, count: redCount, total: [...red.values()].reduce((a, b) => a + b, 0) } : null,
    // Same rule as core/sources.js assistWaiting: a corkboard not built yet, or an unanswered prompt.
    waiting: sources.filter((s) => s.assist === true && ((s.corkboard === true && !s.board) || (String(s.prompt || "").trim() && !(s.agent_notes || []).some((n) => (Date.parse(n.date) || 0) >= (Date.parse(s.prompted || "") || 0))))).length,
    answered: answered.length ? { count: answered.length, id: answered[0].id, title: answered[0].title } : null,
    surprised: surprised[0] ? { id: surprised[0].id, title: surprised[0].title } : null,
  };
}

/**
 * Marginalia's greeting: lines of { text, href? } — the library's state, the boards' questions
 * waiting for you and answers nobody has acted on (st.desk, from core/desk.js), a gap worth
 * looking at, what to read next. Quiet: 1 line; normal: up to 3; chatty: up to 4.
 */
export function marginaliaLines(st, { chattiness = "normal", seed = 0 } = {}) {
  const lines = [];
  const opener = pick(["Ah, you're back.", "The stacks are awake.", "Welcome to the archive.", "Lens polished. Shall we?", "Another day among the shelves."], seed);
  if (!st.total) lines.push({ text: `${opener} The shelves are bare. Paste anything into the donut and I'll find it a shelf.` });
  else if (st.newToday) lines.push({ text: `${opener} ${N(st.newToday, "new arrival")} today.` });
  else if (st.deposit) lines.push({ text: `${opener} ${N(st.deposit, "thing")} in the Deposit, waiting to be shelved.` });
  else lines.push({ text: `${opener} ${pick(["Everything is shelved. A rare and suspicious calm.", `${N(st.total, "source")} catalogued, nothing waiting at the door.`, "The Deposit is empty. I dusted it anyway."], seed >> 3)}` });

  // The boards' question cards come before Marginalia's own errands: they're yours to answer.
  const desk = st.desk;
  let ask = null;
  if (desk?.open?.length) {
    const fresh = desk.open.filter((q) => q.fresh);
    const list = fresh.length ? fresh : desk.open;
    const where = new Set(list.map((q) => q.board)).size === 1 ? ` on “${cut(list[0].boardTitle, 40)}”` : `, across ${new Set(list.map((q) => q.board)).size} boards`;
    ask = { text: fresh.length ? `${N(fresh.length, "new question")} for you${where}.` : `${N(list.length, "question")} waiting for your answer${where}.`, href: list[0].href };
    lines.push(ask);
  }
  if (desk?.undone?.length) {
    const n = desk.undone.length;
    lines.push({ text: `${N(n, "answer")} of yours ${n === 1 ? "hasn't" : "haven't"} been acted on yet.`, href: desk.undone[0].href });
  }

  if (st.answered) lines.push({ text: st.answered.count === 1 ? `I've left notes in the margins of “${cut(st.answered.title)}”, as you asked.` : `I've written in the margins of ${N(st.answered.count, "source")} you asked about.`, href: `#/source/${st.answered.id}` });
  else if (st.waiting) lines.push({ text: `${N(st.waiting, "question")} on my desk. I'll take ${st.waiting === 1 ? "it" : "them"} up on my next round.` });

  if (st.red) lines.push({ text: st.red.count === 1 ? `One red string on “${cut(st.red.title, 40)}” is still unexplained.` : `${N(st.red.count, "red string")} on “${cut(st.red.title, 40)}” are still unexplained.`, href: `#/board/${st.red.board}` });
  if (st.next) lines.push({ text: st.next.status === "reading" ? `You left off in “${cut(st.next.title)}”.` : `Next on the shelf: “${cut(st.next.title)}”.`, href: `#/source/${st.next.id}` });

  if (chattiness === "chatty") {
    if (st.surprised) lines.push({ text: `You marked “${cut(st.surprised.title, 40)}” as surprising.`, href: `#/source/${st.surprised.id}` });
    else lines.push({ text: pick(["A contradiction is just two truths that haven't met properly.", "I never pretend to know. I only pretend to be patient.", "Every margin is an invitation.", "Ink-stained fingers are a sign of good company."], seed >> 5) });
  }
  // Quiet still says when a question is waiting for you: that line replaces the greeting.
  if (chattiness === "quiet" && ask) return [ask];
  return limit(lines, chattiness);
}

/** A short line for Marginalia's signature on an answered assist. */
export const marginaliaSigns = (seed = 0) => pick(["From the margins:", "My notes, for what they're worth:", "Here is what I found:", "Annotated, with care:"], seed);

// ---------- Quicksilver (Journal) ----------

/**
 * What Quicksilver can see: whether you've written today, when you last wrote, the hour,
 * and (only with themes on) #tags that keep coming back in the last week's unsealed entries.
 */
export function journalState(entries, { today, hour = 12, themes = false, addDays }) {
  const live = entries.filter((e) => !e.deleted);
  const days = [...new Set(live.map((e) => e.day).filter(Boolean))].sort();
  const last = days.filter((d) => d <= today).pop() || null;
  let streak = 0;
  for (let d = today; days.includes(d); d = addDays(d, -1)) streak++;
  const out = { today: live.filter((e) => e.day === today).length, last, streak, hour, themes: [] };
  if (last && last !== today) {
    let n = 0; for (let d = today; d > last && n < 400; d = addDays(d, -1)) n++;
    out.since = n;
  }
  if (themes) {
    const from = addDays(today, -6);
    const counts = new Map();
    for (const e of live) {
      if (e.sealed || e.privacy === "sealed" || !e.day || e.day < from || e.day > today) continue;
      for (const t of new Set(e.tags || [])) counts.set(t, (counts.get(t) || 0) + 1);
    }
    out.themes = [...counts.entries()].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
  }
  return out;
}

// One gentle question per day; tapping it puts it above the writing box.
const PROMPTS = [
  "What's one thing from today worth keeping?",
  "What surprised you today, even a little?",
  "Where did your attention keep drifting?",
  "What did you make, mend or move forward?",
  "What would you tell yesterday's you?",
  "What felt heavier than it should have?",
  "What are you curious about right now?",
  "Who or what gave you energy today?",
  "What's one small thing that went right?",
  "If today were a vial, what colour would it glow?",
];

/**
 * Quicksilver's lines: a greeting, a gentle prompt (as { text, prompt }), and with themes on, a
 * theme it has noticed — always a question, never a verdict. Quiet: 1 line; normal 2–3; chatty up to 4.
 */
export function quicksilverLines(st, { chattiness = "normal", seed = 0 } = {}) {
  const lines = [];
  const part = st.hour < 5 ? "night" : st.hour < 12 ? "morning" : st.hour < 18 ? "afternoon" : "evening";
  const hello = {
    night: ["Still up? The vials glow brighter at this hour.", "Late, isn't it. Pour it out and we'll see what crystallises."],
    morning: ["Morning. The satchel's full of empty vials.", "Good morning. Fresh day, clean glass."],
    afternoon: ["Afternoon. Halfway through the story.", "Ah, the middle of the day, where the plot thickens."],
    evening: ["Evening. Time to distil the day.", "The lute's tuned. How did today go?"],
  }[part];
  if (st.today) lines.push({ text: pick([`${N(st.today, "entry", "entries")} already today. The mixture's taking shape.`, "You've written today.", "Already some ink on today's page."], seed) });
  else if (st.since >= 4) lines.push({ text: pick(["It's been a little while since the last entry.", `${st.since} days of quiet on the page.`], seed) });
  // Nothing written yet today and the day's winding down: say so, without asking for anything (characters describe, never nudge).
  else if (st.hour >= 17) lines.push({ text: pick(["Nothing in the vials yet today.", "Today's page is still blank.", "Evening, and today's page is still blank."], seed), invite: true });
  else lines.push({ text: pick(hello, seed) });

  const prompt = PROMPTS[seed % PROMPTS.length];
  if (!st.today || chattiness !== "quiet") lines.push({ text: prompt, prompt });

  if (st.themes?.length) {
    const [tag, n] = st.themes[0];
    lines.push({ text: pick([`#${tag} has come up ${n} times this week. A theme, perhaps? What does it reveal?`, `${n} entries this week touch #${tag}. I wonder what it's distilling into.`, `The #${tag} vial keeps glowing — ${n} times this week. What do you make of it?`], seed >> 2), href: `#/search?q=${encodeURIComponent(`#${tag}`)}` });
  }
  if (chattiness === "chatty") {
    lines.push({ text: pick(["Lead into gold takes time. So do days.", "I only ask questions. The meaning is yours to keep.", "A patched coat has the best stories.", "No wrong answers. Only interesting ones."], seed >> 4) });
  }
  // Quiet keeps just one line: the day's question if there's no entry yet, else the greeting.
  if (chattiness === "quiet") return [lines.find((l) => l.prompt) || lines[0]];
  return limit(lines, chattiness);
}

// ---------- Quicksilver in Reflect ----------

const pct = (x) => `${Math.round(x * 100)}%`;
const monthsAgo = (days) => (days >= 60 ? `${Math.round(days / 30)} months` : `${Math.round(days / 7)} weeks`);

/**
 * Quicksilver's notes on a Reflect tab: what's worth a look, as questions. `st` is worked
 * out by the view from the meta-record, proposals, questions and ratings: counts, ids,
 * section names and statistics, never the text of an entry. Tabs: "" (Overview), review,
 * questions, patterns, changes. Lines are { text, href? }, limited by chattiness.
 */
export function reflectLines(tab, st, { chattiness = "normal", seed = 0 } = {}) {
  const lines = [];
  const add = (text, href) => lines.push(href ? { text, href } : { text });

  if (tab === "") {
    if (st.pending) add(`${N(st.pending, "proposal")} waiting for you.`, "#/reflect/review");
    if (st.stale) add(`Your ${st.stale.section} statement hasn't been looked at in ${monthsAgo(st.stale.days)}. Does it still fit the person writing now?`, `#/claim/${st.stale.id}`);
    if (st.underReview) add(`${N(st.underReview, "statement")} under review since something changed.`);
    if (st.unevidenced) add(`${N(st.unevidenced, "statement")} without a single entry linked. What would count as evidence, for or against?`);
    if (!st.claims) add("Nothing in your meta-record yet. Start with one line about what you're trying to understand. Add it in your own words below.");
    if (st.weekDue) add("Your week's review is ready. Seven days, one look back.", "#/reflect/review");
    else if (!lines.length) add(pick(["Everything here has been looked at lately.", "Every statement has been looked at lately."], seed));
  }

  if (tab === "review") {
    const w = st.week;
    if (w?.due) {
      if (!w.entries && !w.rated) add("A week's gone by, and a quiet one on the page. That's information too.");
      else {
        if (w.entries) add(`A week's gone by. ${N(w.entries, "entry", "entries")} this week. You wrote on ${N(w.daysWritten, "day")} of 7.`);
        if (w.avg != null) add(`Your days averaged ${w.avg} out of 10.${w.trend === "up" ? " Lighter than the week before. What helped?" : w.trend === "down" ? " Heavier than the week before. What weighed?" : w.trend === "same" ? " Much like the week before." : ""}`);
        if (w.feelings?.length) add(`The feeling that came up most: ${w.feelings[0][0]}.`);
        add(pick(["What would you keep from this week?", "What's one thing you'd do differently next week?", "Which day would you live again?"], seed));
      }
      if (w.kept) add(`${N(w.kept, "entry", "entries")} stayed private, so I left ${w.kept === 1 ? "it" : "them"} out.`);
    }
    if (st.privateHits) add(`Careful: ${N(st.privateHits, "proposal")} cite${st.privateHits === 1 ? "s" : ""} an entry you kept from AI. I'd reject ${st.privateHits === 1 ? "it" : "them"} and ask how it happened.`);
    if (st.unverified) add(`${st.unverified === 1 ? "One proposal quotes" : `${st.unverified} proposals quote`} words I can't find in your entries. Read those quotes closely.`);
    if (st.cal && st.cal.n >= 5) {
      const gap = st.cal.meanPred - st.cal.base;
      add(gap > 0.15 ? `The AI expected you'd take up ${pct(st.cal.meanPred)} of its ideas; you've taken ${pct(st.cal.base)}. It thinks it knows you better than it does. Every rejection teaches it.`
        : gap < -0.15 ? `The AI guessed you'd take up ${pct(st.cal.meanPred)}; you took ${pct(st.cal.base)}. It's more timid about you than it needs to be.`
          : `Over ${st.cal.n} decisions the AI's guesses about you are roughly right (${pct(st.cal.meanPred)} predicted, ${pct(st.cal.base)} taken up). Calibrated, but is it surprising you?`);
    } else if (st.cal?.n) add(`${N(st.cal.n, "decision")} so far. A few more and we'll see how well the AI predicts you.`);
    if (st.topReject) add(`Your most common reason to reject: “${st.topReject.label}” (${st.topReject.n}).`);
    if (st.pending && !lines.length) add(`${N(st.pending, "proposal")} to weigh.`);
    if (!st.pending && !lines.length) add("Nothing to weigh just now. The quiet between proposals is yours.");
  }

  if (tab === "questions") {
    if (st.top) add("This one rose to the top today.", `#/today?q=${st.top.id}`);
    if (st.oldest && st.oldest.weeks >= 4 && st.oldest.id !== st.top?.id) add(`One question has waited ${st.oldest.weeks} weeks. Still worth asking, or has it answered itself?`, `#/today?q=${st.oldest.id}`);
    if (st.answeredMonth) add(`${N(st.answeredMonth, "question")} answered this month. Do the answers agree with each other?`);
    if (!st.open) add("No open questions. Is there something you keep circling without asking it outright?");
  }

  if (tab === "patterns") {
    if (st.rated < 10) add(st.rated ? `${N(st.rated, "rated day")} so far; at 10 I can start to look for patterns. Unrated days stay unrated, never zero.` : "Rate a day now and then and patterns will appear here. Ratings are optional, and a missing one counts as nothing at all.");
    else if (st.guessFirst) add("Guess before you look. A wrong guess is the most interesting result there is.");
    else {
      if (st.higher) add(`Days with ${st.higher.f} rate ${st.higher.diff} higher (${st.higher.nWith} days with, ${st.higher.nWithout} without). Cause, consequence or coincidence? What does this reveal?`);
      if (st.lower) add(`${st.lower.f} tends to come with lower-rated days (${st.lower.diff}). Does it weigh on the day, or turn up on days that were already heavy?`);
      if (!st.higher && !st.lower) add("Nothing stands out clearly yet. That's information too: no single thing makes or breaks your days.");
    }
    if (st.predictions && st.predictions.total >= 2) add(st.predictions.missed ? `You've surprised yourself ${st.predictions.missed} of ${st.predictions.total} times guessing your best days.` : `Your guesses have matched ${st.predictions.matched + st.predictions.partly} of ${st.predictions.total} times.`);
  }

  if (tab === "changes") {
    if (st.lastRevision) add(`You last changed your mind on ${st.lastRevision.day}. What did you see then that you hadn't before?`, `#/claim/${st.lastRevision.id}`);
    if (st.recent30) add(`${N(st.recent30, "change")} in the last month.`);
    else if (st.total) add("No changes in the last month.");
    if (st.rejected30) add(`You turned down ${N(st.rejected30, "suggestion")} this month.`);
    if (!st.total) add("No history yet. Once you accept, correct or retire something, its story is kept here.");
  }

  if (chattiness === "chatty") add(pick(["Lead into gold takes time. So does a self.", "I only ask questions. The meaning is yours to keep.", "A surprise is just your model learning out loud.", "Every revision is a better verse."], seed >> 4));
  return limit(lines, chattiness);
}
