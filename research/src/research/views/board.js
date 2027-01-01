// A corkboard. Pin notes, sources, quotes and Infodex cards; draw red string
// between them (drag from a pin's pushpin, Connect, or the String mode); frame regions
// (Shift+right-drag, or the Frame tool and drag) and give them an address. Double-click the
// board to pin a note there. Tap a string to synthesise it — say how the two connect —
// and the curator checks it against the Atlas's rules first. Zoom into a card
// and it becomes its page; zoom back out and it's a card again.
//
// The board is one DOM "world" moved by a single transform (pan and zoom), with
// the strings in an SVG layer inside it. Each pin shows more as it gets bigger
// on screen (its level of detail, 0–3), so the same board reads as a map from
// far away and as pages up close.
//
// Board settings also hold the board's privacy (No AI: agents and AI help never read it) and
// Archive (put away, kept whole). An archived board that says where its pins went (moved_to) opens
// that board instead, at the same pin, so old links keep working; #/board/<id>?stay=1 opens it itself.

import { html, raw, on, sheet, toast, confirmSheet, promptSheet, keepDraft, clearDraft, debounce } from "../../ui/dom.js";
import { icon } from "../../ui/icons.js";
import {
  PIN_KINDS, TIERS, PIN_COLORS, makePin, makeString, synthesisPatch, unsynthesisePatch, boardParts, boardSummary,
  placeNear, tiltOf, boundsOf, framesOf, drawOrder, defaultSize, stringCurve, stringLook, stringAnchor, offsetFromPoint,
  cleanStringOffset, stringLabelSpot, makeArrow, arrowGeometry, arrowLook, ARROW_HEADS, isOpenQuestion, answerPatch, QUESTION_PRESETS, boardNoAi, boardArchived } from "../../core/boards.js";
import { readXlsx } from "../../core/xlsx.js";
import { sheetRows, sheetParts, headerAt, sheetCsv, columnTotals, sortRows, sheetSize, sheetFileName, SHEET_STARTER, MAX_SHEET_CELLS } from "../../core/sheet.js";
import { parseFlowchart, layoutFlowchart, explodeSpec, toMermaid } from "../../core/diagram.js";
import { arrange, snapBox, inMarquee, ALIGNMENTS, HANDLES, resizeBox, snapResize, nudgeDelta } from "../../core/arrange.js";
import { createHistory } from "../../core/history.js";
import { newId } from "../../core/ids.js";
import { searchAtlas, refreshAtlasCard, atlasCardId, atlasRelations, spriteSvg, readable } from "../../core/atlas.js";
import { loadAtlasIndex, loadAtlasEntry, atlasFileUrl } from "../atlas.js";
import { checkSynthesis, curate, bridgesOf } from "../../core/curator.js";
import { artUrl, searchThings, fetchCard, cardFromDex, refreshCard, cardIdFor, searchCards } from "../../core/infodex.js";
import { searchSources, formatAuthors } from "../../core/sources.js";
import { renderMarkdown, renderInline, stripHeadingPrefix } from "../../core/markdown.js";
import { cardFace, cardPage, addEntry, wireCardArt } from "../cards.js";
import { stringsBlock, wireStringsBlock } from "../string-settings.js";
import { saveImages, pickImages, imageOf, imagePinSize } from "../images.js";
import { planTidy } from "../tidy.js";
import { saveFile, MAX_FILE } from "../donut.js";
import { fileOf, fileKind, fileSize, openKept } from "../files.js";
import { INKS, NIBS, drawingOf, addStroke, eraseAt, sameDrawing, simplify, pathOf } from "../../core/drawing.js";
import { ASSIST_WHO, assistTag, assistPatch, canAssist, customWho } from "../assist-tags.js";
import { formatted } from "../../ui/textformat.js";
import { READABLE_PX, digestWords, digestLayout, fittedPx } from "../../core/digest.js";
import { previewUrlOf, isWebUrl, cleanPreview } from "../../core/preview.js";
import { videoIdOfUrl, getYouTubeThumbnail, fetchVideoDetails } from "../../core/youtube.js";
import { videoArchiveRoute } from "../video-routing.js";
import { SIZES, COLOURS, PIN_FONTS, PIN_ALIGNS, PIN_BASE_PX, PIN_MIN_PX, PIN_MAX_PX, PIN_PRESET_PX, pinTextPx, cleanPinStyle, migratePinMarkup, PIN_MORE_FONTS, moreFont, isHex, isDark, TEXT_BOX_MAX_PX } from "../../core/textformat.js";

const MIN_Z = 0.08;
const VIDEO_SIZE = { w: 260, h: 216 }; // room for a wide picture and two lines of name
const MAX_Z = 6;
// How much a pin shows, from its size on screen: 0 a label, 1–2 the pin, 3 its page — reached at 480px
// (where an opened card lands on a laptop, fitted to the screen's height), or once it fills most of a phone's width.
const LOD = (screenW, vpW = 1200) => (screenW < 70 ? 0 : screenW < 300 ? 1 : screenW < Math.min(480, vpW * 0.8) ? 2 : 3);
const isClaude = (a) => a === "claude" || a === "claude-code" || String(a || "").startsWith("ai:");

function noteEditPreview(title, body) {
  return html`<div class="note-popup-md">
    <div class="notes-head"><span class="label">Note</span><div class="status-seg small" role="group" aria-label="Note: edit or preview"><button type="button" data-note-mode="edit" class="on" aria-pressed="true">Edit</button><button type="button" data-note-mode="preview" aria-pressed="false">Preview</button></div></div>
    <div data-note-edit><label class="field"><span>Title</span><input class="input" data-t value="${title || ""}" autocomplete="off"></label><label class="field"><span>Text</span><textarea class="textarea" data-b rows="6">${body || ""}</textarea></label></div>
    <div class="prose notes-preview" data-note-preview hidden></div>
  </div>`;
}
function wireNoteEditPreview(d) {
  const set = (mode) => {
    const edit = mode === "edit";
    d.querySelector("[data-note-edit]").hidden = !edit;
    const preview = d.querySelector("[data-note-preview]");
    preview.hidden = edit;
    if (!edit) {
      const title = d.querySelector("[data-t]").value;
      const body = d.querySelector("[data-b]").value;
      preview.innerHTML = `${title ? `<h3>${renderInline(stripHeadingPrefix(title), { tags: false, concepts: false })}</h3>` : ""}${renderMarkdown(body, { tags: false, concepts: false, headingOffset: 3 })}` || '<p class="faint">Nothing written yet.</p>';
    }
    for (const b of d.querySelectorAll("[data-note-mode]")) {
      b.classList.toggle("on", b.dataset.noteMode === mode);
      b.setAttribute("aria-pressed", String(b.dataset.noteMode === mode));
    }
  };
  d.addEventListener("click", (e) => {
    const b = e.target.closest("[data-note-mode]");
    if (b) set(b.dataset.noteMode);
    else if (e.target.closest("[data-note-preview]")) set("edit");
  });
}
function newNoteEditPreview() {
  return html`<div class="note-popup-md">
    <div class="notes-head"><span class="label">Note</span><div class="status-seg small" role="group" aria-label="Note: edit or preview"><button type="button" data-new-mode="edit" class="on" aria-pressed="true">Edit</button><button type="button" data-new-mode="preview" aria-pressed="false">Preview</button></div></div>
    <div data-new-edit><label class="field"><span>Write a note</span><textarea class="textarea" data-new-body rows="8" placeholder="A thought, a claim, a question…"></textarea></label></div>
    <div class="prose notes-preview" data-new-preview hidden></div>
  </div>`;
}
function wireNewNotePreview(d) {
  const set = (mode) => {
    const edit = mode === "edit";
    d.querySelector("[data-new-edit]").hidden = !edit;
    const preview = d.querySelector("[data-new-preview]");
    preview.hidden = edit;
    if (!edit) preview.innerHTML = renderMarkdown(d.querySelector("[data-new-body]").value, { tags: false, concepts: false, headingOffset: 3 }) || '<p class="faint">Nothing written yet.</p>';
    for (const b of d.querySelectorAll("[data-new-mode]")) {
      b.classList.toggle("on", b.dataset.newMode === mode);
      b.setAttribute("aria-pressed", String(b.dataset.newMode === mode));
    }
  };
  d.addEventListener("click", (e) => {
    const b = e.target.closest("[data-new-mode]");
    if (b) set(b.dataset.newMode);
    else if (e.target.closest("[data-new-preview]")) set("edit");
  });
}

