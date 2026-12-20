// Diagrams on the corkboard: a pin whose text is a Mermaid flowchart, drawn on the board,
// and the two ways it turns into the board's own things and back.
//
// Why our own parser and layout instead of the Mermaid library: Research has no build step
// and loads scripts only from its own site, Mermaid is megabytes, and a pin that fills the
// screen should draw at once on a phone. Flowcharts are what a board needs (who wakes whom,
// what leads to what), and they are small enough to read here. Other Mermaid diagrams
// (sequence, class, Gantt…) keep their text and say they can't be drawn yet.
//
// - parseFlowchart(text): nodes, edges, direction, and the lines it couldn't read.
// - layoutFlowchart(graph): where each node goes, in layers (sources first), with the
//   crossings reduced the way a person would draw it (barycentre sweeps).
// - explodeSpec(...): the notes and arrows a diagram becomes when you "explode" it.
// - toMermaid(nodes, edges): the text a set of pins and arrows collapses back into.
//
// The idea and the first parser came from inTactic (formerly ThreeMind, lib/parsers.ts);
// this one also reads edge labels, `&` and quoted text, and never invents links.
//
// Pure functions: no DOM, so the app and the research tool share them.

export const DIRECTIONS = ["TD", "LR", "BT", "RL"];

// Node shapes the board can draw. Mermaid has more; the rest fall back to their nearest.
export const SHAPES = ["rect", "round", "stadium", "circle", "diamond", "database"];

const OPENERS = [
  // [open, close, shape] — longest first, so "((" wins over "(".
  ["([", "])", "stadium"],
  ["[(", ")]", "database"],
  ["((", "))", "circle"],
  ["[[", "]]", "rect"],
  ["{{", "}}", "diamond"],
  ["[", "]", "rect"],
  ["(", ")", "round"],
  ["{", "}", "diamond"],
  [">", "]", "rect"],
];

const ID_RE = /^[\p{L}\p{N}_]+(?:-(?![-.>])[\p{L}\p{N}_]+)*/u;
// An edge: optional "<", a run of - . or =, and a head (> o x) or none. Longer runs mean
// longer links in Mermaid; on the board they are all one arrow.
const EDGE_RE = /^(<)?(?:(-{2,})|(={2,})|(-\.+-))(>|o|x)?/;

const IGNORED = /^(classDef|class|style|linkStyle|click|direction|accTitle|accDescr|title)\b/;

/** The first meaningful line says what kind of diagram it is. */
export function diagramKind(text) {
  const first = String(text || "").replace(/```(?:mermaid)?/gi, "").split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("%%"));
  if (!first) return "empty";
  if (/^(graph|flowchart)\b/i.test(first)) return "flowchart";
  return first.split(/\s+/)[0].replace(/[^\w-]/g, "").toLowerCase() || "unknown";
}

/**
 * A Mermaid flowchart, read into nodes and edges. Unreadable lines are reported, not
 * guessed at: `skipped` lists them so the pin can say what it left out.
 */
export function parseFlowchart(text) {
  const src = String(text || "").replace(/```(?:mermaid)?/gi, "");
  const kind = diagramKind(src);
  const out = { kind, dir: "TD", nodes: [], edges: [], skipped: [] };
  if (kind !== "flowchart") return out;
  const byId = new Map();
  const node = (id, label, shape) => {
    let n = byId.get(id);
    if (!n) { n = { id, label: id, shape: "rect" }; byId.set(id, n); out.nodes.push(n); }
    if (label != null) { n.label = label; n.shape = shape; }
    return n;
  };
  const statements = src.split(/\r?\n/).flatMap((l) => splitStatements(l));
  let headerSeen = false;
  for (const raw of statements) {
    const line = raw.trim();
    if (!line || line.startsWith("%%")) continue;
    if (!headerSeen && /^(graph|flowchart)\b/i.test(line)) {
      headerSeen = true;
      const d = line.split(/\s+/)[1]?.toUpperCase();
      out.dir = d === "TB" ? "TD" : DIRECTIONS.includes(d) ? d : "TD";
      continue;
    }
    if (/^subgraph\b/i.test(line) || /^end$/i.test(line) || IGNORED.test(line)) continue;
    const parsed = parseStatement(normaliseEdgeText(line));
    if (!parsed) { out.skipped.push(line); continue; }
    // A statement is groups of nodes (A & B) joined by edges: every node in one group links to every node in the next.
    const groups = parsed.groups.map((g) => g.map((t) => node(t.id, t.label, t.shape).id));
    parsed.edges.forEach((e, i) => {
      for (const from of groups[i]) for (const to of groups[i + 1]) {
        if (from === to) continue;
        out.edges.push({ from, to, label: e.label || undefined, head: e.head, style: e.style });
      }
    });
  }
  return out;
}

