// Develop by talking: an interviewer asks about the piece one question at a time; you answer by typing
// or speaking, and switch between the two whenever you like. When you're done, your side of the
// conversation is arranged into a draft (your words only, checked for added meaning) that you review
// and add to the end of the piece's draft. What's still open goes on its corkboard as the
// interviewer's own pins, so the next conversation can pick one up.
//
// Voice is turn-taking: tap the microphone, talk, tap again and it's sent; the next question is read
// aloud in Marginalia's voice (Settings › Characters & voice; "Mute all characters" silences it).
// Dictation is the browser's own, so its maker hears the audio (Settings › Privacy says so).
// The pure part — what the AI may read, whose words are whose — is src/core/develop.js.

import { html, raw, on, toast, errorToast, sheet, autosize } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import { checkFidelity, wordDiff } from "../../core/fidelity.js";
import { makeBoard, boardParts, boardNoAi } from "../../core/boards.js";
import { companionSettings } from "../../core/companions.js";
import { developContext, myWords, openQuestions, pinQuestion, threadPins, appendDraft, talkRecord } from "../../core/develop.js";

const keyOf = (id) => `develop:${id}`;
// Research has no ctx.ai; the assistant (and the SDK behind it) loads only when first used.
const assistant = async (ctx) => (await import("../../ai/assistant.js")).createAssistant(ctx);

