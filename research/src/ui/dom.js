// Small DOM toolkit: an escaping `html` template, event delegation, toasts and
// sheets. Views build strings with `html` (interpolations are escaped unless
// wrapped in `raw`), so user text can never become markup by accident.

import { escapeHtml } from "../core/markdown.js";
import { icon } from "./icons.js";

class Raw { constructor(s) { this.s = String(s); } toString() { return this.s; } }
export const raw = (s) => new Raw(s);

function render(v) {
  if (v == null || v === false) return "";
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  return escapeHtml(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return raw(out);
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Delegated listener: on(root, "click", "[data-act]", (e, el) => …). Returns off(). */
export function on(root, type, selector, handler, opts) {
  const fn = (e) => {
    const el = e.target.closest(selector);
    if (el && root.contains(el)) handler(e, el);
  };
  root.addEventListener(type, fn, opts);
  return () => root.removeEventListener(type, fn, opts);
}

export function debounce(fn, ms) {
  let t;
  let pending = null; // the arguments of a call still waiting, or null
  const d = (...a) => { clearTimeout(t); pending = a; t = setTimeout(() => { pending = null; fn(...a); }, ms); };
  // Run a waiting call now; nothing to do if none is waiting (e.g. it was cancelled).
  d.flush = () => { clearTimeout(t); if (pending) { const a = pending; pending = null; fn(...a); } };
  d.cancel = () => { clearTimeout(t); pending = null; };
  return d;
}

export function autosize(ta, max = 0.55) {
  const fit = () => {
    ta.style.height = "auto";
    const limit = window.innerHeight * max;
    ta.style.height = Math.min(limit, ta.scrollHeight + 2) + "px";
  };
  ta.addEventListener("input", fit);
  requestAnimationFrame(fit);
  return fit;
}

// ---------- toasts ----------

let toastRoot;
export function toast(message, { action, onAction, timeout = 4200, error = false } = {}) {
  if (!toastRoot) {
    toastRoot = document.createElement("div");
    toastRoot.className = "toasts";
    toastRoot.setAttribute("role", "status");
    toastRoot.setAttribute("aria-live", "polite");
    document.body.appendChild(toastRoot);
  }
  const el = document.createElement("div");
  el.className = "toast" + (error ? " error" : "");
  el.innerHTML = `<span>${escapeHtml(message)}</span>${action ? `<button type="button">${escapeHtml(action)}</button>` : ""}`;
  const close = () => { el.remove(); };
  if (action) el.querySelector("button").addEventListener("click", () => { close(); onAction?.(); });
  toastRoot.appendChild(el);
  if (timeout) setTimeout(close, timeout);
  return close;
}

export function errorToast(err, fallback = "Something went wrong") {
  console.error(err);
  return toast(err?.message || fallback, { error: true, timeout: 7000 });
}

// ---------- sheets (modal dialogs) ----------

/**
 * Open a sheet. content: html string; setup(dialog, close) wires behaviour.
 * Resolves with whatever close(value) is called with (undefined on dismiss).
 */
export function sheet({ title, body, foot, setup, wide = false, dismissable = true }) {
  return new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "sheet";
    if (wide) d.style.maxWidth = "820px";
    d.innerHTML = `
      <div class="sheet-head"><h3>${escapeHtml(title || "")}</h3>${dismissable ? `<button class="btn icon ghost small" data-close aria-label="Close">${icon("close")}</button>` : ""}</div>
      <div class="sheet-body">${render(body)}</div>
      ${foot ? `<div class="sheet-foot">${render(foot)}</div>` : ""}`;
    document.body.appendChild(d);
    let done = false;
    const close = (value) => {
      if (done) return;
      done = true;
      if (d.open) d.close();
      d.remove();
      resolve(value);
    };
    // Writing in a sheet is never thrown away by accident (Silica lost 20 minutes of it, 1 Jan). Dragging to select
    // text and letting go outside the sheet counts as a click on the backdrop, so the press must start there too; and
    // once something is typed, a click outside does nothing and Esc asks first.
    const typed = new Set();
    let pressedOut = false, warned = false;
    const fields = "textarea, input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=button]), [contenteditable=true]";
    d.addEventListener("input", (e) => { if (e.target.matches?.(fields)) { typed.add(e.target); warned = false; } });
    const unsaved = () => [...typed].some((f) => f.isConnected && (f.value ?? f.textContent).trim());
    const warn = () => {
      warned = true;
      let note = d.querySelector(".sheet-keep");
      if (!note) { note = document.createElement("p"); note.className = "sheet-keep small"; note.setAttribute("role", "status"); d.querySelector(".sheet-head").after(note); }
      note.textContent = "Your writing is still here. Save it below, or press Esc again to close without saving.";
    };
    d.addEventListener("pointerdown", (e) => { pressedOut = e.target === d; });
    d.addEventListener("cancel", (e) => {
      if (e.target !== d) return;
      e.preventDefault();
      if (!dismissable) return;
      if (unsaved() && !warned) warn(); else close(undefined);
    });
    d.addEventListener("close", () => close(undefined)); // the browser can close it by itself on a second Esc
    d.addEventListener("click", (e) => {
      if (e.target === d && dismissable && pressedOut) { if (unsaved()) warn(); else close(undefined); }
      if (e.target.closest("[data-close]")) close(undefined);
    });
    d.showModal();
    setup?.(d, close);
    const first = d.querySelector("[autofocus]");
    // Focus the first field after the open animation — unless you've already moved into another one.
    if (first) setTimeout(() => { const at = document.activeElement; if (!at || at === d || at === document.body || !d.contains(at)) first.focus(); }, 30);
  });
}