// Semicolons end statements, except inside quotes or a shape's text.
function splitStatements(line) {
  const parts = [];
  let cur = "";
  let quote = false;
  let depth = 0;
  for (const ch of line) {
    if (ch === '"') quote = !quote;
    else if (!quote && "[({".includes(ch)) depth++;
    else if (!quote && "])}".includes(ch)) depth = Math.max(0, depth - 1);
    if (ch === ";" && !quote && !depth) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

// "A -- text --> B" and friends become "A -->|text| B", so one reader handles every label.
function normaliseEdgeText(line) {
  return line
    .replace(/(^|[^-<])--\s+([^|>-][^|]*?)\s+-{2,}(>|o|x)/g, (m, pre, t, h) => `${pre}--${h}|${t}|`)
    .replace(/(^|[^-<])--\s+([^|>-][^|]*?)\s+-{3,}(?![>ox])/g, (m, pre, t) => `${pre}---|${t}|`)
    .replace(/-\.\s+([^|]*?)\s+\.->/g, (m, t) => `-.->|${t}|`)
    .replace(/==\s+([^|=>][^|]*?)\s+==>/g, (m, t) => `==>|${t}|`);
}

function parseStatement(line) {
  let s = line;
  const groups = [];
  const edges = [];
  const readGroup = () => {
    const g = [];
    for (;;) {
      s = s.replace(/^\s+/, "");
      const t = readNode();
      if (!t) return null;
      g.push(t);
      s = s.replace(/^\s+/, "");
      if (s.startsWith("&")) { s = s.slice(1); continue; }
      return g;
    }
  };
  const readNode = () => {
    const m = ID_RE.exec(s);
    if (!m) return null;
    const id = m[0];
    s = s.slice(id.length);
    for (const [open, close, shape] of OPENERS) {
      if (!s.startsWith(open)) continue;
      const rest = s.slice(open.length);
      let label;
      let used;
      if (rest.startsWith('"')) {
        const end = rest.indexOf('"', 1);
        if (end < 0) return null;
        label = rest.slice(1, end);
        if (!rest.slice(end + 1).startsWith(close)) return null;
        used = end + 1 + close.length;
      } else {
        const end = rest.indexOf(close);
        if (end < 0) return null;
        label = rest.slice(0, end);
        used = end + close.length;
      }
      s = rest.slice(used);
      return { id, label: cleanLabel(label), shape };
    }
    return { id, label: null, shape: null };
  };
  const first = readGroup();
  if (!first) return null;
  groups.push(first);
  for (;;) {
    s = s.replace(/^\s+/, "");
    if (!s) break;
    const m = EDGE_RE.exec(s);
    if (!m) return null;
    s = s.slice(m[0].length);
    const pointed = !!m[5];
    const head = m[1] && pointed ? "both" : pointed ? "end" : "none";
    const style = m[4] ? "dashed" : "solid";
    let label;
    const lm = /^\s*\|([^|]*)\|/.exec(s);
    if (lm) { label = cleanLabel(lm[1]); s = s.slice(lm[0].length); }
    const g = readGroup();
    if (!g) return null;
    edges.push({ head, style, label });
    groups.push(g);
  }
  return { groups, edges };
}

// Mermaid's line breaks become real ones; markup and stray quotes go.
function cleanLabel(t) {
  return String(t).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/^"|"$/g, "").replace(/[ \t]+/g, " ").trim();
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** A label broken into lines of about `max` characters, at spaces. */
export function wrapLabel(label, max = 22) {
  const lines = [];
  for (const para of String(label || "").split("\n")) {
    let cur = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (cur && (cur + " " + word).length > max) { lines.push(cur); cur = word; }
      else cur = cur ? `${cur} ${word}` : word;
    }
    lines.push(cur);
  }
  return lines.filter((l, i) => l || i === 0);
}

/** How big a node is drawn: wide enough for its longest line, tall enough for its lines. */
export function nodeSize(n) {
  const lines = wrapLabel(n.label);
  const longest = Math.max(...lines.map((l) => l.length), 1);
  let w = clamp(Math.round(longest * 7.6 + 32), 80, 220);
  let h = 22 + lines.length * 18;
  if (n.shape === "diamond") { w = Math.round(w * 1.35); h = Math.round(h * 1.5); }
  if (n.shape === "circle") { w = h = Math.max(w, h); }
  if (n.shape === "database") h += 14;
  return { w, h, lines };
}

/**
 * Where each node goes: layers along the diagram's direction (a node sits one layer past
 * everything that points to it), ordered within a layer to keep lines from crossing, then
 * centred. Cycles are broken where the walk first meets them, as Mermaid does.
 */
export function layoutFlowchart(graph, { gapMain = 64, gapCross = 36 } = {}) {
  const nodes = graph?.nodes || [];
  const ids = nodes.map((n) => n.id);
  const size = Object.fromEntries(nodes.map((n) => [n.id, nodeSize(n)]));
  const out = new Map(ids.map((id) => [id, []]));
  for (const e of graph?.edges || []) if (out.has(e.from) && out.has(e.to) && e.from !== e.to) out.get(e.from).push(e.to);
  // Break cycles: a depth-first walk keeps the edges that go forward.
  const state = new Map();
  const forward = new Map(ids.map((id) => [id, []]));
  const visit = (v) => {
    state.set(v, 1);
    for (const w of out.get(v)) {
      if (state.get(w) === 1) continue; // back edge: drawn, but not used for layers
      forward.get(v).push(w);
      if (!state.get(w)) visit(w);
    }
    state.set(v, 2);
  };
  for (const id of ids) if (!state.get(id)) visit(id);
  // Longest-path layers.
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const id of ids) for (const w of forward.get(id)) indeg.set(w, indeg.get(w) + 1);
  const layer = new Map(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => !indeg.get(id));
  while (queue.length) {
    const v = queue.shift();
    for (const w of forward.get(v)) {
      layer.set(w, Math.max(layer.get(w), layer.get(v) + 1));
      indeg.set(w, indeg.get(w) - 1);
      if (!indeg.get(w)) queue.push(w);
    }
  }
  const layers = [];
  for (const id of ids) (layers[layer.get(id)] ||= []).push(id);
  // Order within layers: a few barycentre sweeps down and up.
  const preds = new Map(ids.map((id) => [id, []]));
  for (const id of ids) for (const w of forward.get(id)) preds.get(w).push(id);
  const pos = new Map();
  const index = () => layers.forEach((L) => L.forEach((id, i) => pos.set(id, i)));
  index();
  const bary = (id, nbrs) => (nbrs.length ? nbrs.reduce((s, n) => s + pos.get(n), 0) / nbrs.length : pos.get(id));
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    const order = down ? layers.map((_, i) => i) : layers.map((_, i) => layers.length - 1 - i);
    for (const li of order.slice(1)) {
      const L = layers[li];
      const key = new Map(L.map((id) => [id, bary(id, down ? preds.get(id) : forward.get(id))]));
      L.sort((a, b) => key.get(a) - key.get(b) || pos.get(a) - pos.get(b));
      L.forEach((id, i) => pos.set(id, i));
    }
  }
  // Coordinates: along = the direction of flow, across = within a layer.
  const horizontal = graph?.dir === "LR" || graph?.dir === "RL";
  const along = (id) => (horizontal ? size[id].w : size[id].h);
  const across = (id) => (horizontal ? size[id].h : size[id].w);
  const layerAlong = layers.map((L) => Math.max(...L.map(along)));
  const layerAcross = layers.map((L) => L.reduce((s, id) => s + across(id), 0) + gapCross * (L.length - 1));
  const widest = Math.max(0, ...layerAcross);
  const placed = {};
  let a = 0;
  layers.forEach((L, li) => {
    let c = (widest - layerAcross[li]) / 2;
    for (const id of L) {
      const ca = a + (layerAlong[li] - along(id)) / 2;
      placed[id] = horizontal ? { x: ca, y: c, w: size[id].w, h: size[id].h } : { x: c, y: ca, w: size[id].w, h: size[id].h };
      c += across(id) + gapCross;
    }
    a += layerAlong[li] + gapMain;
  });
  const total = Math.max(0, a - gapMain);
  let W = horizontal ? total : widest;
  let H = horizontal ? widest : total;
  // Bottom-to-top and right-to-left are the same drawing, mirrored.
  if (graph?.dir === "BT") for (const p of Object.values(placed)) p.y = H - p.y - p.h;
  if (graph?.dir === "RL") for (const p of Object.values(placed)) p.x = W - p.x - p.w;
  const r = (n) => Math.round(n);
  for (const p of Object.values(placed)) { p.x = r(p.x); p.y = r(p.y); }
  W = r(W); H = r(H);
  return { nodes: placed, w: W, h: H, lines: Object.fromEntries(ids.map((id) => [id, size[id].lines])) };
}

