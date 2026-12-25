// "Request a change": point at anything on the page, or select some words, say what should be different, and it's
// saved for Joy or another helper (Silica, 26 Dec: "highlight anything and request changes").
// Each request is its own new file, requests/<id>.json, in the private data repo, so it never meets a sync.
// Self-contained (no imports, own styles) because the Tasks page uses a copy of this file
// (request-change.js in sandstormveg/tasks): change it here, then copy it there.
// What someone typed in a box is never read, only the box's name: some boxes hold keys.

export const HELPERS = [["joy", "Joy"], ["anyone", "Anyone"], ["world-director", "World Director"], ["sentaur", "Sentaur"], ["daimon", "Daimon"]];
const QUEUE = "change_requests_waiting";
const UNIT = "button, a, summary, label, input, select, textarea, [role=button], [data-id], [data-task-key], h1, h2, h3, h4, p, li, td, img, canvas";
const FIELD = "input, textarea, select";

const squash = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const store = {
  read() { try { const q = JSON.parse(localStorage.getItem(QUEUE) || "[]"); return Array.isArray(q) ? q : []; } catch { return []; } },
  write(q) { localStorage.setItem(QUEUE, JSON.stringify(q)); },
};

export const requestId = (at = new Date(), rand = Math.random()) => `r-${at.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}-${Math.floor(rand * 36 ** 4).toString(36).padStart(4, "0")}`;

/** The page's address without its ?query, which can carry shared links and words. */
export const plainAddress = (href) => { const u = new URL(href); return u.origin + u.pathname + u.hash; };