export function confirmSheet(message, { title = "Are you sure?", confirm = "Confirm", danger = false, detail = "" } = {}) {
  return sheet({
    title,
    body: html`<p style="margin-top:0">${message}</p>${detail ? html`<p class="muted small">${detail}</p>` : ""}`,
    foot: html`<button class="btn" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" data-ok>${confirm}</button>`,
    setup: (d, close) => d.querySelector("[data-ok]").addEventListener("click", () => close(true)),
  }).then((v) => v === true);
}

const DRAFT = "draft.";
export function readDraft(key) { try { return localStorage.getItem(DRAFT + key) || ""; } catch { return ""; } }
export function keepDraft(key, text) { try { if (text) localStorage.setItem(DRAFT + key, text); else localStorage.removeItem(DRAFT + key); } catch { /* the sheet still holds it */ } }
export const clearDraft = (key) => keepDraft(key, "");

export function promptSheet({ title, label = "", value = "", placeholder = "", multiline = false, confirm = "Save", hint = "", type = "text", draft = "" }) {
  // draft: a name to keep the words under on this device while you write, so nothing that closes the sheet or the page
  // loses them. Whoever asked clears it (clearDraft) once the answer is saved.
  const kept = draft ? readDraft(draft) : "";
  if (kept && kept !== value) { value = kept; hint = hint || "Brought back what you were writing."; }
  const field = multiline
    ? html`<textarea class="textarea" data-in placeholder="${placeholder}" autofocus>${value}</textarea>`
    : html`<input class="input" data-in type="${type}" value="${value}" placeholder="${placeholder}" autofocus autocomplete="off">`;
  return sheet({
    title,
    body: html`<label class="field">${label ? html`<span>${label}</span>` : ""}${field}</label>${hint ? html`<div class="hint">${hint}</div>` : ""}`,
    foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>${confirm}</button>`,
    setup: (d, close) => {
      const input = d.querySelector("[data-in]");
      const ok = () => close(input.value);
      if (draft) input.addEventListener("input", () => keepDraft(draft, input.value));
      d.querySelector("[data-ok]").addEventListener("click", ok);
      if (!multiline) input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } });
    },
  });
}

// ---------- formatting ----------

export function timeOf(iso) {
  const m = /T(\d{2}):(\d{2})/.exec(iso || "");
  return m ? `${m[1]}:${m[2]}` : "";
}

export function plural(n, one, many = one + "s") {
  return `${n} ${n === 1 ? one : many}`;
}

export function bytes(n) {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function agoLabel(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!t) return "";
  const s = Math.round((now - t) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function download(filename, blobOrText, type = "application/octet-stream") {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * The pictures in a paste (Ctrl+V, or Paste from a phone's long-press menu), as Files.
 * Browsers list a pasted picture under clipboardData.items; some only under .files.
 */
export function pastedImages(e) {
  const dt = e.clipboardData;
  if (!dt) return [];
  const isImage = (t) => /^image\//.test(t || "");
  const out = [];
  for (const it of dt.items || []) if (it.kind === "file" && isImage(it.type)) { const f = it.getAsFile(); if (f) out.push(f); }
  if (!out.length) for (const f of dt.files || []) if (isImage(f.type)) out.push(f);
  return out;
}

export function pickFiles({ accept = "", multiple = false, capture } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    if (capture) input.capture = capture;
    input.style.display = "none";
    input.addEventListener("change", () => { resolve([...input.files]); input.remove(); }, { once: true });
    input.addEventListener("cancel", () => { resolve([]); input.remove(); }, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}