/**
 * What a diagram becomes when you explode it: one note per node, laid out as drawn and
 * placed at `origin` (inside a frame `pad` units in), and one arrow per edge — written in
 * terms of node ids, which the caller turns into pin ids.
 */
export function explodeSpec(graph, { origin = { x: 0, y: 0 }, pad = 48, scale = 1.25, minW = 140, minH = 64, title = "Diagram" } = {}) {
  const lay = layoutFlowchart(graph, { gapMain: 72, gapCross: 44 });
  const head = 34; // room for the frame's name
  const pins = graph.nodes.map((n) => {
    const p = lay.nodes[n.id];
    const w = Math.max(minW, Math.round(p.w * scale));
    const h = Math.max(minH, Math.round(p.h * scale));
    return {
      node: n.id,
      title: n.label.split("\n")[0].slice(0, 80) || n.id,
      text: n.label.includes("\n") ? n.label.split("\n").slice(1).join("\n") : "",
      x: Math.round(origin.x + pad + p.x * scale + (p.w * scale - w) / 2),
      y: Math.round(origin.y + pad + head + p.y * scale + (p.h * scale - h) / 2),
      w, h,
    };
  });
  const x1 = Math.max(origin.x + 300, ...pins.map((p) => p.x + p.w)) + pad;
  const y1 = Math.max(origin.y + 200, ...pins.map((p) => p.y + p.h)) + pad;
  const seen = new Set();
  const arrows = graph.edges.filter((e) => {
    const k = `${e.from}>${e.to}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).map((e) => ({ from: e.from, to: e.to, label: e.label, head: e.head, style: e.style }));
  return {
    frame: { title, x: Math.round(origin.x), y: Math.round(origin.y), w: Math.round(x1 - origin.x), h: Math.round(y1 - origin.y) },
    pins,
    arrows,
  };
}

const quoteText = (t) => `"${String(t || "").replace(/"/g, "'").replace(/\n/g, "<br/>").trim()}"`;

/**
 * Pins and the arrows between them, written back as a Mermaid flowchart. Node ids are
 * short and stable (n1, n2… in the order given); text is quoted so any words survive.
 * The direction follows the pins' spread unless one is given.
 */
export function toMermaid(items, arrows = [], { dir } = {}) {
  const list = items.filter(Boolean);
  const id = new Map(list.map((p, i) => [p.id, `n${i + 1}`]));
  let d = dir;
  if (!DIRECTIONS.includes(d)) {
    const xs = list.map((p) => p.x + (p.w || 0) / 2);
    const ys = list.map((p) => p.y + (p.h || 0) / 2);
    const spread = (v) => (v.length ? Math.max(...v) - Math.min(...v) : 0);
    d = spread(xs) > spread(ys) * 1.2 ? "LR" : "TD";
  }
  const lines = [`flowchart ${d}`];
  for (const p of list) lines.push(`  ${id.get(p.id)}[${quoteText(p.label ?? p.title ?? "")}]`);
  for (const a of arrows) {
    if (!id.has(a.from) || !id.has(a.to)) continue;
    const dashed = a.style === "dashed";
    const op = a.head === "both" ? (dashed ? "<-.->" : "<-->") : a.head === "none" ? (dashed ? "-.-" : "---") : dashed ? "-.->" : "-->";
    const label = a.label ? `|${String(a.label).replace(/\|/g, "/")}|` : "";
    lines.push(`  ${id.get(a.from)} ${op}${label} ${id.get(a.to)}`);
  }
  return lines.join("\n");
}
