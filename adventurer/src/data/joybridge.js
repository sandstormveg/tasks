// Desktop Joy rides along (local only). When desktop Joy runs on this PC she listens on 127.0.0.1 and
// answers only Silica's site. Here the Guild says hello (so it can hide its receptionist box: Joy is
// already on the desktop), tells her which page and quest is open (stays on the PC), and goes where she
// sends it. Phones and the Android app (coarse pointer) never look for her. No AI, nothing leaves the PC.

import { deskArt } from "../core/joydesk.js";

// Move the existing form so drafts, handlers and the polling loop survive handoff.
export function placeJoyChat(root) {
  const chat = root.querySelector(".relay-counter .jc-inline, .joy-desk .jc-inline");
  const host = root.querySelector(state.atDesk ? ".joy-desk .desk-say" : ".relay-counter:not(.coach-counter)");
  if (chat && host && chat.parentElement !== host) host.append(chat);
}

export function refreshDesk() { return state.tick?.(); }

const LINK = "http://127.0.0.1:47321";
const state = { on: false, after: 0, look: "guild", atDesk: false, beat: null };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export const joyOnDesktop = () => state.on;
export const joyLook = () => state.look;
export const joyAtDesk = () => state.atDesk;

/** Joy at the Guild desk: while `wanted()` says so and the page is visible, tell desktop Joy every 30 s (she
 *  steps off the desktop), and mark <body> so the desk shows. Hidden page or "no": she goes back. */
export function joyDesk(wanted) {
  if (!state.on || state.beat) return;
  let generation = 0;
  const display = (at) => {
    state.atDesk = at;
    document.body.classList.toggle("joy-at-desk", at);
    placeJoyChat(document);
  };
  const tick = state.tick = async () => {
    const request = ++generation;
    const at = document.visibilityState === "visible" && wanted();
    if (!at) display(false);
    if (!at && !state.requested) return;
    state.requested = at;
    try {
      const response = await fetch(`${LINK}/here`, { method: "POST", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(3000), body: JSON.stringify({ app: "guild", desk: at }) });
      if (!response.ok) throw new Error("Desk unavailable");
      const reply = await response.json();
      if (request !== generation || !at) return;
      if (typeof reply.look === "string") {
        state.look = reply.look;
        const portrait = document.querySelector(".desk-joy");
        const src = deskArt(state.look);
        if (portrait && portrait.getAttribute("src") !== src) portrait.src = src;
      }
      display(reply.handoff !== false);
    } catch {
      if (request === generation) display(false);
    }
  };
  tick();
  state.beat = setInterval(tick, 30000);
  document.addEventListener("visibilitychange", tick);
  addEventListener("pagehide", () => navigator.sendBeacon?.(`${LINK}/here`, new Blob([JSON.stringify({ app: "guild", desk: false })], { type: "text/plain" })));
}

export function joyHere(where) {
  if (!state.on) return;
  fetch(`${LINK}/here`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app: "guild", ...where }) }).catch(() => {});
}

async function listen() {
  for (;;) {
    if (document.visibilityState !== "visible") { await pause(3000); continue; }
    try {
      const j = await (await fetch(`${LINK}/next?after=${state.after}`)).json();
      state.after = j.seq ?? state.after;
      if (j.url && j.url.startsWith(`${location.origin}/tasks/`)) {
        const [page, hash = ""] = j.url.split("#");
        if (page === location.href.split("#")[0]) location.hash = hash; else location.assign(j.url);
      }
    } catch { await pause(30000); }
  }
}

/** Resolves true when desktop Joy answered; then marks <body> so the receptionist box steps aside. */
export async function joyHello() {
  if (globalThis.matchMedia?.("(pointer: coarse)").matches) return false;
  try {
    const r = await fetch(`${LINK}/hello`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return false;
    const hi = await r.json();
    state.after = hi.seq || 0;
    state.look = typeof hi.look === "string" ? hi.look : "guild";
    state.on = true;
    document.body.classList.add("joy-desktop");
    listen();
    return true;
  } catch { return false; }
}