export async function mount(el, ctx, route, ui) {
  const boardId = route.params[0];
  let board = ctx.store.get(boardId);
  if (!board) {
    ui.setTitle("Not found", { back: "#/boards" });
    el.innerHTML = String(html`<div class="empty"><h3>This board isn't here</h3><p><a href="#/boards">All boards</a></p></div>`);
    return;
  }
  if (boardArchived(board) && board.moved_to && board.moved_to !== boardId && ctx.store.get(board.moved_to) && !route.query.stay) {
    const to = ctx.store.get(board.moved_to);
    ctx.navigate(`#/board/${to.id}${route.query.focus ? `?focus=${encodeURIComponent(route.query.focus)}` : ""}`, { replace: true });
    toast(`“${board.title}” is archived: its pins are on “${to.title}” now.`);
    return;
  }
  document.body.classList.add("board-mode");
  ui.cleanup(() => document.body.classList.remove("board-mode"));
  ui.setTitle(board.title, { back: board.piece ? `#/piece/${board.piece}` : board.experiment ? `#/experiment/${board.experiment}` : "#/boards" });
  ui.setActions(html`<button class="btn small" data-act="curator" id="curator-btn">${raw(icon("shield"))}<span>Curator</span></button>
    <button class="btn icon small ghost" data-act="board-menu" aria-label="Board settings">${raw(icon("more"))}</button>`);

  el.innerHTML = String(html`<div class="cork" id="cork">
    <div class="cork-viewport" id="cork-vp" tabindex="0" aria-label="Corkboard. Drag to move around (or hold Space or the middle mouse button), pinch or ctrl+scroll to zoom.">
      <div class="cork-world" id="cork-world">
        <svg class="cork-strings" id="cork-svg" aria-hidden="true"></svg>
        <div class="cork-pins" id="cork-pins"></div>
        <svg class="cork-strings cork-strings-top" id="cork-svg-top" aria-hidden="true"></svg>
        <svg class="cork-strings cork-labels" id="cork-labels" aria-hidden="true"></svg>
        <svg class="cork-strings cork-ink" id="cork-ink" aria-hidden="true"></svg>
        <div class="cork-draw" id="cork-draw" hidden></div>
      </div>
    </div>
    <div class="cork-hint" id="cork-hint" hidden></div>
    <div class="cork-map" id="cork-map" hidden aria-label="Map of the board: tap to go there"></div>
    <div class="cork-sel" id="cork-sel" hidden></div>
    <div class="cork-style" id="cork-style" role="toolbar" aria-label="Style the selected pin" hidden></div>
    <div class="cork-style cork-pen" id="cork-pen" role="toolbar" aria-label="Pen" hidden></div>
    <div class="cork-add-menu" id="cork-add-menu" role="menu" aria-label="Add to the board" hidden>
      <button type="button" role="menuitem" data-tool="note">${raw(icon("edit"))}<span>Note</span></button>
      <button type="button" role="menuitem" data-tool="text">${raw(icon("edit"))}<span>Text</span></button>
      <button type="button" role="menuitem" data-tool="source">${raw(icon("bookmark"))}<span>Source</span></button>
      <button type="button" role="menuitem" data-tool="card">${raw(icon("sparkle"))}<span>Card</span></button>
      <button type="button" role="menuitem" data-tool="image">${raw(icon("camera"))}<span>Picture</span></button>
      <button type="button" role="menuitem" data-tool="file" title="Any file up to 25 MB. You can also drop files straight onto the board">${raw(icon("file"))}<span>File</span></button>
      <button type="button" role="menuitem" data-tool="draw" aria-pressed="false" title="Draw on the board with a pen, a finger or the mouse (P)">✎<span>Draw</span></button>
      <button type="button" role="menuitem" data-tool="diagram" title="A Mermaid flowchart, drawn on the board">◇<span>Diagram</span></button>
      <button type="button" role="menuitem" data-tool="sheet" title="A table you type into, like a small spreadsheet. Saved as CSV, so Excel opens it">▦<span>Sheet</span></button>
      <button type="button" role="menuitem" data-tool="question" title="A question with answers to tap, such as Yes or No, or A, B or C">?<span>Question</span></button>
      <button type="button" role="menuitem" data-tool="frame" aria-pressed="false" title="Drag on the board to draw a frame (Shift+right-drag works any time)">${raw(icon("map"))}<span>Frame</span></button>
      <button type="button" role="menuitem" data-tool="string" aria-pressed="false" title="Tap a pin, then another, to tie red string">〰<span>String</span></button>
      <button type="button" role="menuitem" data-tool="arrow" aria-pressed="false" title="Tap a pin, then another, to draw an arrow from the first to the second">→<span>Arrow</span></button>
    </div>
    <div class="cork-tools" role="toolbar" aria-label="Add to the board">
      <button class="btn small cork-add" data-tool="add" aria-haspopup="menu" aria-expanded="false" aria-controls="cork-add-menu" title="Add a note, source, card, picture, frame or string">${raw(icon("plus"))}<span>Add</span></button>
      <button class="btn small cork-aa" data-tool="style" aria-label="Style the selected pin: text size, colour, font, alignment, card" aria-expanded="false" title="Style the selected pin">A<small>a</small></button>
      <button class="btn icon small" data-tool="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled>↶</button>
      <button class="btn icon small" data-tool="redo" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled>↷</button>
      <button class="btn small cork-q" data-tool="next-question" hidden title="Go to the next question waiting for your answer"></button>
      <span class="cork-tools-gap"></span>
      <button class="btn icon small" data-tool="map" aria-label="Map of the board" aria-pressed="false" title="Map of the board">▦</button>
      <button class="btn icon small" data-tool="board" aria-label="Board settings" title="Board settings">${raw(icon("settings"))}</button>
      <button class="btn icon small" data-tool="fit" aria-label="Fit everything" title="Fit everything">${raw(icon("compass"))}</button>
    </div>
  </div>`);

  const vp = el.querySelector("#cork-vp");
  const world = el.querySelector("#cork-world");
  const svg = el.querySelector("#cork-svg");
  const pinsEl = el.querySelector("#cork-pins");
  const labelsEl = el.querySelector("#cork-labels"); // string labels sit above the pins so none is hidden
  // Red string runs over the notes, as on a real board. What you select is lifted above it —
  // a card or note, or everything inside a frame — so the string tucks behind what you're looking at.
  // (The bottom layer keeps the strings' tap targets; the top one only draws.)
  const svgTop = el.querySelector("#cork-svg-top");
  let lifted = new Set();
  const selEl = el.querySelector("#cork-sel");
  wireCardArt(vp);
  const hintEl = el.querySelector("#cork-hint");

  // ---- state
  let parts = { pins: [], strings: [] };
  let cardsById = {};
  let sourcesById = {};
  let cam = loadCam() || null;
  let selected = null;
  let selectedString = null; // a string picked up: its ends can move, and its word can show
  let connectFrom = null;
  let mode = null; // "string", "arrow" or "frame" while that dock tool is on
  let selectedArrow = null; // an arrow picked up: tap it again to edit it
  let multi = new Set(); // two or more pins selected together (Shift+click, Shift+drag a marquee, Ctrl+A)
  let guides = []; // snap guide lines while a pin is dragged
  const snapOn = () => { try { return localStorage.getItem("research.board-snap") !== "false"; } catch { return true; } };
  let flash = new Set();
  let inlineEditId = null;
  let inlineCreated = false;
  let inlineFrom = null; // the note as it was when you opened it, in case it goes while you write
  const inlineNotesEnabled = () => { try { return localStorage.getItem("research.board-inline-notes") === "true"; } catch { return false; } };
  const pinEls = new Map();
  let strRaf = 0; // a string redraw waiting for the next frame (see queueStrings)
  let strTemp = null;

  // ---- undo and redo: every change to this board's pins, strings and arrows goes through `st`,
  // which notes what each record was before and after (src/core/history.js). Cards, sources and the
  // board itself pass straight through.
  const history = createHistory();
  const TRACKED = new Set(["pin", "string", "arrow"]);
  const live = (r) => (r && !r.deleted ? r : null);
  // A drag or resize moves the pins on screen before it saves, so it passes in what they were when it
  // began (`before`); otherwise "before" is read from the store.
  // Taking something off leaves nothing behind to date the change by, so the board itself is marked as changed
  // (at most once a minute): the Boards page sorts by it.
  let touched = 0;
  const touchBoard = async () => {
    const b = live(ctx.store.get(boardId));
    if (!b || Date.now() - touched < 60000) return;
    touched = Date.now();
    await ctx.store.put({ ...b, updated: ctx.now() });
  };
  const st = {
    async put(rec, opts, given) {
      const before = given || live(ctx.store.get(rec.id));
      const out = await ctx.store.put(rec, opts);
      if (TRACKED.has(rec.type)) history.record(rec.id, before, ctx.store.get(rec.id) || rec);
      renderUndo();
      return out;
    },
    async putMany(recs, opts, given) {
      const befores = recs.map((r) => given?.get(r.id) || live(ctx.store.get(r.id)));
      const out = await ctx.store.putMany(recs, opts);
      recs.forEach((r, i) => { if (TRACKED.has(r.type)) history.record(r.id, befores[i], ctx.store.get(r.id) || r); });
      renderUndo();
      return out;
    },
    async remove(id, opts) {
      const before = live(ctx.store.get(id));
      const out = await ctx.store.remove(id, opts);
      if (before && TRACKED.has(before.type)) { history.record(id, before, null); await touchBoard(); }
      renderUndo();
      return out;
    },
  };
  // Each thing you do starts its own undo step: a press or a key (anywhere, dialogs included)
  // closes the step before, so two quick actions never merge into one.
  const cutHistory = (e) => { if (e?.type === "keydown" && (e.key?.startsWith("Arrow") || ["Shift", "Control", "Alt", "Meta"].includes(e.key))) return; history.cut(); };
  document.addEventListener("pointerdown", cutHistory, true);
  document.addEventListener("keydown", cutHistory, true);
  ui.cleanup(() => { document.removeEventListener("pointerdown", cutHistory, true); document.removeEventListener("keydown", cutHistory, true); });
  const historyIo = { get: (id) => ctx.store.get(id), put: (r) => ctx.store.put(r), remove: (id) => ctx.store.remove(id, { reason: "undo" }), now: () => ctx.now() };
  async function undoRedo(redo) {
    const r = redo ? await history.redo(historyIo) : await history.undo(historyIo);
    renderUndo();
    if (!r) { toast(redo ? "Nothing to redo" : "Nothing to undo", { timeout: 1500 }); return; }
    if (r.skipped.length) toast(`${redo ? "Redone" : "Undone"}, except ${r.skipped.length === 1 ? "one thing" : `${r.skipped.length} things`} changed since on another device`, { timeout: 4000 });
  }
  function renderUndo() {
    const u = el.querySelector('[data-tool="undo"]');
    const r = el.querySelector('[data-tool="redo"]');
    if (u) u.disabled = !history.canUndo();
    if (r) r.disabled = !history.canRedo();
  }

  let foldInfo = new Map();
  const FOLD_H = 64;
  // Every pin on the board, folded away or not: what moves with a frame includes what it hides.
  const allPins = () => [...parts.pins, ...(parts.hidden || [])];
  // A record whose revision hasn't changed keeps the object the board already has. Sync re-saves every record it
  // pushes with new bookkeeping (a new object, the same content), and a new object meant that pin, its strings and
  // the curator were all worked out and drawn again after every save.
  let lastRecs = new Map();
  let pinIndex = new Map();
  let lastParts = null;
  function load() {
    board = ctx.store.get(boardId) || board;
    parts = boardParts(ctx.records(), boardId);
    const keep = (r) => { const o = lastRecs.get(r.id); return o && o._rev === r._rev && o.updated === r.updated ? o : r; };
    parts.pins = parts.pins.map(keep);
    parts.strings = parts.strings.map(keep);
    parts.arrows = parts.arrows.map(keep);
    lastRecs = new Map([...parts.pins, ...parts.strings, ...parts.arrows].map((r) => [r.id, r]));
    // A folded frame keeps its contents but doesn't draw them: they're set aside in parts.hidden,
    // with their strings and arrows, so a big board loads only what's open.
    const folded = parts.pins.filter((f) => f.kind === "frame" && f.collapsed);
    foldInfo = new Map();
    if (folded.length) {
      const hide = new Set();
      for (const q of parts.pins) {
        if (q.kind === "frame" && q.collapsed) continue;
        const shut = framesOf(q, parts.pins).filter((f) => f.collapsed);
        if (!shut.length) continue;
        hide.add(q.id);
        for (const f of shut) { const i = foldInfo.get(f.id) || { n: 0, q: 0 }; i.n++; if (isOpenQuestion(q)) i.q++; foldInfo.set(f.id, i); }
      }
      parts.hidden = parts.pins.filter((q) => hide.has(q.id));
      parts.pins = parts.pins.filter((q) => !hide.has(q.id));
      parts.strings = parts.strings.filter((t) => !hide.has(t.from) && !hide.has(t.to));
      parts.arrows = (parts.arrows || []).filter((t) => !hide.has(t.from) && !hide.has(t.to));
    } else parts.hidden = [];
    parts.cards = ctx.cards();
    parts.sources = ctx.sources();
    cardsById = Object.fromEntries(parts.cards.map((c) => [c.id, c]));
    sourcesById = Object.fromEntries(parts.sources.map((s) => [s.id, s]));
    pinIndex = new Map(parts.pins.map((p) => [p.id, p]));
  }
  const pinById = (id) => pinIndex.get(id);
  // Nothing on this board changed since it was last drawn (the same objects throughout): no need to draw it again.
  const sameList = (a = [], b = []) => a.length === b.length && a.every((x, i) => x === b[i]);
  const unchanged = (a, b) => !!a && !!b && a.board === b.board && ["pins", "hidden", "strings", "arrows", "cards", "sources"].every((k) => sameList(a[k], b[k]));
  // The viewport's size, read once and kept until it resizes: reading it between pin redraws
  // would make the browser lay the page out again for every pin.
  let vpWH = null;
  const vpDims = () => (vpWH ||= { w: vp.clientWidth || 1200, h: vp.clientHeight || 800 });
  const vpW = () => vpDims().w;
  // A pin only becomes its page (and fetches anything) while it's actually on screen.
  // margin is in screens: 1 counts a pin up to one screen away on every side as near.
  const onScreen = (p, margin = 0) => {
    const { w, h } = vpDims();
    const x = cam.x + p.x * cam.z;
    const y = cam.y + p.y * cam.z;
    return x < w * (1 + margin) && y < h * (1 + margin) && x + p.w * cam.z > -w * margin && y + (p.kind === "frame" && p.collapsed ? FOLD_H : p.h) * cam.z > -h * margin;
  };
  // A pin far off screen is drawn as an empty box (level -1): a big board then holds only the
  // pins near what you're looking at, so moving around and saving stay quick. The pin you've
  // picked or are writing in is always drawn.
  const CULL = -1;
  const lodOf = (p) => {
    if (!onScreen(p, 1) && p.id !== selected && p.id !== inlineEditId && !multi.has(p.id)) return CULL;
    let l = LOD(p.w * cam.z, vpW());
    // A pin that fills most of the screen's height is open too, even if the screen is wide and short.
    if (l === 2 && p.h * cam.z >= vpDims().h * 0.8) l = 3;
    return l === 3 && !onScreen(p) ? 2 : l;
  };

  // ---- camera
  function loadCam() { try { return JSON.parse(localStorage.getItem(`cork.cam.${boardId}`) || "null"); } catch { return null; } }
  const saveCam = debounce(() => { try { localStorage.setItem(`cork.cam.${boardId}`, JSON.stringify(cam)); } catch { /* per-device convenience only */ } }, 400);
  // Moving around has to stay cheap: input only records the camera, and one frame later the
  // world's transform is written once (the GPU moves it without re-laying-out a pin). The work
  // that depends on the zoom (the --z variable, which restyles every pin and label; level of
  // detail; string labels) waits until the zoom has been still for a moment, so a pinch or a
  // wheel spin is just transforms. Panning keeps the zoom, so it never triggers that work.
  let raf = 0;
  let zDrawn = 0; // the zoom the zoom-dependent layout was last drawn at
  let zSettle = 0;
  const Z_SETTLE_MS = 90;
  function applyCam() {
    if (!raf) raf = requestAnimationFrame(frame);
    saveCam();
  }
  function frame() {
    raf = 0;
    world.style.transform = `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.z})`;
    positionMapView();
    if (cam.z === zDrawn) { world.classList.remove("zooming"); updateLod(); return; }
    world.classList.add("zooming"); // see .cork-world.zooming in corkboard.css
    positionSelection();
    clearTimeout(zSettle);
    if (!zDrawn) settleZoom(); // first draw: no waiting
    else zSettle = setTimeout(settleZoom, Z_SETTLE_MS);
  }
  function settleZoom() {
    zDrawn = cam.z;
    world.classList.remove("zooming"); // still again: the browser redraws the words sharp at this size
    world.style.setProperty("--z", cam.z);
    world.classList.toggle("far", cam.z < 0.6 && ctx.settings().corkDigest !== false); // frame names keep a readable size too
    updateLod();
  }
  ui.cleanup(() => { cancelAnimationFrame(raf); clearTimeout(zSettle); });
  // The viewport's box, read once and kept until it resizes: reading it inside a move handler
  // would force the browser to lay out the page on every pointer event.
  let vpBox = null;
  const vpRect = () => (vpBox ||= vp.getBoundingClientRect());
  const forgetBox = () => { vpBox = null; vpWH = null; };
  window.addEventListener("resize", forgetBox);
  window.addEventListener("scroll", forgetBox, true);
  ui.cleanup(() => { window.removeEventListener("resize", forgetBox); window.removeEventListener("scroll", forgetBox, true); });
  function fit(target = null, { pad = 60, animate = true, maxZ = 1.4 } = {}) {
    const r = vpRect();
    const b = target || boundsOf(parts.pins);
    const z = Math.max(MIN_Z, Math.min(maxZ, (r.width - pad * 2) / Math.max(b.w, 1), (r.height - pad * 2) / Math.max(b.h, 1)));
    const next = { z, x: r.width / 2 - (b.x + b.w / 2) * z, y: r.height / 2 - (b.y + b.h / 2) * z };
    if (animate) animateTo(next); else { cam = next; applyCam(); }
  }
  let anim = 0;
  function animateTo(next, ms = 380) {
    cancelAnimationFrame(anim);
    const from = { ...cam };
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      // Zoom moves in log space so it feels even; position follows.
      const z = Math.exp(Math.log(from.z) + (Math.log(next.z) - Math.log(from.z)) * e);
      cam = { z, x: from.x + (next.x - from.x) * e, y: from.y + (next.y - from.y) * e };
      applyCam();
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }
  function zoomAt(px, py, factor) {
    cancelAnimationFrame(anim); // your input always wins over a camera flight in progress
    const z = Math.max(MIN_Z, Math.min(MAX_Z, cam.z * factor));
    const k = z / cam.z;
    cam = { z, x: px - (px - cam.x) * k, y: py - (py - cam.y) * k };
    applyCam();
  }
  const toWorld = (cx, cy) => {
    const r = vpRect();
    return { x: (cx - r.left - cam.x) / cam.z, y: (cy - r.top - cam.y) / cam.z };
  };
  function viewCenter() {
    const r = vpRect();
    return toWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  // ---- from far away: a few words at a steady size in place of ones too small to read (src/core/digest.js)
  const isTextBox = (p) => p?.kind === "note" && p.style?.plain === true;
  function digestThumb(p) {
    const s = p.kind === "source" ? sourcesById[p.source] : null;
    const m = s && imageOf(s);
    if (m) return { media: m.thumb || m.path };
    const video = videoOf(p);
    if (video) return { src: getYouTubeThumbnail(video).high };
    const c = p.kind === "card" ? cardsById[p.card] : null;
    if (c?.source === "atlas") return { svg: spriteSvg({ id: c.atlas, type: c.kind, sprite: c.sprite }) };
    if (c?.img) return { src: artUrl(c.img) };
    const pv = previewOf(p);
    return pv?.image ? { media: pv.image } : null;
  }
  const CARD_NAME_PX = 20; // a card or a picture is read by its picture, which stays clear longer than a note's words
  const DIGEST_NAMES = { note: "Note", quote: "Quote", link: "Link", source: "Source", card: "Card", question: "Question", pr: "Pull request", sheet: "Sheet" };
  function digestOf(p) {
    if (!DIGEST_NAMES[p.kind] || p.id === inlineEditId || ctx.settings().corkDigest === false) return null;
    if (p.kind === "card" && LOD(p.w * cam.z, vpW()) === 3) return null; // open: its page has its own steady size
    const px = p.kind !== "question" && autoFit(p) ? fittedPx(p.w, p.h, (p.title || "").length + (p.body || "").length, PIN_MAX_PX) : p.kind === "card" || (p.kind === "source" && imageOf(sourcesById[p.source])) ? CARD_NAME_PX : pinTextPx(cleanPinStyle(p.style));
    if (px * cam.z >= READABLE_PX) return null;
    const s = sourcesById[p.source], c = cardsById[p.card], pv = previewOf(p);
    const name = p.title || (c?.label ?? s?.title ?? pv?.title) || "";
    const d = p.kind === "question" ? digestWords(p.title, p.body)
      : p.kind === "sheet" ? { title: p.title || "Sheet", summary: "" }
      : digestWords(name, p.body || s?.why || c?.desc || c?.subtitle || pv?.description || (name ? "" : p.url));
    const tag = assistTag(p);
    const pic = s && imageOf(s), video = videoOf(p);
    const kind = pic ? "Picture" : video ? "Video" : DIGEST_NAMES[p.kind];
    const state = p.kind === "question" ? (p.answer ? "Answered" : "Needs you")
      : p.kind === "pr" ? ({ draft: "Draft", merged: "Merged", closed: "Closed" }[p.pr_state] || "Open")
      : tag ? `${tag.done ? "✓" : "✦"} ${tag.name}` : "";
    if (p.kind === "question" && p.answer) d.summary = `Your answer: ${p.answer}`;
    const thumb = digestThumb(p);
    const lay = digestLayout(p.w * cam.z, p.h * cam.z, { ...d, thumb });
    if (isTextBox(p)) lay.kicker = false;
    return { ...d, kind, state, img: lay.thumb ? thumb : null, lay };
  }
  const digestKey = (d) => (d ? Object.values(d.lay).join("|") : "");
  function digestInner(d) {
    const { lay } = d;
    if (lay.mode === "dot") return html`<div class="dg dg-dot"></div>`;
    return html`<div class="dg dg-${lay.mode}">
      ${lay.kicker ? html`<div class="dg-k">${d.state ? html`<b>${d.state}</b>` : d.kind}</div>` : ""}
      <div class="dg-t" style="-webkit-line-clamp:${lay.title}">${d.title || d.kind}</div>
      ${lay.summary ? html`<div class="dg-s" style="-webkit-line-clamp:${lay.summary}">${d.summary}</div>` : ""}
      ${d.img ? html`<div class="dg-img">${d.img.svg ? raw(d.img.svg) : d.img.media ? html`<img draggable="false" data-media="${d.img.media}" alt="">` : html`<img draggable="false" src="${d.img.src}" alt="" decoding="async">`}</div>` : ""}
    </div>`;
  }

  // ---- rendering
  function pinInner(p, lod) {
    // Writing looks just like the note: its own font, size and colour, and no boxes (Silica, 25 Dec). A heading shows only if it has one.
    if (p.kind === "note" && inlineEditId === p.id) return html`<div class="pin-inline-editor" data-inline-editor>
      ${p.title ? html`<textarea class="pin-title" rows="1" data-inline-title aria-label="Note heading">${p.title}</textarea>` : ""}
      <textarea class="pin-text" data-inline-body aria-label="Note text. Click outside to save, Escape to cancel.">${p.body || ""}</textarea>
    </div>`;
    if (isTextBox(p)) return html`<div class="pin-text">${p.title ? `${p.title}\n` : ""}${formatted(p.body || "")}</div>`;
    const by = isClaude(p.author) ? html`<span class="pin-by" title="Pinned by Claude">Claude</span>` : "";
    if (p.kind === "frame") {
      const a = p.address || {};
      const fi = foldInfo.get(p.id);
      return html`<div class="frame-head" data-drag><button type="button" class="frame-fold" data-fold aria-expanded="${p.collapsed ? "false" : "true"}" aria-label="${p.collapsed ? "Open" : "Close"} the frame ${p.title || ""}" title="${p.collapsed ? "Open" : "Close"} this frame">${p.collapsed ? "▸" : "▾"}</button><span class="frame-title">${p.title || "Frame"}</span>${[a.domain, a.perspective, a.scale, a.time].filter(Boolean).map((x) => html`<span class="frame-addr">${x}</span>`)}${p.collapsed ? html`<span class="frame-count">${fi?.n || 0} inside${fi?.q ? ` · ${fi.q} question${fi.q === 1 ? "" : "s"}` : ""}</span>` : ""}</div>`;
    }
    if (p.kind === "pr") {
      const label = { draft: "Draft", open: "Open", merged: "Merged", closed: "Closed" }[p.pr_state] || "Pull request";
      return html`<div class="pr-head"><span class="pr-state pr-${p.pr_state || "open"}">${label}</span>${p.checks ? html`<span class="pr-checks pr-c-${p.checks}" title="Checks: ${p.checks}"></span>` : ""}<span class="pr-repo">${String(p.repo || "").split("/").pop()}</span></div>
        <div class="pin-title">${p.title || "Pull request"}</div>${lod >= 1 && p.body ? html`<div class="pin-meta">${p.body}</div>` : ""}
        ${lod >= 1 && p.url ? html`<div class="pin-foot"><a class="pin-open" href="${p.url}" target="_blank" rel="noopener noreferrer">Open on GitHub</a></div>` : ""}`;
    }
    if (p.kind === "question") {
      const open = !p.answer;
      const who = p.author && p.author !== "self" ? (isClaude(p.author) ? "Claude" : p.author) : "";
      const asker = `${who ? `${who} asks` : "Question"}${p.about && pinById(p.about) ? " about this note" : ""}`;
      const opts = Array.isArray(p.options) ? p.options : [];
      return html`<div class="q-head"><span class="q-badge" aria-hidden="true">${open ? "?" : "✓"}</span><span>${open ? asker : "Answered"}</span></div>
        ${p.title ? html`<div class="pin-title">${p.title}</div>` : ""}
        <div class="pin-text q-text">${formatted(p.body || "")}</div>
        ${open ? html`<div class="q-opts" role="group" aria-label="Answers">${opts.map((o, i) => html`<button type="button" class="q-opt" data-answer="${i}">${o}</button>`)}${p.other ? html`<button type="button" class="q-opt q-other" data-answer-other>Other…</button>` : ""}</div>`
          : html`<div class="q-ans"><span class="q-ans-label">Your answer</span><b>${p.answer}</b>${p.answer_note ? html`<span class="q-note">${p.answer_note}</span>` : ""}</div>
            <div class="q-foot">${String(p.answered || "").slice(0, 10)} · <button type="button" class="q-change" data-answer-copy>Copy</button> · ${p.answer_note ? html`<button type="button" class="q-change" data-answer-edit>Edit</button> · ` : ""}<button type="button" class="q-change" data-answer-change>Change</button></div>`}`;
    }
    if (p.kind === "card") {
      const c = cardsById[p.card];
      return html`${cardFace(c, { label: p.title })}${lod >= 3 ? html`<div class="pin-page">${cardPage(c, pageCtx(p))}</div>` : ""}`;
    }
    if (p.kind === "source" && imageOf(sourcesById[p.source])) {
      const s = sourcesById[p.source], m = imageOf(s);
      return html`${by}<img class="pin-img" draggable="false" data-media="${lod >= 2 ? m.path : m.thumb || m.path}" data-fallback="${m.path}" alt="${s.title || ""}">
        <div class="pin-caption"><span>${s.title || p.title || "Picture"}</span>${lod >= 2 ? html`<a href="#/source/${p.source}" class="pin-open">Open</a>` : ""}</div>`;
    }
    const video = videoOf(p);
    if (video) return videoInner(p, lod, by, video);
    if (p.kind === "source") {
      const s = sourcesById[p.source];
      const spv = previewOf(p);
      const f = !s?.url && fileOf(s);
      if (f) return html`${by}<div class="pin-kicker"><span>${[fileKind(f), fileSize(f.size)].filter(Boolean).join(" · ")}</span></div>
        <div class="pin-title">${s.title || f.original_name || "File"}</div>
        ${lod >= 1 && (s.why || p.body) ? html`<div class="pin-text">${formatted(s.why || p.body)}</div>` : ""}
        ${lod >= 1 ? html`<div class="pin-foot"><button type="button" class="btn small" data-open-file="${f.path}" data-name="${f.original_name || ""}">${raw(icon("file"))}Open file</button> <a href="#/source/${p.source}" class="pin-open">Details</a></div>` : ""}`;
      return html`${by}<div class="pin-kicker${spv ? " pv-site" : ""}">${spv ? pvIcon(spv) : ""}<span>${s?.site || spv?.site || "Source"}${s?.status ? html` · ${s.status === "inbox" ? "deposit" : s.status}` : ""}</span></div>
        ${spv && lod >= 1 ? pvThumb(spv) : ""}
        <div class="pin-title">${s?.title || p.title || p.url || "Source"}</div>
        ${spv?.description && lod >= 2 && !(s?.why || p.body) ? html`<div class="pv-desc">${spv.description}</div>` : ""}
        ${s?.authors?.length ? html`<div class="pin-meta">${formatAuthors(s.authors)}${s.year ? `, ${s.year}` : ""}</div>` : ""}
        ${lod >= 1 && (s?.why || p.body) ? html`<div class="pin-text">${formatted(s?.why || p.body)}</div>` : ""}
        ${lod >= 2 ? html`<div class="pin-foot"><a href="#/source/${p.source}" class="pin-open">Open in Research</a>${s?.url ? html` · <a href="${s.url}" target="_blank" rel="noopener noreferrer">Link</a>` : ""}</div>` : ""}`;
    }
    if (p.kind === "drawing") {
      const d = drawingOf(p);
      // Each stroke has a wider, unseen twin to take hold of; the space between strokes belongs to what's underneath.
      return html`<svg class="ink" viewBox="${d.view.join(" ")}" preserveAspectRatio="none" role="img" aria-label="${p.title || "Drawing"}">${d.strokes.map((s) => html`<path class="ink-${s.c}" d="${s.d}" stroke-width="${s.w}"/><path class="ink-hit" d="${s.d}" stroke-width="${Math.max(16, s.w)}"/>`)}</svg>`;
    }
    if (p.kind === "diagram") return diagramInner(p, lod, by);
    if (p.kind === "sheet") return sheetInner(p, lod, by);
    if (p.kind === "quote") return html`${by}<blockquote class="pin-quote">${formatted(p.body)}</blockquote>${p.title ? html`<div class="pin-meta">— ${p.title}</div>` : ""}`;
    const urlLine = (u) => html`<a class="pin-meta pv-url" href="${u}" target="_blank" rel="noopener noreferrer">${u.replace(/^https?:\/\//, "").slice(0, 60)}</a>`;
    const pv = previewOf(p);
    if (p.kind === "link" && pv) {
      return html`${by}${pvSite(pv)}${lod >= 1 ? pvThumb(pv) : ""}<div class="pin-title">${p.title || pv.title || p.url}</div>
        ${lod >= 1 && p.body ? html`<div class="pin-text">${formatted(p.body)}</div>` : ""}
        ${lod >= 1 && pv.description && (lod >= 2 || !p.body) ? html`<div class="pv-desc">${pv.description}</div>` : ""}
        ${p.url ? urlLine(p.url) : ""}`;
    }
    if (p.kind === "link") return html`${by}<div class="pin-title">${p.title || p.url}</div>${p.url ? urlLine(p.url) : ""}${lod >= 1 && p.body ? html`<div class="pin-text">${formatted(p.body)}</div>` : ""}`;
    return html`${by}${p.title ? html`<div class="pin-title">${p.kind === "note" ? raw(renderInline(stripHeadingPrefix(p.title), { tags: false, concepts: false })) : p.title}</div>` : ""}${p.body && lod >= 1 ? html`<div class="pin-text${p.kind === "note" ? " pin-md" : ""}">${p.kind === "note" ? raw(renderMarkdown(p.body, { tags: false, concepts: false, headingOffset: 3 })) : formatted(p.body)}</div>` : ""}${!p.title && !p.body ? html`<div class="pin-text faint">Empty note</div>` : ""}${p.kind === "note" && pv && lod >= 1 ? pvStrip(pv) : ""}`;
  }

  // ---- sheets: a small table kept as CSV (src/core/sheet.js); shown read-only, edited in its own window
  function sheetInner(p, lod, by) {
    const rows = sheetRows(p.body);
    const title = html`<div class="pin-title sht-title">${p.title || "Sheet"}</div>`;
    if (lod < 1) return html`${by}${title}<div class="pin-meta">${sheetSize(rows)}</div>`;
    const { intro, head, body } = sheetParts(rows);
    const shown = body.slice(0, lod >= 2 ? 40 : 12);
    const totals = columnTotals(rows);
    const anyTotal = totals.some(Boolean);
    return html`${by}${title}${intro.length && lod >= 2 ? html`<div class="pin-meta sht-intro">${intro.slice(0, 3).join(" · ")}</div>` : ""}<div class="sht-wrap"><table class="sht"><thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead>
      <tbody>${shown.map((r) => html`<tr>${r.map((v) => html`<td>${v}</td>`)}</tr>`)}</tbody>
      ${anyTotal ? html`<tfoot><tr>${totals.map((t) => html`<td>${t ? t.sum : ""}</td>`)}</tr></tfoot>` : ""}</table></div>
      ${body.length > shown.length ? html`<div class="pin-meta">${body.length - shown.length} more rows. Edit to see them all</div>` : ""}`;
  }

  // ---- diagrams: a Mermaid flowchart drawn as SVG from its own layout (src/core/diagram.js).
  // Parsing and layout are cached by the text, so zooming and redrawing cost nothing new.
  const diagramCache = new Map();
  function diagramOf(text) {
    const key = String(text || "");
    let d = diagramCache.get(key);
    if (!d) {
      const graph = parseFlowchart(key);
      d = { graph, layout: graph.kind === "flowchart" && graph.nodes.length ? layoutFlowchart(graph) : null };
      if (diagramCache.size > 60) diagramCache.clear();
      diagramCache.set(key, d);
    }
    return d;
  }
  function diagramSvg(text) {
    const { graph, layout } = diagramOf(text);
    if (!layout) return "";
    const box = (id) => layout.nodes[id];
    const pad = 10;
    const edges = graph.edges.map((e) => {
      const a = box(e.from);
      const b = box(e.to);
      const g = a && b ? arrowGeometry(a, b, { head: e.head, size: 8 }) : null;
      if (!g) return "";
      const lw = e.label ? e.label.length * 6.2 + 10 : 0;
      return html`<g class="dgm-edge${e.style === "dashed" ? " dashed" : ""}"><path d="${g.d}"/>${g.heads.map((pts) => html`<polygon points="${pts}"/>`)}${e.label ? html`<rect class="dgm-elabel" x="${g.mid.x - lw / 2}" y="${g.mid.y - 9}" width="${lw}" height="18" rx="9"/><text x="${g.mid.x}" y="${g.mid.y}" text-anchor="middle" dominant-baseline="central">${e.label}</text>` : ""}</g>`;
    });
    const nodes = graph.nodes.map((n) => {
      const b = box(n.id);
      const lines = layout.lines[n.id] || [n.label];
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const shape = n.shape === "diamond" ? html`<polygon points="${cx},${b.y} ${b.x + b.w},${cy} ${cx},${b.y + b.h} ${b.x},${cy}"/>`
        : n.shape === "circle" ? html`<ellipse cx="${cx}" cy="${cy}" rx="${b.w / 2}" ry="${b.h / 2}"/>`
        : n.shape === "database" ? html`<path d="M${b.x},${b.y + 7} a${b.w / 2},7 0 0,0 ${b.w},0 a${b.w / 2},7 0 0,0 ${-b.w},0 v${b.h - 14} a${b.w / 2},7 0 0,0 ${b.w},0 v${-(b.h - 14)}"/>`
        : html`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${n.shape === "stadium" ? b.h / 2 : n.shape === "round" ? 12 : 4}"/>`;
      const y0 = cy - ((lines.length - 1) * 18) / 2 + (n.shape === "database" ? 4 : 0);
      return html`<g class="dgm-node dgm-${n.shape}">${shape}<text text-anchor="middle" dominant-baseline="central">${lines.map((l, i) => html`<tspan x="${cx}" y="${y0 + i * 18}">${l}</tspan>`)}</text></g>`;
    });
    return html`<svg class="dgm" viewBox="${-pad} ${-pad} ${layout.w + pad * 2} ${layout.h + pad * 2}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${edges}${nodes}</svg>`;
  }
  function diagramInner(p, lod, by) {
    const { graph, layout } = diagramOf(p.body);
    const title = html`<div class="pin-title dgm-title">${p.title || "Diagram"}</div>`;
    if (lod === 0) return html`${by}${title}`;
    if (graph.kind === "empty") return html`${by}${title}<div class="pin-text faint">Empty diagram. Edit it to write a Mermaid flowchart.</div>`;
    if (graph.kind !== "flowchart") return html`${by}${title}<div class="pin-text faint">Mermaid ${graph.kind} diagrams aren't drawn on the board yet; the text is kept.</div><pre class="dgm-code">${String(p.body).slice(0, 600)}</pre>`;
    if (!layout) return html`${by}${title}<div class="pin-text faint">Nothing to draw yet.</div>`;
    return html`${by}${title}<div class="dgm-wrap">${diagramSvg(p.body)}</div>${graph.skipped.length && lod >= 2 ? html`<div class="pin-meta dgm-skip">${graph.skipped.length} line${graph.skipped.length === 1 ? "" : "s"} not drawn</div>` : ""}`;
  }

  // A website preview the research tool saved (src/core/preview.js): on the pin, or on its
  // source. Its pictures are files in the data folder, loaded lazily like any other picture; a
  // pin without one draws as plain text, as it always did.
  // One saved for a link that has since changed is stale, and isn't shown.
  function previewOf(p) {
    const s = p.kind === "source" ? sourcesById[p.source] : null;
    const pv = s ? s.preview : p.preview;
    if (!pv || typeof pv !== "object" || !(pv.title || pv.description || pv.image)) return null;
    return pv.url === (s ? s.url : previewUrlOf(p)) ? pv : null;
  }
  // A YouTube link, or a video from the archive, shows the video's own picture, as YouTube does. The picture comes
  // straight from YouTube each time (like in the Video archive), so nothing has to be saved first.
  function videoOf(p) { return p.kind === "link" ? videoIdOfUrl(p.url) : p.kind === "source" ? videoIdOfUrl(sourcesById[p.source]?.url) : null; }
  function videoInner(p, lod, by, id) {
    const s = p.kind === "source" ? sourcesById[p.source] : null;
    const url = s ? s.url : p.url;
    const pv = previewOf(p);
    const words = s ? s.why || p.body : p.body;
    const inArchive = s && videoArchiveRoute(s);
    const play = inArchive ? html`<a class="vid-play" href="${inArchive}" title="Open in your video archive" aria-label="Open in your video archive"></a>`
      : html`<a class="vid-play" href="${url}" target="_blank" rel="noopener noreferrer" title="Watch on YouTube" aria-label="Watch on YouTube"></a>`;
    return html`${by}<div class="vid-pic"><img draggable="false" src="${getYouTubeThumbnail(id).high}" alt="">${play}</div>
      <div class="pin-title">${p.title || s?.title || pv?.title || url}</div>
      ${lod >= 1 && words ? html`<div class="pin-text">${formatted(words)}</div>` : ""}`;
  }
  // A pasted video link has no name yet. YouTube is asked once, and the name is kept in the pin's preview: never in
  // its title, which is yours to write.
  const namesAsked = new Set();
  async function nameVideos(pins) {
    const want = pins.filter((p) => p.kind === "link" && !p.title && !previewOf(p) && videoOf(p) && !namesAsked.has(p.id)).slice(0, 40);
    for (const p of want) namesAsked.add(p.id);
    const named = await Promise.all(want.map(async (p) => {
      const { title } = await fetchVideoDetails(videoOf(p));
      const now = title && live(ctx.store.get(p.id));
      return now && now.url === p.url && !now.preview ? { ...now, preview: cleanPreview({ url: p.url, title, site: "YouTube" }) } : null;
    }));
    const done = named.filter(Boolean);
    if (done.length && vp.isConnected) { await ctx.store.putMany(done); load(); renderAll(); }
  }
  function pvIcon(pv) { return pv.icon ? html`<img class="pv-icon" draggable="false" data-media="${pv.icon}" alt="">` : ""; }
  function pvSite(pv) { return html`<div class="pin-kicker pv-site">${pvIcon(pv)}<span>${pv.site || "Link"}</span></div>`; }
  function pvThumb(pv) { return pv.image ? html`<img class="pv-thumb" draggable="false" data-media="${pv.image}" alt="">` : ""; }
  function pvStrip(pv) {
    return html`<a class="pv-strip" href="${pv.url}" target="_blank" rel="noopener noreferrer">${pvThumb(pv)}<span class="pv-site">${pvIcon(pv)}<span>${pv.site || ""}</span></span><span class="pv-title">${pv.title || pv.url}</span></a>`;
  }

  function pageCtx(p) {
    const c = cardsById[p.card];
    const onBoards = ctx.store.all("pin").filter((x) => x.kind === "card" && x.card === p.card).map((x) => ctx.store.get(x.board)).filter(Boolean);
    const strings = parts.strings.filter((s) => s.from === p.id || s.to === p.id).map((s) => {
      const o = pinById(s.from === p.id ? s.to : s.from);
      return { state: s.state, label: s.label, other: o ? o.title || cardsById[o.card]?.label || sourcesById[o.source]?.title || o.kind : "?" };
    });
    const base = { boards: [...new Map(onBoards.map((b) => [b.id, b])).values()], strings, here: boardId, infodex: ctx.settings().infodexUrl, card: c };
    if (c?.source !== "atlas") return base;
    if (!atlasEntries.has(c.path) && c.path) {
      atlasEntries.set(c.path, null); // fetching
      loadAtlasEntry(ctx, c.path).then((entry) => { atlasEntries.set(c.path, entry || { data: {}, notes: "" }); const n = pinEls.get(p.id); if (n?._lod === 3) renderPin(p); });
    }
    const names = Object.fromEntries((ctx.store.getKv("atlas-index", null)?.index?.entries || []).map((e) => [e.id, e.name]));
    return { ...base, entry: atlasEntries.get(c.path) || null, names, fileUrl: c.path ? atlasFileUrl(ctx, c.path) : "" };
  }
  const atlasEntries = new Map();

  // Frames, notes and pictures resize from their corner (a card keeps its card shape; a picture keeps its own).
  const resizable = (p) => (p.kind === "frame" && !p.collapsed) || p.kind === "note" || p.kind === "diagram" || p.kind === "sheet" || p.kind === "drawing" || p.kind === "question" || p.kind === "pr" || p.kind === "quote" || p.kind === "link" || p.kind === "source" || p.kind === "card";
  const MIN = { frame: [220, 140], note: [120, 80], diagram: [180, 120], sheet: [180, 100], drawing: [20, 20] };

  // What a pin's drawing comes from; when none of it has changed, the pin isn't drawn again.
  // drawEpoch covers what every pin draws from at once (the fonts, an Atlas entry arriving).
  let drawEpoch = 0;
  const drawSig = (p, lod, dg) => [p, lod, dg, p.card ? cardsById[p.card] : null, p.source ? sourcesById[p.source] : null, p.about ? !!pinById(p.about) : null, ctx.store.getKv("settings"), drawEpoch];
  const sameSig = (a, b) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);
  function renderPin(p) {
    let node = pinEls.get(p.id);
    if (!node) {
      node = document.createElement("div");
      node.dataset.id = p.id;
      pinEls.set(p.id, node);
      pinsEl.appendChild(node);
    }
    const lod = inlineEditId === p.id ? Math.max(1, lodOf(p)) : lodOf(p);
    const far = lod === CULL ? null : digestOf(p);
    node._dg = digestKey(far);
    const cls = `pin pin-${p.kind}${p.color ? ` c-${p.color}` : ""}${styleClasses(p)}${selected === p.id || (multi.size > 1 && multi.has(p.id)) ? " sel" : ""}${lifted.has(p.id) ? " lift" : ""}${flash.has(p.id) ? " flash" : ""}${p.kind === "question" ? `${p.answer ? " q-done" : " q-open"}${p.about ? " q-about" : ""}` : ""}${p.kind === "frame" && p.collapsed ? " folded" : ""}${isClaude(p.author) ? " by-claude" : ""}${lod === CULL ? " culled" : ""}${far ? " far" : ""}`;
    const css = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.collapsed && p.kind === "frame" ? FOLD_H : p.h}px;--tilt:${p.kind === "frame" || p.kind === "diagram" || p.kind === "sheet" || p.kind === "drawing" || isTextBox(p) ? 0 : tiltOf(p.id)}deg${styleVars(p)}`;
    // Nothing it draws from has changed: leave the pin as it is. Redrawing every pin's words on
    // each save or sync is what made a big board slow. An open pin (level 3) is always redrawn,
    // since its page shows things from elsewhere (other boards, its strings).
    const sig = drawSig(p, lod, node._dg);
    const same = lod !== 3 && sameSig(node._sig, sig) && !(inlineEditId === p.id);
    if (same && node._cls === cls && node._css === css) { node._lod = lod; return; }
    node.className = node._cls = cls;
    node.style.cssText = node._css = css;
    node.dataset.lod = lod;
    if (lod === 3) node.style.setProperty("--u", (1 / cam.z).toFixed(4));
    // The note you're writing keeps its boxes: rebuilding them from the saved note would take your words and your cursor.
    if (inlineEditId === p.id && node.querySelector("[data-inline-editor]")) { node._lod = lod; node._sig = null; sizeText(p, node); return; }
    node._sig = sig;
    if (same) { node._lod = lod; sizeText(p, node); return; } // only its place or highlight changed
    if (lod === CULL) { node.textContent = ""; node._lod = lod; sizeText(p, node); return; }
    node.innerHTML = String(html`${p.kind !== "frame" ? html`<span class="pushpin" data-pushpin title="Drag to another pin to connect"></span>` : ""}${far ? digestInner(far) : html`<div class="pin-body">${pinInner(p, lod)}</div>${isTextBox(p) ? html`<span class="tb-move" title="Drag to move" aria-hidden="true"></span>` : ""}${assistChip(p)}`}${resizable(p) ? html`<span class="pin-grip" data-grip="se" title="Drag to resize (Shift keeps the shape, Alt from the centre)" aria-hidden="true"></span>${HANDLES.filter((k) => k !== "se").map((k) => html`<span class="pin-h h-${k}" data-grip="${k}" aria-hidden="true"></span>`)}` : ""}`);
    node._lod = lod;
    if (node.querySelector("img[data-media]")) ctx.media.hydrate(node);
    sizeText(p, node);
  }

  // What you're writing is also kept on this device as you type, so closing the tab or a crash can't lose it.
  const draftKey = `cork.draft.${boardId}`;
  const readDraft = () => { try { return JSON.parse(localStorage.getItem(draftKey) || "null"); } catch { return null; } };
  const dropDraft = (id) => { try { if (!id || readDraft()?.id === id) localStorage.removeItem(draftKey); } catch { /* a spare copy only */ } };
  const inlineWords = (node) => ({
    title: node?.querySelector("[data-inline-title]")?.value.replace(/\s+/g, " ").trim() || "",
    body: (node?.querySelector("[data-inline-body]")?.value || "").replace(/\s+$/, ""),
  });
  function startInlineEdit(id, created = false, tap = null) {
    if (inlineEditId === id) return;
    inlineEditId = id;
    inlineCreated = created;
    const p = pinById(id);
    inlineFrom = p ? structuredClone(live(ctx.store.get(id)) || p) : null;
    if (p) renderPin(p);
    queueMicrotask(() => {
      const box = pinEls.get(id)?.querySelector("[data-inline-body]");
      box?.focus({ preventScroll: true });
      // A text box you click puts the cursor where you clicked, where the browser can tell us.
      const spot = tap && box ? document.caretPositionFromPoint?.(tap.x, tap.y) : null;
      const at = spot?.offsetNode === box ? spot.offset : box?.value.length;
      box?.setSelectionRange(at, at);
    });
  }
  async function finishInlineEdit(save) {
    if (!inlineEditId) return;
    const id = inlineEditId;
    const p = live(ctx.store.get(id));
    const from = inlineFrom;
    const created = inlineCreated;
    const { title, body } = inlineWords(pinEls.get(id));
    inlineEditId = null;
    inlineCreated = false;
    inlineFrom = null;
    if (save) {
      if (title || body) {
        // Removed on another device while you wrote: your words bring it back.
        if (p || from) await st.put({ ...(p || from), ...(isTextBox(p || from) && pinById(id) ? { h: pinById(id).h } : {}), title: title || undefined, body, author: "self", updated: now() });
      } else if (p) await st.remove(id, { reason: "empty note" });
    } else if (created && p) await st.remove(id, { reason: "cancelled note" });
    dropDraft(id);
    if (!vp.isConnected) return; // you've left the board
    load();
    renderAll();
  }
  const inlineOutside = (e) => {
    if (inlineEditId && !e.target.closest("[data-inline-editor]")) finishInlineEdit(true);
  };
  document.addEventListener("pointerdown", inlineOutside, true);
  ui.cleanup(() => { document.removeEventListener("pointerdown", inlineOutside, true); finishInlineEdit(true); });
  on(pinsEl, "input", "[data-inline-editor] textarea", () => {
    const node = pinEls.get(inlineEditId);
    const words = inlineWords(node);
    const p = pinById(inlineEditId);
    if (p) sizeText(p, node); // auto-sized words keep fitting as you type
    try { localStorage.setItem(draftKey, JSON.stringify({ id: inlineEditId, from: inlineFrom, ...words })); } catch { /* a spare copy only */ }
  });
  async function rescueDraft() {
    const d = readDraft();
    if (!d) return;
    const p = live(ctx.store.get(d.id)) || d.from;
    if (p && (d.title || d.body) && (d.body !== (p.body || "") || d.title !== (p.title || ""))) {
      await st.put({ ...p, title: d.title || undefined, body: d.body, author: "self", updated: now() });
      toast("Saved the note you were writing when the page closed", { timeout: 6000 });
    }
    dropDraft();
  }
  el.addEventListener("keydown", (e) => {
    if (!inlineEditId || !e.target.closest("[data-inline-editor]")) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finishInlineEdit(isTextBox(pinById(inlineEditId))); } // a text box just stops typing; a note cancels
    else if (e.key === "Enter" && !e.isComposing && e.target.matches("[data-inline-title]") && !e.ctrlKey && !e.metaKey) { e.preventDefault(); pinEls.get(inlineEditId)?.querySelector("[data-inline-body]")?.focus(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); finishInlineEdit(true); }
  });

  // While you drag a pin its strings belly away from the motion, then settle back with a little spring.
  let sway = { ids: new Set(), vx: 0, vy: 0 };
  let settle = 0;
  const lookNow = () => stringLook(ctx.settings().corkString);
  // A string runs between the two spots its ends are attached to — the top of a pin
  // until you drag an end somewhere else on it (then a fraction of the pin's size).
  function stringPath(s, look = lookNow()) {
    const a = pinById(s.from);
    const b = pinById(s.to);
    if (!a || !b) return null;
    const moving = sway.ids.has(s.from) || sway.ids.has(s.to);
    const curve = stringCurve(stringAnchor(a, s.from_offset), stringAnchor(b, s.to_offset), {
      state: s.state, vx: moving ? sway.vx : 0, vy: moving ? sway.vy : 0, sag: look.sagScale,
    });
    return { d: curve.d, curve, mx: curve.mid.x, my: curve.mid.y };
  }
  function settleStrings(v0) {
    cancelAnimationFrame(settle);
    const t0 = performance.now();
    const step = (t) => {
      const k = t - t0;
      const f = Math.exp(-k / 160) * Math.cos(k / 85);
      sway = { ...sway, vx: v0.vx * f, vy: v0.vy * f };
      renderStrings();
      if (k < 700) settle = requestAnimationFrame(step);
      else { sway = { ids: new Set(), vx: 0, vy: 0 }; renderStrings(); }
    };
    settle = requestAnimationFrame(step);
  }

  // The label's box, in board units: its text is drawn at a steady size on screen
  // (CSS divides by the zoom), so what counts as "covering a pin" shrinks as you zoom in.
  function labelBox(label, look) {
    const z = cam.z || 1;
    const w = (Math.max(24, String(label).length * look.textPx * 0.56) + 12) / z;
    const h = (look.textPx + 8) / z;
    return { w, h };
  }

  // Each string's drawing, kept until the string or its pins change, and what the layers hold now.
  const strCache = new Map();
  const strDrawn = { vb: "", out: "", top: "", labels: "" };
  function renderStrings(temp = null) {
    if (strRaf) { cancelAnimationFrame(strRaf); strRaf = 0; } // this draw supersedes a queued one
    const look = lookNow();
    const all = [...parts.pins];
    const b = boundsOf(all.length ? all : [{ x: 0, y: 0, w: 1, h: 1 }]);
    const pad = 600;
    const vb = { x: Math.floor(b.x - pad), y: Math.floor(b.y - pad), w: Math.ceil(b.w + pad * 2), h: Math.ceil(b.h + pad * 2) };
    const vbKey = `${vb.x} ${vb.y} ${vb.w} ${vb.h}`;
    if (vbKey !== strDrawn.vb) {
      strDrawn.vb = vbKey;
      for (const layer of [svg, svgTop, labelsEl]) {
        layer.setAttribute("viewBox", vbKey);
        layer.style.cssText = `left:${vb.x}px;top:${vb.y}px;width:${vb.w}px;height:${vb.h}px`;
      }
    }
    const labels = [];
    const handles = [];
    const bridges = bridgesNow();
    const lookKey = JSON.stringify(look);
    const out = [];
    const top = [];
    const seen = new Set();
    for (const s of parts.strings) {
      const a = pinById(s.from);
      const z = pinById(s.to);
      if (!a || !z) continue;
      const chosen = selectedString === s.id;
      const bridge = bridges.has(s.id);
      const swaying = sway.ids.has(s.from) || sway.ids.has(s.to);
      // A string is worked out again only when it, its two pins' boxes or how it looks have changed
      // (a pin being dragged is the same object with a new x and y, so the numbers are compared).
      const sig = [s, a.x, a.y, a.w, a.h, z.x, z.y, z.w, z.h, lookKey, chosen, bridge, flash.has(s.id)];
      let c = strCache.get(s.id);
      if (swaying || !c || !sameSig(c.sig, sig)) {
        const p = stringPath(s, look);
        if (!p) continue;
        const cls = `str ${s.state === "synthesised" ? "syn" : "red"} sc-${look.colour} sr-${look.width}${bridge ? " bridge" : ""}${flash.has(s.id) ? " flash" : ""}${isClaude(s.author) ? " by-claude" : ""}${chosen ? " chosen" : ""}`;
        c = { sig: swaying ? null : sig, p,
          out: String(html`<g class="${cls}" data-string="${s.id}"><path class="str-hit" d="${p.d}"/></g>`),
          top: String(html`<g class="${cls}"><path class="str-shadow" d="${p.d}"/><path class="str-line" d="${p.d}"/></g>`) };
        strCache.set(s.id, c);
      }
      seen.add(s.id);
      const p = c.p;
      out.push(raw(c.out));
      top.push(raw(c.top));
      const show = look.text === "never" ? false : look.text === "always" ? true : chosen;
      if (s.label && show) {
        // Never over a pin: the middle if it fits, else slide along; if the whole string is
        // covered, say it only while the string is picked up (so it can't hide a pin).
        const box = labelBox(s.label, look);
        const spot = stringLabelSpot(p.curve, parts.pins, box) || (chosen ? p.curve.mid : null);
        if (spot) labels.push(html`<g class="str-label sl-f-${look.font || "serif"}${chosen ? " chosen" : ""}" style="--str-px:${look.textPx}px">
          <rect x="${spot.x - box.w / 2}" y="${spot.y - box.h / 2}" width="${box.w}" height="${box.h}" rx="${box.h / 2}"/>
          <text x="${spot.x}" y="${spot.y}" text-anchor="middle" dominant-baseline="central">${s.label}</text></g>`);
      }
      if (chosen) {
        const r = 8 / (cam.z || 1);
        for (const [end, pt] of [["from", p.curve.p0], ["to", p.curve.p1]]) {
          handles.push(html`<g class="str-end" data-str-end="${end}" data-sid="${s.id}"><circle class="str-end-hit" cx="${pt.x}" cy="${pt.y}" r="${r * 2.2}"/><circle class="str-end-dot" cx="${pt.x}" cy="${pt.y}" r="${r}"/></g>`);
        }
      }
    }
    // Arrows: plain diagram lines between the cards' edges, drawn under the pins (they stop at the
    // edges, so nothing hides them) with their tap target and label like a string's.
    for (const a of parts.arrows || []) {
      const from = pinById(a.from);
      const to = pinById(a.to);
      if (!from || !to) continue;
      const look = arrowLook(a);
      const g = arrowGeometry(from, to, { head: look.head, size: 12 });
      if (!g) continue;
      const chosen = selectedArrow === a.id;
      const cls = `arw arw-${look.style}${isClaude(a.author) ? " by-claude" : ""}${chosen ? " chosen" : ""}${flash.has(a.id) ? " flash" : ""}`;
      out.push(html`<g class="${cls}" data-arrow="${a.id}"><path class="arw-hit" d="${g.d}"/><path class="arw-line" d="${g.d}"/>${g.heads.map((pts) => html`<polygon class="arw-head" points="${pts}"/>`)}</g>`);
      if (a.label) {
        const box = labelBox(a.label, lookNow());
        labels.push(html`<g class="str-label arw-label sl-f-${lookNow().font || "serif"}${chosen ? " chosen" : ""}" style="--str-px:${lookNow().textPx}px">
          <rect x="${g.mid.x - box.w / 2}" y="${g.mid.y - box.h / 2}" width="${box.w}" height="${box.h}" rx="${box.h / 2}"/>
          <text x="${g.mid.x}" y="${g.mid.y}" text-anchor="middle" dominant-baseline="central">${a.label}</text></g>`);
      }
    }
    for (const g of guides) top.push(html`<line class="snap-guide" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}"/>`);
    if (temp) top.push(html`<path class="str-temp${temp.arrow ? " arw-temp" : ""}" d="M${temp.ax},${temp.ay} L${temp.bx},${temp.by}"/>`);
    for (const id of strCache.keys()) if (!seen.has(id)) strCache.delete(id);
    // Replacing the layers makes the browser parse and lay out every string again, so it's only done when
    // what they'd hold has changed.
    const o = String(html`${out}`), t = String(html`${top}`), l = String(html`${labels}${handles}`);
    if (o !== strDrawn.out) svg.innerHTML = strDrawn.out = o;
    if (t !== strDrawn.top) svgTop.innerHTML = strDrawn.top = t;
    if (l !== strDrawn.labels) labelsEl.innerHTML = strDrawn.labels = l;
  }

  let curated = null;
  let labelZ = 0; // the zoom the labels were last placed at
  function curateNow() { return (curated ||= curate(parts, { cards: cardsById, sources: sourcesById })); }
  // The strings only need to know which of them are bridges, which is quick; the full curator waits for a pause.
  let bridgeSet = null;
  const bridgesNow = () => (bridgeSet ||= new Set(bridgesOf(parts, { cards: cardsById })));

  let lastOrder = "";
  function renderAll() {
    curated = null;
    bridgeSet = null;
    lastParts = { ...parts, board };
    const live = new Set(parts.pins.map((p) => p.id));
    for (const [id, node] of pinEls) if (!live.has(id) && id !== inlineEditId) { node.remove(); pinEls.delete(id); }
    lifted = liftFor(selected);
    // Frames first so they sit underneath, and the biggest frames first of all: a frame inside another is
    // drawn over it, so you can grab and move it (drawn under, the outer frame covered it).
    const order = [...parts.pins].sort(drawOrder);
    // Moving the note you're writing would drop your cursor, so the others are put before and after it instead.
    let writing = inlineEditId && pinEls.get(inlineEditId);
    const created = order.some((p) => !pinEls.has(p.id));
    for (const p of order) renderPin(p);
    // Putting every pin back in order moves each one in the page, which costs as much as drawing it,
    // so it's only done when the order has changed.
    const orderKey = order.map((p) => p.id).join("|");
    if (created || orderKey !== lastOrder || pinsEl.childElementCount !== order.length + (writing && !order.some((p) => p.id === inlineEditId) ? 1 : 0)) {
      lastOrder = orderKey;
      for (const p of order) {
        const node = pinEls.get(p.id);
        if (node === writing) writing = null;
        else pinsEl.insertBefore(node, writing || null);
      }
    }
    renderStrings();
    renderCuratorBadge();
    renderQuestionCount();
    renderSelection();
    renderMap();
    if (!parts.pins.length && !mode) showHint("Empty board. Double-click to pin a note, or add a card or source below — then drag from one pin's pushpin to another (or use String) to tie red string.");
    else if (mode) showModeHint();
    else hideHint();
  }

  function updateLod() {
    for (const p of parts.pins) {
      const node = pinEls.get(p.id);
      if (!node) continue;
      const lod = lodOf(p);
      if (lod !== node._lod || (lod !== CULL && digestKey(digestOf(p)) !== node._dg)) renderPin(p);
      else if (lod === 3) node.style.setProperty("--u", (1 / cam.z).toFixed(4));
    }
    // Labels and string ends are drawn at a steady size on screen, so they're re-placed
    // when the zoom changes (what counts as covering a pin changes with it).
    if (Math.abs(cam.z - labelZ) > 0.002) { labelZ = cam.z; renderStrings(); }
    positionSelection();
  }

  // The red count shows at once; what the curator asks you to check is worked out once the board has been still
  // for a moment, since on a big board it is the slowest part of a redraw.
  let checksShown = 0;
  let badgeTimer = 0;
  function paintCuratorBadge() {
    const btn = document.querySelector("#curator-btn");
    if (!btn) return;
    const sum = boardSummary(parts);
    btn.querySelector("span").textContent = `${sum.red} red${checksShown ? ` · ${checksShown} to check` : ""}`;
    btn.classList.toggle("warn", checksShown > 0);
  }
  function renderCuratorBadge() {
    paintCuratorBadge();
    clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      if (gesture) return renderCuratorBadge();
      checksShown = curateNow().findings.filter((f) => f.level !== "info").length;
      paintCuratorBadge();
    }, 300);
  }
  ui.cleanup(() => clearTimeout(badgeTimer));

  let hintTimer = 0;
  function showHint(text, { timeout = 0 } = {}) {
    clearTimeout(hintTimer);
    hintEl.textContent = text;
    hintEl.hidden = false;
    if (timeout) hintTimer = setTimeout(hideHint, timeout);
  }
  function hideHint() { clearTimeout(hintTimer); hintEl.hidden = true; }

  // The Assist tag sits on the note's bottom edge, so it never covers what's written.
  function assistChip(p) {
    const t = assistTag(p);
    return t ? html`<button type="button" class="pin-assist${t.done ? " done" : ""}" data-assist title="${t.done ? "Done" : "Assist"}: ${t.name}. Tap to change">${t.done ? "✓" : "✦"} ${t.name}</button>` : "";
  }
  async function editAssist(id) {
    const p = pinById(id);
    if (!canAssist(p)) return;
    const t = assistTag(p);
    const choice = await sheet({
      title: "Who is this note for?",
      body: html`<div class="btn-row">${ASSIST_WHO.map((w) => html`<button class="btn ${t?.id === w.id ? "primary" : ""}" data-pick="${w.id}">${w.name}</button>`)}</div>
        <div class="btn-row"><input class="input" data-who placeholder="Or type a name" value="${t && !ASSIST_WHO.some((w) => w.id === t.id) ? t.id : ""}"><button class="btn" data-pick-typed>Tag</button></div>
        <p class="small muted">The note gets a tag with their name, and they are told within about 15 minutes while the PC is on.</p>`,
      foot: t ? html`<button class="btn" data-pick="">Remove tag</button><button class="btn" data-pick="${t.done ? "open" : "done"}">${t.done ? "Not done yet" : "Mark done"}</button>` : "",
      setup: (d, close) => { for (const b of d.querySelectorAll("[data-pick]")) b.addEventListener("click", () => close(b.dataset.pick));
        const box = d.querySelector("[data-who]"), typed = () => { const v = customWho(box.value); if (v) close(v); };
        d.querySelector("[data-pick-typed]").addEventListener("click", typed);
        box.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); typed(); } }); },
    });
    if (choice === undefined) return;
    const now2 = pinById(id);
    const patch = now2 && assistPatch(now2, choice, now());
    if (!patch || !Object.keys(patch).length) return;
    history.cut();
    await savePin(now2, patch);
    history.cut();
  }

  // ---- selection bar
  function renderSelection() {
    if (multi.size > 1) {
      selEl.hidden = false;
      const n = multi.size;
      const ALIGN_ICON = { left: "⇤", center: "↔", right: "⇥", top: "⤒", middle: "↕", bottom: "⤓", spread_h: "⋯", spread_v: "⋮" };
      selEl.innerHTML = String(html`<span class="sel-count">${n} selected</span>
        ${Object.entries(ALIGNMENTS).filter(([k]) => n >= 3 || !k.startsWith("spread")).map(([k, name]) => html`<button class="btn icon small" data-sel="align" data-how="${k}" title="${name}" aria-label="${name}">${ALIGN_ICON[k]}</button>`)}
        <button class="btn icon small danger" data-sel="delete" aria-label="Remove ${n} from the board">${raw(icon("trash"))}</button>`);
      selBox = null;
      positionSelection();
      return;
    }
    const p = selected && pinById(selected);
    if (!p) { selEl.hidden = true; return; }
    selEl.hidden = false;
    selEl.innerHTML = String(html`
      ${p.kind === "card" ? html`<button class="btn small" data-sel="open">${raw(icon("external"))}Open</button><button class="btn small" data-sel="picture">Picture</button>` : html`<button class="btn small" data-sel="zoom">${raw(icon("search"))}Zoom</button>`}
      ${p.kind !== "card" && p.kind !== "source" ? html`<button class="btn small" data-sel="edit">${raw(icon("edit"))}Edit</button>` : ""}
      ${p.kind === "diagram" ? html`<button class="btn small" data-sel="explode" title="Turn this diagram into notes and arrows you can move">Explode</button>` : ""}
      ${p.kind === "frame" && !p.collapsed ? html`<button class="btn small" data-sel="tidy" title="Move its cards to the top and fit the frame round them">Tidy</button>` : ""}
      ${p.kind === "frame" ? html`<button class="btn small" data-sel="collapse" title="Write the notes and arrows in this frame as a Mermaid diagram">To diagram</button>` : ""}
      ${canAssist(p) ? html`<button class="btn small" data-sel="assist" title="Tag this note for Joy or another helper">✦ ${assistTag(p)?.name || "For…"}</button>` : ""}
      ${p.kind !== "frame" ? html`<button class="btn small ${connectFrom ? "primary" : ""}" data-sel="connect">〰 Connect</button>` : ""}
      <button class="btn icon small danger" data-sel="delete" aria-label="Remove from board">${raw(icon("trash"))}</button>`);
    selBox = null;
    positionSelection();
  }
  // The bar's size only changes when it's re-rendered, so it's measured then, not on every frame.
  let selBox = null;
  function positionSelection() {
    const ids = selectionIds();
    const p = ids.length > 1 ? boundsOf(ids.map(pinById).filter(Boolean)) : selected && pinById(selected);
    if (!p || selEl.hidden) return;
    const r = vpRect();
    const b = (selBox ||= { w: selEl.offsetWidth, h: selEl.offsetHeight });
    const x = cam.x + (p.x + p.w / 2) * cam.z;
    const y = cam.y + p.y * cam.z;
    selEl.style.left = `${Math.max(8, Math.min(r.width - b.w - 8, x - b.w / 2))}px`;
    selEl.style.top = `${Math.max(8, y - b.h - 14)}px`;
  }
  function liftFor(id) {
    const p = id && pinById(id);
    if (!p) return new Set();
    if (p.kind !== "frame") return new Set([p.id]);
    return new Set(parts.pins.filter((q) => q.id !== p.id && framesOf(q, parts.pins).some((f) => f.id === p.id)).map((q) => q.id));
  }
  function applyLift(ids) {
    lifted = ids;
    for (const [pid, node] of pinEls) node.classList.toggle("lift", lifted.has(pid));
  }
  const selectionIds = () => (multi.size > 1 ? [...multi] : selected ? [selected] : []);
  function paintSelection() {
    vp.classList.toggle("multi-sel", multi.size > 1);
    const ids = new Set(selectionIds());
    for (const [pid, node] of pinEls) node.classList.toggle("sel", ids.has(pid));
  }
  // Shift+click adds a pin to the selection, or takes it out again.
  function toggleInSelection(id) {
    const ids = new Set(selectionIds());
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    if (ids.size <= 1) { select([...ids][0] || null); return; }
    selectMany([...ids], id);
  }
  function selectMany(ids, lead = ids[0]) {
    const list = ids.filter((id) => pinById(id));
    if (list.length <= 1) { select(list[0] || null); return; }
    select(lead);
    multi = new Set(list);
    paintSelection();
    applyLift(new Set(list));
    renderSelection();
    renderStyle();
  }
  function select(id) {
    const hadString = !!selectedString || !!selectedArrow;
    selected = id;
    selectedString = null;
    selectedArrow = null;
    multi = new Set();
    vp.classList.remove("multi-sel");
    for (const [pid, node] of pinEls) node.classList.toggle("sel", pid === id);
    applyLift(liftFor(id));
    renderSelection();
    renderStyle();
    if (hadString) renderStrings();
    if (pinById(id)?.kind === "frame" && !connectFrom) showHint("Drag inside the frame to move it with everything in it — or drag its corner to resize.", { timeout: 3500 });
  }
  // A string is picked up the way a pin is: tap it once to take hold, again to open it.
  function selectString(id) {
    const hadString = !!selectedString;
    selected = null;
    selectedArrow = null;
    multi = new Set();
    selectedString = id;
    for (const node of pinEls.values()) node.classList.remove("sel");
    applyLift(new Set());
    renderSelection();
    renderStyle();
    renderStrings();
    if (id && !hadString) showHint("Drag either of its ends to move where it's tied, or tap it again to say how they connect. Esc lets go.", { timeout: 6000 });
  }

  // An arrow is picked up like a string: tap once to take hold, again to edit it.
  function selectArrow(id) {
    selected = null;
    selectedString = null;
    multi = new Set();
    selectedArrow = id;
    for (const node of pinEls.values()) node.classList.remove("sel");
    applyLift(new Set());
    renderSelection();
    renderStyle();
    renderStrings();
    if (id) showHint("Tap the arrow again to label it, turn it round or change its ends. Delete removes it; Esc lets go.", { timeout: 5000 });
  }

  // ---- saving
  const now = () => ctx.now();
  async function savePin(p, patch, before) {
    const cur = ctx.store.get(p.id) || p;
    await st.put({ ...cur, ...patch, updated: now() }, undefined, before);
  }
  async function addPin(fields, { near = null, at = null } = {}) {
    const size = { ...defaultSize(fields.kind), ...(videoIdOfUrl(fields.url) ? VIDEO_SIZE : {}), ...(fields.w && fields.h ? { w: fields.w, h: fields.h } : {}) };
    const anchor = near ? pinById(near) : null;
    const c = viewCenter();
    const spot = at ? { x: at.x - size.w / 2, y: at.y - size.h / 2 } : anchor ? placeNear(parts.pins, { anchor, ...size }) : placeNear(parts.pins.filter((p) => Math.abs(p.x - c.x) < 1200 && Math.abs(p.y - c.y) < 900), { anchor: { x: c.x - size.w / 2, y: c.y - size.h / 2, ...size }, ...size });
    const pin = makePin({ board: boardId, ...spot, ...size, ...fields }, { now: now() });
    await st.put(pin);
    select(pin.id);
    return pin;
  }
  // Ctrl+D: a copy of what's selected, a little down and to the right, left selected so you can move it. A frame
  // brings what's in it, and arrows between copied things come too. Red string stays: each one is a connection you made.
  async function duplicateSelection() {
    const all = allPins();
    const ids = new Set(selectionIds());
    if (!ids.size) { toast("Select something to duplicate first", { timeout: 2000 }); return; }
    const lead = [...ids];
    for (const id of lead) if (all.find((q) => q.id === id)?.kind === "frame") for (const q of all) if (framesOf(q, all).some((f) => f.id === id)) ids.add(q.id);
    const t = now();
    const plain = (r) => { const { _sync, _rev, ...rest } = structuredClone(r); return { ...rest, created: t, updated: t }; };
    const twin = new Map([...ids].map((id) => [id, newId("p", t)]));
    const pins = [...ids].map((id) => ctx.store.get(id)).filter(Boolean).map((q) => ({
      ...plain(q), id: twin.get(q.id), x: q.x + 24, y: q.y + 24,
      assist_for: undefined, assist_at: undefined, assist_done: undefined, // the copy isn't a second request
      ...(q.kind === "question" ? { answer: undefined, answer_note: undefined, answered: undefined, ask: undefined, about: twin.get(q.about) } : {}),
    }));
    const arrows = ctx.store.all("arrow").filter((a) => a.board === boardId && twin.has(a.from) && twin.has(a.to))
      .map((a) => ({ ...plain(a), id: newId("a", t), from: twin.get(a.from), to: twin.get(a.to) }));
    history.cut();
    await st.putMany([...pins, ...arrows]);
    history.cut();
    selectMany(lead.map((id) => twin.get(id)));
    vp.focus({ preventScroll: true });
  }
  async function connect(from, to) {
    if (!from || !to || from === to) return;
    const dup = parts.strings.find((s) => (s.from === from && s.to === to) || (s.from === to && s.to === from));
    if (dup) { toast("They're already connected"); openString(dup.id); return; }
    await st.put(makeString({ board: boardId, from, to }, { now: now() }));
    toast("Red string tied — tap it when you can say how they connect", { timeout: 3200 });
  }
  // An arrow says one thing leads to another. Two arrows the same way are one too many;
  // the other way round is a different statement, so it's allowed.
  async function connectArrow(from, to) {
    if (!from || !to || from === to) return;
    const dup = (parts.arrows || []).find((a) => a.from === from && a.to === to);
    if (dup) { toast("There's already an arrow that way"); selectArrow(dup.id); return; }
    await st.put(makeArrow({ board: boardId, from, to }, { now: now() }));
  }

  // ---- pointer handling: pan, pinch, drag pins, draw string, tap
  const pointers = new Map();
  let gesture = null;
  let lastTap = { id: null, t: 0 };

  // The hand: hold the middle mouse button, or hold Space, and drag to move the board from anywhere,
  // over notes and frames too, as in whiteboard apps.
  let spaceHeld = false;
  const typing = (t) => t?.closest?.("input, textarea, select, [contenteditable]");
  const onSpace = (e) => {
    if (e.code !== "Space" || typing(e.target) || e.target?.closest?.("button, a") || !vp.isConnected) return;
    const down = e.type === "keydown";
    if (down) e.preventDefault();
    if (spaceHeld === down) return;
    spaceHeld = down;
    vp.classList.toggle("hand", down);
  };
  document.addEventListener("keydown", onSpace);
  document.addEventListener("keyup", onSpace);
  const dropSpace = () => { spaceHeld = false; vp.classList.remove("hand"); };
  window.addEventListener("blur", dropSpace);
  ui.cleanup(() => { document.removeEventListener("keydown", onSpace); document.removeEventListener("keyup", onSpace); window.removeEventListener("blur", dropSpace); });
  // No browser autoscroll on a middle press over the board.
  vp.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  vp.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); });

  vp.addEventListener("pointerdown", (e) => {
    const middle = e.pointerType === "mouse" && e.button === 1;
    if (middle || (spaceHeld && e.button === 0 && !typing(e.target))) {
      e.preventDefault();
      vp.setPointerCapture?.(e.pointerId);
      cancelAnimationFrame(anim);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      gesture = { type: "pan", x0: e.clientX, y0: e.clientY, cam: { ...cam }, moved: false, hand: true };
      vp.classList.add("panning");
      return;
    }
    const right = e.pointerType === "mouse" && e.button === 2;
    // Drawing takes the first finger, pen or mouse button anywhere; a second finger drops the stroke and zooms.
    // Once a pen has been used, fingers move the board instead, so a resting hand leaves no marks.
    if (mode === "draw" && !right && (e.button === 0 || e.button === 5) && !pointers.size) {
      if (e.pointerType === "pen") penSeen = true;
      e.preventDefault();
      vp.focus({ preventScroll: true });
      vp.setPointerCapture?.(e.pointerId);
      cancelAnimationFrame(anim);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (penSeen && e.pointerType === "touch") { gesture = { type: "pan", x0: e.clientX, y0: e.clientY, cam: { ...cam }, moved: false, hand: true }; return; }
      inkDown(e);
      return;
    }
    if (e.button !== 0 && e.pointerType === "mouse" && !right) return;
    if (e.target.closest("a, input, textarea, select, [contenteditable], [data-inline-editor], button:not([data-pushpin])")) return;
    if (e.target.closest(".pin[data-lod='3'] .pin-page")) return; // a card's page scrolls like a page
    vp.setPointerCapture?.(e.pointerId);
    cancelAnimationFrame(anim);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // Right-drag selects several: a box from anywhere, over notes too (Silica's choice, 21 Dec).
    if (right && !e.shiftKey) {
      gesture = { type: "marquee", x0: e.clientX, y0: e.clientY, add: new Set(), right: true };
      return;
    }
    // Shift+right-drag (or the Frame tool) on the board draws a frame — from the board or a frame, not from a note or card.
    if ((right || (mode === "frame" && pointers.size === 1)) && !e.target.closest(".pin:not(.pin-frame)")) {
      gesture = { type: "frame-draw", x0: e.clientX, y0: e.clientY, right };
      return;
    }
    if (right) { pointers.delete(e.pointerId); return; }
    if (pointers.size === 2) {
      if (gesture?.type === "ink") gesture.path?.remove();
      const [p1, p2] = [...pointers.values()];
      gesture = { type: "pinch", d: Math.hypot(p2.x - p1.x, p2.y - p1.y), z: cam.z, cx: (p1.x + p2.x) / 2, cy: (p1.y + p2.y) / 2, cam: { ...cam } };
      return;
    }
    const pinNode = e.target.closest(".pin");
    const strNode = e.target.closest("[data-string]");
    // An end of the string you've picked up: drag it anywhere on its pin.
    const endNode = e.target.closest("[data-str-end]");
    if (endNode) {
      const s = parts.strings.find((x) => x.id === endNode.dataset.sid);
      const end = endNode.dataset.strEnd === "from" ? "from" : "to";
      if (s) {
        gesture = { type: "string-end", sid: s.id, end, pin: s[end], x0: e.clientX, y0: e.clientY };
        return;
      }
    }
    const gripNode = e.target.closest("[data-grip]");
    if (gripNode && pinNode) {
      const p = pinById(pinNode.dataset.id);
      select(p.id);
      history.cut();
      // A picture keeps its own shape (its caption strip, 34 high, isn't part of it).
      gesture = { type: "resize", id: p.id, before: structuredClone(ctx.store.get(p.id) || p), handle: gripNode.dataset.grip || "se", x0: e.clientX, y0: e.clientY, start: { x: p.x, y: p.y, w: p.w, h: p.h, ...(isTextBox(p) ? { style: p.style } : {}) }, picture: p.kind === "source" && !!imageOf(sourcesById[p.source]), shape: p.kind === "drawing" };
      vp.classList.add("resizing");
      vp.style.setProperty("--resize-cursor", getComputedStyle(gripNode).cursor);
      return;
    }
    // In String mode a whole pin is its pushpin: drag to another pin, or tap one then the other.
    if (pinNode && mode === "arrow") {
      gesture = { type: "string", arrow: true, from: pinNode.dataset.id, x0: e.clientX, y0: e.clientY };
      return;
    }
    if (pinNode && (e.target.closest("[data-pushpin]") || (mode === "string" && pinById(pinNode.dataset.id)?.kind !== "frame"))) {
      gesture = { type: "string", from: pinNode.dataset.id, x0: e.clientX, y0: e.clientY };
      return;
    }
    if (pinNode) {
      const p = pinById(pinNode.dataset.id);
      const isFrame = p.kind === "frame";
      // A frame moves by its title bar, or from anywhere inside once it's selected (so an unselected
      // frame still lets you pan the board by dragging inside it); it carries what's in it.
      // Shift+drag inside a frame still draws a marquee, as on the bare board.
      if (isFrame && e.shiftKey && !e.target.closest("[data-drag]") && selected !== p.id) { gesture = { type: "marquee", x0: e.clientX, y0: e.clientY, add: new Set(selectionIds()) }; return; }
      if (isFrame && !e.target.closest("[data-drag]") && selected !== p.id) { gesture = { type: "pan", x0: e.clientX, y0: e.clientY, cam: { ...cam }, moved: false, frameTap: p.id }; return; }
      // What moves with it: a frame's contents, and the rest of the selection (with their frames' contents).
      const group = multi.size > 1 && multi.has(p.id) ? [...multi] : [p.id];
      const moving = new Set(group);
      for (const id of group) {
        const g = pinById(id);
        if (g?.kind === "frame") for (const q of allPins()) if (q.id !== g.id && framesOf(q, allPins()).some((f) => f.id === g.id)) moving.add(q.id);
      }
      for (const q of allPins()) if (q.kind === "question" && q.about && moving.has(q.about)) moving.add(q.id);
      moving.delete(p.id);
      const carry = [...moving].map((id) => allPins().find((q) => q.id === id)).filter(Boolean).map((q) => ({ q, x: q.x, y: q.y }));
      history.cut();
      const before = new Map([p, ...carry.map((c) => c.q)].map((q) => [q.id, structuredClone(ctx.store.get(q.id) || q)]));
      gesture = { type: "pin", id: p.id, x0: e.clientX, y0: e.clientY, px: p.x, py: p.y, moved: false, carry, before, shift: e.shiftKey };
      if (!isFrame) applyLift(new Set([...liftFor(selected), p.id]));
      return;
    }
    if (strNode) { gesture = { type: "tap-string", id: strNode.dataset.string, x0: e.clientX, y0: e.clientY }; return; }
    // Shift+drag on the board draws a marquee: what it touches is selected together.
    if (e.shiftKey && !e.target.closest("[data-arrow]")) { gesture = { type: "marquee", x0: e.clientX, y0: e.clientY, add: new Set(selectionIds()) }; return; }
    const arwNode = e.target.closest("[data-arrow]");
    if (arwNode) { gesture = { type: "tap-arrow", id: arwNode.dataset.arrow, x0: e.clientX, y0: e.clientY }; return; }
    gesture = { type: "pan", x0: e.clientX, y0: e.clientY, cam: { ...cam }, moved: false };
  });

  // While dragging, the strings are redrawn at most once a frame, however fast the pointer reports.
  function queueStrings(temp = null) {
    strTemp = temp;
    if (!strRaf) strRaf = requestAnimationFrame(() => { strRaf = 0; renderStrings(strTemp); positionSelection(); });
  }
  ui.cleanup(() => cancelAnimationFrame(strRaf));

  vp.addEventListener("pointermove", onPointerMove);
  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gesture) return;
    if (gesture.type === "pinch" && pointers.size >= 2) {
      const [p1, p2] = [...pointers.values()];
      const d = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const cx = (p1.x + p2.x) / 2;
      const cy = (p1.y + p2.y) / 2;
      const r = vpRect();
      const z = Math.max(MIN_Z, Math.min(MAX_Z, gesture.z * (d / gesture.d)));
      const k = z / gesture.cam.z;
      const ox = gesture.cx - r.left;
      const oy = gesture.cy - r.top;
      cam = { z, x: ox - (ox - gesture.cam.x) * k + (cx - gesture.cx), y: oy - (oy - gesture.cam.y) * k + (cy - gesture.cy) };
      applyCam();
      return;
    }
    if (gesture.type === "ink") { inkMove(e); return; }
    const dx = e.clientX - gesture.x0;
    const dy = e.clientY - gesture.y0;
    if (gesture.type === "pan") {
      if (Math.abs(dx) + Math.abs(dy) > 4) gesture.moved = true;
      cam = { ...gesture.cam, x: gesture.cam.x + dx, y: gesture.cam.y + dy };
      applyCam();
    } else if (gesture.type === "pin") {
      if (!gesture.moved && Math.abs(dx) + Math.abs(dy) < 6) return;
      if (!gesture.moved) vp.classList.add("dragging");
      gesture.moved = true;
      gesture.last = e;
      edgeScroll(e);
      const p = pinById(gesture.id);
      // Shift while dragging keeps the move straight: across or up and down, whichever is further.
      const lock = e.shiftKey ? (Math.abs(dx) >= Math.abs(dy) ? "x" : "y") : null;
      const nx = Math.round(gesture.px + (lock === "y" ? 0 : dx) / cam.z);
      const ny = Math.round(gesture.py + (lock === "x" ? 0 : dy) / cam.z);
      // Velocity in board units per ~frame, smoothed, for the strings' sway.
      const now = performance.now();
      const dt = Math.max(8, now - (gesture.t || now - 16));
      const k = 16 / dt;
      gesture.vx = 0.6 * (gesture.vx || 0) + 0.4 * (nx - p.x) * k;
      gesture.vy = 0.6 * (gesture.vy || 0) + 0.4 * (ny - p.y) * k;
      gesture.t = now;
      sway = { ids: new Set([p.id, ...gesture.carry.map((c) => c.q.id)]), vx: gesture.vx * 6, vy: gesture.vy * 6 };
      // Snap to the pins around it (Alt moves freely); everything it carries moves by the same amount.
      let sx = nx;
      let sy = ny;
      guides = [];
      if (snapOn() && !e.altKey) {
        const skip = new Set([p.id, ...gesture.carry.map((c) => c.q.id)]);
        const near = parts.pins.filter((q) => !skip.has(q.id) && Math.abs(q.x - nx) < 1600 && Math.abs(q.y - ny) < 1200);
        const snap = snapBox({ x: nx, y: ny, w: p.w, h: p.h }, near, 6 / cam.z);
        sx = Math.round(nx + snap.dx);
        sy = Math.round(ny + snap.dy);
        guides = snap.guides;
      }
      p.x = sx;
      p.y = sy;
      for (const c of gesture.carry) { c.q.x = Math.round(c.x + (sx - gesture.px)); c.q.y = Math.round(c.y + (sy - gesture.py)); }
      for (const q of [p, ...gesture.carry.map((c) => c.q)]) { const n = pinEls.get(q.id); if (n) { n.style.left = `${q.x}px`; n.style.top = `${q.y}px`; } }
      queueStrings();
    } else if (gesture.type === "resize") {
      const p = pinById(gesture.id);
      if (isTextBox(p)) {
        // A corner makes the words bigger or smaller, the box with them; a side only changes where the lines wrap.
        const s0 = gesture.start, px0 = pinTextPx(cleanPinStyle(s0.style)), corner = gesture.handle.length === 2;
        const box = resizeBox({ x: s0.x, y: s0.y, w: s0.w, h: s0.h }, gesture.handle, dx / cam.z, dy / cam.z, { keepRatio: corner, min: corner ? [1, 1] : [px0 * 2, 1] });
        const size = corner ? Math.max(6, Math.min(TEXT_BOX_MAX_PX, Math.round((px0 * box.w) / s0.w))) : px0;
        const w = corner ? Math.ceil((s0.w * size) / px0) : box.w;
        const n = pinEls.get(p.id);
        Object.assign(p, { w, x: gesture.handle.includes("w") ? s0.x + s0.w - w : s0.x, style: { ...s0.style, size } });
        n.style.width = `${w}px`;
        sizeText(p, n); // its height follows
        p.y = gesture.handle.includes("n") ? s0.y + s0.h - p.h : s0.y;
        Object.assign(n.style, { left: `${p.x}px`, top: `${p.y}px` });
        gesture.moved = true;
        showSize(e, corner ? `${size} px` : `${w} wide`);
        queueStrings();
        return;
      }
      const [mw, mh] = MIN[p.kind] || MIN.note;
      const st0 = gesture.start;
      const cap = gesture.picture ? 34 : 0;
      // Shift keeps the shape (a picture always does), Alt resizes from the centre,
      // and Ctrl or Cmd turns snapping off for this drag.
      const keepRatio = e.shiftKey || gesture.picture || gesture.shape;
      const fromCenter = e.altKey;
      let box = resizeBox({ ...st0, h: st0.h - cap }, gesture.handle, dx / cam.z, dy / cam.z, { keepRatio, fromCenter, min: [mw, Math.max(20, mh - cap)] });
      box.h += cap;
      guides = [];
      if (snapOn() && !keepRatio && !fromCenter && !(e.ctrlKey || e.metaKey)) {
        const near = parts.pins.filter((q) => q.id !== p.id && Math.abs(q.x - box.x) < 1600 && Math.abs(q.y - box.y) < 1200);
        const snapped = snapResize(box, gesture.handle, near, 6 / cam.z);
        if (snapped.box.w >= mw && snapped.box.h >= mh) { box = snapped.box; guides = snapped.guides; }
      }
      Object.assign(p, { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) });
      const n = pinEls.get(p.id);
      Object.assign(n.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.w}px`, height: `${p.h}px` });
      sizeText(p, n);
      gesture.moved = true;
      showSize(e, `${p.w} × ${p.h}`);
      queueStrings();
    } else if (gesture.type === "marquee") {
      const r = drawRect(gesture, e);
      Object.assign(drawEl.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      drawEl.classList.add("marquee");
      drawEl.hidden = Math.abs(dx) + Math.abs(dy) < 6;
    } else if (gesture.type === "frame-draw") {
      const r = drawRect(gesture, e);
      Object.assign(drawEl.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      drawEl.hidden = Math.abs(dx) + Math.abs(dy) < 6;
    } else if (gesture.type === "string-end") {
      const s = parts.strings.find((x) => x.id === gesture.sid);
      const pin = pinById(gesture.pin);
      if (!s || !pin) return;
      const off = offsetFromPoint(pin, toWorld(e.clientX, e.clientY));
      if (gesture.end === "from") s.from_offset = off; else s.to_offset = off;
      queueStrings();
    } else if (gesture.type === "string") {
      const a = pinById(gesture.from);
      const w = toWorld(e.clientX, e.clientY);
      queueStrings(gesture.arrow ? { ax: a.x + a.w / 2, ay: a.y + a.h / 2, bx: w.x, by: w.y, arrow: true } : { ax: a.x + a.w / 2, ay: a.y + 10, bx: w.x, by: w.y });
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(gesture.arrow ? ".pin" : ".pin:not(.pin-frame)");
      for (const n of pinEls.values()) n.classList.toggle("target", n === over && over.dataset.id !== gesture.from);
    }
  }

  async function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    const g = gesture;
    if (g?.type === "pinch") { if (pointers.size < 2) gesture = null; return; }
    gesture = null;
    if (!g) return;
    if (g.type === "ink") { inkUp(g); return; }
    if (g.type === "pan") {
      vp.classList.remove("panning");
      if (g.hand) return; // the hand only ever moves the board
      if (!g.moved) {
        if (g.frameTap) { if (connectFrom) return; select(g.frameTap); return; }
        // Double-click (or double-tap) the board: a new note, pinned where you clicked.
        const t = performance.now();
        if (lastTap.id === "board" && t - lastTap.t < 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 24) {
          lastTap = { id: null, t: 0 };
          addNote({ at: toWorld(e.clientX, e.clientY) });
          return;
        }
        lastTap = { id: "board", t, x: e.clientX, y: e.clientY };
        select(null);
        connectFrom = null;
        if (mode) showModeHint(); else hideHint();
      }
      return;
    }
    if (g.type === "marquee") {
      drawEl.hidden = true;
      drawEl.classList.remove("marquee");
      const r = drawRect(g, e);
      if (r.w < 4 && r.h < 4) return;
      // Cards and notes it touches; a frame only when it's wholly inside (else every drag would catch the frame you're in).
      const touched = inMarquee(r, parts.pins.filter((q) => q.kind !== "frame"));
      const framed = inMarquee(r, parts.pins.filter((q) => q.kind === "frame"), { inside: true });
      const ids = [...new Set([...g.add, ...touched, ...framed])];
      selectMany(ids);
      if (ids.length > 1) showHint(`${ids.length} selected: drag any of them to move them together, or line them up above.`, { timeout: 4000 });
      return;
    }
    if (g.type === "frame-draw") {
      drawEl.hidden = true;
      const tap = Math.abs(e.clientX - g.x0) + Math.abs(e.clientY - g.y0) < 8;
      if (tap && g.right) return; // a plain right-click draws nothing
      const r = drawRect(g, e);
      const size = defaultSize("frame");
      const at = toWorld(e.clientX, e.clientY);
      await createFrame(tap ? { x: at.x - size.w / 2, y: at.y - size.h / 2, w: size.w, h: size.h } : { ...r, w: Math.max(120, r.w), h: Math.max(80, r.h) });
      return;
    }
    if (g.type === "resize") {
      endDragLook();
      if (g.moved) { const p = pinById(g.id); await savePin(p, { x: p.x, y: p.y, w: p.w, h: p.h, ...(isTextBox(p) ? { style: p.style } : {}) }, g.before); renderStyle(); history.cut(); curated = null; renderStrings(); }
      return;
    }
    if (g.type === "tap-string") {
      if (Math.abs(e.clientX - g.x0) + Math.abs(e.clientY - g.y0) < 8) {
        if (selectedString === g.id) openString(g.id);
        else selectString(g.id);
      }
      return;
    }
    if (g.type === "string-end") {
      const s = parts.strings.find((x) => x.id === g.sid);
      if (s) {
        const field = g.end === "from" ? "from_offset" : "to_offset";
        const fresh = cleanStringOffset(s[field]);
        await st.put({ ...ctx.store.get(s.id), [field]: fresh, updated: now() });
      }
      renderStrings();
      return;
    }
    if (g.type === "tap-arrow") {
      if (Math.abs(e.clientX - g.x0) + Math.abs(e.clientY - g.y0) < 8) {
        if (selectedArrow === g.id) openArrow(g.id);
        else selectArrow(g.id);
      }
      return;
    }
    if (g.type === "string" && g.arrow) {
      for (const n of pinEls.values()) n.classList.remove("target");
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(".pin");
      renderStrings();
      if (over && over.dataset.id !== g.from) await connectArrow(g.from, over.dataset.id);
      else if (Math.abs(e.clientX - g.x0) + Math.abs(e.clientY - g.y0) < 8) {
        if (connectFrom && connectFrom !== g.from) { const from = connectFrom; connectFrom = null; await connectArrow(from, g.from); select(g.from); showModeHint(); }
        else { connectFrom = g.from; select(g.from); showHint("Now tap the pin the arrow points to."); }
      }
      return;
    }
    if (g.type === "string") {
      for (const n of pinEls.values()) n.classList.remove("target");
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(".pin:not(.pin-frame)");
      renderStrings();
      if (over && over.dataset.id !== g.from) await connect(g.from, over.dataset.id);
      else if (Math.abs(e.clientX - g.x0) + Math.abs(e.clientY - g.y0) < 8) {
        if (mode !== "string") { select(g.from); startConnect(); }
        else if (connectFrom && connectFrom !== g.from) { const from = connectFrom; connectFrom = null; await connect(from, g.from); select(g.from); showModeHint(); }
        else { connectFrom = g.from; select(g.from); showHint("Now tap the pin to tie it to."); }
      }
      return;
    }
    if (g.type === "pin") {
      endDragLook();
      if (g.moved) {
        guides = [];
        settleStrings({ vx: sway.vx, vy: sway.vy });
        applyLift(multi.size > 1 ? new Set(multi) : liftFor(selected));
        const p = pinById(g.id);
        // One save for everything that moved, so one Undo puts it all back.
        const t = now();
        await st.putMany([p, ...g.carry.map((c) => c.q)].map((q) => ({ ...(ctx.store.get(q.id) || q), x: q.x, y: q.y, updated: t })), undefined, g.before);
        history.cut();
        if (isTextBox(p) && !g.carry.length) select(p.id); // moved, so it's the one in hand
        return;
      }
      if (g.shift) { toggleInSelection(g.id); return; }
      if (connectFrom && connectFrom !== g.id) { const from = connectFrom; connectFrom = null; hideHint(); await connect(from, g.id); select(g.id); return; }
      const t = performance.now();
      // A text box, as in drawing apps: a click selects it (and a drag always moves it), a click on a selected one types.
      // Too far out to read, it only selects.
      if (isTextBox(pinById(g.id)) && selected === g.id && multi.size < 2 && !digestOf(pinById(g.id))) { lastTap = { id: null, t: 0 }; select(g.id); startInlineEdit(g.id, false, { x: e.clientX, y: e.clientY }); return; }
      // Double-tap: a card or note flies open; a frame's title badge opens its name and address to edit.
      if (lastTap.id === g.id && t - lastTap.t < 320) { lastTap = { id: null, t: 0 }; if (["frame", "sheet"].includes(pinById(g.id)?.kind)) editPin(g.id); else if (inlineNotesEnabled() && pinById(g.id)?.kind === "note") startInlineEdit(g.id); else openPin(g.id); return; }
      lastTap = { id: g.id, t };
      select(g.id);
    }
  }
  vp.addEventListener("pointerup", endPointer);
  vp.addEventListener("pointercancel", (e) => { pointers.delete(e.pointerId); cancelGesture(); });

  // ---- whiteboard conventions for moving and resizing
  // Escape (or a cancelled touch) while dragging or resizing puts everything back where it was;
  // nothing is saved, so there's nothing to undo.
  function cancelGesture() {
    vp.classList.remove("panning");
    const g = gesture;
    gesture = null;
    endDragLook();
    if (g?.type === "pin" && g.moved) {
      const p = pinById(g.id);
      if (p) { p.x = g.px; p.y = g.py; }
      for (const c of g.carry) { c.q.x = c.x; c.q.y = c.y; }
      for (const q of [p, ...g.carry.map((c) => c.q)]) if (q && pinEls.has(q.id)) renderPin(q);
      applyLift(liftFor(selected));
    } else if (g?.type === "resize" && g.moved) {
      const p = pinById(g.id);
      if (p) { Object.assign(p, g.start); renderPin(p); }
    } else if (g?.type === "marquee" || g?.type === "frame-draw") {
      drawEl.hidden = true;
      drawEl.classList.remove("marquee");
    }
    if (g?.type === "ink") g.path?.remove();
    guides = [];
    renderStrings();
    return !!g;
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && gesture && gesture.type !== "pan" && gesture.type !== "pinch" && cancelGesture()) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  ui.cleanup(() => cancelAnimationFrame(edgeRaf));

  // Dragging a pin near the edge of the board scrolls it, so you can carry a pin further than the screen.
  let edgeRaf = 0;
  function edgeScroll(e) {
    const r = vpRect();
    const zone = 40;
    const speed = (d) => (d < zone ? Math.round(((zone - d) / zone) * 14) : 0);
    const vx = speed(e.clientX - r.left) - speed(r.right - e.clientX);
    const vy = speed(e.clientY - r.top) - speed(r.bottom - e.clientY);
    cancelAnimationFrame(edgeRaf);
    if (!vx && !vy) return;
    edgeRaf = requestAnimationFrame(() => {
      if (gesture?.type !== "pin" || !gesture.last) return;
      cam = { ...cam, x: cam.x + vx, y: cam.y + vy };
      // The pin stays under the pointer: the drag's start moves with the board.
      gesture.x0 += vx;
      gesture.y0 += vy;
      applyCam();
      onPointerMove(gesture.last);
    });
  }

  // The size while you resize, next to the pointer.
  const sizeEl = document.createElement("div");
  sizeEl.className = "cork-size";
  sizeEl.hidden = true;
  vp.appendChild(sizeEl);
  function showSize(e, text) {
    const r = vpRect();
    sizeEl.textContent = text;
    sizeEl.style.left = `${e.clientX - r.left + 14}px`;
    sizeEl.style.top = `${e.clientY - r.top + 14}px`;
    sizeEl.hidden = false;
  }
  function endDragLook() {
    cancelAnimationFrame(edgeRaf);
    sizeEl.hidden = true;
    vp.classList.remove("dragging", "resizing");
    // The alignment guides go the moment you let go, after a resize as well as a move.
    if (guides.length) { guides = []; renderStrings(); }
  }

  // Arrow keys nudge what's selected: 1 at a time, 10 with Shift. A run of nudges is one undo.
  // With nothing selected they move around the board, as before.
  let nudgeAt = 0;
  let nudging = Promise.resolve();
  // Held keys repeat fast: each nudge waits for the one before, so saves land (and undo records them) in order.
  function nudge(key, big) {
    if (!nudgeDelta(key, big) || !selectionIds().length) return false;
    nudging = nudging.then(() => nudgeNow(key, big)).catch((err) => console.error(err));
    return true;
  }
  async function nudgeNow(key, big) {
    const d = nudgeDelta(key, big);
    const ids = selectionIds();
    if (!d || !ids.length) return false;
    const moving = new Set(ids);
    for (const id of ids) {
      const g = pinById(id);
      if (g?.kind === "frame") for (const q of allPins()) if (q.id !== g.id && framesOf(q, allPins()).some((f) => f.id === g.id)) moving.add(q.id);
    }
    for (const q of allPins()) if (q.kind === "question" && q.about && moving.has(q.about)) moving.add(q.id);
    const t = performance.now();
    if (t - nudgeAt > 1000) history.cut();
    nudgeAt = t;
    const stamp = now();
    const recs = [...moving].map((id) => ctx.store.get(id)).filter(Boolean).map((q) => ({ ...q, x: q.x + d[0], y: q.y + d[1], updated: stamp }));
    for (const r of recs) if (pinById(r.id)) renderPin({ ...pinById(r.id), x: r.x, y: r.y });
    queueStrings();
    await st.putMany(recs);
    return true;
  }

  vp.addEventListener("wheel", (e) => {
    if (e.target.closest("[data-inline-editor]")) return;
    if (e.target.closest(".pin[data-lod='3'] .pin-page") && !e.ctrlKey && !e.metaKey) return; // scroll a card's page
    const readBody = !e.ctrlKey && !e.metaKey && e.target.closest(".pin.sel:not(.pin-frame) .pin-body");
    if (readBody && readBody.scrollHeight > readBody.clientHeight + 1) { // scroll a selected note while reading it (Silica, 30 Dec)
      e.preventDefault(); readBody.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; return;
    }
    e.preventDefault();
    const r = vpRect();
    // Trackpad pinch and ctrl/cmd+wheel zoom; so does a mouse wheel (whole notches, no sideways motion). Two-finger scroll pans.
    const mouseWheel = e.deltaMode === 1 || (Math.abs(e.deltaX) < 1 && Math.abs(e.deltaY) >= 50 && Number.isInteger(e.deltaY));
    if (e.ctrlKey || e.metaKey || mouseWheel) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)));
    else { cancelAnimationFrame(anim); cam = { ...cam, x: cam.x - e.deltaX, y: cam.y - e.deltaY }; applyCam(); }
  }, { passive: false });

  vp.addEventListener("keydown", (e) => {
    if (e.target !== vp) return;
    const step = 60;
    const r = vpRect();
    if (e.key === "+" || e.key === "=") zoomAt(r.width / 2, r.height / 2, 1.25);
    else if (e.key === "-") zoomAt(r.width / 2, r.height / 2, 0.8);
    else if (e.key.startsWith("Arrow") && selectionIds().length) { nudge(e.key, e.shiftKey); }
    else if (e.key === "ArrowLeft") { cam.x += step; applyCam(); }
    else if (e.key === "ArrowRight") { cam.x -= step; applyCam(); }
    else if (e.key === "ArrowUp") { cam.y += step; applyCam(); }
    else if (e.key === "ArrowDown") { cam.y -= step; applyCam(); }
    else if (e.key.toLowerCase() === "p" && !e.ctrlKey && !e.metaKey && !e.altKey) setMode("draw");
    else if (e.key === "Escape") { setAddOpen(false); select(null); connectFrom = null; if (mode) setMode(null); else hideHint(); }
    else if (e.key === "Delete" || e.key === "Backspace") { if (selectedArrow) removeArrow(selectedArrow); else if (selectedString) removeString(selectedString); else if (multi.size > 1) removeMany([...multi]); else if (selected) removePin(selected); }
    else return;
    e.preventDefault();
  });

  // ---- the map: the whole board in a corner, with the part you're looking at outlined.
  // Tap or drag on it to go there. On or off per device.
  const mapEl = el.querySelector("#cork-map");
  const MAP_W = 220;
  const MAP_H = 140;
  let mapT = null; // board → map transform
  const mapShown = () => { try { return localStorage.getItem("research.board-map") === "true"; } catch { return false; } };
  function toggleMap() {
    try { localStorage.setItem("research.board-map", String(!mapShown())); } catch { /* per-device only */ }
    renderMap();
  }
  function renderMap() {
    const on = mapShown() && parts.pins.length > 0;
    mapEl.hidden = !on;
    const btn = el.querySelector('[data-tool="map"]');
    if (btn) { btn.classList.toggle("on", mapShown()); btn.setAttribute("aria-pressed", String(mapShown())); }
    if (!on) return;
    const b = boundsOf(parts.pins);
    const pad = 8;
    const k = Math.min((MAP_W - 2 * pad) / Math.max(1, b.w), (MAP_H - 2 * pad) / Math.max(1, b.h));
    mapT = { k, ox: (MAP_W - b.w * k) / 2 - b.x * k, oy: (MAP_H - b.h * k) / 2 - b.y * k };
    const r = (v) => Math.round(v * 10) / 10;
    const box = (q) => ({ x: r(mapT.ox + q.x * k), y: r(mapT.oy + q.y * k), w: r(Math.max(1.5, q.w * k)), h: r(Math.max(1.5, q.h * k)) });
    const sel = new Set(selectionIds());
    mapEl.innerHTML = String(html`<svg viewBox="0 0 ${MAP_W} ${MAP_H}" width="${MAP_W}" height="${MAP_H}">
      ${parts.pins.filter((q) => q.kind === "frame").map((q) => { const m = box(q); return html`<rect class="map-frame" x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}"/>`; })}
      ${parts.pins.filter((q) => q.kind !== "frame").map((q) => { const m = box(q); return html`<rect class="map-pin${sel.has(q.id) ? " sel" : ""}" x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}"/>`; })}
      <rect class="map-view" data-map-view x="0" y="0" width="0" height="0"/></svg>`);
    positionMapView();
  }
  function positionMapView() {
    if (!mapT || mapEl.hidden) return;
    const v = mapEl.querySelector("[data-map-view]");
    if (!v) return;
    const rr = vpRect();
    const x0 = -cam.x / cam.z;
    const y0 = -cam.y / cam.z;
    v.setAttribute("x", (mapT.ox + x0 * mapT.k).toFixed(1));
    v.setAttribute("y", (mapT.oy + y0 * mapT.k).toFixed(1));
    v.setAttribute("width", ((rr.width / cam.z) * mapT.k).toFixed(1));
    v.setAttribute("height", ((rr.height / cam.z) * mapT.k).toFixed(1));
  }
  function mapGo(e) {
    if (!mapT) return;
    const m = mapEl.getBoundingClientRect();
    const wx = ((e.clientX - m.left) * (MAP_W / m.width) - mapT.ox) / mapT.k;
    const wy = ((e.clientY - m.top) * (MAP_H / m.height) - mapT.oy) / mapT.k;
    const rr = vpRect();
    cam = { ...cam, x: rr.width / 2 - wx * cam.z, y: rr.height / 2 - wy * cam.z };
    applyCam();
  }
  let mapDrag = false;
  mapEl.addEventListener("pointerdown", (e) => { e.stopPropagation(); mapDrag = true; mapEl.setPointerCapture?.(e.pointerId); mapGo(e); });
  mapEl.addEventListener("pointermove", (e) => { if (mapDrag) mapGo(e); });
  mapEl.addEventListener("pointerup", () => { mapDrag = false; });
  mapEl.addEventListener("pointercancel", () => { mapDrag = false; });

  // Undo, redo and select-all work anywhere on the board, except while you're typing.
  el.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.target.closest("input, textarea, select, [contenteditable], dialog")) return;
    const k = e.key.toLowerCase();
    if (k === "z") { e.preventDefault(); undoRedo(e.shiftKey); }
    else if (k === "y") { e.preventDefault(); undoRedo(true); }
    else if (k === "d" && !e.shiftKey && !e.altKey) { e.preventDefault(); if (!e.repeat) duplicateSelection(); }
    else if (k === "a") { e.preventDefault(); selectMany(parts.pins.filter((q) => q.kind !== "frame").map((q) => q.id)); }
  });

  // ---- modes: String (tap a pin, then another) and Frame (drag to draw); tap the tool again to finish
  const drawEl = el.querySelector("#cork-draw");
  function drawRect(g, e) {
    const a = toWorld(g.x0, g.y0), b = toWorld(e.clientX, e.clientY);
    return { x: Math.round(Math.min(a.x, b.x)), y: Math.round(Math.min(a.y, b.y)), w: Math.round(Math.abs(b.x - a.x)), h: Math.round(Math.abs(b.y - a.y)) };
  }
  function showModeHint() {
    if (mode === "string") showHint("String: tap a pin, then another, to tie red string — or drag between them. Tap String again to finish.");
    else if (mode === "arrow") showHint("Arrow: tap a pin, then the pin it points to — or drag from one to the other. Tap Arrow again to finish.");
    else if (mode === "draw") showHint("Draw anywhere. Two fingers, Space or the wheel still move and zoom the board. Done or Esc finishes.", { timeout: 5000 });
    else if (mode === "frame") showHint("Drag on the board to draw a frame, or tap to drop one. (Shift+right-drag draws a frame any time.)");
  }
  function setMode(m) {
    mode = m && mode !== m ? m : null;
    connectFrom = null;
    for (const b of el.querySelectorAll('[data-tool="string"], [data-tool="arrow"], [data-tool="frame"], [data-tool="draw"]')) { b.classList.toggle("on", b.dataset.tool === mode); b.setAttribute("aria-pressed", String(b.dataset.tool === mode)); }
    // The menu closes, so the Add button carries the mode: you can see String or Frame is on.
    addBtn.classList.toggle("mode-on", !!mode);
    addBtn.title = mode === "string" ? "String mode is on — tap a pin, then another (tap Add to finish)" : mode === "arrow" ? "Arrow mode is on — tap a pin, then the one it points to (tap Add to finish)" : mode === "draw" ? "The pen is on (Done, above, finishes)" : mode === "frame" ? "Frame mode is on — drag on the board (tap Add to finish)" : "Add a note, source, card, picture, frame or string";
    el.querySelector("#cork").dataset.mode = mode || "";
    inkId = null; // the next stroke starts a new drawing
    if (mode === "draw") select(null);
    renderPen();
    if (mode) showModeHint(); else hideHint();
    renderSelection();
  }

  // ---- the pen: strokes made one after another, near each other, are one drawing; each is its own Undo.
  const inkEl = el.querySelector("#cork-ink"); // the stroke under your hand, until it's saved
  const penEl = el.querySelector("#cork-pen");
  let penSeen = false;
  let inkId = null; // the drawing being added to
  let inking = Promise.resolve();
  // On a dark board black ink can't be seen, so the pen starts white there.
  const darkBoard = () => { const [r, g, b] = (getComputedStyle(vp).backgroundColor.match(/[\d.]+/g) || [255, 255, 255]).map(Number); return r * 0.3 + g * 0.59 + b * 0.11 < 110; };
  const pen = (() => { try { return JSON.parse(localStorage.getItem("research.board-pen") || "null"); } catch { return null; } })() || {};
  const penInk = () => (INKS.some(([k]) => k === pen.c) ? pen.c : darkBoard() ? "white" : "ink");
  const penNib = () => NIBS.find(([k]) => k === pen.nib) || NIBS[1];
  function renderPen() {
    penEl.hidden = mode !== "draw";
    if (penEl.hidden) { pen.rub = false; return; }
    penEl.innerHTML = String(html`<div class="cs-row" role="group" aria-label="Colour">
      ${INKS.map(([k, l]) => html`<button type="button" class="fmt-dot ${!pen.rub && penInk() === k ? "on" : ""}" data-ink="${k}" aria-pressed="${!pen.rub && penInk() === k}" aria-label="${l} pen" title="${l}"><span class="ink-dot ink-${k}"></span></button>`)}</div>
      <div class="cs-row" role="group" aria-label="Line and eraser">
      ${NIBS.map(([k, l, w]) => html`<button type="button" class="${penNib()[0] === k ? "on" : ""}" data-nib="${k}" aria-pressed="${penNib()[0] === k}" aria-label="${l} line" title="${l}"><span class="nib-dot" style="--n:${w + 3}px"></span></button>`)}
      <span class="fmt-sep"></span>
      <button type="button" class="${pen.rub ? "on" : ""}" data-rub aria-pressed="${!!pen.rub}" title="Rub out whole strokes">Eraser</button>
      <button type="button" data-pen-done>Done</button></div>`);
  }
  on(penEl, "pointerdown", "button", (e) => e.preventDefault()); // focus stays on the board, so Esc and Ctrl+Z work
  on(penEl, "click", "button", (e, b) => {
    if (b.hasAttribute("data-pen-done")) { setMode(null); return; }
    if (b.hasAttribute("data-rub")) pen.rub = !pen.rub;
    if (b.dataset.ink) { pen.c = b.dataset.ink; pen.rub = false; }
    if (b.dataset.nib) { pen.nib = b.dataset.nib; pen.rub = false; }
    try { localStorage.setItem("research.board-pen", JSON.stringify({ c: pen.c, nib: pen.nib })); } catch { /* per-device convenience only */ }
    renderPen();
  });
  // Saves wait their turn, so quick strokes and rubs each build on the one before.
  const inkSoon = (fn) => { inking = inking.then(fn).catch((err) => { console.error(err); toast("That stroke couldn't be saved.", { error: true }); }); };
  const worldPt = (e) => { const w = toWorld(e.clientX, e.clientY); return [w.x, w.y]; };
  function inkDown(e) {
    const rub = !!pen.rub || (e.buttons & 32) === 32; // a pen's own eraser end rubs out too
    gesture = { type: "ink", rub, x0: e.clientX, y0: e.clientY, pts: [worldPt(e)], w: penNib()[2] / cam.z, c: penInk() };
    if (rub) { history.cut(); rubAt(gesture.pts[0]); return; }
    gesture.path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    gesture.path.setAttribute("class", `ink-${gesture.c}`);
    gesture.path.setAttribute("stroke-width", gesture.w);
    gesture.path.setAttribute("d", pathOf(gesture.pts));
    inkEl.append(gesture.path);
  }
  function inkMove(e) {
    const g = gesture;
    const more = e.getCoalescedEvents?.() || [];
    for (const ev of more.length ? more : [e]) {
      const p = worldPt(ev), last = g.pts.at(-1);
      const far = Math.hypot(p[0] - last[0], p[1] - last[1]) * cam.z;
      if (far < 1.5) continue;
      // Rubbing out fast still catches what lies between two reports of the pointer.
      if (g.rub) for (let i = 1, n = Math.ceil(far / 6); i <= n; i++) rubAt([last[0] + ((p[0] - last[0]) * i) / n, last[1] + ((p[1] - last[1]) * i) / n]);
      g.pts.push(p);
    }
    g.path?.setAttribute("d", pathOf(g.pts));
  }
  function inkUp(g) {
    if (g.rub) return;
    const pts = simplify(g.pts, 0.5 / cam.z);
    const gap = 400 / cam.z;
    const to = inkId;
    inkSoon(async () => {
      try {
        const cur = live(ctx.store.get(inkId || to));
        const base = cur && sameDrawing(cur, pts, gap) ? cur : null;
        const next = addStroke(base, pts, { c: g.c, w: g.w });
        history.cut();
        if (base) await st.put({ ...base, ...next, updated: now() });
        else {
          const pin = makePin({ board: boardId, kind: "drawing", ...next }, { now: now() });
          await st.put(pin);
          if (mode === "draw") inkId = pin.id;
        }
        history.cut();
      } finally { g.path.remove(); }
    });
  }
  function rubAt(pt) {
    const r = 8 / cam.z;
    const hit = (p) => p.kind === "drawing" && pt[0] > p.x - r && pt[1] > p.y - r && pt[0] < p.x + p.w + r && pt[1] < p.y + p.h + r;
    if (!parts.pins.some(hit)) return;
    inkSoon(async () => {
      for (const q of parts.pins.filter(hit)) {
        const cur = live(ctx.store.get(q.id));
        const next = cur && eraseAt(cur, pt, r);
        if (!next) continue;
        if (next.strokes.length) { await st.put({ ...cur, ...next, updated: now() }); continue; }
        for (const s of [...parts.strings, ...(parts.arrows || [])].filter((x) => x.from === cur.id || x.to === cur.id)) await st.remove(s.id, { reason: "pin removed" });
        await st.remove(cur.id, { reason: "rubbed out" });
      }
    });
  }

  // ---- actions
  function startConnect() {
    connectFrom = selected;
    showHint("Now tap the pin to tie red string to. (Esc or tap the board to cancel.)");
    renderSelection();
  }

  function openPin(id) {
    const p = pinById(id);
    if (!p) return;
    // Zoom so the pin fills the view: a card becomes its page.
    const r = vpRect();
    const room = { w: r.width - 24, h: r.height - 90 }; // leave the toolbar clear
    const target = p.kind === "card" ? Math.min(Math.min(room.w, 640) / p.w, room.h / p.h) : Math.min(2.2, (r.width * 0.7) / p.w, room.h / p.h);
    const z = Math.max(MIN_Z, Math.min(MAX_Z, target));
    animateTo({ z, x: r.width / 2 - (p.x + p.w / 2) * z, y: Math.max(12, (room.h - p.h * z) / 2 + 12) - p.y * z });
  }

  async function removePin(id) {
    const p = pinById(id);
    if (!p) return;
    const strings = [...parts.strings, ...(parts.arrows || [])].filter((s) => s.from === id || s.to === id);
    const copies = [p, ...strings].map((r) => structuredClone({ ...r, _sync: undefined, _rev: undefined }));
    for (const s of strings) await st.remove(s.id, { reason: "pin removed" });
    if (selectedArrow && strings.some((s) => s.id === selectedArrow)) selectedArrow = null;
    await st.remove(id, { reason: "removed from board" });
    if (selectedString && strings.some((s) => s.id === selectedString)) selectedString = null;
    select(null);
    toast(p.kind === "card" ? "Card taken off this board (its page is kept)" : "Removed", { action: "Undo", timeout: 8000, onAction: async () => { for (const c of copies) await st.put(c); } });
  }

  // Several pins at once: their strings and arrows go with them, and one Undo brings them all back.
  async function removeMany(ids) {
    const set = new Set(ids);
    const lines = [...parts.strings, ...(parts.arrows || [])].filter((s) => set.has(s.from) || set.has(s.to));
    history.cut();
    for (const s of lines) await st.remove(s.id, { reason: "pin removed" });
    for (const id of set) await st.remove(id, { reason: "removed from board" });
    history.cut();
    select(null);
    toast(`Removed ${set.size}`, { action: "Undo", timeout: 8000, onAction: () => undoRedo(false) });
  }

  // Line the selection up (src/core/arrange.js). A frame brings what's inside it along.
  async function alignSelection(how) {
    const boxes = selectionIds().map(pinById).filter(Boolean);
    const moves = arrange(boxes, how);
    const out = new Map();
    for (const [id, to] of Object.entries(moves)) {
      const q = pinById(id);
      const dx = to.x - q.x;
      const dy = to.y - q.y;
      out.set(id, { ...q, x: to.x, y: to.y });
      if (q.kind === "frame") {
        for (const c of allPins()) {
          if (c.id === q.id || moves[c.id] || out.has(c.id) || !framesOf(c, allPins()).some((f) => f.id === q.id)) continue;
          out.set(c.id, { ...c, x: c.x + dx, y: c.y + dy });
        }
      }
    }
    if (!out.size) { toast("Already lined up", { timeout: 1500 }); return; }
    const t = now();
    history.cut();
    await st.putMany([...out.values()].map((q) => ({ ...(ctx.store.get(q.id) || q), x: q.x, y: q.y, updated: t })));
    history.cut();
  }

  // Tidy a frame: its cards packed at the top, the frame fitted round them (src/research/tidy.js).
  // "Keep tidy" on a frame does it again whenever something in it changes, on any device.
  function tidyPlan(f) {
    return planTidy(f, allPins(), framesOf);
  }
  async function tidy(id, { quiet = false } = {}) {
    const f = pinById(id);
    if (!f || f.kind !== "frame" || f.collapsed) return;
    const recs = tidyPlan(f);
    if (!recs.length) { if (!quiet) toast("Already tidy", { timeout: 1500 }); return; }
    const t = now();
    history.cut();
    await st.putMany(recs.map((q) => ({ ...(ctx.store.get(q.id) || q), x: q.x, y: q.y, w: q.w, h: q.h, updated: t })));
    history.cut();
  }
  let tidyTimer = 0;
  function keepTidySoon() {
    clearTimeout(tidyTimer);
    tidyTimer = setTimeout(async () => {
      if (gesture || inlineEditId || document.querySelector("dialog[open]")) return keepTidySoon();
      for (const f of allPins().filter((p) => p.kind === "frame" && p.tidy && !p.collapsed)) await tidy(f.id, { quiet: true });
    }, 700);
  }
  ui.cleanup(() => clearTimeout(tidyTimer));

  async function removeString(id) {
    const s = parts.strings.find((x) => x.id === id);
    if (!s) return;
    const copy = structuredClone({ ...s, _sync: undefined, _rev: undefined });
    selectedString = null;
    await st.remove(id, { reason: "string cut" });
    toast("String cut", { action: "Undo", timeout: 8000, onAction: async () => { await st.put(copy); } });
  }

  async function removeArrow(id) {
    const a = (parts.arrows || []).find((x) => x.id === id);
    if (!a) return;
    const copy = structuredClone({ ...a, _sync: undefined, _rev: undefined });
    selectedArrow = null;
    await st.remove(id, { reason: "arrow removed" });
    toast("Arrow removed", { action: "Undo", timeout: 8000, onAction: async () => { await st.put(copy); } });
  }

  async function openArrow(id) {
    const a = (parts.arrows || []).find((x) => x.id === id);
    if (!a) return;
    const nm = (p) => p?.title || cardsById[p?.card]?.label || sourcesById[p?.source]?.title || PIN_KINDS[p?.kind] || "?";
    const look = arrowLook(a);
    const res = await sheet({
      title: "Arrow",
      body: html`<p class="str-ends"><b>${nm(pinById(a.from))}</b> → <b>${nm(pinById(a.to))}</b></p>
        <p class="small muted" style="margin-top:0">An arrow is a diagram line: it shows what leads to what. It isn't a connection waiting to be worked out, so it never counts as red string.${isClaude(a.author) ? " Drawn by Claude." : ""}</p>
        <label class="field"><span>Label <span class="faint">(optional, shown on the arrow)</span></span><input class="input" data-f="label" value="${a.label || ""}" autocomplete="off"></label>
        <label class="field"><span>Ends</span><select class="select" data-f="head">${Object.entries(ARROW_HEADS).map(([k, n]) => html`<option value="${k}" ${look.head === k ? "selected" : ""}>${n}</option>`)}</select></label>
        <label class="row"><input type="checkbox" data-f="dashed" ${look.style === "dashed" ? "checked" : ""}> <span>Dashed</span></label>`,
      foot: html`<button class="btn danger ghost" data-del>${raw(icon("trash"))}</button><button class="btn" data-flip>Turn round</button><span class="grow"></span><button class="btn" data-close>Close</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => {
        const val = () => ({ label: d.querySelector('[data-f="label"]').value, head: d.querySelector('[data-f="head"]').value, dashed: d.querySelector('[data-f="dashed"]').checked });
        d.querySelector("[data-del]").addEventListener("click", () => close({ op: "delete" }));
        d.querySelector("[data-flip]").addEventListener("click", () => close({ op: "flip", ...val() }));
        d.querySelector("[data-ok]").addEventListener("click", () => close({ op: "save", ...val() }));
      },
    });
    if (!res) return;
    if (res.op === "delete") return removeArrow(a.id);
    const cur = ctx.store.get(a.id) || a;
    const shaped = makeArrow({ ...cur, label: res.label, head: res.head, style: res.dashed ? "dashed" : "solid" }, { now: now(), author: cur.author });
    const patch = { label: shaped.label, head: shaped.head, style: shaped.style, updated: now() };
    if (res.op === "flip") Object.assign(patch, { from: cur.to, to: cur.from });
    await st.put({ ...cur, ...patch });
  }

  async function editPin(id) {
    const p = pinById(id);
    if (!p) return;
    if (p.kind === "frame") return editFrame(p);
    if (p.kind === "diagram") return editDiagram(p);
    if (p.kind === "sheet") return editSheet(p);
    if (p.kind === "drawing") { if (mode !== "draw") setMode("draw"); inkId = p.id; return; } // carry on drawing it
    if (p.kind === "note" && (inlineNotesEnabled() || isTextBox(p))) return startInlineEdit(id);
    const isNote = p.kind === "note";
    const res = await sheet({
      title: p.kind === "quote" ? "Quote" : p.kind === "link" ? "Link" : "Note",
      body: isNote ? noteEditPreview(p.title, p.body) : html`<label class="field"><span>${p.kind === "quote" ? "Who said it / where" : "Title"}</span><input class="input" data-t value="${p.title || ""}" autocomplete="off"></label>
        ${p.kind === "link" ? html`<label class="field"><span>Link</span><input class="input" data-u value="${p.url || ""}" inputmode="url" autocomplete="off"></label>` : ""}
        <label class="field"><span>${p.kind === "quote" ? "The words" : "Text"}</span><textarea class="textarea" data-b rows="6">${p.body || ""}</textarea></label>
        ${isClaude(p.author) ? html`<p class="small faint">Pinned by Claude. Editing it makes it yours.</p>` : ""}`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => { if (isNote) wireNoteEditPreview(d); d.querySelector("[data-ok]").addEventListener("click", () => close({ title: d.querySelector("[data-t]").value, body: d.querySelector("[data-b]").value, url: d.querySelector("[data-u]")?.value })); },
    });
    if (!res) return;
    await savePin(p, { title: res.title.trim() || undefined, body: res.body.replace(/\s+$/, ""), ...(p.kind === "link" ? { url: res.url.trim() || undefined } : {}), author: "self" });
  }

  async function editFrame(p) {
    const a = p.address || {};
    const res = await sheet({
      title: "Frame",
      body: html`<p class="small muted" style="margin-top:0">A frame is a region: what you place inside it is part of it. Give it a domain and it becomes a boundary — the curator then asks connections that cross it to say what kind of connection they are, where they hold and where they break. Without one it's just a grouping.</p>
        <label class="field"><span>Name</span><input class="input" data-t value="${p.title || ""}" autocomplete="off"></label>
        <div class="row wrap"><label class="field grow"><span>Domain</span><input class="input" data-a="domain" value="${a.domain || ""}" placeholder="e.g. psychology" autocomplete="off"></label>
        <label class="field grow"><span>Perspective</span><input class="input" data-a="perspective" value="${a.perspective || ""}" placeholder="e.g. clinical" autocomplete="off"></label></div>
        <div class="row wrap"><label class="field grow"><span>Scale</span><input class="input" data-a="scale" value="${a.scale || ""}" placeholder="e.g. individual" autocomplete="off"></label>
        <label class="field grow"><span>Time</span><input class="input" data-a="time" value="${a.time || ""}" placeholder="e.g. 2020s" autocomplete="off"></label></div>
        <label class="row" style="gap:8px"><input type="checkbox" data-tidy ${p.tidy ? "checked" : ""}><span>Keep tidy: cards move to the top and the frame fits them, whenever something changes</span></label>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => d.querySelector("[data-ok]").addEventListener("click", () => close({ title: d.querySelector("[data-t]").value, address: Object.fromEntries([...d.querySelectorAll("[data-a]")].map((i) => [i.dataset.a, i.value.trim()]).filter(([, v]) => v)), tidy: d.querySelector("[data-tidy]").checked })),
    });
    if (!res) return;
    await savePin(p, { title: res.title.trim() || undefined, address: Object.keys(res.address).length ? res.address : undefined, tidy: res.tidy || undefined });
    if (res.tidy) tidy(p.id, { quiet: true });
  }

  async function openString(id) {
    const s = parts.strings.find((x) => x.id === id);
    if (!s) return;
    const a = pinById(s.from);
    const b = pinById(s.to);
    const nm = (p) => p?.title || cardsById[p?.card]?.label || sourcesById[p?.source]?.title || PIN_KINDS[p?.kind] || "?";
    const syn = s.state === "synthesised";
    const res = await sheet({
      title: syn ? "Synthesised" : "Red string",
      body: html`<p class="str-ends"><b>${nm(a)}</b> 〰 <b>${nm(b)}</b></p>
        <p class="small muted" style="margin-top:0">${syn ? `Synthesised ${String(s.synthesised || "").slice(0, 10)}.` : "Not synthesised yet: you've noticed these connect, but not worked out how."}${isClaude(s.author) ? " Proposed by Claude." : ""}</p>
        ${(() => {
          const rel = atlasRelations(cardsById[a?.card], cardsById[b?.card]);
          return rel.length ? html`<p class="small atlas-says">The Atlas already links these: ${rel.map((r) => `${readable(r.relation)}${r.tier ? ` (${readable(r.tier)})` : ""}`).join("; ")}.</p>`
            : cardsById[a?.card]?.source === "atlas" && cardsById[b?.card]?.source === "atlas" ? html`<p class="small atlas-says">Uncharted: the Atlas doesn't link these yet.</p>` : "";
        })()}
        <label class="field"><span>Label <span class="faint">(optional, shown on the string)</span></span><input class="input" data-f="label" value="${s.label || ""}" autocomplete="off"></label>
        <label class="field"><span>How do they connect?</span><textarea class="textarea" data-f="text" rows="4" placeholder="In your words — this is the synthesis">${s.body || ""}</textarea></label>
        <label class="field"><span>Kind of connection <span class="faint">(the Atlas's tiers)</span></span><select class="select" data-f="tier"><option value="">—</option>${Object.entries(TIERS).map(([k, t]) => html`<option value="${k}" ${s.tier === k ? "selected" : ""}>${t.name} — ${t.hint}</option>`)}</select></label>
        <label class="field"><span>Holds in</span><input class="input" data-f="holds_in" value="${s.holds_in || ""}" placeholder="Where this connection works" autocomplete="off"></label>
        <label class="field"><span>Breaks at</span><input class="input" data-f="breaks_at" value="${s.breaks_at || ""}" placeholder="Where it stops working" autocomplete="off"></label>
        <div class="curator-says" data-problems></div>`,
      foot: html`<button class="btn danger ghost" data-del>${raw(icon("trash"))}</button>${syn ? html`<button class="btn" data-red>Back to red</button>` : ""}<span class="grow"></span><button class="btn" data-close>Close</button><button class="btn primary" data-ok>${syn ? "Save" : "Synthesise"}</button>`,
      setup: (d, close) => {
        const val = (k) => d.querySelector(`[data-f="${k}"]`).value;
        d.querySelector("[data-del]").addEventListener("click", () => close({ op: "delete" }));
        d.querySelector("[data-red]")?.addEventListener("click", () => close({ op: "red" }));
        d.querySelector("[data-ok]").addEventListener("click", () => {
          const patch = synthesisPatch({ text: val("text"), tier: val("tier"), holds_in: val("holds_in"), breaks_at: val("breaks_at"), label: val("label") }, { now: now() });
          const problems = checkSynthesis(parts, s, patch, { cards: cardsById, sources: sourcesById });
          const hard = problems.filter((p) => !p.soft);
          const box = d.querySelector("[data-problems]");
          box.innerHTML = String(html`${problems.map((p) => html`<p class="${p.soft ? "soft" : ""}">${raw(icon(p.soft ? "info" : "shield"))}${p.text}</p>`)}`);
          for (const f of ["text", "tier", "holds_in", "breaks_at"]) d.querySelector(`[data-f="${f}"]`).classList.toggle("invalid", hard.some((p) => p.field === f));
          if (hard.length) return;
          if (problems.length && !box.dataset.warned) { box.dataset.warned = "1"; d.querySelector("[data-ok]").textContent = "Synthesise anyway"; return; }
          close({ op: "synth", patch });
        });
        // Just relabelling a red string doesn't need a synthesis.
        d.querySelector('[data-f="label"]').addEventListener("change", async (e) => { if (s.state === "red") await st.put({ ...ctx.store.get(s.id), label: e.target.value.trim() || undefined, updated: now() }); });
      },
    });
    if (!res) return;
    if (res.op === "delete") {
      const copy = structuredClone({ ...s, _sync: undefined, _rev: undefined });
      selectedString = null;
      await st.remove(s.id, { reason: "string cut" });
      toast("String cut", { action: "Undo", onAction: () => st.put(copy) });
    } else if (res.op === "red") {
      await st.put({ ...ctx.store.get(s.id), ...unsynthesisePatch({ now: now() }) });
    } else if (res.op === "synth") {
      await st.put({ ...ctx.store.get(s.id), ...res.patch });
      toast("Synthesised");
    }
  }

  // ---- diagrams: write Mermaid, see it drawn, explode it into the board's own things, or collapse a frame back
  const DIAGRAM_STARTER = "flowchart LR\n  A[An idea] --> B[What it leads to]\n  B -->|label| C[(A store)]";
  function diagramSheet(title, body) {
    return sheet({
      title: "Diagram",
      body: html`<label class="field"><span>Name</span><input class="input" data-t value="${title || ""}" placeholder="Diagram" autocomplete="off"></label>
        <label class="field"><span>Mermaid flowchart</span><textarea class="textarea dgm-src" data-b rows="10" spellcheck="false">${body}</textarea></label>
        <p class="small faint" style="margin:4px 0 8px">Write <code>flowchart LR</code> or <code>TD</code>, then lines like <code>A[Joy] --&gt;|wakes| B[om-bud-mo]</code>. Shapes: <code>[box]</code> <code>(round)</code> <code>((circle))</code> <code>{decision}</code> <code>[(store)]</code>. Dashed: <code>-.-&gt;</code>; both ways: <code>&lt;--&gt;</code>.</p>
        <div class="dgm-preview" data-preview></div>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => {
        const ta = d.querySelector("[data-b]");
        const pv = d.querySelector("[data-preview]");
        const draw = () => {
          const { graph } = diagramOf(ta.value);
          const note = graph.kind === "flowchart" ? (graph.skipped.length ? `${graph.skipped.length} line${graph.skipped.length === 1 ? "" : "s"} not understood: ${graph.skipped.slice(0, 2).join(" · ")}` : `${graph.nodes.length} boxes, ${graph.edges.length} arrows`) : graph.kind === "empty" ? "" : `Mermaid ${graph.kind} diagrams aren't drawn yet; the text is kept.`;
          pv.innerHTML = String(html`${diagramSvg(ta.value)}<p class="small faint">${note}</p>`);
        };
        ta.addEventListener("input", debounce(draw, 150));
        draw();
        d.querySelector("[data-ok]").addEventListener("click", () => close({ title: d.querySelector("[data-t]").value, body: ta.value }));
      },
    });
  }
  // The sheet editor: a grid of boxes. Enter goes down, Tab goes across, pasting cells copied
  // from Excel or Sheets fills them in, and the headers sort. Totals show under number columns.
  function sheetEditor(title, body) {
    let rows = sheetRows(body);
    return sheet({
      title: "Sheet",
      wide: true,
      body: html`<label class="field"><span>Name</span><input class="input" data-t value="${title || ""}" placeholder="Sheet" autocomplete="off"></label>
        <div class="sht-ed" data-grid></div>
        <div class="sht-bar"><button type="button" class="btn small" data-row>+ Row</button><button type="button" class="btn small" data-col>+ Column</button>
          <span class="small faint" data-size></span><span class="sht-gap"></span>
          <button type="button" class="btn small" data-csv title="Download as a .csv file that Excel or Google Sheets opens">Open in Excel</button></div>
        <p class="small faint" style="margin:4px 0 0">The bold row is the column names; lines above it are titles and stay with the sheet. Tap ↕ to sort. Paste cells straight from Excel or Sheets. Totals show under columns of numbers; blank cells aren't counted as zero.</p>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => {
        const grid = d.querySelector("[data-grid]");
        const sortDir = {};
        const read = () => { for (const inp of grid.querySelectorAll("input[data-r]")) rows[+inp.dataset.r][+inp.dataset.c] = inp.value; };
        const draw = (focus) => {
          const totals = columnTotals(rows);
          const h = headerAt(rows);
          const names = rows[h];
          grid.innerHTML = String(html`<table class="sht sht-edit"><thead><tr><th class="sht-n"></th>${names.map((n, c) => html`<th><div class="sht-h"><span class="sht-col">${n || `Column ${c + 1}`}</span><button type="button" class="sht-x" data-sort="${c}" title="Sort the rows by this column" aria-label="Sort by ${n || `column ${c + 1}`}">↕</button><button type="button" class="sht-x" data-delcol="${c}" title="Remove this column" aria-label="Remove ${n || `column ${c + 1}`}">×</button></div></th>`)}</tr></thead>
            <tbody>${rows.map((r, i) => html`<tr class="${i === h ? "sht-names" : i < h ? "sht-above" : ""}"><td class="sht-n">${i > 0 || rows.length > 1 ? html`<button type="button" class="sht-x" data-delrow="${i}" title="Remove this row" aria-label="Remove row ${i + 1}">×</button>` : ""}</td>${r.map((v, c) => html`<td><input class="sht-in" data-r="${i}" data-c="${c}" value="${v}" aria-label="${i === h ? `Column ${c + 1} name` : `Row ${i + 1}, ${names[c] || `column ${c + 1}`}`}"></td>`)}</tr>`)}</tbody>
            ${totals.some(Boolean) ? html`<tfoot><tr><td class="sht-n small faint">Σ</td>${totals.map((t) => html`<td class="small" title="${t ? `${t.count} numbers, average ${t.avg}` : ""}">${t ? t.sum : ""}</td>`)}</tr></tfoot>` : ""}</table>`);
          d.querySelector("[data-size]").textContent = sheetSize(rows);
          if (focus) grid.querySelector(`input[data-r="${focus[0]}"][data-c="${focus[1]}"]`)?.focus();
        };
        const width = () => rows[0].length;
        const addRow = (at = rows.length) => rows.splice(at, 0, Array(width()).fill(""));
        grid.addEventListener("input", debounce(() => { read(); const t = columnTotals(rows); const f = grid.querySelector("tfoot"); if (!!f !== t.some(Boolean)) { const a = document.activeElement; draw(a?.dataset?.r != null ? [a.dataset.r, a.dataset.c] : null); } else if (f) f.querySelectorAll("td:not(.sht-n)").forEach((td, c) => { td.textContent = t[c] ? t[c].sum : ""; }); }, 200));
        grid.addEventListener("click", (e) => {
          const b = e.target.closest("button");
          if (!b) return;
          read();
          if (b.dataset.delrow) { if (rows.length > 1) rows.splice(+b.dataset.delrow, 1); }
          if (b.dataset.delcol) { if (width() > 1) rows.forEach((r) => r.splice(+b.dataset.delcol, 1)); }
          if (b.dataset.sort) { const c = +b.dataset.sort; sortDir[c] = -(sortDir[c] || -1); rows = sortRows(rows, c, sortDir[c]); }
          draw();
        });
        grid.addEventListener("keydown", (e) => {
          const t = e.target;
          if (t.dataset?.r == null || e.key !== "Enter") return;
          e.preventDefault();
          read();
          const r = +t.dataset.r + (e.shiftKey ? -1 : 1), c = +t.dataset.c;
          if (r >= rows.length) { addRow(); draw([r, c]); } else grid.querySelector(`input[data-r="${Math.max(0, r)}"][data-c="${c}"]`)?.focus();
        });
        // Cells copied from a spreadsheet arrive as tab-separated lines: spread them from this box.
        grid.addEventListener("paste", (e) => {
          const t = e.target;
          const text = e.clipboardData?.getData("text/plain") || "";
          if (t.dataset?.r == null || !/[\t\n]/.test(text.replace(/\n$/, ""))) return;
          e.preventDefault();
          read();
          const lines = text.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
          const r0 = +t.dataset.r, c0 = +t.dataset.c;
          const need = c0 + Math.max(...lines.map((l) => l.length));
          if (need * Math.max(rows.length, r0 + lines.length) > MAX_SHEET_CELLS) { toast("That's too many cells for one sheet", { error: true }); return; }
          while (width() < need) rows.forEach((row) => row.push(""));
          while (rows.length < r0 + lines.length) addRow();
          lines.forEach((l, i) => l.forEach((v, j) => { rows[r0 + i][c0 + j] = v; }));
          draw([r0, c0]);
        });
        d.querySelector("[data-row]").addEventListener("click", () => { read(); addRow(); draw([rows.length - 1, 0]); });
        d.querySelector("[data-col]").addEventListener("click", () => { read(); rows.forEach((r, i) => r.push(i ? "" : `Column ${r.length + 1}`)); draw([0, width() - 1]); });
        d.querySelector("[data-csv]").addEventListener("click", () => {
          read();
          const url = URL.createObjectURL(new Blob(["\ufeff" + sheetCsv(rows) + "\n"], { type: "text/csv" }));
          Object.assign(document.createElement("a"), { href: url, download: sheetFileName(d.querySelector("[data-t]").value) }).click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        });
        d.querySelector("[data-ok]").addEventListener("click", () => { read(); close({ title: d.querySelector("[data-t]").value, body: sheetCsv(rows) }); });
        draw([0, 0]);
      },
    });
  }
  async function addSheet() {
    const res = await sheetEditor("", SHEET_STARTER);
    if (!res) return;
    await addPin({ kind: "sheet", title: res.title.trim() || undefined, body: res.body }, { near: selected });
  }
  async function editSheet(p) {
    const res = await sheetEditor(p.title, p.body || SHEET_STARTER);
    if (!res) return;
    await savePin(p, { title: res.title.trim() || undefined, body: res.body, author: "self" });
  }

  async function addDiagram() {
    const res = await diagramSheet("", DIAGRAM_STARTER);
    if (!res || !res.body.trim()) return;
    await addPin({ kind: "diagram", title: res.title.trim() || undefined, body: res.body.replace(/\s+$/, "") }, { near: selected });
  }
  async function editDiagram(p) {
    const res = await diagramSheet(p.title, p.body || DIAGRAM_STARTER);
    if (!res) return;
    await savePin(p, { title: res.title.trim() || undefined, body: res.body.replace(/\s+$/, ""), author: "self" });
  }

  // Explode: one note per box, laid out as drawn, inside a new frame beside the diagram,
  // with an arrow per line. The diagram stays, so nothing is lost; Undo takes it all back.
  async function explodeDiagram(id) {
    const p = pinById(id);
    if (!p) return;
    const { graph } = diagramOf(p.body);
    if (graph.kind !== "flowchart" || !graph.nodes.length) { toast("Only a Mermaid flowchart with boxes can be exploded."); return; }
    const first = explodeSpec(graph, { origin: { x: 0, y: 0 }, title: p.title || "Diagram" });
    const spot = placeNear(parts.pins, { anchor: { x: p.x + p.w + 60, y: p.y, w: first.frame.w, h: first.frame.h }, w: first.frame.w, h: first.frame.h, gap: 40 });
    const spec = explodeSpec(graph, { origin: spot, title: p.title || "Diagram" });
    const t = now();
    const frame = makePin({ board: boardId, kind: "frame", ...spec.frame }, { now: t });
    const pinOf = new Map();
    const notes = spec.pins.map((n) => {
      const pin = makePin({ board: boardId, kind: "note", title: n.title, text: n.text, x: n.x, y: n.y, w: n.w, h: n.h }, { now: t });
      pinOf.set(n.node, pin.id);
      return pin;
    });
    const arrows = spec.arrows.map((a) => makeArrow({ board: boardId, from: pinOf.get(a.from), to: pinOf.get(a.to), label: a.label, head: a.head, style: a.style }, { now: t }));
    const made = [frame, ...notes, ...arrows];
    await st.putMany(made);
    select(frame.id);
    fit(frame);
    toast(`Exploded into ${notes.length} notes and ${arrows.length} arrows`, { action: "Undo", timeout: 9000, onAction: async () => { for (const r of made) await st.remove(r.id, { reason: "undo explode" }); } });
  }

  // To diagram: the notes in a frame and the arrows between them, written as Mermaid in a
  // new diagram pin beside the frame. The notes stay where they are.
  async function collapseFrame(id) {
    const f = pinById(id);
    if (!f) return;
    const inside = parts.pins.filter((q) => q.kind !== "frame" && framesOf(q, parts.pins).some((x) => x.id === f.id));
    if (!inside.length) { toast("This frame has nothing in it to draw."); return; }
    const ids = new Set(inside.map((q) => q.id));
    const named = inside.map((q) => ({ ...q, label: q.title || cardsById[q.card]?.label || sourcesById[q.source]?.title || String(q.body || "").split("\n")[0].slice(0, 60) || PIN_KINDS[q.kind] }));
    const text = toMermaid(named, (parts.arrows || []).filter((a) => ids.has(a.from) && ids.has(a.to)));
    const size = defaultSize("diagram");
    const spot = placeNear(parts.pins, { anchor: { x: f.x + f.w + 60, y: f.y, ...size }, ...size });
    const pin = makePin({ board: boardId, kind: "diagram", title: f.title || "Diagram", text, ...spot, ...size }, { now: now() });
    await st.put(pin);
    select(pin.id);
    toast("Written as a diagram; tap Edit to see its Mermaid", { timeout: 4000 });
  }

  // Silica, 30 Dec: a card with no picture (or the wrong one) gets a new one from a pasted picture link.
  async function changeCardPicture(id) {
    const p = pinById(id), c = p && cardsById[p.card];
    if (!c) return;
    const url = await sheet({
      title: "Card picture",
      body: html`<input class="input" data-url type="url" placeholder="Paste a picture link (https://…)" value="${c.img || ""}"><p class="small muted">Right-click a picture on any web page, choose Copy image address, and paste it here. Empty removes the picture.</p>`,
      foot: html`<button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => { const box = d.querySelector("[data-url]"); box.focus(); const ok = () => close(box.value.trim());
        d.querySelector("[data-ok]").addEventListener("click", ok); box.addEventListener("keydown", (e) => { if (e.key === "Enter") ok(); }); },
    });
    if (url === undefined || (url && !/^https:\/\//i.test(url))) { if (url) toast("That needs to be an https:// picture link", { timeout: 4000 }); return; }
    await st.put({ ...c, img: url || undefined, updated: now() });
    cardsById[c.id] = ctx.store.get(c.id) || { ...c, img: url };
    toast(url ? "Picture changed" : "Picture removed", { timeout: 3000 });
  }

  // A text box: words straight on the board. Its size is picked so you can read it at the zoom you're at, and its
  // height follows its words (sizeText). With text (a paste) it's only selected; empty, you start typing in it.
  async function addTextBox(text = "", at = null) {
    const size = Math.max(18, Math.min(PIN_MAX_PX, Math.round(16 / cam.z)));
    const longest = Math.max(0, ...text.split("\n").map((l) => l.length));
    const w = Math.round(size * Math.max(14, Math.min(30, longest * 0.55 + 1)));
    const h = Math.round(size * 1.4) + 8;
    const pin = await addPin({ kind: "note", title: "", body: text, w, h, style: { plain: true, size } }, { at: at ? { x: at.x + w / 2, y: at.y + h / 2 } : null });
    if (!text) startInlineEdit(pin.id, true);
  }
  async function addNote({ at = null } = {}) {
    if (inlineNotesEnabled()) {
      const pin = await addPin({ kind: "note", title: "", body: "" }, at ? { at } : { near: selected });
      startInlineEdit(pin.id, true);
      return;
    }
    const res = await sheet({
      title: "New note",
      body: newNoteEditPreview(),
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Pin it</button>`,
      setup: (d, close) => { wireNewNotePreview(d); d.querySelector("[data-ok]").addEventListener("click", () => close(d.querySelector("[data-new-body]").value)); },
    });
    if (!res?.trim()) return;
    const [rawFirst, ...rest] = res.trim().split("\n");
    const first = stripHeadingPrefix(rawFirst);
    const title = first.length <= 80 && rest.length ? first : undefined;
    await addPin({ kind: "note", title, body: title ? rest.join("\n").trim() : res.trim() }, at ? { at } : { near: selected });
  }

  // A frame drawn on the board (or dropped where you tapped), called "Frame" until you double-tap its name.
  async function createFrame(rect) {
    const pin = makePin({ board: boardId, kind: "frame", title: "Frame", ...rect }, { now: now() });
    await st.put(pin);
    if (mode === "frame") setMode(null);
    select(pin.id);
    toast("Frame added — double-tap its name to rename it or give it an address; drag pins into it", { timeout: 4500 });
  }

  async function addSourcePin() {
    let picked = null;
    await sheet({
      title: "Pin a source",
      body: html`<input class="input" data-q placeholder="Search your library" autocomplete="off" autofocus><div class="pick-list" data-list></div>`,
      foot: html`<button class="btn" data-close>Cancel</button>`,
      setup: (d, close) => {
        const list = d.querySelector("[data-list]");
        const draw = () => {
          const q = d.querySelector("[data-q]").value.trim();
          const found = (q ? searchSources(ctx.sources(), q) : ctx.sources().sort((a, b) => String(b.updated || b.added).localeCompare(String(a.updated || a.added)))).slice(0, 30);
          list.innerHTML = String(found.length ? html`${found.map((s) => html`<button type="button" class="pick" data-id="${s.id}"><b>${s.title || s.url}</b><span>${[s.site, s.status === "inbox" ? "Deposit" : s.status].filter(Boolean).join(" · ")}</span></button>`)}`
            : html`<p class="faint">Nothing in your library matches.</p>`);
        };
        d.querySelector("[data-q]").addEventListener("input", draw);
        on(list, "click", "[data-id]", (e, b) => { picked = b.dataset.id; close(true); });
        draw();
      },
    });
    if (!picked) return;
    const s = sourcesById[picked] || ctx.store.get(picked);
    await addPin({ kind: "source", source: picked, title: s?.title, ...(videoIdOfUrl(s?.url) ? VIDEO_SIZE : {}) }, { near: selected });
  }

  // Pictures: each becomes an image source in your library (filed, not in the
  // Deposit) and is pinned here at its own shape. Paste or drop works too.
  async function addImagePins(files, { at = null } = {}) {
    if (!files.length) return;
    const saved = await saveImages(ctx, files, { status: "filed" });
    for (const s of saved) { sourcesById[s.id] = s; await addPin({ kind: "source", source: s.id, title: s.title, ...imagePinSize(s) }, { near: selected, at }); at = null; }
    if (saved.length) toast(saved.length === 1 ? "Picture pinned — tap its caption to rename it in Research" : `${saved.length} pictures pinned`, { timeout: 3500 });
  }

  // Any file: a picture is pinned as a picture; anything else is kept as it is, in your library, with a card that opens it.
  async function addFilePins(files, { at = null } = {}) {
    const pictures = files.filter((f) => f.type.startsWith("image/"));
    let others = files.filter((f) => !f.type.startsWith("image/"));
    // A .csv file becomes a sheet you can edit, as well as being kept whole like any other file.
    // An Excel workbook becomes one sheet per tab (values only), and the workbook itself is kept as a file too.
    for (const f of others.filter(isXlsxFile)) {
      try {
        const tabs = (await readXlsx(f)).filter((t) => t.rows.length);
        let made = 0;
        for (const t of tabs) {
          if (t.rows.length * (t.rows[0]?.length || 0) > MAX_SHEET_CELLS) { toast(`${t.name} is too big to edit here; it stays in the kept file`, { error: true }); continue; }
          const size = defaultSize("sheet");
          await addPin({ kind: "sheet", title: tabs.length > 1 ? `${f.name.replace(/\.xlsx$/i, "")}: ${t.name}` : f.name.replace(/\.xlsx$/i, ""), body: sheetCsv(t.rows), w: Math.min(900, Math.max(size.w, 110 * t.rows[0].length)), h: Math.min(600, Math.max(size.h, 22 * Math.min(t.rows.length, 20) + 50)) }, { near: selected, at });
          at = null;
          made++;
        }
        if (made) toast(`${f.name}: ${made} tab${made === 1 ? "" : "s"} made into sheets you can edit. The original is kept too`, { timeout: 4500 });
      } catch { toast(`Couldn't read the tabs in ${f.name}; it's kept as a file`, { error: true }); }
    }
    for (const f of others.filter(isCsvFile)) {
      try {
        const text = await f.text();
        const rows = sheetRows(text);
        if (rows.length * rows[0].length > MAX_SHEET_CELLS) continue; // too big to edit here: kept as a file below
        await addPin({ kind: "sheet", title: f.name.replace(/\.(csv|tsv)$/i, ""), body: sheetCsv(rows) }, { near: selected, at });
        at = null;
        others = others.filter((x) => x !== f);
        toast(`${f.name} is now a sheet you can edit`, { timeout: 3000 });
      } catch (err) { console.error(err); }
    }
    if (pictures.length) { await addImagePins(pictures, { at }); at = null; }
    const failed = [];
    let n = 0;
    for (const f of others) {
      if (f.size > MAX_FILE) { toast(`${f.name} is too big to keep here (over 25 MB) — pin a link to it instead.`, { error: true }); continue; }
      try {
        const s = await saveFile(ctx, f, { status: "filed" });
        sourcesById[s.id] = s;
        await addPin({ kind: "source", source: s.id, title: s.title }, { near: selected, at });
        at = null;
        n++;
      } catch (err) { console.error(err); failed.push(f.name); }
    }
    if (n) toast(n === 1 ? "File pinned" : `${n} files pinned`, { timeout: 3000 });
    if (failed.length) toast(`Couldn't keep ${failed.join(", ")}`, { error: true });
  }
  function isXlsxFile(f) { return /\.xlsx$/i.test(f.name) || f.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"; }
  function isCsvFile(f) { return /\.csv$/i.test(f.name) || f.type === "text/csv"; }
  function pickFiles() {
    return new Promise((resolve) => {
      const input = Object.assign(document.createElement("input"), { type: "file", multiple: true });
      input.addEventListener("change", () => resolve([...(input.files || [])]), { once: true });
      input.addEventListener("cancel", () => resolve([]), { once: true });
      input.click();
    });
  }

  async function addCardPin() {
    let pick = null;
    const atlas = await loadAtlasIndex(ctx);
    await sheet({
      title: "Pin a card",
      body: html`<p class="small muted" style="margin-top:0">Search your own cards (all of your Dex) and your Atlas — each Atlas entry comes with its sprite, its domain and its epistemic status, and zooms into its own page. Not in your Atlas? It searches Wikidata too.</p>
        <input class="input" data-q placeholder="Search your cards, the Atlas and Wikidata" autocomplete="off" autofocus>
        <p class="small faint" data-atlas-state style="margin:6px 0 0">${atlas.index ? `Atlas: ${atlas.index.count} entries${atlas.error ? " (this device's copy — couldn't check for a newer one)" : ""}` : `Atlas not reachable: ${atlas.error || "no index yet"} See Settings → Atlas.`}</p>
        <div class="pick-list" data-list></div>
        <details class="layer"><summary>${raw(icon("upload"))}Bring cards from your Infodex Dex</summary>
          <p class="small">In the Infodex, open your Dex and Export (JSON). Then choose that file here: your cards — with their finish, Insight and your questions — join your library, ready to pin.</p>
          <input type="file" accept="application/json,.json" data-dex></details>`,
      foot: html`<button class="btn" data-close>Cancel</button>`,
      setup: (d, close) => {
        const list = d.querySelector("[data-list]");
        const mine = () => ctx.cards().sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
        const atlasRow = (e) => html`<button type="button" class="pick pick-atlas" data-atlas="${e.id}"><span class="pick-sprite">${raw(spriteSvg(e))}</span><b>${e.name}</b><span>${[readable(e.type), readable(e.address?.domain), e.status ? readable(e.status) : ""].filter(Boolean).join(" · ")}</span></button>`;
        const cardRow = (c) => (c.source === "atlas" ? atlasRow({ id: c.atlas, name: c.label, type: c.kind, address: c.address, status: c.status, sprite: c.sprite }) : html`<button type="button" class="pick" data-qid="${c.qid}"><b>${c.label}</b><span>${c.subtitle || c.desc || ""}</span></button>`);
        // All your cards, newest first — the list scrolls; typing searches every one of them.
        const drawMine = () => {
          const m = mine();
          list.innerHTML = String(m.length ? html`<div class="pick-head">Your cards · ${m.length}</div>${m.map(cardRow)}` : "");
        };
        const look = debounce(async () => {
          const q = d.querySelector("[data-q]").value.trim();
          if (!q) return drawMine();
          const ownHits = searchCards(ctx.cards(), q);
          const own = ownHits.length ? html`<div class="pick-head">Your cards · ${ownHits.length}</div>${ownHits.map(cardRow)}` : "";
          const have = new Set(ownHits.filter((c) => c.source === "atlas").map((c) => c.atlas));
          const found = atlas.index ? searchAtlas(atlas.index, q, { limit: 10 }).filter((e) => !have.has(e.id)) : [];
          const head = html`${own}${found.length ? html`<div class="pick-head">In your Atlas</div>${found.map(atlasRow)}` : ""}`;
          list.innerHTML = String(html`${head}<div class="pick-head">On Wikidata</div><p class="faint" data-wd>Searching…</p>`);
          try {
            const res = await searchThings(q);
            if (d.querySelector("[data-q]").value.trim() !== q) return;
            list.innerHTML = String(html`${head}<div class="pick-head">On Wikidata</div>${res.length ? res.map((r) => html`<button type="button" class="pick" data-qid="${r.qid}"><b>${r.label}</b><span>${r.desc}</span></button>`) : html`<p class="faint">Nothing on Wikidata by that name.</p>`}`);
          } catch (err) {
            if (d.querySelector("[data-q]").value.trim() !== q) return;
            list.innerHTML = String(html`${head}<div class="pick-head">On Wikidata</div><p class="faint">Couldn't reach Wikidata (${err.message}).</p>`);
          }
        }, 300);
        d.querySelector("[data-q]").addEventListener("input", look);
        on(list, "click", "[data-qid]", (e, b) => { pick = { qid: b.dataset.qid }; close(true); });
        on(list, "click", "[data-atlas]", (e, b) => { pick = { atlas: b.dataset.atlas }; close(true); });
        d.querySelector("[data-dex]").addEventListener("change", async (e) => {
          const file = e.target.files[0];
          if (!file) return;
          try {
            const data = JSON.parse(await file.text());
            const cards = (data.cards || []).map((c) => cardFromDex(c, { now: now() })).filter(Boolean);
            const fresh = cards.map((c) => refreshCard(ctx.store.get(c.id), c, { now: now() }));
            if (fresh.length) await st.putMany(fresh);
            toast(`${fresh.length} card${fresh.length === 1 ? "" : "s"} from your Dex`);
            drawMine();
          } catch (err) { toast(`That file didn't read as a Dex export (${err.message})`, { error: true }); }
        });
        drawMine();
      },
    });
    if (!pick) return;
    let card;
    if (pick.atlas) {
      const entry = atlas.index?.entries.find((e) => e.id === pick.atlas);
      const have = ctx.store.get(atlasCardId(pick.atlas));
      card = entry ? refreshAtlasCard(have, entry, { now: now(), version: atlas.index.version }) : have;
      if (!card) { toast("That entry isn't in this device's copy of the Atlas.", { error: true }); return; }
      await st.put(card);
    } else {
      card = ctx.store.get(cardIdFor(pick.qid));
      if (!card) {
        toast("Making the card…", { timeout: 1200 });
        try { card = await fetchCard(pick.qid, { now: now() }); await st.put(card); }
        catch (err) { toast(`Couldn't make that card: ${err.message}`, { error: true }); return; }
      }
    }
    cardsById[card.id] = card;
    await addPin({ kind: "card", card: card.id, title: card.label }, { near: selected });
  }

  async function addCardEntry(cardId) {
    const card = ctx.store.get(cardId);
    if (!card) return;
    const text = await promptSheet({ title: `Entry: ${card.label}`, label: "What do you make of it?", multiline: true, confirm: "Add entry" });
    if (!text?.trim()) return;
    await st.put({ ...card, body: addEntry(card.body, ctx.today(), text), updated: now() });
  }

  // ---- style inspector (the Aa in the dock)
  // Like a drawing app's style panel: select a pin, then size, colour, font, alignment and card
  // colour apply to the whole pin. Kept as the pin's own `style` field, never as marks in its words.
  const styleEl = el.querySelector("#cork-style");
  const styleBtn = el.querySelector('[data-tool="style"]');
  const TEXT_KINDS = new Set(["note", "quote", "link", "frame"]);
  const styleable = (p) => !!p && (TEXT_KINDS.has(p.kind) || (p.kind === "source" && !imageOf(sourcesById[p.source])));
  const cardable = (p) => !!p && (p.kind === "note" || p.kind === "frame" || p.kind === "quote" || p.kind === "link");
  // What a class can't say: a colour from the picker, a font from the list.
  function styleVars(p) {
    const st = cleanPinStyle(p.style);
    if (!st) return "";
    return `${isHex(st.colour) ? `;--ps-custom:${st.colour}` : ""}${st.fill ? `;--ps-fill:${st.fill}` : ""}${moreFont(st.font) ? `;font-family:${moreFont(st.font)}` : ""}`;
  }
  function styleClasses(p) {
    const st = cleanPinStyle(p.style);
    if (!st) return "";
    return [" styled", typeof st.size === "string" && `ps-${st.size}`, st.colour && `ps-c-${isHex(st.colour) ? "custom" : st.colour}`, st.fill && !st.plain && `ps-fill${isDark(st.fill) ? " ps-dark" : ""}`, st.font && `ps-f-${st.font}`, st.align && `ps-a-${st.align}`, st.bold && "ps-b", st.italic && "ps-i", st.plain && "ps-plain"].filter(Boolean).join(" ");
  }
  // ---- text size: fixed (a preset or any px) or fitted to the card
  // Auto-size is a fit-to-box search: the largest size whose text still fits the card, between
  // FIT_MIN and PIN_MAX_PX, redone when the card's size or words change (and live while resizing).
  const FIT_MIN = 1;
  const FIT_KINDS = new Set(["note", "quote", "link", "source"]);
  // Questions and pull requests have no Aa of their own: with Auto-size on, their words only ever shrink to fit.
  const SHRINK_KINDS = new Set(["question", "pr"]);
  const Q_MIN = 11; // a question's words never go smaller than this: past it the card is drawn taller instead
  const autoFit = (p) => {
    if (isTextBox(p)) return false; // its box fits the words, not the other way round
    if (p?.kind === "question") return true; // a question you can't read, or an answer you can't see, is no use (Silica, 25 Dec)
    if (SHRINK_KINDS.has(p?.kind)) return !!ctx.settings().corkAutoFit;
    if (!styleable(p) || !FIT_KINDS.has(p.kind)) return false;
    const fit = cleanPinStyle(p.style)?.fit;
    return fit === "auto" || (fit !== "fixed" && !!ctx.settings().corkAutoFit);
  };
  const shownPx = (p) => (autoFit(p) ? Math.round((pinEls.get(p.id)?._fit?.ps || 1) * PIN_BASE_PX) : pinTextPx(cleanPinStyle(p.style)));
  function sizeText(p, node) {
    const st = cleanPinStyle(p.style);
    const body = node.querySelector(".pin-body");
    if (body && isTextBox(p) && node._lod >= 1) {
      node.style.setProperty("--ps", (pinTextPx(st) / PIN_BASE_PX).toFixed(4));
      node.style.height = "0px"; // so the words alone say how tall it is
      const box = body.querySelector("[data-inline-body]");
      p.h = Math.ceil(Math.max(box ? box.scrollHeight : body.firstElementChild.offsetHeight, pinTextPx(st) * 1.4)) + 8;
      node.style.height = `${p.h}px`;
      return;
    }
    if (!autoFit(p) || !body || node._lod < 1) {
      if (!autoFit(p)) node._fit = null; // kept while it's only far away or small, so its words needn't be measured again
      node.classList.remove("fitted");
      if (typeof st?.size === "number") node.style.setProperty("--ps", (st.size / PIN_BASE_PX).toFixed(4));
      else node.style.removeProperty("--ps");
      return;
    }
    node.classList.add("fitted");
    const writing = [...body.querySelectorAll("[data-inline-editor] textarea")]; // a writing box scrolls inside itself, so it's measured too
    // Everything that changes how much room the words take: the box, the board's theme, the pin's own font, the words.
    const key = `${p.w}x${p.h}|${node.closest(".t-studio") ? "studio" : "cork"}|${styleClasses(p)}|${body.innerHTML}|${writing.map((t) => t.value).join("|")}`;
    const tall = (h) => { if (p.kind === "question") node.style.height = `${h || p.h}px`; node.classList.toggle("grown", !!h); };
    if (node._fit?.key === key) { node.style.setProperty("--ps", node._fit.ps.toFixed(4)); tall(node._fit.h); return; }
    tall(0);
    const fits = (px) => {
      node.style.setProperty("--ps", (px / PIN_BASE_PX).toFixed(4));
      return body.scrollHeight <= body.clientHeight + 1 && body.scrollWidth <= body.clientWidth + 1
        && writing.every((t) => t.scrollHeight <= t.clientHeight + 1);
    };
    let lo = p.kind === "question" ? Q_MIN : FIT_MIN, hi = SHRINK_KINDS.has(p.kind) || videoOf(p) ? PIN_BASE_PX : PIN_MAX_PX; // a video's picture gets the room, not its name
    // Writing starts at the size the note was showing, so the words don't jump; they only shrink to make room.
    if (writing.length) hi = Math.max(lo, Math.min(hi, (node._writePs ??= node._fit?.ps || hi / PIN_BASE_PX) * PIN_BASE_PX));
    else node._writePs = undefined;
    if (fits(hi)) lo = hi;
    else if (!fits(lo)) hi = lo;
    else while (hi - lo > 0.5) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
    const ps = lo / PIN_BASE_PX;
    node.style.setProperty("--ps", ps.toFixed(4));
    const h = p.kind === "question" && !fits(lo) ? Math.ceil(node.offsetHeight + body.scrollHeight - body.clientHeight) : 0;
    tall(h);
    node._fit = { key, ps, h };
  }
  // The board's fonts arrive after the first cards are drawn, and their letters are a different width from
  // the stand-in font's. So once fonts load, every fitted card is measured again.
  const refit = () => {
    for (const [id, node] of pinEls) {
      const p = node._fit && pinById(id);
      if (p) { node._fit = null; sizeText(p, node); }
    }
  };
  document.fonts?.addEventListener?.("loadingdone", refit);
  ui.cleanup(() => document.fonts?.removeEventListener?.("loadingdone", refit));
  // The size slider shows its size on the pin as you drag, and saves when you let go.
  on(styleEl, "input", "[data-st-range]", (e, r) => {
    const p = selected && pinById(selected), node = p && pinEls.get(p.id);
    if (!node) return;
    node._fit = null;
    node.classList.remove("fitted");
    node.style.setProperty("--ps", (Number(r.value) / PIN_BASE_PX).toFixed(4));
    const n = styleEl.querySelector("[data-st-px]");
    if (n) n.value = r.value;
  });
  on(styleEl, "change", "[data-st-range], [data-st-px]", async (e, r) => {
    const p = selected && pinById(selected);
    if (!styleable(p) || r.value === "") return;
    await savePin(p, resized(p, { ...(cleanPinStyle(p.style) || {}), size: Number(r.value), fit: "fixed" }));
  });
  on(styleEl, "keydown", "[data-st-px]", (e, r) => { if (e.key === "Enter") { e.preventDefault(); r.blur(); } e.stopPropagation(); });
  // New size from the Aa: a text box widens with its words, so a bigger size doesn't break the lines.
  function resized(p, st) {
    const style = cleanPinStyle(st);
    return isTextBox(p) ? { style, w: Math.ceil((p.w * pinTextPx(style)) / pinTextPx(cleanPinStyle(p.style))) } : { style };
  }
  // Colours you picked lately, on this device: one tap to use again.
  const RECENT = "cork.colours";
  const recentColours = () => { try { return (JSON.parse(localStorage.getItem(RECENT)) || []).filter(isHex).slice(0, 5); } catch { return []; } };
  const keepColour = (c) => { try { localStorage.setItem(RECENT, JSON.stringify([c, ...recentColours().filter((x) => x !== c)].slice(0, 5))); } catch { /* only a shortcut */ } };
  // The picker shows its colour on the pin as you move in it, and saves when you close it.
  on(styleEl, "input", "[data-st-pick]", (e, r) => {
    const node = selected && pinEls.get(selected);
    if (!node) return;
    const fill = r.dataset.stPick === "fill";
    node.style.setProperty(fill ? "--ps-fill" : "--ps-custom", r.value);
    if (!fill) for (const [k] of COLOURS) node.classList.remove(`ps-c-${k}`);
    node.classList.add(fill ? "ps-fill" : "ps-c-custom");
    node._cls = null;
  });
  on(styleEl, "change", "[data-st-pick]", async (e, r) => {
    const p = selected && pinById(selected);
    if (!styleable(p)) return;
    keepColour(r.value);
    await savePin(p, { style: cleanPinStyle({ ...(cleanPinStyle(p.style) || {}), [r.dataset.stPick]: r.value }) });
  });
  on(styleEl, "change", "[data-st-fontlist]", async (e, r) => {
    const p = selected && pinById(selected);
    if (styleable(p)) await savePin(p, { style: cleanPinStyle({ ...(cleanPinStyle(p.style) || {}), font: r.value }) });
  });
  let styleOpen = false;
  function renderStyle() {
    styleBtn.setAttribute("aria-expanded", String(styleOpen));
    styleBtn.classList.toggle("on", styleOpen);
    const p = selected && pinById(selected);
    styleBtn.classList.toggle("dim", !styleable(p));
    if (!styleOpen) { styleEl.hidden = true; return; }
    styleEl.hidden = false;
    if (!styleable(p)) { styleEl.hidden = true; return; } // the Aa stays dimmed until there's a pin to style
    const st = cleanPinStyle(p.style) || {};
    const auto = autoFit(p);
    const px = auto ? Math.round((pinEls.get(p.id)?._fit?.ps || 1) * PIN_BASE_PX) : pinTextPx(st);
    const on_ = (v) => (v ? "on" : "");
    const recents = recentColours();
    const picker = (what, value, label) => html`<label class="cs-pick ${on_(isHex(value) && !recents.includes(value))}" title="${label}"><input type="color" data-st-pick="${what}" value="${isHex(value) ? value : recents[0] || "#3d6bff"}" aria-label="${label}"></label>`;
    const maxPx = isTextBox(p) ? TEXT_BOX_MAX_PX : PIN_MAX_PX;
    styleEl.innerHTML = String(html`
      <div class="cs-row" aria-label="Text">
        <button type="button" class="${on_(st.bold)}" data-st="bold" aria-pressed="${!!st.bold}" aria-label="Bold"><b>B</b></button>
        <button type="button" class="${on_(st.italic)}" data-st="italic" aria-pressed="${!!st.italic}" aria-label="Italic"><i>I</i></button>
        <span class="fmt-sep"></span>
        ${SIZES.map(([k, l]) => html`<button type="button" class="${on_(!auto && typeof st.size !== "number" && (st.size || "") === k)} fmt-size-${k || "m"}" data-st-size="${k}" aria-pressed="${!auto && (st.size || "") === k}" aria-label="Text size ${l}">${l}</button>`)}
      </div>
      <div class="cs-row cs-size" aria-label="Text size in px">
        <button type="button" data-st-step="-1" aria-label="Smaller text">−</button>
        <input type="number" class="cs-px" data-st-px min="${PIN_MIN_PX}" max="${maxPx}" step="1" value="${px}" aria-label="Text size, px" inputmode="numeric">
        <button type="button" data-st-step="1" aria-label="Bigger text">+</button>
        <input type="range" class="cs-range" data-st-range min="${PIN_MIN_PX}" max="${maxPx}" step="1" value="${px}" aria-label="Text size slider">
      </div>
      ${isTextBox(p) ? "" : html`<div class="cs-row" aria-label="Fit text to the card">
        <span class="small muted">Fit to card</span>
        <button type="button" class="${on_(auto)}" data-st-fit="auto" aria-pressed="${auto}" title="The text grows and shrinks with the card">Auto</button>
        <button type="button" class="${on_(!auto)}" data-st-fit="fixed" aria-pressed="${!auto}" title="The text keeps its size">Fixed</button>
      </div>`}
      <div class="cs-row" aria-label="Text colour">
        <span class="small muted cs-name">Text</span>
        <button type="button" class="fmt-dot ${on_(!st.colour)}" data-st-colour="" aria-label="Ink" title="Ink"><span class="ink"></span></button>
        ${COLOURS.map(([k, l]) => html`<button type="button" class="fmt-dot fmt-${k} ${on_(st.colour === k)}" data-st-colour="${k}" aria-label="${l} text" title="${l}"><span></span></button>`)}
        ${recents.map((c) => html`<button type="button" class="fmt-dot ${on_(st.colour === c)}" data-st-colour="${c}" aria-label="Your colour ${c}" title="${c}"><span style="background:${c}"></span></button>`)}
        ${picker("colour", st.colour, "Any text colour")}
      </div>
      <div class="cs-row" aria-label="Font and alignment">
        <span class="small muted cs-name">Font</span>
        <select class="cs-font" data-st-fontlist aria-label="Font" style="${moreFont(st.font) ? `font-family:${moreFont(st.font)}` : ""}">
          <optgroup label="Board fonts">${PIN_FONTS.map(([k, l]) => html`<option value="${k}" class="ps-f-${k || "serif"}" ${(st.font || "") === k ? "selected" : ""}>${l}</option>`)}</optgroup>
          <optgroup label="More fonts">${PIN_MORE_FONTS.map(([k, l, f]) => html`<option value="${k}" style="font-family:${f}" ${st.font === k ? "selected" : ""}>${l}</option>`)}</optgroup>
        </select>
        <span class="fmt-sep"></span>
        ${PIN_ALIGNS.map(([k, l]) => html`<button type="button" class="${on_((st.align || "") === k)}" data-st-align="${k}" aria-pressed="${(st.align || "") === k}" aria-label="Align ${l}">${raw(alignIcon(k))}</button>`)}
      </div>
      ${cardable(p) && !isTextBox(p) ? html`<div class="cs-row" aria-label="Card colour"><span class="small muted cs-name">Card</span>${PIN_COLORS.map((c) => html`<button type="button" class="swatch-dot c-${c} ${on_(!st.fill && (p.color === c || (!p.color && c === "paper")))}" data-st-card="${c}" aria-label="${c} card" title="${c} card"></button>`)}
        ${recents.map((c) => html`<button type="button" class="swatch-dot ${on_(st.fill === c)}" style="background:${c}" data-st-fill="${c}" aria-label="Your colour ${c}" title="${c}"></button>`)}
        ${picker("fill", st.fill, "Any card colour")}
        <span class="fmt-sep"></span><button type="button" data-st="reset">Reset</button></div>` : html`<div class="cs-row"><button type="button" data-st="reset">Reset</button></div>`}`);
  }
  const alignIcon = (k) => {
    const lines = k === "center" ? [[3, 13], [5, 11], [3, 13]] : k === "right" ? [[3, 13], [7, 13], [5, 13]] : [[3, 13], [3, 9], [3, 11]];
    return `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">${lines.map(([a, b], i) => `<line x1="${a}" x2="${b}" y1="${4 + i * 4}" y2="${4 + i * 4}" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`).join("")}</svg>`;
  };
  function toggleStyle() {
    styleOpen = !styleOpen;
    renderStyle();
  }
  // Buttons in the inspector don't take focus from the board, so keys like Delete still work there.
  on(styleEl, "pointerdown", "button", (e) => e.preventDefault());
  on(styleEl, "click", "button", async (e, b) => {
    const p = selected && pinById(selected);
    if (!styleable(p)) return;
    const d = b.dataset;
    const st = { ...(cleanPinStyle(p.style) || {}) };
    const patch = {};
    if (d.st === "bold") st.bold = !st.bold;
    else if (d.st === "italic") st.italic = !st.italic;
    else if (d.stSize !== undefined) { st.size = d.stSize; st.fit = "fixed"; }
    else if (d.stStep !== undefined) { st.size = shownPx(p) + Number(d.stStep); st.fit = "fixed"; }
    else if (d.stFit !== undefined) { st.fit = d.stFit; if (d.stFit === "fixed" && autoFit(p)) st.size = shownPx(p); }
    else if (d.stColour !== undefined) st.colour = d.stColour;
    else if (d.stFill !== undefined) st.fill = d.stFill;
    else if (d.stAlign !== undefined) st.align = d.stAlign;
    else if (d.stCard !== undefined) { patch.color = d.stCard === "paper" ? undefined : d.stCard; delete st.fill; }
    if (d.st === "reset") { patch.style = isTextBox(p) ? { plain: true, size: 18 } : undefined; if (cardable(p)) patch.color = undefined; }
    else Object.assign(patch, resized(p, st));
    await savePin(p, patch);
  });

  // Pins styled with the first Aa carried marks in their words; move those into the pin's style
  // (or unwrap them, keeping every word) and drop the stray placeholder "text" it could leave.
  async function migrateMarkup() {
    for (const p of parts.pins) { const m = migratePinMarkup(p); if (m) await savePin(p, m); }
  }

  function openCurator() {
    const { findings, insights } = curateNow();
    const sum = boardSummary(parts);
    const nm = (id) => { const p = pinById(id); return p?.title || cardsById[p?.card]?.label || sourcesById[p?.source]?.title || "?"; };
    sheet({
      title: "Curator",
      body: html`<p class="small muted" style="margin-top:0">${sum.pins} pins · ${sum.red} red · ${sum.synthesised} synthesised. The curator checks connections against the Atlas's rules: bridges between frames say what kind of connection they are, where they hold and where they break; chains don't carry across boundaries; contradictions need aligned addresses. It points things out — it never decides.</p>
        ${findings.length ? html`${findings.map((f, i) => html`<button type="button" class="finding ${f.level}" data-i="${i}">${raw(icon(f.level === "info" ? "info" : f.level === "warn" ? "warn" : "shield"))}<span>${f.text}</span></button>`)}` : html`<p>Nothing to check.</p>`}
        ${insights.length ? html`<div class="section-title">Most surprising connections</div><p class="small faint" style="margin-top:0">True links between things that looked far apart: different domains, little shared vocabulary, otherwise many steps apart.</p>
          ${insights.map((x) => html`<button type="button" class="finding insight" data-s="${x.string}">✦<span><b>${nm(x.from)}</b> — <b>${nm(x.to)}</b> · surprise ${x.score}</span></button>`)}` : ""}`,
      foot: html`<button class="btn" data-close>Close</button>`,
      setup: (d, close) => {
        on(d, "click", "[data-i]", (e, b) => { close(); focusOn(findings[Number(b.dataset.i)]); });
        on(d, "click", "[data-s]", (e, b) => { close(); const s = parts.strings.find((x) => x.id === b.dataset.s); focusOn({ pins: [s.from, s.to], strings: [s.id] }); });
      },
    });
  }

  function focusOn(f) {
    const ids = new Set([...(f.pins || []), ...(f.strings || []).flatMap((sid) => { const s = parts.strings.find((x) => x.id === sid); return s ? [s.from, s.to] : []; })]);
    const ps = parts.pins.filter((p) => ids.has(p.id));
    if (ps.length) fit(boundsOf(ps), { pad: 80, maxZ: 1.2 });
    flash = new Set([...(f.pins || []), ...(f.strings || [])]);
    renderAll();
    setTimeout(() => { flash = new Set(); renderAll(); }, 2400);
  }

  async function boardMenu() {
    const res = await sheet({
      title: "Board settings",
      body: html`<label class="field"><span>Name</span><input class="input" data-t value="${board.title}" autocomplete="off"></label>
        <label class="field"><span>What it's for</span><input class="input" data-a value="${board.about || ""}" autocomplete="off"></label>
        ${board.game ? "" : html`<label class="check"><input type="checkbox" data-primer ${board.mindprimer ? "checked" : ""}> <span>Show in MindPrimer <span class="faint">— this board can be opened from the game's scrying glass</span></span></label>`}
        <label class="check"><input type="checkbox" data-star ${board.favourite === true ? "checked" : ""}> <span>Starred <span class="faint">— stays at the top of Boards</span></span></label>
        <label class="check"><input type="checkbox" data-noai ${boardNoAi(board) ? "checked" : ""}> <span>No AI <span class="faint">— agents and AI help never read this board or what's on it, like a No-AI journal entry. Still synced, and not encrypted.</span></span></label>
        ${board.game ? "" : html`<label class="check"><input type="checkbox" data-archived ${boardArchived(board) ? "checked" : ""}> <span>Archived <span class="faint">— put away from Boards and filing, kept whole</span></span></label>`}
        <label class="check"><input type="checkbox" data-autofit ${ctx.settings().corkAutoFit ? "checked" : ""}> <span>Auto-size pin text <span class="faint">— the words grow and shrink to fit each card (a pin set to Fixed in Aa keeps its size)</span></span></label>
        <div class="section-title" style="margin-top:14px">Theme</div>
        <p class="small faint" style="margin:2px 0 6px">For every board on this device. Changes as you pick.</p>
        <div class="chips" role="group" aria-label="Board theme">${[["cork", "Corkboard"], ["studio", "Studio"]].map(([value, label]) => html`<button type="button" class="chip ${themeOf() === value ? "on" : ""}" data-theme-set="${value}" aria-pressed="${themeOf() === value}">${label}</button>`)}</div>
        <div class="section-title" style="margin-top:14px">Strings</div>
        ${stringsBlock(ctx.settings())}
        <p class="small faint">Double-click the board to pin a note · right-drag to select several · Shift+right-drag to draw a frame · String to tie pins together.</p>
        <p class="small faint">${isClaude(board.author) ? "Started by Claude. " : ""}Created ${String(board.created || "").slice(0, 10)}.</p>`,
      foot: html`<button class="btn danger ghost" data-del>${raw(icon("trash"))}Delete board</button><span class="grow"></span><button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Save</button>`,
      setup: (d, close) => {
        // String looks apply as you pick them (the board behind the sheet shows them straight away).
        wireStringsBlock(d, ctx, () => renderStrings());
        on(d, "click", "[data-theme-set]", (e, b) => {
          try { localStorage.setItem("research.board-theme", b.dataset.themeSet); } catch { toast("This browser wouldn't save the theme."); return; }
          paintTheme();
          for (const c of d.querySelectorAll("[data-theme-set]")) { c.classList.toggle("on", c === b); c.setAttribute("aria-pressed", String(c === b)); }
          renderAll();   // the two looks pad cards differently, so text that fits its card is measured again
        });
        d.querySelector("[data-ok]").addEventListener("click", () => close({ title: d.querySelector("[data-t]").value.trim(), about: d.querySelector("[data-a]").value.trim(), autofit: d.querySelector("[data-autofit]").checked, primer: d.querySelector("[data-primer]")?.checked, noai: d.querySelector("[data-noai]").checked, star: d.querySelector("[data-star]").checked, archived: d.querySelector("[data-archived]")?.checked }));
        d.querySelector("[data-del]").addEventListener("click", () => close({ del: true }));
      },
    });
    if (!res) return;
    if (res.del) {
      if (!(await confirmSheet(`Delete “${board.title}” and everything pinned to it? Cards keep their pages; sources stay in your library.`, { confirm: "Delete board", danger: true }))) return;
      for (const r of [...parts.strings, ...(parts.arrows || []), ...parts.pins]) await st.remove(r.id, { reason: "board deleted" });
      await st.remove(boardId, { reason: "deleted" });
      ctx.navigate("#/boards", { replace: true });
      return;
    }
    if (res.autofit !== !!ctx.settings().corkAutoFit) { await ctx.saveSettings({ corkAutoFit: res.autofit }); renderAll(); }
    await st.put({ ...ctx.store.get(boardId), title: res.title || board.title, about: res.about || undefined, ...(res.primer === undefined ? {} : { mindprimer: res.primer ? true : undefined }), privacy: res.noai ? "no-ai" : undefined, favourite: res.star ? true : undefined, ...(res.archived === undefined ? {} : { archived: res.archived ? true : undefined }), updated: now() });
    ui.setTitle(res.title || board.title, { back: board.piece ? `#/piece/${board.piece}` : board.experiment ? `#/experiment/${board.experiment}` : "#/boards" });
  }

  // ---- wiring
  // Paste a screenshot, or drop pictures onto the board, to pin them. A pasted web address becomes
  // a link card where the mouse is, or in the middle of the view if it isn't over the board.
  // Only when the pasted text is nothing but addresses: words with a link in them aren't a link.
  const pastedLinks = (text) => {
    const parts = String(text || "").trim().split(/\s+/).filter(Boolean);
    return parts.length <= 20 && parts.every((p) => /^https?:\/\//i.test(p) && isWebUrl(p)) ? [...new Set(parts)] : [];
  };
  let mouseAt = null;
  vp.addEventListener("pointermove", (e) => { mouseAt = e.pointerType === "mouse" ? { x: e.clientX, y: e.clientY } : null; });
  vp.addEventListener("pointerleave", () => { mouseAt = null; });
  async function addLinkPins(urls, spot = null) {
    let at = spot || (mouseAt ? toWorld(mouseAt.x, mouseAt.y) : null);
    let last = null;
    for (const url of urls) { last = (await addPin({ kind: "link", url }, last ? { near: last } : { at })).id; at = null; }
    toast(urls.length === 1 ? "Link pinned" : `${urls.length} links pinned`);
    nameVideos(allPins());
  }
  const onPaste = (e) => {
    if (e.target.closest?.("input, textarea, [contenteditable]") || document.querySelector("dialog[open]")) return;
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFilePins(files); return; }
    const urls = pastedLinks(e.clipboardData?.getData("text/plain"));
    if (urls.length) { e.preventDefault(); addLinkPins(urls); return; }
    const text = (e.clipboardData?.getData("text/plain") || "").replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "");
    if (text) { e.preventDefault(); addTextBox(text, mouseAt ? toWorld(mouseAt.x, mouseAt.y) : null); }
  };
  document.addEventListener("paste", onPaste);
  ui.cleanup(() => document.removeEventListener("paste", onPaste));
  // The right button draws frames here, so the browser's own menu stays away (except in a text field).
  vp.addEventListener("contextmenu", (e) => { if (!e.target.closest("input, textarea, [contenteditable]")) e.preventDefault(); });
  // Drop any file, or a link, anywhere on the page: it's pinned where you let go. The whole page listens, because a
  // file dropped just off the board would otherwise make the browser leave the page to show it.
  const carries = (e) => { const t = [...(e.dataTransfer?.types || [])]; return t.includes("Files") || (t.includes("text/uri-list") && !typing(e.target)); };
  const dropLook = (yes) => vp.classList.toggle("dropping", yes);
  const onDragOver = (e) => {
    if (!carries(e)) return;
    e.preventDefault();
    const ok = !document.querySelector("dialog[open]");
    e.dataTransfer.dropEffect = ok ? "copy" : "none";
    dropLook(ok);
  };
  const onDragLeave = (e) => { if (!e.relatedTarget) dropLook(false); };
  const onDrop = (e) => {
    dropLook(false);
    if (!carries(e)) return;
    e.preventDefault();
    if (document.querySelector("dialog[open]")) return;
    const at = e.target.closest?.("#cork-vp") ? toWorld(e.clientX, e.clientY) : null;
    // A folder arrives looking like an empty file, so it's told apart here, while the browser still says.
    const folders = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry?.()).filter((x) => x?.isDirectory).map((x) => x.name);
    const files = [...(e.dataTransfer.files || [])].filter((f) => !folders.includes(f.name));
    if (folders.length) toast("A folder can't be pinned. Open it and drop the files inside.", { error: true });
    if (files.length) { addFilePins(files, { at }); return; }
    const urls = folders.length ? [] : pastedLinks(e.dataTransfer.getData("text/uri-list").split(/\r?\n/).filter((l) => !l.startsWith("#")).join("\n"));
    if (urls.length) addLinkPins(urls, at);
  };
  const dropWires = [["dragover", onDragOver], ["dragleave", onDragLeave], ["drop", onDrop]];
  for (const [t, f] of dropWires) document.addEventListener(t, f);
  ui.cleanup(() => { for (const [t, f] of dropWires) document.removeEventListener(t, f); });
  on(pinsEl, "click", "[data-open-file]", (e, b) => { e.stopPropagation(); openKept(ctx, b.dataset.openFile, b.dataset.name); });
  ui.onAction((e, b) => { if (b.dataset.act === "curator") openCurator(); if (b.dataset.act === "board-menu") boardMenu(); });
  // One "Add" button in the dock, with the six things you can add in a small menu.
  const addBtn = el.querySelector('[data-tool="add"]');
  const addMenu = el.querySelector("#cork-add-menu");
  let addOpen = false;
  function setAddOpen(open) {
    addOpen = !!open;
    addMenu.hidden = !addOpen;
    addBtn.setAttribute("aria-expanded", String(addOpen));
    addBtn.classList.toggle("on", addOpen);
  }
  const closeAdd = (e) => { if (addOpen && !e.target.closest?.("#cork-add-menu, [data-tool='add']")) setAddOpen(false); };
  document.addEventListener("pointerdown", closeAdd, true);
  ui.cleanup(() => document.removeEventListener("pointerdown", closeAdd, true));
  on(el, "click", "[data-tool]", (e, b) => {
    const t = b.dataset.tool;
    if (t === "add") { setAddOpen(!addOpen); return; }
    setAddOpen(false);
    if (t === "note") addNote();
    if (t === "text") addTextBox();
    if (t === "card") addCardPin();
    if (t === "source") addSourcePin();
    if (t === "image") pickImages().then((f) => addImagePins(f));
    if (t === "file") pickFiles().then((f) => addFilePins(f));
    if (t === "diagram") addDiagram();
    if (t === "sheet") addSheet();
    if (t === "question") addQuestion();
    if (t === "next-question") nextQuestion();
    if (t === "frame" || t === "string" || t === "arrow" || t === "draw") setMode(t);
    if (t === "board") boardMenu();
    if (t === "style") toggleStyle();
    if (t === "fit") fit();
    if (t === "undo") undoRedo(false);
    if (t === "redo") undoRedo(true);
    if (t === "map") toggleMap();
  });
  on(selEl, "click", "[data-sel]", (e, b) => {
    const a = b.dataset.sel;
    if (a === "open" || a === "zoom") openPin(selected);
    if (a === "edit") editPin(selected);
    if (a === "picture") changeCardPicture(selected);
    if (a === "connect") { if (connectFrom) { connectFrom = null; hideHint(); renderSelection(); } else startConnect(); }
    if (a === "delete") { if (multi.size > 1) removeMany([...multi]); else removePin(selected); }
    if (a === "align") alignSelection(b.dataset.how);
    if (a === "explode") explodeDiagram(selected);
    if (a === "collapse") collapseFrame(selected);
    if (a === "tidy") tidy(selected);
    if (a === "assist") editAssist(selected);
  });
  on(pinsEl, "click", "[data-assist]", (e, b) => { e.stopPropagation(); editAssist(b.closest(".pin")?.dataset.id); });
  for (const t of ["pointerdown", "dblclick"]) on(pinsEl, t, "[data-assist]", (e) => e.stopPropagation());
  // ---- folding frames: ▾ closes a frame to its title bar (what's inside isn't drawn), ▸ opens it.
  // Saved on the frame, so it stays folded on every device until you open it.
  on(pinsEl, "click", "[data-fold]", async (e, b) => {
    e.stopPropagation();
    const f = pinById(b.closest(".pin")?.dataset.id);
    if (!f) return;
    history.cut();
    await savePin(f, { collapsed: f.collapsed ? undefined : true });
    history.cut();
  });
  for (const t of ["pointerdown", "dblclick"]) on(pinsEl, t, "[data-fold]", (e) => e.stopPropagation());

  // ---- the look: Cork (the original) or Studio (a calm, flat canvas), per device, chosen in Board settings or Settings › Corkboard.
  const corkEl = el.querySelector("#cork");
  const themeOf = () => { try { return localStorage.getItem("research.board-theme") === "studio" ? "studio" : "cork"; } catch { return "cork"; } };
  const paintTheme = () => corkEl.classList.toggle("t-studio", themeOf() === "studio");
  paintTheme();

  // ---- question cards: tap an answer; Other lets you write your own; Change takes it back.
  const pinOf = (b) => pinById(b.closest(".pin")?.dataset.id);
  async function answerQuestion(p, answer, note) {
    if (!p) return;
    await st.put({ ...(ctx.store.get(p.id) || p), ...answerPatch({ answer, note, now: now() }) });
    history.cut();
    if (answer) toast(`Answered: ${answer}${isClaude(p.author) || (p.author && p.author !== "self") ? ". Whoever asked sees it after sync" : ""}`, { timeout: 3500 });
  }
  on(pinsEl, "click", "[data-answer]", (e, b) => { e.stopPropagation(); const p = pinOf(b); answerQuestion(p, p?.options?.[Number(b.dataset.answer)]); });
  on(pinsEl, "click", "[data-answer-other]", async (e, b) => {
    e.stopPropagation();
    const p = pinOf(b);
    writeAnswer(p);
  });
  // Your own words are kept on this device as you type, and let go only once the saved answer really holds them.
  async function writeAnswer(p, value = "", answer = "Other") {
    if (!p) return;
    const draft = `answer.${p.id}`;
    const text = await promptSheet({ title: "Your answer", label: String(p.body || "").slice(0, 200), value, draft, multiline: true, confirm: value ? "Save" : "Answer", placeholder: "Write your own answer" });
    if (!text?.trim()) return;
    keepDraft(draft, text);
    await answerQuestion(p, answer, text.trim());
    if (ctx.store.get(p.id)?.answer_note) clearDraft(draft);
  }
  on(pinsEl, "click", "[data-answer-edit]", (e, b) => { e.stopPropagation(); const p = pinOf(b); writeAnswer(p, p?.answer_note || "", p?.answer || "Other"); });
  on(pinsEl, "click", "[data-answer-copy]", async (e, b) => {
    e.stopPropagation();
    const p = pinOf(b);
    try { await navigator.clipboard.writeText(p.answer_note || p.answer); toast("Answer copied"); }
    catch { toast("The browser wouldn't copy it. Edit opens the words so you can copy them there.", { error: true }); }
  });
  // Change opens the question again. Words you wrote wait under Other.
  on(pinsEl, "click", "[data-answer-change]", (e, b) => {
    e.stopPropagation();
    const p = pinOf(b);
    if (p?.answer_note) { keepDraft(`answer.${p.id}`, p.answer_note); toast("Your words are kept: Other… brings them back", { timeout: 6000 }); }
    answerQuestion(p, "");
  });
  for (const t of ["pointerdown", "dblclick"]) on(pinsEl, t, ".q-opt, .q-change", (e) => e.stopPropagation());
  function renderQuestionCount() {
    const btn = el.querySelector('[data-tool="next-question"]');
    if (!btn) return;
    const n = parts.pins.filter(isOpenQuestion).length;
    btn.hidden = !n;
    btn.textContent = n === 1 ? "1 question" : `${n} questions`;
    btn.setAttribute("aria-label", `${n} question${n === 1 ? "" : "s"} waiting for your answer. Go to the next.`);
  }
  let qTurn = 0;
  function nextQuestion() {
    const open = parts.pins.filter(isOpenQuestion).sort((a, b) => a.y - b.y || a.x - b.x);
    if (!open.length) return;
    const p = open[qTurn++ % open.length];
    select(p.id);
    fit(boundsOf([p]), { pad: 160, maxZ: 1.2 });
  }
  async function addQuestion() {
    const res = await sheet({
      title: "New question",
      body: html`<label class="field"><span>Question</span><textarea class="textarea" data-q-body placeholder="What should be decided?" autofocus></textarea></label>
        <label class="field"><span>Answers, one a line</span><textarea class="textarea" data-q-opts rows="3">Yes
No</textarea></label>
        <div class="row"><button type="button" class="btn small" data-q-preset="yesno">Yes / No</button><button type="button" class="btn small" data-q-preset="abc">A / B / C</button>
        <label class="row small"><input type="checkbox" data-q-other checked> Allow Other</label></div>`,
      foot: html`<button class="btn" data-close>Cancel</button><button class="btn primary" data-ok>Pin it</button>`,
      setup: (d, close) => {
        d.querySelectorAll("[data-q-preset]").forEach((b) => b.addEventListener("click", () => { d.querySelector("[data-q-opts]").value = QUESTION_PRESETS[b.dataset.qPreset].join("\n"); }));
        d.querySelector("[data-ok]").addEventListener("click", () => close({ body: d.querySelector("[data-q-body]").value, options: d.querySelector("[data-q-opts]").value.split("\n"), other: d.querySelector("[data-q-other]").checked }));
      },
    });
    if (!res?.body?.trim()) return;
    await addPin({ kind: "question", body: res.body.trim(), options: res.options, other: res.other }, { near: selected });
  }
  on(pinsEl, "click", "[data-act=card-entry]", (e, b) => { e.stopPropagation(); addCardEntry(b.dataset.card); });
  on(pinsEl, "pointerdown", "[data-act=card-entry]", (e) => e.stopPropagation());

  // Only changes that can touch this board: a pin, string or arrow saved on another board (by sync, or an agent) is
  // left alone. Anything else (cards, sources, files) might show here, so it counts.
  const BOARD_TYPES = new Set(["pin", "string", "arrow", "board"]);
  const touchesBoard = (c) => !c.ids || !c.types || c.types.some((t) => !BOARD_TYPES.has(t)) || c.ids.some((id) => {
    if (id === boardId || lastRecs.has(id)) return true;
    const r = ctx.store.get(id);
    return !r || r.board === boardId;
  });
  ui.onStore((c) => {
    if (c.op !== "put" && c.op !== "remove" && c.op !== "synced") return;
    if (gesture?.type === "pin") return; // don't yank a pin out from under your finger
    if (!touchesBoard(c)) return;
    load();
    const boardOnly = c.types && c.types.every((t) => BOARD_TYPES.has(t));
    if ((boardOnly || c.op === "synced") && unchanged(lastParts, { ...parts, board })) return;
    renderAll();
    renderStyle();
    if (parts.pins.some((p) => p.kind === "frame" && p.tidy)) keepTidySoon();
  });
  const ro = new ResizeObserver(() => { vpBox = null; vpWH = null; updateLod(); }); // a resized viewport also forgets its cached box
  ro.observe(vp);
  ui.cleanup(() => { ro.disconnect(); cancelAnimationFrame(anim); cancelAnimationFrame(raf); cancelAnimationFrame(settle); });

  load();
  if (!cam) { cam = { x: 0, y: 0, z: 1 }; requestAnimationFrame(() => { fit(null, { animate: false, maxZ: 1 }); renderAll(); }); }
  applyCam();
  renderAll();
  renderStyle();
  migrateMarkup();
  rescueDraft();
  nameVideos(allPins());
  vp.focus({ preventScroll: true });
  // Opened from a deposit, a curator link or Marginalia's desk: #/board/<id>?focus=<pin>. A pin inside
  // a folded frame (a question card, say) opens the frames around it first, as a tap on ▸ would.
  if (route.query.focus) requestAnimationFrame(async () => {
    const id = route.query.focus;
    const hidden = (parts.hidden || []).find((q) => q.id === id);
    if (hidden) {
      for (const f of framesOf(hidden, allPins()).filter((x) => x.collapsed)) await savePin(f, { collapsed: undefined });
      load();
      renderAll();
    }
    const p = pinById(id);
    if (p) { select(p.id); fit(boundsOf([p]), { pad: 120, maxZ: 1.2 }); }
  });
}