export async function mount(el, ctx, route, ui) {
  const id = route.params[0];
  const piece = () => ctx.store.get(id);
  if (!piece()) {
    ui.setTitle("Not found", { back: "#/writing" });
    el.innerHTML = String(html`<div class="empty"><h3>This piece isn't here</h3><p><a href="#/writing">All writing</a></p></div>`);
    return;
  }
  ui.setTitle("Develop by talking", { back: `#/piece/${id}` });
  if (!ctx.secrets().anthropicKey) {
    el.innerHTML = String(html`<div class="empty">${raw(icon("chat"))}<h3>Develop by talking</h3>
      <p>Claude asks about your piece one question at a time; you answer by typing or speaking. At the end your answers are arranged into a draft — your words only — for you to review.</p>
      <p>It uses your own Anthropic API key.</p>
      <p><a class="btn primary" href="#/settings/account">Add a key in Settings</a></p></div>`);
    return;
  }

  // A conversation in progress resumes (never silently discarded); a question picked from the board starts one.
  let session = ctx.store.getKv(keyOf(id), null) || { turns: [], questionId: route.query.q || null, started: ctx.now() };
  if (route.query.q && route.query.q !== session.questionId) {
    if (!session.turns.length) session.questionId = route.query.q;
    else toast("You have a conversation in progress — finish it or start over to pick up another question.", { timeout: 6000 });
  }
  let voiceMode = ctx.store.getKv("develop-voice", false) === true;
  let busy = false;
  let dictation = null;
  let speaking = null; // the companion module, once loaded

  const save = () => ctx.store.setKv(keyOf(id), session);
  // A question on a No-AI board never reaches Claude, even if a link names it.
  const question = () => { const q = session.questionId ? ctx.store.get(session.questionId) : null; return q && !boardNoAi(ctx.store.get(q.board)) ? q : null; };
  const gathered = () => {
    const p = piece();
    return developContext(p, { sources: (p.sources || []).map((s) => ctx.store.get(s)).filter(Boolean), question: question() });
  };
  const board = () => (piece().board ? ctx.store.get(piece().board) : null);
  const leftOpen = () => (board() && !boardNoAi(board()) ? openQuestions(boardParts(ctx.records(), board().id).pins) : []);

  function opening() {
    const q = question();
    if (q) return pinQuestion(q);
    return String(piece().body || "").trim() ? "Where are you up to with it, and what's the next part you want to work out?" : "What do you want this piece to say?";
  }

  el.innerHTML = String(html`<div class="develop">
    <div class="notice small" style="margin:6px 0 12px">${raw(icon("edit"))}<span>About <a href="#/piece/${id}"><b>${piece().title}</b></a>. Claude asks; only your answers become the draft.</span></div>
    <div data-picks></div>
    <div class="chat" data-chat></div>
    <div class="chat-input">
      <textarea data-in rows="1" placeholder="Answer, or tap the microphone…" aria-label="Your answer"></textarea>
      <button class="btn icon ghost" data-act="dictate" aria-label="Speak" title="Speak">${raw(icon("mic"))}</button>
      <button class="btn icon primary" data-act="send" aria-label="Send">${raw(icon("send"))}</button>
    </div>
    <div class="status-seg develop-mode" role="group" aria-label="Mode" style="margin-top:10px">
      <button type="button" data-mode="text">Text</button><button type="button" data-mode="voice">Voice</button>
    </div>
    <p class="small faint" data-mode-note></p>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn small primary" data-act="finish">${raw(icon("edit"))}Make a draft</button>
      <button class="btn small ghost" data-act="reset">Start over</button>
    </div>
    <p class="small faint">Sent to Anthropic with your key: the piece's title and draft, the titles of its linked sources and why you saved them, and what you say here. Nothing joins the piece until you add it.</p>
  </div>`);
  const chat = el.querySelector("[data-chat]");
  const input = el.querySelector("[data-in]");
  autosize(input, 0.3);

  function renderMode() {
    for (const b of el.querySelectorAll("[data-mode]")) b.classList.toggle("on", (b.dataset.mode === "voice") === voiceMode);
    el.querySelector("[data-mode-note]").textContent = voiceMode
      ? (ctx.settings().muteCharacters === true ? "Voice: tap the microphone to answer, tap again to send. Questions aren't read aloud while characters are muted (Settings › Characters & voice)." : "Voice: tap the microphone to answer, tap again to send. Questions are read aloud in Marginalia's voice.")
      : "Text: type, or use the microphone to dictate into the box.";
  }
  function renderPicks() {
    const box = el.querySelector("[data-picks]");
    const open = session.turns.length ? [] : leftOpen().filter((p) => p.id !== session.questionId).slice(0, 5);
    box.innerHTML = open.length ? String(html`<details class="layer" style="margin-bottom:10px"><summary>${raw(icon("question"))}Pick up an open question from last time (${open.length})</summary><div class="stack-sm">${open.map((p) => html`<a class="pick" href="#/piece/${id}/develop?q=${p.id}">${pinQuestion(p).split("\n")[0]}</a>`)}</div></details>`) : "";
  }
  function renderChat(streaming) {
    chat.innerHTML = String(html`${session.turns.length ? "" : html`<div class="bubble ai">${opening()}</div>`}${session.turns.map((t) => html`<div class="bubble ${t.role === "self" ? "self" : "ai"}">${t.text}</div>`)}${streaming != null ? html`<div class="bubble ai ${streaming ? "" : "typing"}">${streaming || "…"}</div>` : ""}`);
    chat.lastElementChild?.scrollIntoView({ block: "end", behavior: "smooth" });
  }
  renderMode();
  renderPicks();
  renderChat();

  async function say(text) {
    if (!voiceMode || ctx.settings().muteCharacters === true) return;
    speaking = speaking || await import("../../ui/companion.js");
    speaking.speak("marginalia", text, companionSettings(ctx.settings()));
  }
  ui.cleanup(() => { speaking?.hush(); dictation?.abort(); });

  async function send(via = "typed") {
    const text = input.value.trim();
    if (!text || busy) return;
    busy = true;
    input.value = "";
    input.dispatchEvent(new Event("input"));
    // The opening question is part of the conversation the AI sees, so it knows what was asked.
    if (!session.turns.length) session.turns.push({ role: "ai", text: opening(), at: session.started });
    session.turns.push({ role: "self", text, at: ctx.now(), via });
    await save();
    renderPicks();
    renderChat("");
    try {
      const ai = await assistant(ctx);
      const messages = session.turns.map((t) => ({ role: t.role === "self" ? "user" : "assistant", content: t.text }));
      // The API wants the user to speak first; the opening question rides in the context instead.
      if (messages[0]?.role === "assistant") messages.shift();
      const reply = await ai.interview(messages, { context: `${gathered().text}\n\nYou opened with: "${opening()}"`, onText: (snap) => renderChat(snap) });
      session.turns.push({ role: "ai", text: reply, at: ctx.now(), model: ai.model });
      await save();
      renderChat();
      say(reply);
    } catch (err) {
      errorToast(err);
      renderChat();
    } finally { busy = false; }
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(min-width: 700px)").matches) { e.preventDefault(); send(); } });

  on(el, "click", "[data-mode]", async (e, b) => {
    voiceMode = b.dataset.mode === "voice";
    await ctx.store.setKv("develop-voice", voiceMode);
    if (!voiceMode) speaking?.hush();
    renderMode();
  });

  on(el, "click", "[data-act]", async (e, b) => {
    const act = b.dataset.act;
    try {
      if (act === "send") return send();
      if (act === "finish") return finish();
      if (act === "reset") {
        if (session.turns.length && !(await sheet({ title: "Start over?", body: html`<p style="margin-top:0">This conversation hasn't been made into a draft, so it will be gone.</p>`, foot: html`<button class="btn" data-close>Keep it</button><button class="btn danger" data-ok>Start over</button>`, setup: (d, close) => d.querySelector("[data-ok]").addEventListener("click", () => close(true)) }))) return;
        speaking?.hush();
        await ctx.store.deleteKv(keyOf(id));
        session = { turns: [], questionId: null, started: ctx.now() };
        return ctx.navigate(`#/piece/${id}/develop`, { replace: true });
      }
      if (act === "dictate") {
        const { createLiveDictation, webSpeechSupported } = await import("../../voice/transcribe.js");
        if (!webSpeechSupported()) return toast("This browser has no built-in dictation. Type instead.");
        if (dictation) {
          const t = await dictation.stop();
          dictation = null;
          b.classList.remove("primary");
          if (t) { input.value = (input.value ? input.value + " " : "") + t; input.dispatchEvent(new Event("input")); }
          if (voiceMode) send("spoken");
          return;
        }
        speaking?.hush(); // don't transcribe the question being read aloud
        const base = input.value;
        dictation = createLiveDictation({
          lang: ctx.settings().transcription?.language || "auto",
          onText: (f, i) => { input.value = (base ? base + " " : "") + f + (i ? " " + i : ""); input.dispatchEvent(new Event("input")); },
          onError: (err) => toast(err.message, { error: true }),
        });
        dictation.start();
        b.classList.add("primary");
      }
    } catch (err) { errorToast(err); }
  });

  async function finish() {
    if (dictation) { await dictation.stop(); dictation = null; }
    const mine = myWords(session.turns);
    if (!mine) return toast("Answer something first — a sentence is enough.");
    const choice = await sheet({
      title: "Make a draft",
      body: html`<p style="margin-top:0">How should your answers become a draft?</p>
        <div class="stack-sm">
          <button class="day-field" data-c="arrange"><span class="k">Arrange my words</span><span class="v small" style="font-family:var(--font-ui)">Claude puts your answers in order, joins sentences and drops repetition — using only what you said — and lists what's still open. You review it, with any added meaning flagged.</span></button>
          <button class="day-field" data-c="mine"><span class="k">As I said them</span><span class="v small" style="font-family:var(--font-ui)">Your answers one after another, unchanged.</span></button></div>`,
      setup: (d, close) => on(d, "click", "[data-c]", (ev, x) => close(x.dataset.c)),
    });
    if (!choice) return;
    let text = mine, threads = [], draftedBy, model = ctx.settings().ai?.model || "";
    if (choice === "arrange") {
      const close = toast("Arranging your words…", { timeout: 0 });
      try {
        const ai = await assistant(ctx);
        const d = await ai.draftPiece(session.turns, { title: piece().title });
        model = d.model || ai.model;
        text = String(d.draft || "").trim() || mine;
        draftedBy = `ai:${model}`;
        threads = [...(d.open_questions || []).map((q) => ({ kind: "question", text: q })), ...(d.needs_source || []).map((q) => ({ kind: "source", text: q }))];
      } catch (err) { close(); return errorToast(err); }
      close();
    }
    const fid = checkFidelity(mine, text);
    const flags = fid.warnings.filter((w) => w.type !== "shortened" && w.type !== "dropped-words");
    const final = await sheet({
      title: "Review the draft",
      wide: true,
      body: html`${draftedBy ? (flags.length ? html`<ul class="warnings">${flags.map((w) => html`<li class="${w.severity}">${raw(icon(w.severity === "warn" ? "warn" : "info"))}<span>${w.message}</span></li>`)}</ul>` : html`<div class="notice ok">${raw(icon("check"))}<span>No added meaning detected against what you said.</span></div>`) : ""}
        <label class="field" style="margin-top:12px"><span>Added to the end of your draft</span><textarea class="textarea" data-t style="font-family:var(--font-write);font-size:1.05rem;min-height:220px">${text}</textarea></label>
        ${draftedBy ? html`<details class="layer" style="margin-top:10px"><summary>Compared with your answers</summary><div class="diff">${wordDiff(mine, text).map((p) => p.op === "same" ? p.text : p.op === "add" ? html`<ins>${p.text}</ins>` : html`<del>${p.text}</del>`)}</div></details>` : ""}
        ${threads.length ? html`<div class="section-title" style="margin-top:14px">Still open — pin to the corkboard as Claude's notes</div>
          <div class="stack-sm">${threads.map((t, i) => html`<label class="check"><input type="checkbox" data-thread="${i}" checked> <span><b>${t.kind === "source" ? "Needs a source:" : "Question:"}</b> ${t.text}</span></label>`)}</div>` : ""}`,
      foot: html`<button class="btn" data-close>Back to the conversation</button><button class="btn primary" data-ok>Add to the draft</button>`,
      setup: (d, close) => d.querySelector("[data-ok]").addEventListener("click", () => close({
        text: d.querySelector("[data-t]").value.trim(),
        keep: [...d.querySelectorAll("[data-thread]")].filter((x) => x.checked).map((x) => threads[Number(x.dataset.thread)]),
      })),
    });
    if (!final) return;
    const now = ctx.now();
    let p = piece();
    let boardId = p.board && ctx.store.get(p.board) ? p.board : null;
    if (final.keep.length && !boardId) {
      const b = makeBoard({ title: p.title, piece: p.id, about: "The thinking behind this piece" }, { now });
      await ctx.store.put(b);
      boardId = b.id;
    }
    for (const pin of threadPins(final.keep, { board: boardId, pins: boardId ? boardParts(ctx.records(), boardId).pins : [], now, model })) await ctx.store.put(pin);
    p = piece();
    await ctx.store.put({
      ...p,
      body: appendDraft(p.body, final.text),
      board: boardId || p.board,
      status: p.status === "idea" && final.text ? "drafting" : p.status,
      talks: [...(p.talks || []), talkRecord(session, { now, model, draftedBy })],
      updated: now,
    });
    await ctx.store.deleteKv(keyOf(id));
    toast(final.keep.length ? `Added to the draft · ${final.keep.length} open on the corkboard` : "Added to the draft");
    ctx.navigate(`#/piece/${id}`, { replace: true });
  }
}