/** Send one request. "saved", "waiting" (try again later) or "refused" (the key can't write there). */
export async function sendRequest(req, { repo, token, fetcher = fetch }) {
  const bytes = new TextEncoder().encode(`${JSON.stringify(req, null, 2)}\n`);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  let res;
  try {
    res = await fetcher(`https://api.github.com/repos/${repo}/contents/requests/${req.id}.json`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify({ message: `Change request ${req.id}`, content: btoa(bin) }),
    });
  } catch { return "waiting"; }
  if (res.ok || res.status === 422) return "saved"; // 422: this id is already there, sent by another tab
  return [401, 403, 404].includes(res.status) ? "refused" : "waiting";
}

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.ring { position: fixed; z-index: 1; pointer-events: none; border: 3px solid #ffb300; border-radius: 6px; box-shadow: 0 0 0 2px rgba(0,0,0,.55); }
.bar, .panel { position: fixed; z-index: 2; background: var(--surface, var(--panel, #fffdf9)); color: var(--ink, var(--text, #2a2622)); border: 1px solid var(--line, var(--border, #998f84)); border-radius: 12px; box-shadow: 0 10px 34px rgba(0,0,0,.4); font: 15px/1.4 var(--font-ui, system-ui, sans-serif); }
.bar { left: 50%; top: 14px; transform: translateX(-50%); display: flex; gap: 12px; align-items: center; padding: 8px 8px 8px 16px; max-width: calc(100vw - 20px); }
.panel { right: 16px; bottom: 16px; width: min(380px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; padding: 14px; display: grid; gap: 10px; }
.panel.top { bottom: auto; top: 16px; }
h2 { margin: 0; font-size: 16px; }
.what { margin: 0; padding: 6px 10px; border-left: 3px solid #ffb300; max-height: 5.6em; overflow: auto; overflow-wrap: anywhere; font-size: 14px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.end { justify-content: flex-end; }
textarea, select, button { font: inherit; color: inherit; background: var(--surface-2, var(--panel-2, #f0ebe2)); border: 1px solid var(--line, var(--border, #998f84)); border-radius: 8px; }
textarea { width: 100%; min-height: 92px; padding: 8px 10px; resize: vertical; }
select, button { min-height: 36px; padding: 5px 12px; }
button { cursor: pointer; }
button.go { background: var(--accent, #a8502c); color: var(--accent-ink, #05070a); border-color: transparent; font-weight: 700; }
:focus-visible { outline: 3px solid #ffb300; outline-offset: 2px; }
label { display: flex; gap: 8px; align-items: center; }
.err { margin: 0; color: var(--danger, #ff6b6b); }
[hidden] { display: none !important; }`;

/**
 * button: what starts it. app: "Tasks" or "Research". repo() and token() are read at the moment of sending.
 * toast(message) shows a short line. Returns { start, stop, flush }.
 */
export function installRequestChange({ button, app, repo, token, toast }) {
  const host = document.createElement("div");
  host.id = "request-change";
  host.style.cssText = "position:fixed;inset:0;z-index:2147483000;pointer-events:none";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>${CSS}</style>
    <div class="ring" hidden></div>
    <div class="bar" style="pointer-events:auto" role="status" hidden><span>Click anything, or select some words</span><button type="button" data-do="stop">Cancel</button></div>
    <form class="panel" style="pointer-events:auto" role="dialog" aria-label="Request a change" hidden>
      <h2>Request a change</h2>
      <p class="what"></p>
      <div class="row"><button type="button" data-do="wider">Wider</button><button type="button" data-do="again">Pick something else</button></div>
      <textarea aria-label="What should change?" placeholder="What should change? Type it or say it."></textarea>
      <p class="err" role="alert" hidden></p>
      <div class="row"><label>For <select>${HELPERS.map(([id, name]) => `<option value="${id}">${name}</option>`).join("")}</select></label></div>
      <div class="row end"><button type="button" data-do="stop">Cancel</button><button type="submit" class="go">Send</button></div>
    </form>`;
  document.body.append(host);
  const $ = (s) => root.querySelector(s);
  const [ring, bar, panel, words, err] = [$(".ring"), $(".bar"), $(".panel"), $("textarea"), $(".err")];
  // Outside this box the page sees typing as coming from a plain <div>, so a board would take Delete or Ctrl+V as its own.
  for (const type of ["keydown", "keyup", "keypress", "paste", "copy", "cut", "beforeinput", "input", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "wheel", "contextmenu"]) host.addEventListener(type, (e) => e.stopPropagation());

  let picking = false, blockUntil = 0, chain = [], at = 0, quote = "", stale = "";
  const mine = (e) => e.composedPath().includes(host);
  const pageText = () => { const s = getSelection(); return s && !s.isCollapsed && !host.contains(s.anchorNode) ? squash(s, 1500) : ""; };

  /** From what was pointed at out to the whole page; a board frame counts though its cards sit beside it, not in it. */
  function widen(from, x, y) {
    let el = from?.closest?.("svg") || from;
    const out = [];
    const frames = [...document.querySelectorAll(".pin-frame")].map((f) => ({ f, r: f.getBoundingClientRect() }))
      .filter(({ r }) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom).sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height).map(({ f }) => f);
    el = el?.closest?.(UNIT) || el;
    const pin = el?.closest?.(".pin:not(.pin-frame)");
    if (!pin && frames.length && !el?.closest?.("button, a")) el = frames[0];
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const a = out.length && out[out.length - 1].getBoundingClientRect(), b = n.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      if (a && Math.abs(a.width - b.width) < 4 && Math.abs(a.height - b.height) < 4) { if (n.matches("[data-id], [data-task-key]")) out[out.length - 1] = n; }
      else out.push(n);
      if (n === pin || n === frames[0]) out.push(...frames.filter((f) => !out.includes(f)));
    }
    if (out[out.length - 1] !== document.body) out.push(document.body);
    return out;
  }
  const name = (el) => {
    if (el === document.body) return "The whole page";
    if (el.matches(".pin-frame")) return `Frame: ${squash(el.querySelector(".frame-title")?.textContent, 80) || "untitled"}`;
    const field = el.matches(FIELD);
    const hint = el.getAttribute("title");
    return squash(el.getAttribute("aria-label") || (field ? el.getAttribute("placeholder") || hint || el.name || el.id : el.alt || el.innerText || hint), 160) || el.tagName.toLowerCase();
  };
  const path = (el) => {
    const parts = [];
    for (let n = el; n && n !== document.body && parts.length < 5; n = n.parentElement) {
      if (n.id) { parts.unshift(`#${n.id}`); break; }
      parts.unshift(n.tagName.toLowerCase() + [...n.classList].slice(0, 3).map((c) => `.${c}`).join(""));
    }
    return parts.join(" > ") || "body";
  };
  const describe = () => {
    const el = chain[at];
    const pin = el.closest("[data-id]"), task = el.closest("[data-task-key]");
    const frame = chain.slice(at).find((n) => n.matches(".pin-frame"));
    return {
      name: name(el), text: quote || (el === document.body || el.matches(FIELD) ? "" : squash(el.innerText, 600)), selected: !!quote, element: path(el),
      ...(pin && { item: pin.dataset.id }), ...(frame && { frame: frame.dataset.id }), ...(task && { task: task.dataset.taskKey }),
    };
  };

  function outline(el) {
    ring.hidden = !el;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const l = Math.max(2, r.left - 4), t = Math.max(2, r.top - 4);
    Object.assign(ring.style, { left: `${l}px`, top: `${t}px`, width: `${Math.max(8, Math.min(innerWidth - 2, r.right + 4) - l)}px`, height: `${Math.max(8, Math.min(innerHeight - 2, r.bottom + 4) - t)}px` });
  }
  function show() {
    const el = chain[at];
    outline(el);
    $(".what").textContent = quote ? `“${quote}”` : name(el);
    $("[data-do=wider]").hidden = !!quote || at >= chain.length - 1;
    const r = el.getBoundingClientRect();
    panel.classList.toggle("top", el !== document.body && r.right > innerWidth - 400 && r.top > innerHeight / 2);
    panel.hidden = false;
    words.focus();
  }
  function choose(el, x, y, text) {
    picking = false;
    bar.hidden = true;
    chain = widen(el, x, y);
    at = 0;
    quote = text;
    show();
  }
  function pick() {
    panel.hidden = true;
    stale = pageText();
    picking = true;
    bar.hidden = false;
    outline(null);
  }
  function stop() {
    picking = false;
    bar.hidden = panel.hidden = true;
    outline(null);
    words.value = "";
    err.hidden = true;
    button.focus({ preventScroll: true });
  }
  function start() {
    err.hidden = true;
    const text = pageText();
    if (!text) return pick();
    const range = getSelection().getRangeAt(0), r = range.getBoundingClientRect();
    const node = range.commonAncestorContainer;
    choose(node.nodeType === 1 ? node : node.parentElement, r.left + r.width / 2, r.top + r.height / 2, text);
  }

  // While picking, the page doesn't hear the mouse at all, so nothing opens, drags or gets ticked.
  const under = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); return el && el !== host ? el : null; };
  for (const type of ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click", "dblclick", "dragstart", "contextmenu"]) {
    window.addEventListener(type, (e) => {
      if (mine(e)) return;
      if (!picking) { if (performance.now() < blockUntil && type !== "pointermove") { e.stopImmediatePropagation(); if (type === "click") { e.preventDefault(); blockUntil = 0; } } return; }
      e.stopImmediatePropagation();
      // mousedown keeps its default, so words can still be selected by dragging over them
      if (["click", "dblclick", "dragstart", "contextmenu"].includes(type) || (type === "mousedown" && e.target.closest?.(`${FIELD}, button`))) e.preventDefault();
      if (type === "click") blockUntil = 0;
      if (type === "pointermove") { const el = under(e); outline(el && !e.buttons ? widen(el, e.clientX, e.clientY)[0] : null); }
      if (type === "pointerup" && e.button === 0) {
        const el = under(e), { clientX: x, clientY: y } = e;
        if (!el) return;
        blockUntil = performance.now() + 400; // the one click that follows this press belongs to the pick
        setTimeout(() => { if (!picking) return; const text = pageText(); choose(el, x, y, text === stale ? "" : text); }, 0);
      }
    }, true);
  }
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || (!picking && panel.hidden)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    stop();
  }, true);
  const follow = () => { if (!panel.hidden) outline(chain[at]?.isConnected ? chain[at] : null); };
  window.addEventListener("resize", follow);
  window.addEventListener("scroll", follow, true);

  button.addEventListener("pointerdown", (e) => e.preventDefault()); // keeps the words selected
  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.addEventListener("click", () => (picking || !panel.hidden ? stop() : start()));
  root.addEventListener("click", (e) => {
    const act = e.target.closest?.("[data-do]")?.dataset.do;
    if (act === "stop") stop();
    if (act === "again") pick();
    if (act === "wider") { at++; show(); }
  });
  words.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); panel.requestSubmit(); } });

  let sending = null;
  /** Send whatever is waiting. Only what was sent is taken off the list, so one added meanwhile stays. */
  const flush = () => (sending ||= (async () => {
    let result = "saved";
    for (const req of store.read()) {
      const key = token();
      result = key ? await sendRequest(req, { repo: repo(), token: key }) : "refused";
      if (result !== "saved") break;
      store.write(store.read().filter((r) => r.id !== req.id));
    }
    return result;
  })().finally(() => { sending = null; }));

  panel.addEventListener("submit", async (e) => {
    e.preventDefault();
    const change = words.value.trim();
    if (!change) { err.textContent = "Say what should change first."; err.hidden = false; words.focus(); return; }
    const now = new Date();
    const who = $("select").value, whoName = HELPERS.find(([id]) => id === who)[1];
    const req = { id: requestId(now), at: now.toISOString(), app, page: plainAddress(location.href), title: document.title, who, change, target: describe(), window: `${innerWidth}x${innerHeight}` };
    try { store.write([...store.read(), req]); } catch { err.textContent = "This browser has no room to save it. Your words are still here."; err.hidden = false; return; }
    stop();
    await sending;
    const result = await flush();
    toast(result === "saved" ? `Sent to ${whoName}` : result === "refused" ? "Saved on this device. It needs your GitHub key in Settings before it can be sent." : "Saved on this device. It will send when you're back online.");
  });
  window.addEventListener("online", flush);
  if (store.read().length) flush();
  return { start, stop, flush };
}
