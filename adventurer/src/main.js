// Adventurer: boot, routes and the shell. Five tabs — the quest Board, Train
// (grades and the trainer), Stats, the 🗓️ Log of turned-in quests, and
// Settings — each a module in ./views with mount(el, ctx, route, ui). The ui
// object's listeners die with the view.

import { createContext, loadHost } from "./app.js";
import { $, $$, html, toast } from "./ui/dom.js";
import { checkUpdate, installUpdate } from "./data/shell.js";
import { joyHello, joyHere, joyDesk, refreshDesk } from "./data/joybridge.js";
import { deskWanted, deskMode } from "./core/joydesk.js";
import { swipeTarget } from "./core/tab-swipe.js";

const VIEWS = {
  board: () => import("./views/board.js"),
  reception: () => import("./views/reception.js"),
  train: () => import("./views/train.js"),
  stats: () => import("./views/stats.js"),
  broker: () => import("./views/broker.js"),
  log: () => import("./views/log.js"),
  settings: () => import("./views/settings.js"),
};

function route() {
  const [name, ...params] = (location.hash || "#/board").replace(/^#\/?/, "").split("/");
  return VIEWS[name] ? { name, params } : { name: "board", params: [] };
}

function renderSync(ctx) {
  const pill = $("#sync-pill");
  const s = ctx.store.status;
  const pending = ctx.store.pending();
  let label = "Synced", cls = "";
  if (!ctx.token().token) { label = "On this device"; }
  else if (ctx.syncing) label = "Syncing…";
  else if (s.error) { label = "Sync problem"; cls = "error"; }
  else if (!navigator.onLine) { label = pending ? `Offline · ${pending}` : "Offline"; cls = pending ? "pending" : ""; }
  else if (pending) { label = `${pending} to sync`; cls = "pending"; }
  pill.className = `sync-pill ${cls}`;
  pill.textContent = label;
  pill.title = s.error || (s.lastSync ? `Last sync ${new Date(s.lastSync).toLocaleString()}` : label);
}

async function boot() {
  const host = await loadHost();
  const ctx = createContext(host);
  window.__adventurer = ctx;
  if (host?.home) $("#host-home").innerHTML = String(html`<a class="host-home" href="${host.home}">‹ ${host.name}</a>${(host.apps || []).map((a) => html`<a class="host-home host-app" href="${a.href}">${a.name}</a>`)}`);

  ctx.store.on(() => renderSync(ctx));
  renderSync(ctx);
  $("#sync-pill").addEventListener("click", () => (ctx.token().token ? ctx.syncNow() : (location.hash = "#/settings")));

  let cleanup = [];
  let seq = 0;
  async function show() {
    const r = route();
    const mine = ++seq;
    for (const fn of cleanup) try { fn(); } catch {}
    cleanup = [];
    for (const a of $$("[data-tab]")) {
      const current = a.dataset.tab === r.name;
      a.classList.toggle("active", current);
      if (current) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    const ui = {
      onStore(fn) { cleanup.push(ctx.store.on(fn)); },
      cleanup(fn) { cleanup.push(fn); },
    };
    const mod = await VIEWS[r.name]();
    if (mine !== seq) return;
    joyHere({ view: r.name, quest: r.name === "board" && r.params[0] ? { id: decodeURIComponent(r.params[0]) } : null });
    // A fresh element per view: reusing one piled up each visit's click handlers, so a
    // quest tapped after a few tab switches opened several stacked pop-ups (Close took two taps).
    const old = $("#content"), el = old.cloneNode(false);
    old.replaceWith(el);
    if (swipeIn) { el.classList.add(swipeIn); swipeIn = ""; }
    try { await mod.mount(el, ctx, r, ui); } catch (err) {
      console.error(err);
      el.innerHTML = String(html`<div class="empty"><h3>That view broke</h3><p>${err.message}</p></div>`);
    }
    if (mine === seq) refreshDesk();
  }
  addEventListener("hashchange", show);
  joyHello().then((on) => {
    if (!on) return;
    joyHere({ view: route().name });
    joyDesk(() => !!document.querySelector(".joy-desk") && deskWanted(deskMode(ctx.settings().joyDesk)));
    show();   // redraw so the board can put her at the desk
  });
  swipeTabs();
  await show();

  ctx.askNotifyOnce();
  checkUpdate().then((u) => {
    if (u?.available) toast(`An update to the Adventurer app is ready (version ${u.latestName || u.latest}).`, { action: "Update", timeout: 0, onAction: () => installUpdate(u.url).then((r) => { if (r?.needsPermission) toast("Allow Adventurer to install updates, then tap Update in Settings.", { timeout: 8000 }); }, () => toast("Couldn't download the update.", { error: true })) });
  });
  ctx.checkBrassReminder();

  if (ctx.settings().autoSync) {
    ctx.syncNow();
    setInterval(() => ctx.store.pending() && ctx.syncNow(), 60_000);
    addEventListener("online", () => ctx.syncNow());
    document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && ctx.syncNow());
  }
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").then((reg) => reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => {
        if (w.state === "installed" && reg.active && reg.active !== w) toast("A new version of Adventurer is ready.", { action: "Reload", onAction: () => location.reload(), timeout: 0 });
      });
    })).catch(() => {});
  }
}

// Swipe left or right on a view to go to the next or previous tab. Ignores sheets, maps,
// sliders and anything that scrolls sideways, and gestures that are mostly vertical.
let swipeIn = "";
function swipeTabs() {
  let start = null;
  addEventListener("touchstart", (e) => {
    const t = e.touches[0], el = e.target;
    start = e.touches.length === 1 && el.closest("#content") && !el.closest("input, textarea, select, canvas, .questmap, .leaflet-container, .sheet, [data-noswipe]") && !scrollsSideways(el)
      ? { x: t.clientX, y: t.clientY, id: t.identifier, at: Date.now(), route: route().name }
      : null;
  }, { passive: true });
  addEventListener("touchcancel", () => { start = null; }, { passive: true });
  addEventListener("touchend", (e) => {
    const first = start;
    start = null;
    if (!first || first.route !== route().name || document.querySelector("dialog[open]")) return;
    const t = [...e.changedTouches].find((x) => x.identifier === first.id);
    if (!t) return;
    const dx = t.clientX - first.x;
    const next = swipeTarget($$("[data-tab]").map((a) => a.dataset.tab), first.route, {
      dx, dy: t.clientY - first.y, ms: Date.now() - first.at,
    });
    if (!next) return;
    swipeIn = dx < 0 ? "swipe-in-right" : "swipe-in-left";
    location.hash = "#/" + next;
  }, { passive: true });
}
const scrollsSideways = (el) => {
  for (let n = el; n && n !== document.body; n = n.parentElement) if (n.scrollWidth > n.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true;
  return false;
};

boot();
