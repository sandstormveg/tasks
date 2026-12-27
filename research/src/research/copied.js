// Copied: what you've copied on this PC, beside the donut that eats it. The list lives in the Copied clipboard
// (joyvis donut/, the Win + V pop-up), which answers this page only, from this PC only (127.0.0.1). Nothing here
// is part of your library until you feed it to the donut, and passwords and codes are never on the list.
//
// Asking the PC makes the browser ask you once for permission, so nothing is asked until you press the button.

import { html, raw, toast } from "../ui/dom.js";
import { icon } from "../ui/icons.js";

export const BASE = "http://127.0.0.1:47616";
const PREF = "research.copied.on";
const STEP = 8;
const EVERY = 4000;
const KIND = { link: "link", words: "words", code: "code", picture: "picture", files: "files", colour: "colour" };

const wanted = () => { try { return localStorage.getItem(PREF) === "1"; } catch { return false; } };
const want = (on) => { try { if (on) localStorage.setItem(PREF, "1"); else localStorage.removeItem(PREF); } catch { /* private window: fine */ } };
/** A phone has no Copied clipboard to ask. */
const onPc = () => typeof matchMedia !== "undefined" && matchMedia("(hover: hover) and (pointer: fine)").matches;

/** "just now", "12 min ago", "3 h ago", then the day. */
export function ago(at, now = Date.now()) {
  const s = Math.max(0, now / 1000 - at);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

async function ask(path, options) {
  const r = await fetch(BASE + path, { cache: "no-store", ...options });
  if (!r.ok) throw new Error(String(r.status));
  return r;
}

/** Mounted once into `el`. donut: what mountDonut returned, so eating looks the same wherever it's fed from. */
export function mountCopied(el, ctx, donut, { cleanup } = {}) {
  if (!onPc()) return;
  let clips = [], more = false, version = null, show = STEP, open = wanted(), timer = 0, gone = false, state = "";
  const pictures = new Map(); // clip id -> object URL
  cleanup?.(() => { gone = true; clearTimeout(timer); for (const u of pictures.values()) URL.revokeObjectURL(u); });

  const card = (c) => html`<li class="copied-card ${c.fed ? "fed" : ""}" data-kind="${c.kind}">
      <div class="copied-body">${c.kind === "picture" ? html`<img alt="Copied picture" data-copied-pic="${c.id}">` : c.kind === "colour" ? html`<span class="copied-swatch" style="background:${/^#[0-9a-f]{3,8}$/i.test(c.text) ? c.text : "none"}"></span>${c.text}` : c.text}</div>
      <div class="copied-foot"><span class="faint small" title="${c.from?.title || c.app || ""}">${KIND[c.kind] || "words"} · ${ago(c.at)}</span>
        ${c.fed ? html`<span class="copied-done small">${raw(icon("check"))}Eaten</span>` : c.kind === "files" ? "" : html`<button type="button" class="btn small" data-copied-feed="${c.id}">Feed</button>`}</div></li>`;

  function draw() {
    if (!open) {
      el.innerHTML = String(html`<button type="button" class="chip ghost copied-start" data-copied-start>${raw(icon("file"))}Show what I've copied on this PC</button>`);
      return;
    }
    el.innerHTML = String(html`<section class="copied" aria-label="Copied on this PC">
      <header><h3>Copied on this PC</h3><span class="grow"></span><button type="button" class="btn small ghost" data-copied-hide>Hide</button></header>
      ${state ? html`<p class="small muted">${state}</p>` : clips.length ? html`<ul class="copied-list">${clips.map(card)}</ul>${more ? html`<button type="button" class="btn small ghost" data-copied-more>Show more</button>` : ""}` : html`<p class="small muted">Nothing copied yet.</p>`}
    </section>`);
    for (const img of el.querySelectorAll("[data-copied-pic]")) picture(img);
  }

  async function picture(img) {
    const id = img.dataset.copiedPic;
    try {
      if (!pictures.has(id)) pictures.set(id, URL.createObjectURL(await (await ask(`/picture/${id}?small=1`)).blob()));
      img.src = pictures.get(id);
    } catch { img.alt = "This picture can't be shown."; }
  }

  async function look() {
    clearTimeout(timer);
    if (gone || !open) return;
    if (!document.hidden) {
      const before = JSON.stringify([version, state]);
      try {
        const got = await (await ask(`/clips?limit=${show}`)).json();
        ({ clips, more } = got);
        version = `${got.version}:${show}:${Math.floor(Date.now() / 60000)}`;
        state = "";
      } catch { state = "The Copied clipboard isn't running on this PC. It starts with Joy when “Copied clipboard” is on in her settings."; }
      if (!gone && open && JSON.stringify([version, state]) !== before) draw();
    }
    if (!gone && open) timer = setTimeout(look, EVERY);
  }

  async function feed(id, button) {
    const c = clips.find((x) => x.id === id);
    if (!c) return;
    button.disabled = true;
    try {
      const payload = { from: c.from || null };
      if (c.kind === "picture") { const b = await (await ask(`/picture/${id}`)).blob(); payload.files = [new File([b], "", { type: b.type || "image/png" })]; }
      else payload.text = (await (await ask(`/clip/${id}`)).json()).text;
      const got = await donut.eat(payload, { stay: true });
      if (!got) { button.disabled = false; return; }
      c.fed = true;
      draw();
      await ask("/fed", { method: "POST", body: JSON.stringify({ id }) }).catch(() => {}); // it's saved here either way
    } catch { button.disabled = false; toast("I couldn't get that one from the clipboard on this PC. It's still there, so try again.", { error: true }); }
  }

  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.copiedFeed) feed(b.dataset.copiedFeed, b);
    else if ("copiedStart" in b.dataset) { open = true; want(true); state = "Looking…"; draw(); look(); }
    else if ("copiedHide" in b.dataset) { open = false; want(false); clearTimeout(timer); draw(); }
    else if ("copiedMore" in b.dataset) { show += STEP * 2; look(); }
  });
  draw();
  if (open) look();
}
