// Library: what you keep rather than file under a day. Your own starred passages, notes and lists
// (entries on the Library shelf, src/core/shelf.js), then documents (often written by someone else —
// a therapist's notes, a letter) and imported AI conversations, each with its author, date and source.

import { html, raw, on, sheet, toast, errorToast, promptSheet } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { entryCard } from "../ui/components.js";
import { makeEntry } from "../core/model.js";
import { parseConversation } from "../core/conversation.js";
import { extractTags } from "../core/markdown.js";
import { SHELF, shelfSections, listBody, listItems, toggleItem } from "../core/shelf.js";
import { updateEntry } from "../app/actions.js";

export async function mount(el, ctx, route, ui) {
  ui.setTitle("Library");

  function render() {
    const all = ctx.store.all("entry");
    const docs = all.filter((e) => e.kind === "document").sort((a, b) => String(b.created).localeCompare(String(a.created)));
    const convos = all.filter((e) => e.kind === "conversation").sort((a, b) => String(b.created).localeCompare(String(a.created)));
    const readings = ctx.store.all("interpretation").filter((i) => i.status !== "dismissed" && i.kind !== "connection");
    const shelf = shelfSections(all);
    const card = (e) => entryCard(e, { showDay: true, today: ctx.today() });
    const listCard = (e) => {
      const items = listItems(e.body);
      const done = items.filter((i) => i.done).length;
      const locked = e.sealed && e.body == null;
      return html`<div class="card shelf-list-card"><a class="shelf-list-head" href="#/entry/${e.id}"><b>${e.title || "A list"}</b><span class="small muted">${locked ? "Sealed" : `${done} of ${items.length} done`}</span></a>
        ${locked ? "" : items.slice(0, 8).map((it) => html`<button type="button" class="shelf-item${it.done ? " done" : ""}" data-act="tick" data-id="${e.id}" data-line="${it.line}" aria-pressed="${it.done}"><span class="box">${it.done ? "✓" : ""}</span><span>${it.text}</span></button>`)}
        ${items.length > 8 ? html`<a class="small" href="#/entry/${e.id}">${items.length - 8} more…</a>` : ""}</div>`;
    };
    el.innerHTML = String(html`
      <h2 class="view-title">Library</h2>
      <p class="view-sub">What you keep: passages you've starred, notes and lists, and documents and conversations with their author and source. Someone else's words stay theirs; an AI's reading stays labelled as one.</p>
      <div class="btn-row"><button class="btn primary" data-act="new-note">${raw(icon("edit"))}New note</button><button class="btn" data-act="new-list">${raw(icon("check"))}New list</button></div>
      <div class="section-title">★ Starred</div>
      ${shelf.starred.length ? shelf.starred.map(card) : html`<p class="muted">Select words in any journal entry and tap <b>★ Star a passage</b>: they're kept here with a link back to their day.</p>`}
      <div class="section-title">Notes</div>
      ${shelf.notes.length ? shelf.notes.map(card) : html`<p class="muted">Notes that belong here rather than to a day. On Today, tap <b>Journal</b> under the box to switch a note to <b>★ Library</b>; or move any entry here from its ⋯ menu.</p>`}
      <div class="section-title">Lists</div>
      ${shelf.lists.length ? shelf.lists.map(listCard) : html`<p class="muted">Books to read, things that help, anything with tick-boxes.</p>`}
      <div class="btn-row" style="margin-top:22px"><a class="btn" href="#/document/new">${raw(icon("file"))}Add a document</a><button class="btn" data-act="paste">${raw(icon("chat"))}Paste text or a conversation</button></div>
      <div class="section-title">Documents</div>
      ${docs.length ? docs.map((e) => entryCard(e, { showDay: true, today: ctx.today() })) : html`<p class="muted">Add notes from a therapist, a letter, a PDF — anything worth connecting to your experiences. Documents default to <b>No AI</b>; you choose.</p>`}
      <div class="section-title">Conversations</div>
      ${convos.length ? convos.map((e) => entryCard(e, { showDay: true, today: ctx.today() })) : html`<p class="muted">Conversations from “Talk it through”, or ones you paste from ChatGPT, Claude or elsewhere.</p>`}
      ${readings.length ? html`<div class="section-title">AI readings</div><p class="small muted">${readings.length} saved reading${readings.length === 1 ? "" : "s"}, each attached to its document and labelled as hypotheses.</p>` : ""}`);
    ctx.media.hydrate(el);
  }
  render();
  ui.onStore(() => render());

  on(el, "click", "[data-act=tick]", async (ev, b) => {
    const e = ctx.store.get(b.dataset.id);
    if (e) await updateEntry(ctx, e, { body: toggleItem(e.body, Number(b.dataset.line)) }).catch(errorToast);
  });
  on(el, "click", "[data-act=new-note]", async () => {
    const body = await promptSheet({ title: "New note", label: "Note", multiline: true, placeholder: "Kept in your Library, not in a day.", confirm: "Save" });
    if (!body?.trim()) return;
    try {
      const e = await ctx.store.put(makeEntry({ shelf: SHELF, body: body.trim(), tags: extractTags(body), source: { system: "living-journal", device: ctx.deviceName() } }, { tz: ctx.tz() }));
      toast("Saved to your Library", { action: "Open", onAction: () => ctx.navigate(`#/entry/${e.id}`) });
    } catch (err) { errorToast(err); }
  });
  on(el, "click", "[data-act=new-list]", async () => {
    const title = await promptSheet({ title: "New list", label: "What's it called?", placeholder: "Books to read", confirm: "Next" });
    if (!title?.trim()) return;
    const lines = await promptSheet({ title: title.trim(), label: "Items, one per line (you can add more later)", multiline: true, confirm: "Make the list" });
    if (lines == null) return;
    try {
      const e = await ctx.store.put(makeEntry({ kind: "list", shelf: SHELF, title: title.trim(), body: listBody(lines), source: { system: "living-journal", device: ctx.deviceName() } }, { tz: ctx.tz() }));
      toast("List made", { action: "Open", onAction: () => ctx.navigate(`#/entry/${e.id}`) });
    } catch (err) { errorToast(err); }
  });

  on(el, "click", "[data-act=paste]", async () => {
    const v = await sheet({
      title: "Paste text or a conversation",
      body: html`<label class="field"><span>Text</span><textarea class="textarea" data-t autofocus style="min-height:200px" placeholder="Paste writing, notes, or a whole conversation. Lines starting with “You:”, “ChatGPT:”, “Claude:”, “User:”, “Assistant:” are recognised as turns."></textarea></label>
        <div class="row"><label class="field grow"><span>Date</span><input class="input" type="date" data-d value="${ctx.today()}"></label>
        <label class="field grow"><span>From</span><select class="select" data-s><option value="">Somewhere else</option><option>ChatGPT</option><option>Claude</option><option>Notes app</option><option>Email</option></select></label></div>
        <label class="switch"><input type="checkbox" data-noai><span><span class="t">No AI</span><br><span class="d">Never send this to any AI</span></span></label>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => d.querySelector("[data-ok]").addEventListener("click", () => close({ t: d.querySelector("[data-t]").value, day: d.querySelector("[data-d]").value, from: d.querySelector("[data-s]").value, noai: d.querySelector("[data-noai]").checked })),
    });
    if (!v?.t?.trim()) return;
    try {
      const turns = parseConversation(v.t);
      const isConvo = turns.length >= 2;
      const e = makeEntry({
        kind: isConvo ? "conversation" : "text",
        day: v.day || ctx.today(),
        body: isConvo ? turns.filter((t) => t.role === "self").map((t) => t.text).join("\n\n") : v.t.trim(),
        tags: extractTags(v.t),
        privacy: v.noai ? "no-ai" : "normal",
        conversation: isConvo ? { turns, imported_from: v.from || undefined, original: v.t } : undefined,
        source: { system: "paste", from: v.from || undefined },
        title: isConvo && v.from ? `Conversation with ${v.from}` : undefined,
        shelf: isConvo ? undefined : SHELF,
      }, { tz: ctx.tz() });
      const saved = await ctx.store.put(e);
      toast(isConvo ? `Saved: ${turns.filter((t) => t.role === "self").length} of your turns as the entry, the full conversation alongside.` : "Saved", { action: "Open", onAction: () => ctx.navigate(`#/entry/${saved.id}`) });
    } catch (err) { errorToast(err); }
  });
}
