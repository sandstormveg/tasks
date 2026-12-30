// Public tasks live in this same repo (readable with no auth — works anywhere,
// including embeds like Notion, since it never touches localStorage to read).
// Private tasks live in a separate repo and always need a token, to view or edit.
const PUBLIC_REPO = "sandstormveg/tasks";
const PRIVATE_REPO = "sandstormveg/tasks-data";
const apiBase = (repo) => `https://api.github.com/repos/${repo}/contents`;

const state = {
  tasks: [], history: [], categories: {}, pendingNoteEdit: null, newTaskVisibility: "public", newTaskAssist: false,
  selectedAssistKey: null, publicLoaded: false, privateLoaded: false,
  // Drive the Active tab's categories/tasks/detail drill-down columns. "__all__" is the
  // sentinel for the "All tasks" rail item (never a real category name).
  selectedCategory: "__all__", selectedActiveTaskKey: null,
  // How "All tasks" is ordered: see SORTS.
  sortMode: "manual",
  // The sha of tasks.json/history.json as last seen from the API, per repo — used to
  // detect a lost-update race (see saveTasks/saveHistory below): a fresh sha fetched
  // right before writing only stops GitHub rejecting the PUT, it does NOT mean the
  // content we're about to overwrite with (built from in-memory state) still matches
  // what's actually on GitHub. Comparing against the sha from our last load catches
  // "someone else committed since I loaded this page" instead of silently clobbering it.
  shas: { public: { tasks: null, history: null }, private: { tasks: null, history: null } },
  // Connection + sync (see "offline support + sync"). dataLoaded: something is on screen,
  // from GitHub or the saved copy. savedAt: set while showing the saved copy. staleView:
  // a background refresh found changes but held them back from under a draft.
  offline: false, probing: false, syncing: false, syncError: null, tokenRejected: false, justSynced: 0,
  dataLoaded: false, savedAt: null, staleView: false,
};

// Remembers which tab/category/task you were looking at, so a refresh picks
// back up there instead of resetting to the Active tab's "All tasks" list —
// a per-device display preference, same idea as the collapsed/expanded sets
// below, never synced to GitHub.
const uiStateKey = "tasks_ui_state";
function saveUiState() {
  try {
    localStorage.setItem(uiStateKey, JSON.stringify({
      tab: currentTab,
      selectedCategory: state.selectedCategory,
      selectedActiveTaskKey: state.selectedActiveTaskKey,
      selectedAssistKey: state.selectedAssistKey,
      sortMode: state.sortMode,
    }));
  } catch {
    // localStorage unavailable/full — last-viewed state just won't survive reload.
  }
}
function loadUiState() {
  try {
    return JSON.parse(localStorage.getItem(uiStateKey)) || {};
  } catch {
    return {};
  }
}

const el = (sel) => document.querySelector(sel);
const tokenKey = "tasks_gh_token";
// The ⚔ Guild's quest flare: a badge on tasks that are accepted quests, fed by
// quests/index.json in tasks-data (written by the Guild app). On unless turned off.
const questFlareKey = "tasks_quest_flare";
const questNominateKey = "tasks_quest_nominate";
const questNominateOn = () => localStorage.getItem(questNominateKey) !== "off";

// Marks a task for the ⚔ Guild: on its next sync the Guild files it as a request for the
// guild master, linked to this task. Withdrawing only clears the mark here.
// "Nudge me / priority": a flag asking agents (the director's suggestions, the guild master)
// to keep finding gentle ways in to a task that's hard to start. Also sorts it first under
// Sort by › Priority.
async function toggleNudge(task) {
  const on = !task.nudge;
  try {
    await saveOrQueue(makeOp("fields", task._repo, { taskId: task.id, fields: { nudge: on ? true : null }, label: `${on ? "Nudge me" : "Stop nudging"}: ${task.title}` }));
    if (on) task.nudge = true; else delete task.nudge;
    showToast({ message: on ? `🔔 Agents will keep looking for small, kind ways in to "${task.title}".` : `Stopped nudging for "${task.title}".`, duration: 5000 });
    renderActiveTasksColumn();
  } catch (err) {
    showToast({ message: `Couldn't save: ${err.message}`, duration: 5000 });
  }
}

async function nominateAsQuest(task) {
  if (!requireToken()) return;
  const on = !task.questNominated;
  try {
    await saveOrQueue(makeOp("fields", task._repo, { taskId: task.id, fields: { questNominated: on ? true : null }, label: `${on ? "Nominate" : "Withdraw"} as a quest: ${task.title}` }));
    if (on) task.questNominated = true; else delete task.questNominated;
    showToast({ message: on ? `⚔ Nominated "${task.title}". The Guild will pass it to the guild master.` : `Withdrew the quest nomination for "${task.title}".`, duration: 5000 });
  } catch (err) {
    alert(`Couldn't save: ${err.message}`);
  }
}
const questFlareOn = () => localStorage.getItem(questFlareKey) !== "off";
const QUEST_DIFFICULTY = { trivial: "Trivial", easy: "Easy", normal: "Normal", hard: "Hard", epic: "Epic" };
// Falls back to the Guild's own token (same site, set in the Guild's Settings), so a task link
// opened inside the phone app can still show private tasks. The Guild reads ours the same way.
const guildToken = () => { try { return JSON.parse(localStorage.getItem("adventurer:secrets") || "{}").githubToken || ""; } catch { return ""; } };
const getToken = () => localStorage.getItem(tokenKey) || guildToken();

// A Set that persists to localStorage on every change — drop-in for the plain Sets
// that track collapsed/expanded UI state (categories, subtasks, note details), so
// tidying things up survives a page reload instead of resetting every time. Scoped
// to this browser/device on purpose (it's a display preference, not shared task
// data) — only .has/.add/.delete are implemented since that's all callers use.
function persistentSet(storageKey) {
  let items;
  try {
    items = new Set(JSON.parse(localStorage.getItem(storageKey) || "[]"));
  } catch {
    items = new Set();
  }
  const persist = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...items]));
    } catch {
      // localStorage unavailable/full — collapse state just won't survive reload.
    }
  };
  return {
    has: (v) => items.has(v),
    add: (v) => { items.add(v); persist(); },
    delete: (v) => { items.delete(v); persist(); },
  };
}

// ---------- data loading ----------
// Public data has two possible sources and they are NOT equally fresh:
// the files served by GitHub Pages lag a push by a minute or two (rebuild + CDN),
// while the API returns the repo's actual current state. Reading public from Pages
// while reading private from the API made moved tasks briefly vanish from the UI,
// so prefer the API whenever we have a token and keep Pages as the no-token path.
// Categories (and their parent/child nesting) live only in the public repo — which
// category a task sits in isn't sensitive even when the task itself is private, and
// keeping one shared hierarchy means a private task's category can still nest under a
// public one without needing to duplicate the structure across both repos.
async function loadPublicData() {
  if (getToken()) {
    try {
      const [t, h, c] = await Promise.all([
        readFresh("public", "tasks"),
        readFresh("public", "history"),
        ghGetFile(PUBLIC_REPO, "data/categories.json").catch(() => ({ content: '{"categories":{}}' })),
      ]);
      return {
        tasks: JSON.parse(t.content).tasks || [],
        history: JSON.parse(h.content).entries || [],
        categories: JSON.parse(c.content).categories || {},
        tasksSha: t.sha,
        historySha: h.sha,
        authoritative: true,
      };
    } catch (err) {
      console.warn("Public API read failed, falling back to published files:", err.message);
    }
  }
  let failed = false;
  const [t, h, c] = await Promise.all([
    fetch(`data/tasks.json?t=${Date.now()}`)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .catch(() => { failed = true; return { tasks: [] }; }),
    fetch(`data/history.json?t=${Date.now()}`).then((r) => r.json()).catch(() => ({ entries: [] })),
    fetch(`data/categories.json?t=${Date.now()}`).then((r) => r.json()).catch(() => ({ categories: {} })),
  ]);
  return { tasks: t.tasks || [], history: h.entries || [], categories: c.categories || {}, authoritative: false, failed };
}

// `quiet` is for background refreshes (coming back to the page, reconnecting): it only
// re-renders when something actually changed, and never under a half-typed note.
async function loadData({ quiet = false, tries = 0 } = {}) {
  // Opening the page: draw this device's saved copy straight away, then swap in what GitHub
  // says. Private tasks in that copy are only for someone who still has a token here.
  if (!state.dataLoaded && restoreSnapshot()) {
    if (!getToken()) {
      state.tasks = state.tasks.filter((t) => t._repo !== "private");
      state.history = state.history.filter((h) => h._repo !== "private");
    }
    state.dataLoaded = true;
    applyOutbox();
    renderAfterLoad();
    openLinkedTask();
    quiet = true;
  }
  const writesBefore = writes;
  const privateRead = getToken()
    ? Promise.all([readFresh("private", "tasks"), readFresh("private", "history")]).then((files) => ({ files }), (err) => ({ err }))
    : null;
  const pub = await loadPublicData();
  if (pub.failed) {
    markOffline();
    renderSyncStatus();
    return;
  }
  let tasks = pub.tasks.map((t) => ({ ...t, _repo: "public" }));
  let history = pub.history.map((e) => ({ ...e, _repo: "public" }));
  const categories = pub.categories;
  let publicLoaded = pub.authoritative;
  let privateLoaded = false;
  const shas = { public: { tasks: pub.tasksSha || null, history: pub.historySha || null }, private: { tasks: null, history: null } };

  let questFlare = {};
  if (getToken()) {
    const questIndex = questFlareOn() ? ghGetFile(PRIVATE_REPO, "quests/index.json").catch(() => null) : null;
    try {
      const { files, err } = privateRead ? await privateRead : { err: new Error("the token was only just added") };
      if (err) throw err;
      const [privT, privH] = files;
      tasks = tasks.concat((JSON.parse(privT.content).tasks || []).map((t) => ({ ...t, _repo: "private" })));
      history = history.concat((JSON.parse(privH.content).entries || []).map((e) => ({ ...e, _repo: "private" })));
      privateLoaded = true;
      shas.private.tasks = privT.sha;
      shas.private.history = privH.sha;
    } catch (err) {
      console.warn("Couldn't load private tasks:", err.message);
    }
    try {
      const idx = await questIndex;
      for (const q of idx ? JSON.parse(idx.content).quests || [] : []) {
        for (const id of q.taskIds || []) questFlare[id] = { title: String(q.title || ""), difficulty: QUEST_DIFFICULTY[q.difficulty] ? q.difficulty : "normal", xp: Number(q.xp) || 0 };
      }
    } catch (err) {
      console.warn("Couldn't read the quest index:", err.message);
    }
  }

  // A change saved while these were on their way: some of them may be from before it, and
  // using them would bring back a task you just ticked. Read again.
  if (writes !== writesBefore) {
    if (tries < 3) return loadData({ quiet, tries: tries + 1 });
    setTimeout(() => loadData({ quiet: true }), 5000);
    return;
  }

  // Reading Pages without a token never goes through ghFetch, so a load that worked is
  // what says we're back online. This load is the resync, so don't start another.
  markOnline({ resync: false });
  const before = viewFingerprint();
  const { tasks: shownTasks, history: shownHistory } = state;
  Object.assign(state, { tasks, history, categories, questFlare, publicLoaded, privateLoaded, shas, dataLoaded: true, savedAt: null });
  if (!getToken() || (publicLoaded && privateLoaded)) saveSnapshot();
  applyOutbox();
  if (!quiet || viewFingerprint() !== before) renderWhenSafe(quiet);
  else {
    // Nothing new: keep the very objects the cards on screen are holding.
    Object.assign(state, { tasks: shownTasks, history: shownHistory });
    renderSyncStatus();
  }
  if (!state.syncError) scheduleFlush(0);
  openLinkedTask();
}

// ---------- task links ----------
// #task=<id> opens that task: the phone widget and "Copy link" use it. A private task
// only opens for someone signed in who can see it.
const taskLinkUrl = (task) => `${location.origin}${location.pathname}#task=${encodeURIComponent(task.id)}`;
function openLinkedTask() {
  const m = location.hash.match(/^#task=([^&]+)/);
  if (!m || !state.dataLoaded) return;
  const id = decodeURIComponent(m[1]);
  const task = state.tasks.find((t) => t.id === id);
  if (!task && getToken() && !state.privateLoaded) return; // private list not in yet: wait for it
  window.history.replaceState(null, "", location.pathname + location.search);
  if (!task) {
    showToast({ message: getToken() ? "That task isn't on the list any more. It may be done." : "That task may be private. Add your token in Settings to see it." });
    return;
  }
  switchToTab("active");
  state.selectedCategory = task.category;
  selectActiveTask(task);
  applyDefaultCategory();
  requestAnimationFrame(() => document.querySelector(`.task-card[data-task-key="${CSS.escape(taskKey(task))}"]`)?.scrollIntoView({ block: "center" }));
}
window.addEventListener("hashchange", openLinkedTask);

function renderAfterLoad() {
  state.staleView = false;
  renderActive();
  renderTree();
  renderCategoryOptions();
  renderAssistList();
  renderAssistDetail();
  renderAssistTabCount();
  renderSyncStatus();
}

function viewFingerprint() {
  return JSON.stringify([state.tasks, state.history, state.categories, state.questFlare]);
}

// A background refresh re-renders the lists and the open task, which would wipe a note
// you're halfway through typing. If one is open, hold the new data back and offer it in
// the status bar instead.
function hasDraftInput() {
  return [...document.querySelectorAll("#active-view input, #active-view textarea, #assist-view input, #assist-view textarea")]
    .filter((f) => !f.closest("#add-form") && f.id !== "task-search" && !["checkbox", "radio", "hidden", "button", "submit"].includes(f.type))
    .some((f) => f === document.activeElement || (f.type === "file" ? f.files.length > 0 : f.value.trim() !== ""));
}

function renderWhenSafe(quiet) {
  if (quiet && hasDraftInput()) {
    state.staleView = true;
    renderSyncStatus();
    return;
  }
  renderAfterLoad();
}

// ---------- offline support + sync ----------
// Online or offline is simply whether the last request reached GitHub. navigator.onLine and
// the online/offline events are only hints: phones often never fire "online", and patchy
// data can claim to be online while every request fails. So any request that can't connect
// marks us offline, any that gets an answer marks us online again, and while offline a cheap
// probe retries with backoff and whenever the page comes back into view.
//
// Reading: every complete online load (and every save after it) leaves a copy in
// localStorage (this device only, never synced anywhere). Opening the page draws that copy at
// once, then refreshes it from GitHub; with no connection the copy is all there is. It can be
// days old, so whole-list writes (category renames) are refused until a fresh load: rebuilding
// a list from it could overwrite newer work.
//
// Writing: every change to a task or history entry is an op in an outbox, kept on this device.
// It shows on screen straight away and reaches GitHub about a second later, in the background,
// so nothing on the page waits for GitHub. Changes made close together go in one read and one
// write. An op is applied to a freshly fetched file, by task/note id, never by rebuilding a
// whole list, so it can't clobber anything that changed elsewhere meanwhile, and applying one
// twice is harmless. Offline, the very same ops simply wait longer: one save path either way.
const snapshotKey = "tasks_offline_snapshot";
// The name predates ops other than adding a task; adds queued back then ({ visibility, task })
// still read fine.
const outboxKey = "tasks_pending_adds";
const SAVE_PAUSE = 700; // a short pause, so a few quick ticks are saved together
const SAVE_LATEST = 3000; // but never held back longer than this

function saveSnapshot() {
  // While ops are waiting, state includes their local effects; the copy should stay the last
  // state GitHub confirmed, so discarding an op offline can fall back to it.
  if (getOutbox().length) return;
  try {
    localStorage.setItem(snapshotKey, JSON.stringify({
      savedAt: Date.now(),
      tasks: state.tasks,
      history: state.history,
      categories: state.categories,
    }));
  } catch {
    // Storage full or unavailable: offline reading just won't be available.
  }
}

function saveSnapshotAfterWrite() {
  if (state.publicLoaded && state.privateLoaded) saveSnapshot();
}

function restoreSnapshot() {
  try {
    const snap = JSON.parse(localStorage.getItem(snapshotKey) || "null");
    if (!snap || !Array.isArray(snap.tasks)) return false;
    state.tasks = snap.tasks;
    state.history = snap.history || [];
    state.categories = snap.categories || {};
    // Never a basis for whole-list writes; see the comment above.
    state.publicLoaded = false;
    state.privateLoaded = false;
    state.savedAt = snap.savedAt;
    return true;
  } catch {
    return false;
  }
}

function getOutbox() {
  try {
    const list = JSON.parse(localStorage.getItem(outboxKey) || "[]");
    return Array.isArray(list) ? list.filter((op) => op && (op.kind || op.task)).map(normalizeOp) : [];
  } catch {
    return [];
  }
}

function setOutbox(list) {
  try {
    localStorage.setItem(outboxKey, JSON.stringify(list));
    return true;
  } catch {
    // Storage is full. The saved copy is only a convenience; an unsaved change isn't.
    try {
      localStorage.removeItem(snapshotKey);
      localStorage.setItem(outboxKey, JSON.stringify(list));
      return true;
    } catch {
      return false;
    }
  }
}

function normalizeOp(op) {
  if (op.kind) return op;
  return { id: `add-${op.task.id}`, kind: "add", visibility: op.visibility, task: op.task, label: `Add task: ${op.task.title}`, queuedAt: Date.now() };
}

function makeOp(kind, visibility, fields) {
  return { id: `${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind, visibility, queuedAt: Date.now(), ...fields };
}

// null in `fields` removes that field (e.g. un-nesting a subtask drops parentId).
function withFields(t, fields) {
  const out = { ...t, ...fields };
  Object.keys(fields).forEach((k) => fields[k] === null && delete out[k]);
  return out;
}

// Notes merge by id: ours replace theirs, deleted ids go, and notes added elsewhere stay.
// `before` puts a note back where it was (undoing a delete).
function mergeNotes(list, upserts, deletes, before) {
  const ours = new Map(upserts.map((n) => [n.id, n]));
  const kept = list.filter((n) => !deletes.includes(n.id)).map((n) => ours.get(n.id) || n);
  return insertBefore(kept, upserts.filter((n) => !kept.some((k) => k.id === n.id)), before);
}

function insertBefore(list, items, beforeId) {
  const at = beforeId ? list.findIndex((x) => x.id === beforeId) : -1;
  return at < 0 ? [...list, ...items] : [...list.slice(0, at), ...items, ...list.slice(at)];
}

// Also drops the legacy scratchpad fields (see saveNoteItems).
function withNotes(t, op) {
  const { scratchpad, scratchpadUpdated, ...rest } = t;
  return { ...rest, noteItems: mergeNotes(noteItems(t), op.upserts, op.deletes, op.before) };
}

const HISTORY_OPS = new Set(["complete", "historyNote", "historyFields", "historyAdd", "historyDelete"]);
const TASK_OPS = new Set(["add", "complete", "fields", "notes", "claudeNotes", "move", "delete"]);

// Applies one op to a repo's lists, whether those are what's on screen or a file just read from
// GitHub. Applying the same op twice changes nothing more. `gone`: the task or entry it's about
// no longer exists (completed or deleted elsewhere), so there was nothing to apply it to.
function applyOp(op, { tasks, history }) {
  const onTask = (change) => ({ history, tasks: tasks.map((t) => (t.id === op.taskId ? change(t) : t)), gone: !tasks.some((t) => t.id === op.taskId) });
  const onEntry = (fields) => ({ tasks, history: history.map((h) => (h.id === op.entryId ? { ...h, ...fields } : h)), gone: !history.some((h) => h.id === op.entryId) });
  switch (op.kind) {
    case "add": {
      const there = tasks.some((t) => t.id === op.task.id);
      if (there && !op.replace) return { tasks, history };
      if (there) return { history, tasks: tasks.map((t) => (t.id === op.task.id ? op.task : t)) };
      return { history, tasks: insertBefore(tasks, [op.task], op.before) };
    }
    case "complete":
      return {
        tasks: tasks.filter((t) => t.id !== op.taskId),
        history: history.some((h) => h.id === op.entry.id) ? history : [...history, op.entry],
      };
    case "fields":
      return onTask((t) => withFields(t, op.fields));
    case "notes":
      return onTask((t) => withNotes(t, op));
    case "claudeNotes":
      return onTask((t) => ({ ...t, claudeNotes: mergeNotes(claudeNoteItems(t), op.upserts, op.deletes, op.before) }));
    case "move": {
      const task = tasks.find((t) => t.id === op.taskId);
      if (!task || !tasks.some((t) => t.id === op.before)) return { tasks, history };
      return { history, tasks: insertBefore(tasks.filter((t) => t !== task), [task], op.before) };
    }
    case "delete":
      return { history, tasks: tasks.filter((t) => t.id !== op.taskId) };
    case "historyNote":
      return onEntry({ note: op.note });
    case "historyFields":
      return onEntry(op.fields);
    case "historyAdd":
      return { tasks, history: history.some((h) => h.id === op.entry.id) ? history : [...history, op.entry] };
    case "historyDelete":
      return { tasks, history: history.filter((h) => h.id !== op.entryId) };
    default:
      throw new Error(`Unknown change type "${op.kind}"`);
  }
}

// The two repos' lists sit in one on screen, public first. Anything an op leaves alone stays
// the same object, since cards on screen hold on to theirs.
function putRepoList(which, visibility, list) {
  const others = state[which].filter((x) => x._repo !== visibility);
  state[which] = visibility === "public" ? [...list, ...others] : [...others, ...list];
}

function applyOpLocally(op) {
  const shown = new Map();
  const mine = (which) => state[which].filter((x) => x._repo === op.visibility).map((x) => {
    const raw = stripRepo(x);
    shown.set(raw, x);
    return raw;
  });
  const before = { tasks: mine("tasks"), history: mine("history") };
  let after;
  try {
    after = applyOp(op, before);
  } catch {
    return; // from a newer version of this page; the save reports it
  }
  for (const which of ["tasks", "history"]) {
    if (after[which] !== before[which]) putRepoList(which, op.visibility, after[which].map((x) => shown.get(x) || { ...x, _repo: op.visibility }));
  }
}

function applyOutbox() {
  getOutbox().forEach(applyOpLocally);
}

// Keys of tasks with a change stuck waiting, so their cards can say so. A save that's simply
// on its way isn't worth a badge.
function waitingTaskKeys() {
  if (!state.offline && !state.syncError) return new Set();
  return new Set(getOutbox().map((op) => `${op.visibility}::${op.kind === "add" ? op.task.id : op.taskId}`));
}

// Reads one of a repo's two lists. GitHub can answer with the version from just before our own
// last save for a moment, which would undo it on screen, so one of those is read again.
const replacedShas = { "public/tasks": new Set(), "public/history": new Set(), "private/tasks": new Set(), "private/history": new Set() };
let writes = 0; // counts saves, so a load can tell one happened while it was reading

async function readFresh(visibility, file) {
  const old = replacedShas[`${visibility}/${file}`];
  for (let i = 1; ; i++) {
    const current = await ghGetFile(repoFor(visibility), `data/${file}.json`);
    if (!old.has(current.sha)) return current;
    if (i === 4) {
      old.delete(current.sha); // someone really did put it back the way it was
      return current;
    }
    await pause(400 * i);
  }
}

async function writeList(visibility, file, list, sha, message) {
  const content = file === "tasks" ? { tasks: list } : { entries: list };
  const newSha = await ghPutFile(repoFor(visibility), `data/${file}.json`, content, sha, message);
  const old = replacedShas[`${visibility}/${file}`];
  old.add(sha);
  old.delete(newSha);
  writes++;
  return newSha;
}

// Saves a batch of waiting ops for one repo: read each file once, apply them all, write each
// file once. History goes first, so a completion that fails halfway leaves the task on the list
// to try again rather than gone with no record. Returns the ops that had nothing to apply to,
// and whether the screen now differs from what was showing (someone else's changes came along).
async function saveBatch(ops) {
  const visibility = ops[0].visibility;
  const read = async (file, wanted) => {
    if (!wanted) return null;
    const { sha, content } = await readFresh(visibility, file);
    const data = JSON.parse(content);
    return { sha, list: file === "tasks" ? data.tasks : data.entries };
  };
  const files = {};
  [files.history, files.tasks] = await Promise.all([
    read("history", ops.some((o) => HISTORY_OPS.has(o.kind))),
    read("tasks", ops.some((o) => TASK_OPS.has(o.kind))),
  ]);
  let lists = { tasks: files.tasks?.list || [], history: files.history?.list || [] };
  const gone = [];
  for (const op of ops) {
    const next = applyOp(op, lists);
    if (next.gone) gone.push(op);
    lists = { tasks: next.tasks, history: next.history };
  }
  for (const file of ["history", "tasks"]) {
    if (!files[file] || JSON.stringify(lists[file]) === JSON.stringify(files[file].list)) continue;
    const labels = ops.filter((o) => (file === "tasks" ? TASK_OPS : HISTORY_OPS).has(o.kind))
      .map((o) => (file === "history" && o.kind === "complete" ? `Log history: ${o.entry.title}` : o.label));
    const message = labels.length === 1 ? labels[0] : `${labels.length} changes: ${labels.join("; ")}`.slice(0, 200);
    files[file].sha = await writeList(visibility, file, lists[file], files[file].sha, message);
  }

  // From here nothing waits, so the outbox, the screen and the saved copy change together.
  // Ops still waiting are laid back on top of what GitHub has.
  const shown = { tasks: state.tasks, history: state.history };
  const before = viewFingerprint();
  const saved = new Set(ops.map((o) => o.id));
  setOutbox(getOutbox().filter((o) => !saved.has(o.id)));
  for (const file of ["history", "tasks"]) {
    if (!files[file]) continue;
    state.shas[visibility][file] = files[file].sha;
    putRepoList(file, visibility, lists[file].map((x) => ({ ...x, _repo: visibility })));
  }
  applyOutbox();
  saveSnapshotAfterWrite();
  const changed = viewFingerprint() !== before;
  if (!changed) Object.assign(state, shown);
  return { gone, changed };
}

function reportGone(op) {
  if (["notes", "claudeNotes"].includes(op.kind) && !op.upserts.length) return; // removing a note that's already gone
  const lost = op.kind === "notes" ? op.upserts.map((n) => n.text).filter(Boolean).join(" / ") : op.kind === "historyNote" ? op.note : "";
  showToast({
    message: `"${op.label}" wasn't applied: that task was completed or deleted elsewhere.${lost ? ` Your text: ${lost}` : ""}`,
    duration: lost ? 30000 : 9000,
  });
}

// The one way a change is saved: kept on this device and shown at once, then sent to GitHub in
// the background. Resolves to "saved" (on its way) or "queued" (offline, so it waits). Takes one
// op, or several that belong together.
async function saveOrQueue(ops) {
  const list = [ops].flat();
  if (!getToken()) throw new Error("add a GitHub token in Settings (⚙) first.");
  if (!setOutbox([...getOutbox(), ...list])) throw new Error("This device's storage is full, so the change couldn't be kept.");
  list.forEach(applyOpLocally);
  scheduleFlush();
  renderSyncStatus();
  return state.offline ? "queued" : "saved";
}

// Takes back an op that's still in its undo window, or, if it has already gone to GitHub, sends
// `opposite` to put things back.
function undoOp(op, opposite) {
  const waiting = getOutbox();
  if (!inFlight.has(op.id) && waiting.some((o) => o.id === op.id)) {
    setOutbox(waiting.filter((o) => o.id !== op.id));
    applyOpLocally(opposite);
    renderSyncStatus();
  } else {
    saveOrQueue(opposite).catch((err) => showToast({ message: `Couldn't undo: ${err.message}`, duration: 9000 }));
  }
}

const isHeld = (op) => op.hold > Date.now(); // still inside its undo window

let flushTimer = null;
function scheduleFlush(wait = SAVE_PAUSE) {
  clearTimeout(flushTimer);
  const ops = getOutbox();
  if (state.offline || !ops.length) return;
  const ready = ops.filter((o) => !isHeld(o));
  const ms = ready.length
    ? Math.min(wait, Math.max(0, ready[0].queuedAt + SAVE_LATEST - Date.now()))
    : Math.min(...ops.map((o) => o.hold)) - Date.now() + 50;
  flushTimer = setTimeout(flushOutbox, ms);
}

// One saver at a time, across every open tab of this site: they share the outbox.
const exclusive = async (fn) => (navigator.locks ? navigator.locks.request("tasks-save", fn) : fn());

let flushing = null;
function flushOutbox() {
  if (!flushing) flushing = exclusive(runOutbox).finally(() => { flushing = null; });
  return flushing;
}

// The next ops that can go in one save: all for the same repo, in order. `after` names an op
// (in the other repo) that must be saved first, and nothing behind it may jump the queue.
function nextBatch() {
  const ops = getOutbox();
  const waiting = new Set(ops.map((o) => o.id));
  const ready = ops.filter((o) => !isHeld(o));
  const batch = [];
  for (const op of ready) {
    if (op.visibility !== ready[0].visibility) continue;
    if (op.after && waiting.has(op.after)) break;
    batch.push(op);
  }
  return batch;
}

const RETRY_PAUSES = [400, 1500, 4000];
const inFlight = new Set();

async function saveWithRetries(batch) {
  for (let i = 0; ; i++) {
    try {
      return await saveBatch(batch);
    } catch (err) {
      // 409: someone else wrote between our read and write, or GitHub is a moment behind.
      // 5xx: GitHub hiccup. Reading again and re-applying is safe for both.
      if (err.offline || i >= RETRY_PAUSES.length || !(err.status === 409 || err.status >= 500)) throw err;
      await pause(RETRY_PAUSES[i]);
    }
  }
}

// Saves what's waiting, stopping at the first batch that fails, since later ones may depend on
// it. A lost connection just pauses; any other error is shown and keeps the ops for a retry or
// discard from the status bar.
async function runOutbox() {
  if (!getToken()) return true;
  let batch = nextBatch();
  if (!batch.length) return true;
  state.syncing = true;
  state.syncError = null;
  renderSyncStatus();
  let changed = false;
  let ok = false;
  try {
    for (; batch.length; batch = nextBatch()) {
      batch.forEach((op) => inFlight.add(op.id));
      try {
        const result = await saveWithRetries(batch);
        result.gone.forEach(reportGone);
        changed = changed || result.changed;
      } catch (err) {
        if (!err.offline) {
          // 401: GitHub no longer accepts the token (fine-grained tokens expire). Nothing is
          // wrong with the change itself, so say what to do rather than show the raw error.
          state.tokenRejected = err.status === 401;
          state.syncError = state.tokenRejected
            ? "GitHub didn't accept your token (it may have expired). Your changes are safe on this device; paste a new token in ⚙ and they'll sync."
            : err.message;
          const failed = new Set(batch.map((o) => o.id));
          setOutbox(getOutbox().map((o) => (failed.has(o.id) ? { ...o, error: err.message } : o)));
        }
        return false;
      } finally {
        batch.forEach((op) => inFlight.delete(op.id));
      }
    }
    state.justSynced = Date.now();
    ok = true;
    return true;
  } finally {
    state.syncing = false;
    if (changed) renderWhenSafe(true);
    renderSyncStatus();
    if (ok) scheduleFlush(); // anything whose undo window is still open
  }
}

// Before a write that rebuilds whole lists, everything waiting has to be on GitHub already.
// Only called inside exclusive().
async function settleOutbox() {
  setOutbox(getOutbox().map(({ hold, ...op }) => op));
  if (!(await runOutbox()) || getOutbox().length) throw new Error("your last changes haven't reached GitHub yet. Try again in a moment.");
}

// Back to the last state GitHub confirmed plus whatever is still waiting: after discarding an
// op, its local effect has to go too.
function rebuildView() {
  if (!state.offline) return loadData();
  if (restoreSnapshot()) applyOutbox();
  renderAfterLoad();
}

function discardOp(id) {
  // Anything that was only to happen after it goes too: half of a move would delete the task.
  setOutbox(getOutbox().filter((o) => o.id !== id && o.after !== id));
  state.syncError = null;
  rebuildView();
}

// ---------- connection state ----------
function offlineError(message) {
  return Object.assign(new Error(message || "You're offline, so this didn't reach GitHub."), { offline: true });
}

async function fetchWithTimeout(url, opts = {}, ms = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Every GitHub API call goes through here, so connection state follows what actually
// happened. A request that hangs on a dead connection counts as offline after a while,
// instead of leaving "Saving…" on screen forever.
async function ghFetch(url, opts, ms) {
  let res;
  try {
    res = await fetchWithTimeout(url, opts, ms);
  } catch {
    markOffline();
    throw offlineError();
  }
  markOnline();
  return res;
}

const PROBE_DELAYS = [5000, 10000, 20000, 40000, 60000];
let probeTimer = null;
let probeAttempt = 0;

function markOffline() {
  if (!state.offline) {
    state.offline = true;
    probeAttempt = 0;
    renderSyncStatus();
  }
  scheduleProbe();
}

function markOnline({ resync = true } = {}) {
  if (!state.offline) return;
  state.offline = false;
  clearTimeout(probeTimer);
  probeTimer = null;
  renderSyncStatus();
  if (!resync) return;
  // Send whatever waited, then replace anything read from the saved copy with fresh data.
  setTimeout(async () => {
    await flushOutbox();
    await loadData({ quiet: true });
  }, 0);
}

function scheduleProbe() {
  if (probeTimer) return;
  const delay = PROBE_DELAYS[Math.min(probeAttempt++, PROBE_DELAYS.length - 1)];
  probeTimer = setTimeout(() => {
    probeTimer = null;
    // A hidden page waits for visibilitychange instead of polling in the background.
    if (!document.hidden) probe();
  }, delay);
}

async function probe() {
  clearTimeout(probeTimer);
  probeTimer = null;
  if (state.probing) return;
  state.probing = true;
  renderSyncStatus();
  let reached = false;
  try {
    // rate_limit doesn't count against the rate limit. Without a token, Pages is all we read.
    await fetchWithTimeout(getToken() ? "https://api.github.com/rate_limit" : `data/categories.json?t=${Date.now()}`, { cache: "no-store" }, 8000);
    reached = true;
  } catch {
    // Still offline; scheduleProbe below tries again later.
  }
  state.probing = false;
  if (reached) {
    markOnline();
  } else {
    scheduleProbe();
    renderSyncStatus();
  }
}

window.addEventListener("offline", markOffline);
window.addEventListener("online", () => state.offline && probe());

// Coming back to the page: retry right away if offline, otherwise pick up changes made
// elsewhere (a phone left open for days would otherwise show, and save from, stale data).
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    if (!state.offline && !state.syncError) flushOutbox(); // about to be closed, maybe: don't wait out the pause
    return;
  }
  if (state.offline) probe();
  else if (state.dataLoaded && Date.now() - hiddenAt > 60000) loadData({ quiet: true });
  else if (!state.syncError) scheduleFlush();
});

// ---------- sync status ----------
// One line under the tab bar saying what's happening to your changes. It slides open for
// anything worth knowing (offline, a slow sync, a problem, newer data held back) and closes once
// everything is saved. An ordinary save takes a second or two and says nothing. The HUD's channel readout and the task cards say the same thing.
let syncedHideTimer = null;
let lastSyncKind = "";

const SLOW_SYNC = 9000;
let slowSyncTimer = null;
function renderSyncStatus() {
  const bar = document.getElementById("sync-bar");
  if (!bar) return;
  const waiting = getOutbox().filter((o) => state.offline || !isHeld(o));
  const n = waiting.length;
  const slowIn = n ? waiting[0].queuedAt + SLOW_SYNC - Date.now() : 0;
  const slow = n > 0 && slowIn <= 0;
  clearTimeout(slowSyncTimer);
  if (slowIn > 0) slowSyncTimer = setTimeout(renderSyncStatus, slowIn + 50);
  const changes = `${n} change${n === 1 ? "" : "s"}`;
  let kind = "";
  let text = "";
  let action = null;
  if (state.syncError) {
    kind = "error";
    text = state.tokenRejected ? `⚠ ${state.syncError}` : `⚠ A change couldn't sync: ${state.syncError}`;
    action = state.tokenRejected ? ["Update token", () => el("#settings-btn").click()] : ["Review", openOutboxDialog];
  } else if (state.offline) {
    kind = "offline";
    text = `● Offline${state.savedAt ? ` · showing your copy saved ${formatWhen(state.savedAt)}` : ""}`
      + (n ? ` · ${changes} waiting` : " · changes you make will wait here")
      + (state.probing ? " · checking…" : "");
    action = n ? ["Review", openOutboxDialog] : ["Retry", probe];
  } else if (state.syncing && slow) {
    kind = "syncing";
    text = `⟳ Syncing ${changes}…`;
  } else if (slow) {
    kind = "waiting";
    text = `${changes} waiting to sync`;
    action = ["Sync now", flushOutbox];
  } else if (state.staleView) {
    kind = "info";
    text = "Newer changes from GitHub are ready";
    action = ["Show", renderAfterLoad];
  } else if (state.justSynced && Date.now() - state.justSynced < 2500 && bar.classList.contains("show")) {
    kind = "synced";
    text = "✓ All changes synced";
    clearTimeout(syncedHideTimer);
    syncedHideTimer = setTimeout(renderSyncStatus, 2600);
  }

  // Keep the last colour while closing, so it fades out instead of flashing blank.
  if (kind) lastSyncKind = kind;
  bar.className = `sync-bar ${lastSyncKind}${kind ? " show" : ""}`;
  if (kind) {
    bar.replaceChildren();
    const span = document.createElement("span");
    span.className = "sync-bar-text";
    span.textContent = text;
    bar.appendChild(span);
    if (action) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sync-bar-action";
      btn.textContent = action[0];
      btn.addEventListener("click", () => action[1]());
      bar.appendChild(btn);
    }
  }

  const hud = document.getElementById("hud-link");
  if (hud) {
    hud.textContent = `CH.01 // ${state.offline ? "OFFLINE" : state.syncing ? "SYNCING" : "ONLINE"}`;
    hud.classList.toggle("offline", !!state.offline);
    hud.classList.toggle("syncing", !state.offline && !!state.syncing);
  }
  document.body.classList.toggle("is-offline", !!state.offline);
  updateAppTabs();
  if (el("#outbox-dialog").open) renderOutboxDialog();
}

function openOutboxDialog() {
  renderOutboxDialog();
  el("#outbox-dialog").showModal();
}

function renderOutboxDialog() {
  const ops = getOutbox();
  el("#outbox-summary").textContent = !ops.length
    ? "Nothing waiting: everything is saved to GitHub."
    : state.offline
      ? "Saved on this device. They'll sync to GitHub in this order as soon as there's a connection."
      : "These sync to GitHub in this order. One that fails stops the rest, since later ones may depend on it.";
  const list = el("#outbox-list");
  list.replaceChildren();
  ops.forEach((op) => {
    const li = document.createElement("li");
    li.className = "outbox-item" + (op.error ? " has-error" : "");
    const label = document.createElement("div");
    label.className = "outbox-label";
    label.textContent = op.label;
    const meta = document.createElement("div");
    meta.className = "outbox-meta";
    meta.textContent = `${op.visibility} · ${formatWhen(op.queuedAt)}`;
    li.append(label, meta);
    if (op.error) {
      const err = document.createElement("div");
      err.className = "outbox-error";
      err.textContent = op.error;
      li.appendChild(err);
    }
    // Discarding throws your change away for good, so it takes a second tap.
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "outbox-discard";
    btn.textContent = "Discard";
    btn.addEventListener("click", () => {
      if (!btn.classList.contains("confirm")) {
        btn.classList.add("confirm");
        btn.textContent = "Tap again to discard";
        return;
      }
      discardOp(op.id);
      renderOutboxDialog();
    });
    li.appendChild(btn);
    list.appendChild(li);
  });
  el("#outbox-retry").hidden = !ops.length;
}

el("#outbox-close").addEventListener("click", () => el("#outbox-dialog").close());
el("#outbox-retry").addEventListener("click", () => {
  state.syncError = null;
  if (state.offline) probe();
  else flushOutbox();
});

// ---------- Journal and Research tabs ----------
// The Journal (journal/) and Research (research/) are their own apps, each with its own
// service worker and offline copy. That copy used to exist only once an app had been opened
// online, so tapping its tab offline before then hit the browser's "no connection" page: a
// dead end inside the home-screen app. Registering each app's worker from here (same worker,
// same scope, so it's the app's own registration) keeps its copy current whenever Tasks is
// open online. With no copy at all yet, the tab is dimmed and says why instead.
const APP_TABS = () => [...document.querySelectorAll(".app-tab-btn[data-app]")];

function warmApps() {
  if (!("serviceWorker" in navigator) || state.offline) return;
  for (const tab of APP_TABS()) {
    const app = tab.dataset.app;
    navigator.serviceWorker.register(`${app}/sw.js`, { scope: `${app}/` }).catch(() => {});
  }
}

async function appWorksOffline(app) {
  if (!("serviceWorker" in navigator)) return false;
  const reg = await navigator.serviceWorker.getRegistration(`${app}/`).catch(() => null);
  return !!(reg && reg.active && reg.scope.endsWith(`/${app}/`));
}

async function updateAppTabs() {
  for (const tab of APP_TABS()) {
    const unavailable = !!state.offline && !(await appWorksOffline(tab.dataset.app));
    tab.classList.toggle("unavailable", unavailable);
    tab.title = unavailable ? `${tab.dataset.name}: needs a connection the first time` : tab.dataset.name;
  }
}

for (const tab of APP_TABS()) {
  tab.addEventListener("click", (e) => {
    // On Android, the Guild opens the Adventurer app (it reads watch steps); without the app,
    // Chrome falls back to the web Guild.
    if (tab.dataset.app === "adventurer" && /Android/i.test(navigator.userAgent) && !state.offline) {
      e.preventDefault();
      const web = new URL("adventurer/", location.href).href;
      location.href = `intent://open#Intent;scheme=adventurer;package=dev.sandstorm.adventurer;S.browser_fallback_url=${encodeURIComponent(web)};end`;
      return;
    }
    if (!e.currentTarget.classList.contains("unavailable")) return;
    e.preventDefault();
    showToast({ message: `${tab.dataset.name} isn't saved on this device yet. Open it once with a connection and it'll work offline from then on.`, duration: 7000 });
  });
}

function taskKey(task) {
  return `${task._repo}::${task.id}`;
}

// ---------- public/private visual language ----------
// Bracket-tag terminal labels instead of the 🌐/🔒 emoji, color-coded the same way
// public/positive (accent-2, teal) vs private/alert (accent, pink) are used elsewhere.
function visClass(repo) {
  return repo === "private" ? "private" : "public";
}
function visShortLabel(repo) {
  return repo === "private" ? "[PRIV]" : "[PUB]";
}
function visLabel(repo) {
  return repo === "private" ? "[PRIVATE]" : "[PUBLIC]";
}
function visTagHtml(repo) {
  return `<span class="vis-tag ${visClass(repo)}">${visLabel(repo)}</span>`;
}

// ---------- category combobox ----------
// A real dropdown rather than a native <datalist>: browsers render datalists
// inconsistently and most won't show the full list on focus, which is the whole
// point here — seeing which categories already exist before inventing a new one.
let comboActiveIndex = -1;

function allCategories() {
  return [...new Set(state.tasks.map((t) => t.category).concat(state.history.map((h) => h.category)))]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

function renderCategoryOptions() {
  const input = el("#add-category");
  const menu = el("#category-menu");
  const typed = input.value.trim();
  const matches = allCategories().filter((c) => c.toLowerCase().includes(typed.toLowerCase()));
  const isNew = typed && !allCategories().some((c) => c.toLowerCase() === typed.toLowerCase());

  const options = matches.map((c) => ({ label: c, value: c, isNew: false }));
  if (isNew) options.push({ label: `Add new category “${typed}”`, value: typed, isNew: true });

  if (options.length === 0) {
    menu.innerHTML = `<div class="combo-option is-new">Type to create your first category</div>`;
    return;
  }
  if (comboActiveIndex >= options.length) comboActiveIndex = options.length - 1;

  menu.innerHTML = options
    .map((o, i) => `<div class="combo-option${o.isNew ? " is-new" : ""}${i === comboActiveIndex ? " active" : ""}" data-value="${o.value.replace(/"/g, "&quot;")}">${o.label}</div>`)
    .join("");

  menu.querySelectorAll(".combo-option[data-value]").forEach((optEl) => {
    optEl.addEventListener("mousedown", (e) => {
      e.preventDefault();
      input.value = optEl.dataset.value;
      closeCategoryMenu();
    });
  });
}

function openCategoryMenu() {
  comboActiveIndex = -1;
  renderCategoryOptions();
  el("#category-menu").classList.remove("hidden");
}

function closeCategoryMenu() {
  el("#category-menu").classList.add("hidden");
  comboActiveIndex = -1;
}

function setupCategoryCombo() {
  const input = el("#add-category");
  const menu = el("#category-menu");

  input.addEventListener("focus", openCategoryMenu);
  input.addEventListener("input", () => {
    comboActiveIndex = -1;
    renderCategoryOptions();
    menu.classList.remove("hidden");
  });
  input.addEventListener("blur", () => setTimeout(closeCategoryMenu, 120));

  input.addEventListener("keydown", (e) => {
    const options = [...menu.querySelectorAll(".combo-option[data-value]")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (menu.classList.contains("hidden")) openCategoryMenu();
      if (options.length === 0) return;
      comboActiveIndex = e.key === "ArrowDown"
        ? (comboActiveIndex + 1) % options.length
        : (comboActiveIndex - 1 + options.length) % options.length;
      renderCategoryOptions();
    } else if (e.key === "Enter") {
      // Enter commits the category (picking the highlighted one, or keeping what
      // was typed as a brand-new category) instead of submitting the form outright,
      // so you never accidentally add a task while still choosing a category.
      if (!menu.classList.contains("hidden")) {
        e.preventDefault();
        const active = options[comboActiveIndex];
        if (active) input.value = active.dataset.value;
        closeCategoryMenu();
      }
    } else if (e.key === "Escape") {
      closeCategoryMenu();
    }
  });
}

// ---------- GitHub write-back ----------
// no-store: the API marks responses cacheable for 60s, and a "fresh" read that was really
// a minute old is exactly what these read-then-write saves can't afford.
async function ghGetFile(repo, path) {
  const res = await ghFetch(`${apiBase(repo)}/${path}`, {
    headers: { Authorization: `Bearer ${getToken()}`, Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (!res.ok) throw Object.assign(new Error(`Failed to read ${path}: ${res.status}`), { status: res.status });
  const json = await res.json();
  const content = decodeURIComponent(escape(atob(json.content)));
  return { sha: json.sha, content };
}

async function ghPutFile(repo, path, contentObj, sha, message) {
  const body = {
    message,
    content: btoa(unescape(encodeURIComponent(JSON.stringify(contentObj, null, 2) + "\n"))),
    sha,
  };
  const res = await ghFetch(`${apiBase(repo)}/${path}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Object.assign(new Error(`Failed to write ${path}: ${res.status} ${await res.text()}`), { status: res.status });
  const json = await res.json();
  return json.content.sha;
}

async function ghPutImage(repo, path, base64Data, message, tries = 0) {
  const res = await ghFetch(`${apiBase(repo)}/${path}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${getToken()}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ message, content: base64Data }),
  }, 90000);
  // 409: another save to this repo landed at the same moment. The picture itself is fine.
  if (res.status === 409 && tries < 3) {
    await pause(600);
    return ghPutImage(repo, path, base64Data, message, tries + 1);
  }
  if (!res.ok) throw new Error(`Failed to upload image: ${res.status} ${await res.text()}`);
}

function visibilityForRepo(repo) {
  return repo === PRIVATE_REPO ? "private" : "public";
}

// Refetching the sha right before a write only stops GitHub *rejecting* the PUT — it
// does nothing to stop us *overwriting* someone else's change, since the content we
// send is built from in-memory state, not from what's actually on GitHub right now.
// Comparing the freshly-fetched sha against the sha from our last load catches that:
// if they differ, someone else committed since we loaded, so refuse instead of
// silently clobbering it. This is why every save function reads through this check —
// callers get the error via their existing try/catch + alert, no call-site changes needed.
function assertNoConcurrentChange(visibility, file, knownSha, currentSha) {
  if (knownSha && currentSha !== knownSha) {
    throw new Error(
      `Someone else changed ${file} since you loaded this page — reload to see the latest, then redo this change. (Nothing was overwritten.)`
    );
  }
}

async function saveTasks(repo, newTasks, message) {
  const visibility = visibilityForRepo(repo);
  const current = await ghGetFile(repo, "data/tasks.json");
  assertNoConcurrentChange(visibility, "the tasks list", state.shas[visibility].tasks, current.sha);
  state.shas[visibility].tasks = await writeList(visibility, "tasks", newTasks, current.sha, message);
}

async function saveHistory(repo, newEntries, message) {
  const visibility = visibilityForRepo(repo);
  const current = await ghGetFile(repo, "data/history.json");
  assertNoConcurrentChange(visibility, "the history", state.shas[visibility].history, current.sha);
  state.shas[visibility].history = await writeList(visibility, "history", newEntries, current.sha, message);
}

// categories.json only exists once someone nests a category, so its absence isn't an
// error — treat a failed read as "no hierarchy yet" rather than surfacing a 404.
async function saveCategories(newMap, message) {
  let sha;
  try {
    sha = (await ghGetFile(PUBLIC_REPO, "data/categories.json")).sha;
  } catch (err) {
    sha = undefined; // file doesn't exist yet — PUT without a sha creates it
  }
  await ghPutFile(PUBLIC_REPO, "data/categories.json", { categories: newMap }, sha, message);
  writes++;
}

// ---------- category hierarchy ----------
// state.categories maps a category name to its parent's name (root categories are
// simply absent from the map, not present with a null value — keeps the file empty
// until someone actually nests something).
function categoryParent(name) {
  return state.categories[name] || null;
}

function categoryChildren(name) {
  return Object.keys(state.categories)
    .filter((c) => state.categories[c] === name)
    .sort((a, b) => a.localeCompare(b));
}

// Would nesting `name` under `underName` create a cycle — i.e. is `underName` already
// inside `name`'s own subtree? Walking up from `underName` and hitting `name` means yes.
function isDescendantOf(underName, name) {
  let cur = categoryParent(underName);
  while (cur) {
    if (cur === name) return true;
    cur = categoryParent(cur);
  }
  return false;
}

function rootCategories(namesInUse) {
  const all = new Set(namesInUse);
  Object.keys(state.categories).forEach((k) => all.add(k));
  Object.values(state.categories).forEach((v) => v && all.add(v));
  return [...all].filter((c) => !categoryParent(c)).sort((a, b) => a.localeCompare(b));
}

async function nestCategory(child, parent) {
  if (!requireToken()) return;
  if (child === parent) return;
  if (isDescendantOf(parent, child)) {
    alert(`Can't move "${parent}" under "${child}" — "${child}" is already nested inside "${parent}".`);
    return;
  }
  await updateCategories({ ...state.categories, [child]: parent }, `Nest "${child}" under "${parent}"`);
}

// Shown at once; put back if GitHub doesn't take it.
async function updateCategories(newMap, message) {
  const show = (map) => {
    state.categories = map;
    renderActive();
    renderTree();
  };
  const before = state.categories;
  show(newMap);
  try {
    await exclusive(() => saveCategories(newMap, message));
  } catch (err) {
    show(before);
    alert(`Couldn't update categories: ${err.message}`);
  }
}

async function unnestCategory(child) {
  if (!requireToken()) return;
  const newMap = { ...state.categories };
  delete newMap[child];
  await updateCategories(newMap, `Un-nest "${child}"`);
}

// A category name is its identity everywhere it's used — task.category strings,
// history entries, and as a key/value in the parent-hierarchy map — so renaming one
// means rewriting all of it in one go, across both repos, rather than just relabeling
// a single record the way renaming a task does.
async function renameCategory(oldName, newName) {
  if (!requireToken()) return false;
  const inUse = new Set([
    ...state.tasks.map((t) => t.category),
    ...state.history.map((h) => h.category),
    ...Object.keys(state.categories),
    ...Object.values(state.categories).filter(Boolean),
  ]);
  if (inUse.has(newName)) {
    alert(`A category named "${newName}" already exists — pick a different name.`);
    return false;
  }
  try {
    await exclusive(async () => {
      await settleOutbox();
      for (const repo of [PUBLIC_REPO, PRIVATE_REPO]) {
        const visibility = visibilityForRepo(repo);
        const repoTasks = state.tasks.filter((t) => t._repo === visibility);
        if (repoTasks.some((t) => t.category === oldName)) {
          assertLoaded(visibility);
          const updated = repoTasks.map((t) => stripRepo(t.category === oldName ? { ...t, category: newName } : t));
          await saveTasks(repo, updated, `Rename category "${oldName}" to "${newName}"`);
        }
        const repoHistory = state.history.filter((h) => h._repo === visibility);
        if (repoHistory.some((h) => h.category === oldName)) {
          assertLoaded(visibility);
          const updatedHistory = repoHistory.map((h) => stripRepo(h.category === oldName ? { ...h, category: newName } : h));
          await saveHistory(repo, updatedHistory, `Rename category "${oldName}" to "${newName}"`);
        }
      }
      if (Object.keys(state.categories).includes(oldName) || Object.values(state.categories).includes(oldName)) {
        const newMap = {};
        for (const [child, parent] of Object.entries(state.categories)) {
          newMap[child === oldName ? newName : child] = parent === oldName ? newName : parent;
        }
        await saveCategories(newMap, `Rename category "${oldName}" to "${newName}"`);
      }
    });
    if (state.selectedCategory === oldName) state.selectedCategory = newName;
    await loadData();
    applyDefaultCategory();
    return true;
  } catch (err) {
    alert(`Couldn't rename category: ${err.message}`);
    return false;
  }
}

function repoFor(visibility) {
  return visibility === "private" ? PRIVATE_REPO : PUBLIC_REPO;
}

// Every write rebuilds a repo's whole task list from what's in memory, so writing a
// repo we failed to fully read would silently delete the tasks we never saw. Refuse.
// Offline, what's in memory came from the saved copy, so these writes wait for a connection
// (changes to one task don't come through here: they queue, see saveOrQueue).
function assertLoaded(visibility) {
  if (state.offline) {
    probe();
    throw offlineError("This change needs a connection, and you're offline. Nothing was changed.");
  }
  const ok = visibility === "private" ? state.privateLoaded : state.publicLoaded;
  if (!ok) {
    throw new Error(
      `Your ${visibility} tasks didn't load, so saving now could overwrite them. Reload the page and try again.`
    );
  }
}

function requireToken() {
  if (!getToken()) {
    alert("Add a GitHub token in Settings (⚙) first so changes can be saved to the repo.");
    return false;
  }
  return true;
}

// ---------- rendering: active tasks ----------
function groupBy(items, key) {
  return items.reduce((acc, item) => {
    (acc[item[key]] = acc[item[key]] || []).push(item);
    return acc;
  }, {});
}

// The Active tab is a book-like drill-down: categories on the left, that category's
// tasks in the middle, and the selected task's full detail on the right (mobile: the
// categories rail becomes a slide-down sheet and the detail becomes a full-screen page —
// see the CSS media query). renderActive() is still the single entry point every mutation
// calls afterward, so nothing elsewhere in this file needed to change.
function isMobile() {
  return window.matchMedia("(max-width: 760px)").matches;
}

function renderActive() {
  // If the previously-open task got completed/deleted/moved out from under us, drop
  // back to the empty-detail state instead of rendering stale content for it.
  if (state.selectedActiveTaskKey && !state.tasks.some((t) => taskKey(t) === state.selectedActiveTaskKey)) {
    state.selectedActiveTaskKey = null;
  }
  renderCategoriesRail();
  renderActiveTasksColumn();
  const selectedTask = state.tasks.find((t) => taskKey(t) === state.selectedActiveTaskKey);
  const detailCol = el("#active-col-detail");
  if (selectedTask) {
    renderActiveDetail(selectedTask);
    detailCol.classList.add("showing");
  } else {
    el("#active-detail-body").innerHTML = `<div class="col-empty-hint">Select a task to see its details here.</div>`;
    detailCol.classList.remove("showing");
    detailCol.classList.remove("fullscreen");
  }
  saveUiState();
}

function renderCategoriesRail() {
  const container = el("#active-category-list");
  container.innerHTML = "";
  const groups = groupBy(state.tasks, "category");
  const allCount = state.tasks.filter((t) => !isSubtask(t)).length;
  container.appendChild(categoryRailRow("__all__", "All tasks", allCount, 0, false));
  rootCategories(Object.keys(groups)).forEach((name) => appendCategoryRailBranch(container, name, groups, 0));
}

// Recurses through the category hierarchy so a parent category's row is followed
// immediately by its children's rows, indented — drag one category onto another to
// nest it (see the drag handlers below). A purely organizational category (no tasks
// of its own, just grouping subcategories) still gets a row so it stays draggable and
// visible, rather than disappearing until you happen to nest something under it.
function appendCategoryRailBranch(container, name, groups, depth) {
  const children = categoryChildren(name);
  // Subtasks render nested under their parent task (wherever that parent's category
  // puts it), not as their own row here — so a category whose only task just became
  // somebody's subtask can legitimately have nothing left to show.
  const tasks = (groups[name] || []).filter((t) => !isSubtask(t));
  if (tasks.length === 0 && children.length === 0) return;
  container.appendChild(categoryRailRow(name, name, tasks.length, depth, true));
  children.forEach((childName) => appendCategoryRailBranch(container, childName, groups, depth + 1));
}

function categoryRailRow(name, label, count, depth, nestable) {
  const row = document.createElement("div");
  row.className = "cat-item" + (state.selectedCategory === name ? " active" : "");
  if (depth > 0) row.style.marginLeft = `${depth * 14}px`;
  const parent = nestable ? categoryParent(name) : null;
  row.innerHTML = `
    <span class="cat-item-label">${esc(label)}</span>
    <span class="cat-item-right">
      <span class="cat-count" role="img" aria-label="${count} tasks">${count}</span>
      ${nestable ? `<button type="button" class="category-move-btn" title="Move this category under another one">⇅</button>` : ""}
      ${parent ? `<button type="button" class="category-detach" title="Remove from &quot;${esc(parent)}&quot;">✕</button>` : ""}
    </span>
  `;
  row.addEventListener("click", (e) => {
    if (e.target.closest("button")) return;
    selectCategory(name);
  });
  if (nestable) {
    row.style.position = "relative";
    row.dataset.category = name;
    row.title = "Click to view. Right-click (or press and hold) to rename. Use ⇅ to nest under another category.";
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      enterCategoryRenameMode(name, row);
    });
    row.querySelector(".category-move-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      openCategoryMoveMenu(name, row);
    });
    const detachBtn = row.querySelector(".category-detach");
    if (detachBtn) detachBtn.addEventListener("click", (e) => { e.stopPropagation(); unnestCategory(name); });
    setupCategoryRenameLongPress(row, name);
  }
  return row;
}

// ---------- category renaming (right-click, or press-and-hold on touch) ----------
// The long-press listens on just the label text, not the whole row, the same way
// task-title renaming does. Categories used to also support drag-to-nest, which
// fought this same gesture on touch (a hold-and-move reads as a drag start); that
// drag feature was removed since the ⇅ move button already covers the same ground.
function setupCategoryRenameLongPress(row, name) {
  const labelEl = row.querySelector(".cat-item-label");
  let holdTimer = null;
  let moved = false;
  labelEl.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    moved = false;
    holdTimer = setTimeout(() => {
      if (!moved) enterCategoryRenameMode(name, row);
    }, 550);
  });
  labelEl.addEventListener("pointermove", () => { moved = true; });
  ["pointerup", "pointercancel", "pointerleave"].forEach((ev) =>
    labelEl.addEventListener(ev, () => clearTimeout(holdTimer))
  );
}

function enterCategoryRenameMode(name, row) {
  if (row.classList.contains("editing")) return;
  row.classList.add("editing");
  const labelEl = row.querySelector(".cat-item-label");
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cat-item-edit";
  input.value = name;
  labelEl.replaceWith(input);
  input.focus();
  input.select();
  input.addEventListener("click", (e) => e.stopPropagation());

  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    const newName = input.value.trim();
    if (commit && newName && newName !== name) await renameCategory(name, newName);
    else renderActive();
  };
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
}

// How "All tasks" is ordered (remembered per device): your own drag order, newest first,
// quest-linked tasks first, or grouped under category headers.
const SORTS = { manual: "Your order", priority: "Priority (nudges first)", recent: "Most recent", quests: "Quests first", category: "Category" };

// A task is a quest's if the Guild made it, a quest is flagged on it, or on one of its subtasks.
const questLinked = (t) => !!(t.questId || state.questFlare?.[t.id]);
const isQuestTask = (t) => questLinked(t) || subtasksOf(t).some(questLinked);

function sortedTasks(tasks) {
  const at = new Map(tasks.map((t, i) => [t, i]));
  if (state.sortMode === "recent") {
    // Newest created first; on the same day, the one added later (lower in the file) first.
    return [...tasks].sort((a, b) => (b.created || "").localeCompare(a.created || "") || at.get(b) - at.get(a));
  }
  if (state.sortMode === "priority") return [...tasks].sort((a, b) => Number(!!b.nudge) - Number(!!a.nudge) || at.get(a) - at.get(b));
  if (state.sortMode === "quests") return [...tasks].sort((a, b) => Number(isQuestTask(b)) - Number(isQuestTask(a)) || at.get(a) - at.get(b));
  return tasks;
}

function openSortMenu(btn) {
  closeTaskOptionsMenu();
  const menu = document.createElement("div");
  menu.className = "category-move-menu task-options-menu";
  menu.id = "task-options-menu"; // shares the task menu's close-on-outside-click
  menu.setAttribute("role", "menu");
  menu.innerHTML = Object.entries(SORTS).map(([k, label]) =>
    `<div class="combo-option${state.sortMode === k ? " active" : ""}" role="menuitemradio" aria-checked="${state.sortMode === k}" data-sort="${k}">${state.sortMode === k ? "✓ " : ""}${label}</div>`).join("");
  menu.addEventListener("click", (e) => {
    const opt = e.target.closest("[data-sort]");
    if (!opt) return;
    closeTaskOptionsMenu();
    state.sortMode = opt.dataset.sort;
    renderActiveTasksColumn();
    saveUiState();
  });
  document.body.appendChild(menu);
  const r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(r.right - m.width, window.innerWidth - m.width - 8))}px`;
  menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - m.height - 8)}px`;
  setTimeout(() => document.addEventListener("click", onDocClickCloseTaskOptionsMenu, { capture: true }), 0);
}

function tasksForSelectedCategory() {
  const topLevel = state.tasks.filter((t) => !isSubtask(t));
  return state.selectedCategory === "__all__" ? topLevel : topLevel.filter((t) => t.category === state.selectedCategory);
}

// Search is a transient filter (not persisted): while the box has text it overrides the
// selected category and lists every matching task flat, subtasks included.
let searchQuery = "";

function taskSearchText(t) {
  const parts = [t.title, t.category, t.notes, t.scratchpad];
  const texts = (list) => (Array.isArray(list) ? list.map((x) => (typeof x === "string" ? x : x && x.text)) : []);
  parts.push(...texts(t.noteItems), ...texts(t.suggestions), ...texts(t.claudeNotes));
  return parts.filter(Boolean).join("\n").toLowerCase();
}

function searchTasks(query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return state.tasks.filter((t) => {
    const text = taskSearchText(t);
    return terms.every((term) => text.includes(term));
  });
}

function historySearchText(e) {
  const parts = [e.title, e.category, e.note, e.completedDate];
  const texts = (list) => (Array.isArray(list) ? list.map((x) => (typeof x === "string" ? x : x && x.text)) : []);
  parts.push(...texts(e.noteItems), ...texts(e.suggestions), ...texts(e.claudeNotes));
  return parts.filter(Boolean).join("\n").toLowerCase();
}

function searchHistory(query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return state.history
    .filter((e) => {
      const text = historySearchText(e);
      return terms.every((term) => text.includes(term));
    })
    .sort((x, y) => (y.completedDate || "").localeCompare(x.completedDate || ""));
}

function historySearchResultEl(entry) {
  const row = document.createElement("div");
  row.className = "history-search-result";
  row.innerHTML = `<div class="hsr-title"></div><div class="hsr-meta"></div>`;
  row.querySelector(".hsr-title").textContent = entry.title;
  row.querySelector(".hsr-meta").textContent = `${entry.category} · completed ${entry.completedDate}`;
  row.addEventListener("click", () => {
    expandedHistoryNodes.add(historyNodeKey(entry));
    switchToTab("tree");
    renderTree();
    const node = [...document.querySelectorAll("#tree-groups .tree-node")].find((n) => n.dataset.key === historyNodeKey(entry));
    if (node) node.scrollIntoView({ block: "center" });
  });
  return row;
}

function renderActiveTasksColumn() {
  const searching = searchQuery.trim() !== "";
  const isAllTasks = state.selectedCategory === "__all__";
  const found = searching ? searchTasks(searchQuery) : null;
  const foundHistory = searching ? searchHistory(searchQuery) : [];
  const totalFound = searching ? found.length + foundHistory.length : 0;
  el("#active-tasks-title").textContent = searching
    ? `Search: ${totalFound} result${totalFound === 1 ? "" : "s"}`
    : isAllTasks ? "All tasks" : state.selectedCategory;
  const sortBtn = el("#sort-btn");
  sortBtn.classList.toggle("hidden", !isAllTasks || searching);
  sortBtn.classList.toggle("on", state.sortMode !== "manual");
  sortBtn.textContent = `Sort by: ${SORTS[state.sortMode]} ▾`;
  const container = el("#active-task-list");
  container.innerHTML = "";
  const tasks = searching ? found : isAllTasks ? sortedTasks(tasksForSelectedCategory()) : tasksForSelectedCategory();
  if (searching) {
    if (found.length === 0 && foundHistory.length === 0) container.innerHTML = `<div class="col-empty-hint">Nothing matches.</div>`;
    found.forEach((task) => container.appendChild(taskCard(task, 0, 0)));
    if (foundHistory.length) {
      const header = document.createElement("div");
      header.className = "active-cat-header";
      header.textContent = `Completed (${foundHistory.length})`;
      container.appendChild(header);
      foundHistory.forEach((entry) => container.appendChild(historySearchResultEl(entry)));
    }
  } else if (state.tasks.length === 0) {
    container.innerHTML = `<div class="col-empty-hint">Nothing on the list. Add something below.</div>`;
  } else if (tasks.length === 0) {
    container.innerHTML = `<div class="col-empty-hint">Nothing in this category yet.</div>`;
  } else if (isAllTasks && state.sortMode === "category") {
    const groups = groupBy(tasks, "category");
    Object.keys(groups).sort().forEach((cat) => {
      const header = document.createElement("div");
      header.className = "active-cat-header";
      header.textContent = cat;
      container.appendChild(header);
      groups[cat].forEach((task) => appendTaskWithSubtasks(container, task, 0));
    });
  } else {
    tasks.forEach((task) => appendTaskWithSubtasks(container, task, 0));
  }
}

el("#task-search").addEventListener("input", (e) => {
  searchQuery = e.target.value;
  renderActiveTasksColumn();
});
el("#task-search").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.target.value = "";
    searchQuery = "";
    renderActiveTasksColumn();
  }
});

el("#sort-btn").addEventListener("click", (e) => {
  if (document.getElementById("task-options-menu")) return closeTaskOptionsMenu();
  openSortMenu(e.currentTarget);
});

// ---------- Active tab: category rail + task selection ----------
function selectCategory(name) {
  state.selectedCategory = name;
  state.selectedActiveTaskKey = null;
  renderActive();
  applyDefaultCategory();
  if (isMobile()) closeCategoriesSheet();
}

function applyDefaultCategory() {
  const field = el("#add-category");
  if (!field) return;
  field.value = state.selectedCategory === "__all__" ? "" : state.selectedCategory;
}

function selectActiveTask(task) {
  state.selectedActiveTaskKey = taskKey(task);
  renderActive();
  joyHere();
}

function closeActiveDetail() {
  state.selectedActiveTaskKey = null;
  el("#active-col-detail").classList.remove("fullscreen");
  renderActive();
}

// Expands the detail column to cover the whole Active tab, like the mobile
// full-screen detail page, but toggleable on desktop instead of automatic.
function toggleDetailFullscreen() {
  const detailCol = el("#active-col-detail");
  const isFullscreen = detailCol.classList.toggle("fullscreen");
  const btn = detailCol.querySelector(".expand-toggle");
  if (btn) {
    btn.classList.toggle("expanded", isFullscreen);
    btn.title = isFullscreen ? "Exit full page" : "Open as full page";
    btn.setAttribute("aria-label", btn.title);
  }
}

function openCategoriesSheet() {
  el("#active-col-categories").classList.add("mobile-open");
  el("#active-backdrop").classList.add("showing");
}
function closeCategoriesSheet() {
  el("#active-col-categories").classList.remove("mobile-open");
  el("#active-backdrop").classList.remove("showing");
}

// The detail column reuses the Assistance tab's header markup/CSS (.assist-head etc.)
// so a task looks and behaves the same whether you opened it here or from Assistance —
// same icon buttons, same rename-by-double-click title. taskDetailHtml/
// wireTaskDetailInteractivity (defined further down) already render+wire the editable
// notes/suggestions section generically for any container, so this just adds the header.
function renderActiveDetail(task) {
  const body = el("#active-detail-body");
  const isFullscreen = el("#active-col-detail").classList.contains("fullscreen");
  body.innerHTML = `
    <div class="assist-head">
      <div class="assist-head-row">
        <div class="assist-head-top">
          <button class="check" aria-label="Complete task">
            <svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>
          </button>
          <h2 class="assist-title" title="Double-click to rename">${esc(task.title)}</h2>
          <button class="task-menu-btn" aria-label="More options" title="More options (or right-click)">⋮</button>
        </div>
        <div class="assist-head-icons">
          <button class="expand-toggle${isFullscreen ? " expanded" : ""}" aria-label="${isFullscreen ? "Exit full page" : "Open as full page"}" title="${isFullscreen ? "Exit full page" : "Open as full page"}">⤢</button>
        </div>
      </div>
      ${subtaskParentLinkHtml(task)}
      <div class="assist-meta">${esc(task.category)} · ${visTagHtml(task._repo)} · added ${esc(task.created || "—")}</div>
    </div>
    ${detailSubtasksHtml(task)}
    ${taskDetailHtml(task)}
  `;
  wireSubtaskParentLink(body, task);
  wireDetailSubtasks(body);
  body.querySelector(".check").addEventListener("click", (e) => completeTask(task, e.currentTarget));
  body.querySelector(".expand-toggle").addEventListener("click", () => toggleDetailFullscreen());
  const menuBtn = body.querySelector(".task-menu-btn");
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = menuBtn.getBoundingClientRect();
    openTaskOptionsMenu(task, r.left, r.bottom + 4);
  });
  const headTop = body.querySelector(".assist-head-top");
  headTop.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openTaskOptionsMenu(task, e.clientX, e.clientY);
  });
  const titleEl = body.querySelector(".assist-title");
  titleEl.addEventListener("dblclick", () => {
    renameTaskInline(task, titleEl, {
      inputClassName: "assist-title-edit",
      onDone: () => renderActive(),
    });
  });
  wireTaskDetailInteractivity(task, body);
}

// A task is a subtask if its parentId points at another task that actually exists
// in the same repo — a dangling parentId (parent deleted/completed) falls back to
// showing it at top level rather than silently disappearing.
function isSubtask(t) {
  return !!t.parentId && state.tasks.some((x) => x._repo === t._repo && x.id === t.parentId);
}

function subtasksOf(task) {
  return state.tasks.filter((t) => t._repo === task._repo && t.parentId === task.id);
}

function parentTaskOf(task) {
  return isSubtask(task) ? state.tasks.find((t) => t._repo === task._repo && t.id === task.parentId) : null;
}

// Both detail views show the parent even when the sidebar is collapsed.
function subtaskParentLinkHtml(task) {
  const parent = parentTaskOf(task);
  return parent ? `<button type="button" class="subtask-parent-link">↳ Subtask of ${esc(parent.title)}</button>` : "";
}

// The task's subtasks inside its detail view, so they're there in the full-page view too
// (where the Active list, and the subtasks nested in it, is hidden). Tick one off or open it.
function detailSubtasksHtml(task) {
  const kids = subtasksOf(task);
  if (!kids.length) return "";
  return `<div class="detail-subtasks"><div class="detail-subtasks-head">Subtasks · ${kids.length}</div>
    ${kids.map((k) => `<div class="detail-subtask" data-key="${esc(taskKey(k))}">
      <button class="check" aria-label="Complete subtask"><svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg></button>
      <button type="button" class="detail-subtask-open" title="Open">${esc(k.title)}</button></div>`).join("")}</div>`;
}

function wireDetailSubtasks(container) {
  for (const row of container.querySelectorAll(".detail-subtask")) {
    const kid = state.tasks.find((t) => taskKey(t) === row.dataset.key);
    if (!kid) continue;
    row.querySelector(".check").addEventListener("click", (e) => { e.stopPropagation(); completeTask(kid, e.currentTarget); });
    row.querySelector(".detail-subtask-open").addEventListener("click", () => selectActiveTask(kid));
  }
}

function wireSubtaskParentLink(container, task) {
  const link = container.querySelector(".subtask-parent-link");
  if (!link) return;
  link.addEventListener("click", (e) => {
    e.stopPropagation();
    const parent = parentTaskOf(task);
    if (!parent) return;
    switchToTab("active");
    state.selectedCategory = parent.category;
    selectActiveTask(parent);
  });
}

// Tasks whose subtasks are collapsed, keyed like taskKey() — a list-tidying toggle,
// independent of which task (if any) currently has its detail open in the right column.
const collapsedSubtaskParents = persistentSet("tasks_collapsed_subtasks");

function appendTaskWithSubtasks(container, task, depth) {
  const kids = subtasksOf(task);
  container.appendChild(taskCard(task, depth, kids.length));
  if (kids.length && collapsedSubtaskParents.has(taskKey(task))) return;
  kids.forEach((child) => appendTaskWithSubtasks(container, child, depth + 1));
}

function openCategoryMoveMenu(name, anchorEl) {
  closeCategoryMoveMenu();
  const menu = document.createElement("div");
  menu.className = "category-move-menu";
  menu.id = "category-move-menu";

  const allNames = new Set([
    ...state.tasks.map((t) => t.category),
    ...state.history.map((h) => h.category),
    ...Object.keys(state.categories),
    ...Object.values(state.categories).filter(Boolean),
  ]);

  const options = [];
  if (categoryParent(name)) options.push({ label: "↑ Move to top level", value: null });
  [...allNames].sort((a, b) => a.localeCompare(b)).forEach((n) => {
    if (n === name || n === categoryParent(name)) return;
    if (isDescendantOf(n, name)) return; // would create a cycle
    options.push({ label: n, value: n });
  });

  menu.innerHTML = options.length
    ? options
        .map((o, i) => `<div class="combo-option" data-i="${i}">${esc(o.label)}</div>`)
        .join("")
    : `<div class="combo-option is-new">No other categories to move under yet</div>`;

  menu.querySelectorAll(".combo-option[data-i]").forEach((optEl) => {
    optEl.addEventListener("click", () => {
      const opt = options[Number(optEl.dataset.i)];
      closeCategoryMoveMenu();
      if (opt.value === null) unnestCategory(name);
      else nestCategory(name, opt.value);
    });
  });

  anchorEl.appendChild(menu);
  setTimeout(() => document.addEventListener("click", onDocClickCloseMoveMenu, { capture: true }), 0);
}

function closeCategoryMoveMenu() {
  const existing = document.getElementById("category-move-menu");
  if (existing) existing.remove();
  document.removeEventListener("click", onDocClickCloseMoveMenu, { capture: true });
}

function onDocClickCloseMoveMenu(e) {
  const menu = document.getElementById("category-move-menu");
  if (menu && !menu.contains(e.target)) closeCategoryMoveMenu();
}

// ---------- subtasks ----------
// Nesting is menu-driven rather than drag-driven, on purpose: the drag gesture on a
// task card already means "reorder this among its siblings" (see task drag-and-drop
// below), and overloading the same drag with "drop onto a card to nest under it"
// needs fiddly drop-zone geometry (top/bottom edge = reorder, middle = nest) that
// doesn't even help on touch devices. A menu is one code path that works everywhere,
// same tradeoff already made for category nesting above.
function taskDescendantIds(task) {
  const ids = [];
  const stack = [task.id];
  while (stack.length) {
    const cur = stack.pop();
    subtasksOf({ id: cur, _repo: task._repo }).forEach((t) => {
      ids.push(t.id);
      stack.push(t.id);
    });
  }
  return ids;
}

async function setTaskParent(task, parentId) {
  if (!requireToken()) return;
  try {
    await saveOrQueue(makeOp("fields", task._repo, {
      taskId: task.id,
      fields: { parentId: parentId || null },
      label: parentId ? `Make subtask: ${task.title}` : `Un-nest: ${task.title}`,
    }));
    task.parentId = parentId || undefined;
    renderActive();
  } catch (err) {
    alert(`Couldn't update: ${err.message}`);
  }
}

async function setTaskCategory(task, category) {
  if (!requireToken()) return;
  try {
    await saveOrQueue(makeOp("fields", task._repo, { taskId: task.id, fields: { category }, label: `Move to category "${category}": ${task.title}` }));
    task.category = category;
    renderActive();
    renderCategoryOptions();
  } catch (err) {
    alert(`Couldn't update: ${err.message}`);
  }
}

// One menu covers both jobs that used to want separate drag gestures: nesting a
// task under another, and moving it to a different category. Keeping both here
// (rather than adding drag-to-change-category) avoids a single drop meaning three
// different things at once — reorder, nest, or recategorize.
function openSubtaskMenu(task, anchor) {
  closeSubtaskMenu();
  const menu = document.createElement("div");
  menu.className = "category-move-menu";
  menu.id = "subtask-menu";

  const repoTasks = state.tasks.filter((t) => t._repo === task._repo);
  const blocked = new Set([task.id, ...taskDescendantIds(task)]);
  // Nest candidates are limited to the task's own category — keeps the list short
  // and matches how nesting is actually used (a subtask of something in the same
  // area of the list), rather than scrolling through every task in the tracker.
  const nestCandidates = repoTasks
    .filter((t) => !blocked.has(t.id) && t.category === task.category)
    .sort((a, b) => a.title.localeCompare(b.title));
  const otherCategories = allCategories().filter((c) => c !== task.category);

  const options = [];
  if (task.parentId) options.push({ kind: "unnest", label: "↑ Remove as subtask" });
  nestCandidates.forEach((t) => options.push({ kind: "nest", label: t.title, value: t.id }));
  if (otherCategories.length) {
    options.push({ kind: "header", label: "Move to category" });
    otherCategories.forEach((c) => options.push({ kind: "category", label: c, value: c }));
  }

  menu.innerHTML = options.length
    ? options
        .map((o, i) =>
          o.kind === "header"
            ? `<div class="combo-option-header">${esc(o.label)}</div>`
            : `<div class="combo-option" data-i="${i}">${esc(o.label)}</div>`
        )
        .join("")
    : `<div class="combo-option is-new">No other tasks or categories yet</div>`;

  menu.querySelectorAll(".combo-option[data-i]").forEach((optEl) => {
    optEl.addEventListener("click", () => {
      const opt = options[Number(optEl.dataset.i)];
      closeSubtaskMenu();
      if (opt.kind === "unnest") setTaskParent(task, null);
      else if (opt.kind === "nest") setTaskParent(task, opt.value);
      else if (opt.kind === "category") setTaskCategory(task, opt.value);
    });
  });

  if (anchor instanceof Element) {
    anchor.style.position = "relative";
    anchor.appendChild(menu);
  } else {
    document.body.appendChild(menu);
    menu.classList.add("fixed-menu");
    const rect = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(anchor.x, window.innerWidth - rect.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(anchor.y, window.innerHeight - rect.height - 8))}px`;
  }
  setTimeout(() => document.addEventListener("click", onDocClickCloseSubtaskMenu, { capture: true }), 0);
}

function closeSubtaskMenu() {
  const existing = document.getElementById("subtask-menu");
  if (existing) existing.remove();
  document.removeEventListener("click", onDocClickCloseSubtaskMenu, { capture: true });
}

function onDocClickCloseSubtaskMenu(e) {
  const menu = document.getElementById("subtask-menu");
  if (menu && !menu.contains(e.target)) closeSubtaskMenu();
}

// ---------- task options menu (nest/assist/visibility/delete) ----------
// The secondary actions used to be a permanent row of buttons on every task card —
// too much visual weight for a list that can have dozens of these. They're all here
// instead, behind a ⋮ button or a right-click — same options wherever a task is
// shown (the list card and the detail page header). Long-press used to open this
// too, but it fought with drag-to-reorder on touch, so it was dropped once the
// ⋮ button covered the same ground.
function openTaskOptionsMenu(task, x, y) {
  closeTaskOptionsMenu();
  const menu = document.createElement("div");
  menu.className = "category-move-menu task-options-menu";
  menu.id = "task-options-menu";
  menu.innerHTML = `
    <div class="combo-option" data-action="nest">↳ Nest or move…</div>
    <div class="combo-option" data-action="assist">✦ ${task.assist ? "Stop AI assistance" : "Start AI assistance"}</div>
    <div class="combo-option" data-action="vis">${task._repo === "private" ? "Make public" : "Make private"}</div>
    ${questNominateOn() && !state.questFlare?.[task.id] && !task.questId ? `<div class="combo-option" data-action="nominate">⚔ ${task.questNominated ? "Withdraw quest nomination" : "Nominate as a quest"}</div>` : ""}
    ${task.id ? `<div class="combo-option" data-action="link">🔗 Copy link</div>` : ""}
    <div class="combo-option" data-action="nudge">🔔 ${task.nudge ? "Stop nudging me" : "Nudge me / priority"}</div>
    <div class="combo-option option-danger" data-action="delete">🗑 Delete task</div>
  `;
  menu.querySelector('[data-action="nest"]').addEventListener("click", () => {
    closeTaskOptionsMenu();
    openSubtaskMenu(task, { x, y });
  });
  menu.querySelector('[data-action="assist"]').addEventListener("click", () => {
    closeTaskOptionsMenu();
    toggleAssist(task, document.createElement("button"));
  });
  menu.querySelector('[data-action="vis"]').addEventListener("click", () => {
    closeTaskOptionsMenu();
    toggleVisibility(task, document.createElement("button"));
  });
  menu.querySelector('[data-action="delete"]').addEventListener("click", () => {
    closeTaskOptionsMenu();
    deleteTask(task);
  });
  menu.querySelector('[data-action="nominate"]')?.addEventListener("click", () => {
    closeTaskOptionsMenu();
    nominateAsQuest(task);
  });
  menu.querySelector('[data-action="link"]')?.addEventListener("click", () => {
    closeTaskOptionsMenu();
    navigator.clipboard.writeText(taskLinkUrl(task)).then(
      () => showToast({ message: task._repo === "private" ? "Link copied. It's a private task, so it only opens for you." : "Link copied." }),
      () => showToast({ message: "Couldn't copy the link." }));
  });
  menu.querySelector('[data-action="nudge"]').addEventListener("click", () => {
    closeTaskOptionsMenu();
    toggleNudge(task);
  });

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  setTimeout(() => document.addEventListener("click", onDocClickCloseTaskOptionsMenu, { capture: true }), 0);
}

function closeTaskOptionsMenu() {
  const existing = document.getElementById("task-options-menu");
  if (existing) existing.remove();
  document.removeEventListener("click", onDocClickCloseTaskOptionsMenu, { capture: true });
}

function onDocClickCloseTaskOptionsMenu(e) {
  const menu = document.getElementById("task-options-menu");
  if (menu && !menu.contains(e.target)) closeTaskOptionsMenu();
}

// Meta line shown under a task's title in the tasks column — a quick-glance summary
// of what's waiting on it, echoing what you'd find if you opened it (subtasks,
// suggestions, notes). A task's own free-text `notes` field (legacy, rare) always
// wins if set, since that was explicitly written to be seen at a glance.
function taskCardMeta(task, subtaskCount) {
  // Agents sometimes write a whole brief here; the card shows only its first line, cut short.
  // (Long detail belongs in agent notes, which the task's page shows in full.)
  if (task.notes) {
    const first = task.notes.trim().split(/\n/)[0];
    return esc(first.length > 120 ? first.slice(0, 117).trimEnd() + "…" : first);
  }
  const parts = [];
  if (subtaskCount) parts.push(`${subtaskCount} subtask${subtaskCount > 1 ? "s" : ""}`);
  const sugg = (task.suggestions || []).length;
  if (sugg) parts.push(`${sugg} suggestion${sugg > 1 ? "s" : ""}`);
  const notesN = noteItems(task).length;
  if (notesN) parts.push(`${notesN} note${notesN > 1 ? "s" : ""}`);
  return parts.length ? parts.join(" · ") : "No notes yet";
}

function taskCard(task, depth = 0, subtaskCount = 0) {
  const card = document.createElement("div");
  card.className = "task-card" + (depth > 0 ? " subtask" : "");
  if (depth > 0) card.style.marginLeft = `${depth * 22}px`;
  card.draggable = true;
  card.dataset.taskKey = taskKey(task);
  card.title = "Click to open. Double-click (or press and hold) the title to rename. Drag to reorder.";

  const key = taskKey(task);
  if (state.selectedActiveTaskKey === key) card.classList.add("selected");
  const waiting = waitingTaskKeys().has(key);
  if (waiting) card.classList.add("waiting-sync");
  const subtasksCollapsed = subtaskCount > 0 && collapsedSubtaskParents.has(key);
  const quest = questFlareOn() ? state.questFlare?.[task.id] : null;
  if (quest) card.classList.add("quest-flared");

  card.innerHTML = `
    <div class="task-card-header">
      <div class="task-card-top">
        <button class="check" aria-label="Complete task">
          <svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>
        </button>
        <div class="task-body">
          <div class="task-title-row">
            <div class="task-title">${esc(task.title)}</div>
            ${subtaskCount > 0 ? `<button class="subtask-collapse-toggle" title="${subtasksCollapsed ? "Show" : "Hide"} subtasks">${subtasksCollapsed ? "▸" : "▾"} ${subtaskCount}</button>` : ""}
            <button class="task-menu-btn" aria-label="More options" title="More options (or right-click)">⋮</button>
          </div>
          <div class="task-meta">${quest ? `<span class="quest-flare q-${quest.difficulty}" title="Accepted guild quest: ${esc(quest.title)}">⚔ ${QUEST_DIFFICULTY[quest.difficulty]} · +${quest.xp} XP</span>` : ""}${taskCardMeta(task, subtaskCount)}</div>
        </div>
      </div>
    </div>
    ${isAssisted(task) || task._repo === "private" || waiting || task.nudge ? `
      <span class="task-card-badges">
        ${waiting ? `<span class="sync-badge" title="Saved on this device, waiting to sync">⟳</span>` : ""}
        ${task.nudge ? `<span class="nudge-badge" title="Nudge me: agents keep finding ways in">🔔</span>` : ""}
        ${task.assist ? `<span class="assist-badge" title="AI assistance on">✦</span>` : assistInherited(task) ? `<span class="assist-badge inherited" title="AI assistance on, via its parent task">✦</span>` : ""}
        ${task._repo === "private" ? `<span class="private-dot" title="Private"></span>` : ""}
      </span>` : ""}
  `;
  card.addEventListener("click", (e) => {
    if (card.classList.contains("editing")) return;
    if (e.target.closest("button") || e.target.closest("input")) return;
    selectActiveTask(task);
  });
  card.addEventListener("contextmenu", (e) => {
    if (card.classList.contains("editing")) return;
    e.preventDefault();
    openTaskOptionsMenu(task, e.clientX, e.clientY);
  });
  if (subtaskCount > 0) {
    card.querySelector(".subtask-collapse-toggle").addEventListener("click", (e) => {
      e.stopPropagation();
      if (subtasksCollapsed) collapsedSubtaskParents.delete(key);
      else collapsedSubtaskParents.add(key);
      renderActive();
    });
  }
  card.querySelector(".check").addEventListener("click", (e) => completeTask(task, e.currentTarget));
  const menuBtn = card.querySelector(".task-menu-btn");
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = menuBtn.getBoundingClientRect();
    openTaskOptionsMenu(task, r.left, r.bottom + 4);
  });

  setupTaskTitleEditing(task, card);

  card.addEventListener("dragstart", onTaskDragStart);
  card.addEventListener("dragover", onTaskDragOver);
  card.addEventListener("dragleave", onTaskDragLeave);
  card.addEventListener("drop", onTaskDrop);
  card.addEventListener("dragend", onTaskDragEnd);
  return card;
}

// ---------- task drag-and-drop (reordering) ----------
// Mirrors the category header drag pattern above. Order only has meaning within a
// single repo's tasks.json (that's what gets written back), so dragging a task onto
// one from the other repo (public vs private) is a no-op rather than a silent merge.
let draggedTaskKey = null;

function onTaskDragStart(e) {
  draggedTaskKey = e.currentTarget.dataset.taskKey;
  e.currentTarget.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", draggedTaskKey);
}

function onTaskDragOver(e) {
  if (!draggedTaskKey || draggedTaskKey === e.currentTarget.dataset.taskKey) return;
  e.preventDefault();
  e.currentTarget.classList.add("drag-over");
}

function onTaskDragLeave(e) {
  e.currentTarget.classList.remove("drag-over");
}

async function onTaskDrop(e) {
  e.preventDefault();
  e.currentTarget.classList.remove("drag-over");
  const targetKey = e.currentTarget.dataset.taskKey;
  const sourceKey = draggedTaskKey;
  draggedTaskKey = null;
  if (!sourceKey || sourceKey === targetKey) return;

  const draggedTask = state.tasks.find((t) => taskKey(t) === sourceKey);
  const targetTask = state.tasks.find((t) => taskKey(t) === targetKey);
  if (!draggedTask || !targetTask) return;
  if (draggedTask._repo !== targetTask._repo) {
    alert("Can't reorder between public and private tasks — only within the same list.");
    return;
  }
  await reorderTask(draggedTask, targetTask);
}

function onTaskDragEnd(e) {
  e.currentTarget.classList.remove("dragging");
  document.querySelectorAll(".task-card.drag-over").forEach((c) => c.classList.remove("drag-over"));
  draggedTaskKey = null;
}

async function reorderTask(draggedTask, targetTask) {
  if (!requireToken()) return;
  try {
    await saveOrQueue(makeOp("move", draggedTask._repo, { taskId: draggedTask.id, before: targetTask.id, label: `Reorder: ${draggedTask.title}` }));
    renderActive();
  } catch (err) {
    alert(`Couldn't save new order: ${err.message}`);
  }
}

// ---------- task title editing (double-click, or press-and-hold on touch) ----------
function setupTaskTitleEditing(task, card) {
  const titleEl = card.querySelector(".task-title");
  titleEl.addEventListener("dblclick", (e) => {
    e.stopPropagation();
    enterTaskTitleEditMode(task, card);
  });

  // Double-click doesn't fire reliably on touch, so a long-press does the same thing.
  // Guarded against drags: any real pointer movement cancels the hold timer.
  let holdTimer = null;
  let moved = false;
  titleEl.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    moved = false;
    holdTimer = setTimeout(() => {
      if (!moved) enterTaskTitleEditMode(task, card);
    }, 550);
  });
  titleEl.addEventListener("pointermove", () => { moved = true; });
  ["pointerup", "pointercancel", "pointerleave"].forEach((ev) =>
    titleEl.addEventListener(ev, () => clearTimeout(holdTimer))
  );
}

// Both places a title can be renamed from (an Active-tab card, or the Assistance
// detail header) share this — only the DOM cleanup around the swap differs.
function renameTaskInline(task, titleEl, { onBeforeEdit, onDone, inputClassName = "task-title-edit" } = {}) {
  if (onBeforeEdit) onBeforeEdit();

  // A textarea, not an input, so a long title wraps and shows in full while editing.
  const input = document.createElement("textarea");
  input.rows = 1;
  input.className = inputClassName;
  input.value = task.title;
  titleEl.replaceWith(input);
  const grow = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight}px`; };
  input.addEventListener("input", grow);
  grow();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  let settled = false;
  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    const newTitle = input.value.trim();
    if (!commit || !newTitle || newTitle === task.title) {
      onDone();
      return;
    }
    if (!requireToken()) {
      onDone();
      return;
    }
    try {
      await saveOrQueue(makeOp("fields", task._repo, { taskId: task.id, fields: { title: newTitle }, label: `Rename task: ${task.title} → ${newTitle}` }));
      task.title = newTitle;
      onDone();
    } catch (err) {
      alert(`Couldn't save: ${err.message}`);
      onDone();
    }
  };

  input.addEventListener("blur", () => finish(true));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    if (e.key === "Escape") { e.preventDefault(); finish(false); }
  });
}

function enterTaskTitleEditMode(task, card) {
  if (card.classList.contains("editing")) return;
  const titleEl = card.querySelector(".task-title");
  renameTaskInline(task, titleEl, {
    onBeforeEdit: () => {
      card.classList.add("editing");
      card.draggable = false;
    },
    onDone: () => {
      renderActive();
      renderAssistList();
      renderAssistDetail();
    },
  });
}

// Only tasks explicitly opted in show up in Assistance (and get worked on by the
// morning routine) — otherwise every passing errand would pull research effort.
function assistTasks() {
  return state.tasks.filter(isAssisted);
}

// Assist on a parent covers its subtasks too: they count as assisted (and show up in
// Assistance) without their own assist flag being flipped.
function isAssisted(t) {
  return !!t.assist || !!parentTaskOf(t)?.assist;
}
const assistInherited = (t) => !t.assist && isAssisted(t);

async function toggleAssist(task, btnEl) {
  if (!requireToken()) return;
  const next = !task.assist;
  btnEl.disabled = true;
  try {
    await saveOrQueue(makeOp("fields", task._repo, { taskId: task.id, fields: { assist: next }, label: `${next ? "Enable" : "Disable"} assistance: ${task.title}` }));
    task.assist = next;
    if (!next && state.selectedAssistKey === taskKey(task)) state.selectedAssistKey = null;
    renderActive();
    renderAssistList();
    renderAssistDetail();
    renderAssistTabCount();
  } catch (err) {
    alert(`Couldn't update assistance setting: ${err.message}`);
    btnEl.disabled = false;
  }
}

function renderAssistTabCount() {
  const tabBtn = document.querySelector('.tab-btn[data-tab="assist"]');
  if (!tabBtn) return;
  const n = assistTasks().length;
  tabBtn.title = n ? `Assistance (${n})` : "Assistance";
  tabBtn.innerHTML = `<span class="assist-tab-star">✦</span>${n ? `<span class="assist-tab-count" role="img" aria-label="${n} tasks">${n}</span>` : ""}`;
}

const stripRepo = ({ _repo, ...rest }) => rest;

// Two repos can't be written in one go, so the copy lands in the new one before it leaves the
// old one (`after`): if the connection drops in between, the task is briefly in both, never gone.
async function toggleVisibility(task, btnEl) {
  if (!requireToken()) return;
  const from = task._repo;
  const to = from === "private" ? "public" : "private";
  const now = state.tasks.find((t) => taskKey(t) === taskKey(task)) || task;
  const add = makeOp("add", to, { task: stripRepo(now), replace: true, label: `Make ${to}: ${now.title}` });
  const remove = makeOp("delete", from, { taskId: now.id, after: add.id, label: `Remove from ${from}: ${now.title}` });
  btnEl.disabled = true;
  try {
    await saveOrQueue([add, remove]);
    const newKey = taskKey({ ...now, _repo: to });
    if (state.selectedAssistKey === taskKey(now)) state.selectedAssistKey = newKey;
    if (state.selectedActiveTaskKey === taskKey(now)) state.selectedActiveTaskKey = newKey;
    renderAfterLoad();
  } catch (err) {
    alert(`Couldn't move task: ${err.message}`);
    btnEl.disabled = false;
  }
}

// ---------- completing a task ----------
// Ticking a box completes it immediately — no modal in the way. A note/photo is
// optional and offered afterward via the toast, so adding one is a choice, not a toll.
async function completeTask(task, checkBtn) {
  if (!requireToken()) return;
  // The task being completed may be showing in more places than just wherever the
  // click came from — e.g. its Active-list card next to its own open detail panel —
  // so animate every check button for it, not just the one that was clicked.
  const card = document.querySelector(`.task-card[data-task-key="${CSS.escape(taskKey(task))}"]`);
  const checkBtns = new Set([checkBtn, card ? card.querySelector(".check") : null].filter(Boolean));
  checkBtns.forEach((btn) => {
    btn.classList.add("checked");
    burst(btn);
  });
  playComplete();
  if (card) card.classList.add("completing");

  try {
    // Carry the task's own notes and the agent's suggestions into history — otherwise
    // completing a task silently threw away everything that had been built up on it.
    const carriedNotes = noteItems(task);
    const carriedClaudeNotes = claudeNoteItems(task);
    const entry = {
      id: task.id,
      title: task.title,
      category: task.category,
      completedDate: new Date().toISOString().slice(0, 10),
      note: "",
      images: [],
      ...(carriedNotes.length ? { noteItems: carriedNotes } : {}),
      ...(carriedClaudeNotes.length ? { claudeNotes: carriedClaudeNotes } : {}),
      ...((task.suggestions || []).length ? { suggestions: task.suggestions } : {}),
    };

    // History is written first, then the removal (see saveBatch): never erased with no record.
    const outcome = await saveOrQueue(makeOp("complete", task._repo, { taskId: task.id, entry, label: `Complete task: ${task.title}` }));

    if (state.selectedAssistKey === taskKey(task)) state.selectedAssistKey = null;
    if (card) setTimeout(() => renderActive(), 350);
    else renderActive();
    renderTree();
    renderCategoryOptions();
    renderAssistList();
    renderAssistDetail();
    renderAssistTabCount();

    showToast({
      message: outcome === "queued" ? `✓ Completed "${task.title}" (syncs when you're back online)` : `✓ Completed "${task.title}"`,
      actionLabel: "Add note",
      onAction: () => openNoteDialog({ ...entry, _repo: task._repo }),
      duration: 7000,
    });
  } catch (err) {
    alert(`Couldn't save to GitHub: ${err.message}`);
    if (card) card.classList.remove("completing");
    checkBtns.forEach((btn) => btn.classList.remove("checked"));
  }
}

// Editing a note on an already-completed task, reached only from the toast above —
// this dialog is opt-in follow-up, never a gate on completing the task itself.
function openNoteDialog(entry) {
  state.pendingNoteEdit = entry;
  el("#complete-note").value = entry.note || "";
  el("#complete-image").value = "";
  el("#complete-dialog-error").textContent = "";
  const saveBtn = el("#complete-confirm");
  saveBtn.disabled = false;
  saveBtn.textContent = "Save note";
  el("#complete-cancel").disabled = false;
  el("#complete-dialog").showModal();
}

el("#complete-cancel").addEventListener("click", () => el("#complete-dialog").close());

function setDialogError(msg) {
  const box = el("#complete-dialog-error");
  if (box) box.textContent = msg || "";
}

el("#complete-form").addEventListener("submit", async (e) => {
  // No method="dialog" on this form anymore, and preventDefault here, on purpose: that
  // markup used to close the dialog the instant you hit submit, before any async save
  // ran — so a failed save (e.g. an oversized image) still lost the note you'd just
  // typed, because the textarea was already gone. Now the dialog only closes once we
  // actually know the note saved.
  e.preventDefault();
  const entry = state.pendingNoteEdit;
  if (!entry) return;
  const repo = repoFor(entry._repo);
  const note = el("#complete-note").value.trim();
  const file = el("#complete-image").files[0];
  const saveBtn = el("#complete-confirm");
  const cancelBtn = el("#complete-cancel");

  setDialogError("");
  saveBtn.disabled = true;
  cancelBtn.disabled = true;
  saveBtn.textContent = "Saving…";

  try {
    // Save the note text first and independently of any image — a failed photo upload
    // should never be able to cost you the words you already wrote. Offline, the words
    // wait in the outbox like any other one-task change; the photo needs a connection.
    let images = entry.images || [];
    await saveOrQueue(makeOp("historyNote", entry._repo, { entryId: entry.id, note, label: `Update note: ${entry.title}` }));
    renderTree();
    el("#complete-dialog").close();

    if (file) {
      try {
        const compressed = await compressImage(file);
        const base64 = await blobToBase64(compressed);
        const safeCat = entry.category.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const imagePath = `images/${safeCat}/${entry.id}.jpg`;
        await ghPutImage(repo, imagePath, base64, `Add image for ${entry.title}`);
        images = [imagePath];
        await saveOrQueue(makeOp("historyFields", entry._repo, { entryId: entry.id, fields: { images }, label: `Add image: ${entry.title}` }));
        renderTree();
      } catch (imgErr) {
        alert(`Your note saved, but the photo didn't upload: ${imgErr.message}\n\nThe note itself is safe — you can try attaching the photo again from the History tab later.`);
      }
    }
  } catch (err) {
    saveBtn.disabled = false;
    cancelBtn.disabled = false;
    saveBtn.textContent = "Save note";
    setDialogError(`Couldn't save: ${err.message}`);
  }
});

// ---------- deleting a task ----------
// No confirm dialog — delete happens immediately and can be undone from the toast for
// a few seconds, which is faster for the common case (no popup) without making a
// mis-tap unrecoverable. The op waits in the outbox until the undo window closes (`hold`), so
// Undo just takes it back out, and closing the page meanwhile doesn't lose the delete.
const DELETE_UNDO_MS = 6000;
const undoHold = () => ({ hold: Date.now() + DELETE_UNDO_MS + 300 });
const idAfter = (list, id) => list[list.findIndex((x) => x.id === id) + 1]?.id; // where to put it back

async function deleteTask(task, card) {
  if (!requireToken()) return;
  const now = state.tasks.find((t) => taskKey(t) === taskKey(task)) || task;
  const before = idAfter(state.tasks.filter((t) => t._repo === now._repo), now.id);
  const op = makeOp("delete", now._repo, { taskId: now.id, ...undoHold(), label: `Delete task: ${now.title}` });
  const refresh = () => {
    renderCategoryOptions();
    renderAssistList();
    renderAssistTabCount();
  };
  try {
    await saveOrQueue(op);
  } catch (err) {
    alert(`Couldn't delete "${now.title}": ${err.message}`);
    return;
  }
  if (card) card.classList.add("completing");
  refresh();
  if (state.selectedAssistKey === taskKey(now)) {
    state.selectedAssistKey = null;
    renderAssistDetail();
  }
  if (card) setTimeout(() => card.remove(), 300);
  else renderActive();

  showToast({
    message: `Deleted "${now.title}"`,
    actionLabel: "Undo",
    duration: DELETE_UNDO_MS,
    onAction: () => {
      undoOp(op, makeOp("add", now._repo, { task: stripRepo(now), before, label: `Undo delete: ${now.title}` }));
      renderActive();
      refresh();
    },
  });
}

// ---------- toasts ----------
function showToast({ message, actionLabel, onAction, duration = 5000 }) {
  const container = el("#toast-container");
  const toast = document.createElement("div");
  toast.className = "toast";
  const msg = document.createElement("span");
  msg.className = "toast-msg";
  msg.textContent = message;
  toast.appendChild(msg);

  const remove = () => {
    toast.classList.add("toast-out");
    setTimeout(() => toast.remove(), 200);
  };

  if (actionLabel && onAction) {
    const btn = document.createElement("button");
    btn.className = "toast-action";
    btn.type = "button";
    btn.textContent = actionLabel;
    btn.addEventListener("click", () => {
      onAction();
      remove();
    });
    toast.appendChild(btn);
  }

  const closeBtn = document.createElement("button");
  closeBtn.className = "toast-close";
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Dismiss");
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", remove);
  toast.appendChild(closeBtn);

  container.appendChild(toast);
  setTimeout(remove, duration);
}

// Phone screenshots routinely land at 1-5MB, well past GitHub's practical ~1MB limit for
// a single Contents-API PUT — that mismatch is what silently failed uploads before. Scale
// down and re-encode as JPEG so a typical screenshot comes in well under the limit.
function compressImage(file, maxDim = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Could not process image"))), "image/jpeg", quality);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not load image"));
    };
    img.src = url;
  });
}

// Lets a screenshot (Ctrl+V, or right-click "Copy Image") land straight in the note's
// file input via a synthetic DataTransfer — the submit handler then treats it exactly
// like a picked file, no separate code path needed. Bound to the text input rather
// than the whole form since that's where focus naturally is when you go to paste.
function setupPasteImage(textInput, fileInput, statusEl) {
  textInput.addEventListener("paste", (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (!file) continue;
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event("change"));
        if (statusEl) statusEl.textContent = "Image pasted — will attach when you add the note.";
        e.preventDefault();
        break;
      }
    }
  });
}

// Replaces the native file input's cramped "No file chosen" text with a proper
// preview (thumbnail for images, filename for anything else) plus a clear button —
// this is what was overflowing/looking broken in the screenshot that prompted it.
function setupAttachmentPreview(fileInput, previewEl) {
  const clear = () => {
    fileInput.value = "";
    previewEl.classList.remove("showing");
    previewEl.innerHTML = "";
  };
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (!file) { clear(); return; }
    const isImage = file.type.startsWith("image/");
    previewEl.innerHTML = `
      ${isImage ? `<img alt="">` : "📄"}
      <span class="attachment-name">${esc(file.name)}</span>
      <button type="button" class="attachment-clear" aria-label="Remove attachment" title="Remove">✕</button>
    `;
    previewEl.classList.add("showing");
    if (isImage) previewEl.querySelector("img").src = URL.createObjectURL(file);
    previewEl.querySelector(".attachment-clear").addEventListener("click", (e) => {
      e.preventDefault();
      clear();
    });
  });
}

// Images get compressed/re-encoded as before; anything else (PDFs, etc.) uploads
// as-is. Returns the fields to merge into the note item — `image` for images (as
// already used everywhere images render) or `file` for other attachment types.
async function uploadNoteAttachment(task, noteId, file) {
  const repo = repoFor(task._repo);
  const safeCat = task.category.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  if (file.type.startsWith("image/")) {
    const compressed = await compressImage(file);
    const base64 = await blobToBase64(compressed);
    const imagePath = `images/${safeCat}/${task.id}-${noteId}.jpg`;
    await ghPutImage(repo, imagePath, base64, `Add image for note: ${task.title}`);
    return { image: imagePath };
  }
  const ext = (file.name.split(".").pop() || "").toLowerCase().replace(/[^a-z0-9]/g, "") || "pdf";
  const base64 = await blobToBase64(file);
  const filePath = `images/${safeCat}/${task.id}-${noteId}.${ext}`;
  await ghPutImage(repo, filePath, base64, `Add attachment for note: ${task.title}`);
  return { file: { path: filePath, name: file.name } };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// ---------- adding a task ----------
el("#add-visibility").addEventListener("click", () => {
  state.newTaskVisibility = state.newTaskVisibility === "public" ? "private" : "public";
  renderVisibilityToggle();
});
function renderVisibilityToggle() {
  const isPublic = state.newTaskVisibility === "public";
  const btn = el("#add-visibility");
  btn.textContent = isPublic ? "[PUB]" : "[PRI]";
  btn.classList.toggle("public", isPublic);
  btn.classList.toggle("private", !isPublic);
  btn.title = isPublic
    ? "New task will be public — click to make it private"
    : "New task will be private — click to make it public";
}
// New tasks start private once the private repo is reachable (needs a token); otherwise public.
state.newTaskVisibility = getToken() ? "private" : "public";
renderVisibilityToggle();

el("#add-assist").addEventListener("click", () => {
  state.newTaskAssist = !state.newTaskAssist;
  renderAssistAddToggle();
});
function renderAssistAddToggle() {
  const btn = el("#add-assist");
  btn.classList.toggle("on", state.newTaskAssist);
  btn.title = state.newTaskAssist
    ? "New task will start with AI assistance on — click to turn off"
    : "Click to have an AI assistant work on this task once added";
}
renderAssistAddToggle();

setupCategoryCombo();
setupColumnResize();
setupTextareaAutoGrow(el("#add-title"), { submitOnEnter: () => el("#add-form").requestSubmit() });

// Grows a textarea as its wrapped text takes more lines (capped by its own CSS
// max-height, which then scrolls) — used for the new-task title and every "add
// a note" field, so typing more than a few words wraps and grows the box
// instead of scrolling sideways in a single line. Note textareas get re-wired
// on every re-render (they're rebuilt from scratch each time, like their
// paste/attachment handlers).
//
// The title field submits on Enter, like a normal text input (Shift+Enter for
// a real line break) — titles are short one-liners. Notes are the opposite:
// they're meant to hold multi-line lists and paragraphs, so plain Enter just
// breaks the line and Cmd/Ctrl+Enter submits instead, matching the shortcut
// the existing edit-note textarea already uses.
function setupTextareaAutoGrow(textarea, { submitOnEnter, submitOnModEnter } = {}) {
  const grow = () => {
    textarea.style.height = "auto";
    const needed = textarea.scrollHeight;
    const max = parseFloat(getComputedStyle(textarea).maxHeight) || Infinity;
    textarea.style.height = `${Math.min(needed, max)}px`;
    // Only turn on scrolling once content genuinely exceeds the cap — otherwise a
    // textarea's scrollHeight can read a hair taller than its own set height (a
    // well-known cross-browser rounding quirk), showing a full-track scrollbar
    // that has nothing to actually scroll.
    textarea.style.overflowY = needed > max ? "auto" : "hidden";
  };
  textarea.addEventListener("input", grow);
  if (submitOnEnter) {
    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submitOnEnter();
      }
    });
  }
  if (submitOnModEnter) {
    textarea.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        submitOnModEnter();
      }
    });
  }
  grow();
}

// ---------- drag-to-resize columns (desktop only — hidden on mobile via CSS) ----------
function setupColumnResize() {
  const MIN_WIDTH = 160;
  const MAX_WIDTH = 900;

  function makeResizable(handle, col, storageKey) {
    if (!handle || !col) return;
    const saved = parseInt(localStorage.getItem(storageKey), 10);
    if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) col.style.width = `${saved}px`;

    let startX = 0;
    let startWidth = 0;

    function onMove(e) {
      const clientX = e.touches ? e.touches[0].clientX : e.clientX;
      const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + (clientX - startX)));
      col.style.width = `${width}px`;
    }
    function onEnd() {
      handle.classList.remove("dragging");
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onEnd);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      localStorage.setItem(storageKey, parseInt(col.style.width, 10));
    }
    function onStart(e) {
      e.preventDefault();
      startX = e.touches ? e.touches[0].clientX : e.clientX;
      startWidth = col.getBoundingClientRect().width;
      handle.classList.add("dragging");
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onEnd);
      document.addEventListener("touchmove", onMove, { passive: false });
      document.addEventListener("touchend", onEnd);
    }
    handle.addEventListener("mousedown", onStart);
    handle.addEventListener("touchstart", onStart, { passive: false });
  }

  makeResizable(el("#categories-resize-handle"), el("#active-col-categories"), "tasks_col_categories_width");
  makeResizable(el("#tasks-resize-handle"), el("#active-col-tasks"), "tasks_col_tasks_width");
  makeResizable(el("#detail-resize-handle"), el("#active-col-detail"), "tasks_col_detail_width");
}

el("#add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!requireToken()) return;
  const title = el("#add-title").value.trim();
  const category = el("#add-category").value.trim();
  if (!title) return;
  if (!category) {
    el("#add-category").focus();
    openCategoryMenu();
    return;
  }

  const visibility = state.newTaskVisibility;
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") + "-" + Date.now().toString(36);
  const task = { id, title, category, created: new Date().toISOString().slice(0, 10), notes: "", assist: state.newTaskAssist };

  const afterAdd = () => {
    playBlip();
    renderActive();
    renderCategoryOptions();
    renderAssistList();
    renderAssistTabCount();
    el("#add-form").reset();
    el("#add-title").style.height = "auto";
    applyDefaultCategory();
    state.newTaskAssist = false;
    renderAssistAddToggle();
  };

  try {
    await saveOrQueue(makeOp("add", visibility, { task, label: `Add task: ${title}` }));
    afterAdd();
  } catch (err) {
    alert(`Couldn't save to GitHub: ${err.message}`);
  }
});

// ---------- rendering: level-up tree ----------
// A fixed palette, hashed by category name, gives each category a consistent color
// across the app's lifetime without having to store a color choice anywhere — same
// category always lands on the same color. Reuses the confetti palette for a
// consistent visual language with the rest of the app.
const CATEGORY_PALETTE = ["#5fe3a1", "#7c9bff", "#ffb86b", "#ff6b9d", "#ffe66b", "#b388ff", "#4dd0e1"];
function categoryColor(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return CATEGORY_PALETTE[hash % CATEGORY_PALETTE.length];
}

// One chronological spine across every category, instead of a separate branch per
// category — each entry's dot is colored by its category (see categoryColor), so
// the timeline reads like a simple git-log graph: one line, colored "lanes" by
// category, without the layout complexity of dots actually diverging/merging.
let treeStale = false;
function renderTree() {
  // Hundreds of rows, so it's only drawn while the History tab is showing (see switchToTab).
  treeStale = el("#tree-view").classList.contains("hidden");
  if (treeStale) return;
  const container = el("#tree-groups");
  container.innerHTML = "";
  if (state.history.length === 0) {
    container.innerHTML = `<div class="empty-state">Complete a task to start building your history.</div>`;
    return;
  }
  const rail = document.createElement("div");
  rail.className = "tree-rail";
  let lastDate = null;
  state.history
    .slice()
    .sort((a, b) => b.completedDate.localeCompare(a.completedDate))
    .forEach((entry) => {
      if (entry.completedDate !== lastDate) {
        lastDate = entry.completedDate;
        rail.appendChild(dayDividerEl(entry.completedDate));
      }
      rail.appendChild(historyNodeEl(entry));
    });
  container.appendChild(rail);
}

// A day only needs to be labelled once — every entry under it already carries no
// date of its own (see historyNodeEl), which is also what fixed the mobile layout
// where date + badges + delete used to fight the title for space on one line.
function dayDividerEl(dateStr) {
  const div = document.createElement("div");
  div.className = "tree-day-divider";
  const d = new Date(dateStr + "T00:00:00");
  div.textContent = isNaN(d)
    ? dateStr
    : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return div;
}

// Which history entries are expanded, keyed like taskKey() — a plain Set survives
// re-renders (triggered by e.g. deleting a sibling entry) so toggling stays put.
const expandedHistoryNodes = persistentSet("tasks_expanded_history_nodes");
const historyNodeKey = (entry) => `${entry._repo}::${entry.id}`;

function historyNodeEl(entry) {
  const key = historyNodeKey(entry);
  const expanded = expandedHistoryNodes.has(key);
  const items = entry.noteItems || [];
  const claudeNotes = entry.claudeNotes || [];
  const suggestions = entry.suggestions || [];
  const images = entry.images || [];

  const badges = [];
  if (entry.note) badges.push(`<span class="badge badge-note" title="Completion note">📝</span>`);
  if (images.length) badges.push(`<span class="badge badge-note" title="${images.length} photo(s)">🖼 ${images.length}</span>`);
  if (items.length) badges.push(`<span class="badge badge-note" title="${items.length} note(s)">✎ ${items.length}</span>`);
  if (claudeNotes.length) badges.push(`<span class="badge badge-note" title="${claudeNotes.length} agent note(s)">🤖 ${claudeNotes.length}</span>`);
  if (suggestions.length) badges.push(`<span class="badge badge-sug" title="${suggestions.length} suggestion(s)">✦ ${suggestions.length}</span>`);
  const hasDetail = badges.length > 0;

  const color = categoryColor(entry.category);
  const node = document.createElement("div");
  node.className = "tree-node";
  node.dataset.key = key;
  node.style.setProperty("--lane-color", color);
  node.innerHTML = `
    <div class="node-row${hasDetail ? " node-row-toggle" : ""}">
      ${hasDetail ? `<button class="node-toggle" aria-label="${expanded ? "Collapse" : "Expand"}">${expanded ? "▾" : "▸"}</button>` : `<span class="node-toggle-spacer"></span>`}
      <span class="node-title">${esc(entry.title)}</span>
    </div>
    <div class="node-meta-row">
      <span class="history-cat-badge" style="color: ${color}; border-color: ${color};">${esc(entry.category)}</span>
      ${badges.join("")}
      <button class="node-edit-note" aria-label="Add or edit note and photo" title="Add or edit note and photo">✎ Note</button>
      <button class="node-duplicate" aria-label="Duplicate to a new active task" title="Duplicate to a new active task">⧉</button>
      <button class="node-delete" aria-label="Delete from history">🗑</button>
    </div>
    ${expanded ? historyNodeDetailHtml(entry) : ""}
  `;

  node.querySelector(".node-edit-note").addEventListener("click", (e) => {
    e.stopPropagation();
    openNoteDialog(entry);
  });
  node.querySelector(".node-duplicate").addEventListener("click", (e) => {
    e.stopPropagation();
    duplicateHistoryEntry(entry);
  });
  node.querySelector(".node-delete").addEventListener("click", (e) => {
    e.stopPropagation();
    deleteHistoryEntry(entry, node);
  });
  if (hasDetail) {
    node.querySelector(".node-row-toggle").addEventListener("click", () => {
      if (expandedHistoryNodes.has(key)) expandedHistoryNodes.delete(key);
      else expandedHistoryNodes.add(key);
      renderTree();
    });
  }
  return node;
}

// Images render inline; anything else (PDFs, etc.) renders as a download link since
// browsers can't inline-preview arbitrary file types.
function noteAttachmentHtml(n) {
  if (n.image) return `<img src="${esc(n.image)}" class="note-image" alt="">`;
  if (n.file) return `<a href="${esc(n.file.path)}" target="_blank" rel="noopener noreferrer" class="note-file-link">📄 ${esc(n.file.name)}</a>`;
  return "";
}

// Attachments are stored as repo-relative paths. Files from the public repo are served by
// Pages at that same relative URL, but private-repo files aren't on the site at all (404),
// so those are read through the API with the token and shown from a blob URL instead.
const attachmentBlobUrls = new Map();
const ATTACHMENT_TYPES = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg",
  png: "image/png", gif: "image/gif", webp: "image/webp",
};

async function privateAttachmentUrl(path) {
  if (attachmentBlobUrls.has(path)) return attachmentBlobUrls.get(path);
  if (!getToken()) throw new Error("Add your GitHub token in Settings to open private attachments.");
  const res = await ghFetch(`${apiBase(PRIVATE_REPO)}/${path}`, {
    headers: { Authorization: `Bearer ${getToken()}`, Accept: "application/vnd.github.raw" },
  });
  if (!res.ok) throw new Error(`Couldn't read ${path}: ${res.status}`);
  const ext = path.split(".").pop().toLowerCase();
  const blob = new Blob([await res.arrayBuffer()], { type: ATTACHMENT_TYPES[ext] || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  attachmentBlobUrls.set(path, url);
  return url;
}

// Opened via a window created synchronously in the click, since browsers (mobile
// especially) block popups opened after an await.
document.addEventListener("click", async (e) => {
  const link = e.target.closest("a.note-file-link");
  if (!link) return;
  e.preventDefault();
  const win = window.open("", "_blank");
  const go = (url) => { if (win) win.location.href = url; else location.href = url; };
  try {
    const onSite = await fetch(link.href, { method: "HEAD" });
    go(onSite.ok ? link.href : await privateAttachmentUrl(link.getAttribute("href")));
  } catch (err) {
    if (win) win.close();
    alert(`Couldn't open attachment: ${err.message}`);
  }
});

// error doesn't bubble, so listen in the capture phase.
document.addEventListener("error", async (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || img.dataset.privateTried) return;
  const src = img.getAttribute("src");
  if (!src || /^(blob:|data:|https?:)/.test(src)) return;
  img.dataset.privateTried = "1";
  try { img.src = await privateAttachmentUrl(src); } catch (err) { /* stays broken, as before */ }
}, true);

// Shared by the History detail panel and the Active-tab task detail panel below —
// same read-only rendering either way (editing happens via double-click for the
// title and the Assistance tab for notes, never here).
function staticNoteListHtml(items) {
  return `<ul class="note-list note-list-static">${items.map((n) => `
    <li class="note-item${n.done ? " done" : ""}">
      <span class="note-check-static">${n.done ? "✓" : ""}</span>
      <div class="note-body">
        <div class="note-text">${linkify(n.text)}</div>
        ${noteAttachmentHtml(n)}
        <div class="note-time">${formatExact(n.updated || n.created)}${n.author ? ` · ${esc(n.author)}` : ""}</div>
      </div>
    </li>`).join("")}</ul>`;
}

// Static (History) context uses an absolute date+time rather than formatWhen's
// relative-then-decaying text — a history entry might be read months later, when
// "2h ago" would be meaningless anyway.
function formatExact(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Suggestions are historically plain strings ("a finding written by Claude"). To let
// entries carry which agent/model produced them without a breaking migration across
// two repos' worth of existing data, a suggestion may now ALSO be an object
// {text, author} — these two helpers read either shape transparently. Old plain-string
// suggestions keep working forever; only new ones written with a known author show a tag.
function suggestionText(s) {
  return typeof s === "string" ? s : s.text;
}
function suggestionAuthor(s) {
  return typeof s === "string" ? null : s.author || null;
}
function authorTagHtml(author) {
  return author ? `<span class="author-tag" title="${esc(author)}">${esc(author)}</span>` : "";
}

function suggestionsSectionHtml(suggestions) {
  return suggestions.length
    ? `<div class="node-detail-section">
        <h4>✦ Agent suggestions</h4>
        <ul class="suggestion-list">${suggestions.map((s) => `<li><div class="suggestion-main"><div class="suggestion-text">${linkify(suggestionText(s))}</div>${authorTagHtml(suggestionAuthor(s))}</div></li>`).join("")}</ul>
      </div>`
    : "";
}

function claudeNotesSectionHtml(claudeNotes) {
  return claudeNotes.length
    ? `<div class="node-detail-section">
        <h4>🤖 Agent notes</h4>
        ${staticNoteListHtml(claudeNotes)}
      </div>`
    : "";
}

function notesSectionHtml(items) {
  return items.length
    ? `<div class="node-detail-section">
        <h4>✎ Notes</h4>
        ${staticNoteListHtml(items)}
      </div>`
    : "";
}

function historyNodeDetailHtml(entry) {
  const items = entry.noteItems || [];
  const claudeNotes = entry.claudeNotes || [];
  const suggestions = entry.suggestions || [];
  const images = entry.images || [];
  return `
    <div class="node-detail">
      ${entry.note ? `<div class="node-note">${linkify(entry.note)}</div>` : ""}
      ${images.map((img) => `<img src="${esc(img)}" alt="">`).join("")}
      ${suggestionsSectionHtml(suggestions)}
      ${claudeNotesSectionHtml(claudeNotes)}
      ${notesSectionHtml(items)}
    </div>
  `;
}

// Active-tab equivalent of the Assistance detail panel — same editable notes (add,
// check off, edit, delete, attach a photo) so jotting a note never requires opting
// a task into assist first. Suggestions and Claude's notes stay read-only here
// (research/editing those happens via the Assistance tab or Claude itself); scoped
// with classes rather than the Assistance tab's global ids, since several of these
// can be expanded across different task cards at once.
function taskDetailHtml(task) {
  const items = noteItems(task);
  const claudeNotes = claudeNoteItems(task);
  const suggestions = task.suggestions || [];
  return `
    <div class="node-detail">
      ${suggestionsSectionHtml(suggestions)}
      ${claudeNotes.length ? `
        <div class="node-detail-section">
          <h4>🤖 Agent notes</h4>
          <ul class="note-list task-claude-note-list">${claudeNotes.map(claudeNoteItemHtml).join("")}</ul>
        </div>` : ""}
      <div class="node-detail-section">
        <h4>✎ Notes${items.length ? ` <span class="count" role="img" aria-label="${items.length} items">${items.length}</span>` : ""}</h4>
        ${items.length ? `<ul class="note-list task-note-list">${items.map(noteItemHtml).join("")}</ul>` : ""}
        <form class="add-note-form task-add-note-form">
          <textarea rows="1" class="task-add-note-input" placeholder="Add a note… (paste an image too)"></textarea>
          <input type="file" accept="image/*,application/pdf" class="task-add-note-image" title="Attach a photo or PDF (optional) — or just paste an image into the text field" />
          <span class="add-note-attachment-preview task-add-note-preview"></span>
          <button type="submit">Add</button>
        </form>
        <span class="assist-status task-note-status"></span>
      </div>
    </div>
  `;
}

// All handlers scoped to `card` (a specific task's DOM), not document-wide ids —
// several task cards can have their notes expanded and being edited at once.
function wireTaskDetailInteractivity(task, card) {
  const claudeNoteList = card.querySelector(".task-claude-note-list");
  if (claudeNoteList) {
    claudeNoteList.addEventListener("click", (e) => {
      const li = e.target.closest(".note-item");
      if (!li) return;
      const id = li.dataset.id;
      if (e.target.closest(".note-check")) toggleClaudeNoteDone(task, id);
      else if (e.target.closest(".note-delete")) deleteClaudeNoteItem(task, id, li);
    });
  }

  const noteList = card.querySelector(".task-note-list");
  if (noteList) {
    noteList.addEventListener("click", (e) => {
      const li = e.target.closest(".note-item");
      if (!li) return;
      const id = li.dataset.id;
      const note = noteItems(task).find((n) => n.id === id);
      if (!note) return;
      if (e.target.closest(".note-check")) toggleNoteDone(task, id);
      else if (e.target.closest(".note-edit")) enterNoteEditMode(task, li, note);
      else if (e.target.closest(".note-delete")) deleteNoteItem(task, id, li);
    });
  }

  const form = card.querySelector(".task-add-note-form");
  const statusEl = card.querySelector(".task-note-status");
  const imageInputEl = card.querySelector(".task-add-note-image");
  const noteInputEl = card.querySelector(".task-add-note-input");
  setupTextareaAutoGrow(noteInputEl, { submitOnModEnter: () => form.requestSubmit() });
  setupPasteImage(noteInputEl, imageInputEl, statusEl);
  setupAttachmentPreview(imageInputEl, card.querySelector(".task-add-note-preview"));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = card.querySelector(".task-add-note-input");
    const imageInput = card.querySelector(".task-add-note-image");
    const text = input.value.trim();
    const file = imageInput.files[0];
    if (!text || !requireToken()) return;
    const now = new Date().toISOString();
    const noteId = newNoteId();
    const newItems = [...noteItems(task), { id: noteId, text, done: false, created: now, updated: now }];
    statusEl.textContent = "Saving…";
    statusEl.className = "assist-status task-note-status";
    try {
      await saveNoteItems(task, newItems, `Add note: ${task.title}`);
      renderAssistList();
      renderAssistDetail();
      renderActive();

      if (file) {
        try {
          const attachment = await uploadNoteAttachment(task, noteId, file);
          const withAttachment = noteItems(task).map((n) => (n.id === noteId ? { ...n, ...attachment } : n));
          await saveNoteItems(task, withAttachment, `Add attachment for note: ${task.title}`);
          renderAssistList();
          renderAssistDetail();
          renderActive();
        } catch (imgErr) {
          alert(`Your note saved, but the attachment didn't upload: ${imgErr.message}\n\nThe note itself is safe.`);
        }
      }
    } catch (err) {
      statusEl.textContent = `Couldn't save: ${err.message}`;
      statusEl.className = "assist-status task-note-status error";
    }
  });
}

// Same instant + undo pattern as deleting an active task (see deleteTask).
async function deleteHistoryEntry(entry, nodeEl) {
  if (!requireToken()) return;
  const op = makeOp("historyDelete", entry._repo, { entryId: entry.id, ...undoHold(), label: `Delete history entry: ${entry.title}` });
  try {
    await saveOrQueue(op);
  } catch (err) {
    alert(`Couldn't delete "${entry.title}" from history: ${err.message}`);
    return;
  }
  nodeEl.classList.add("completing");
  setTimeout(() => nodeEl.remove(), 300);

  showToast({
    message: `Deleted "${entry.title}" from history`,
    actionLabel: "Undo",
    duration: DELETE_UNDO_MS,
    onAction: () => {
      undoOp(op, makeOp("historyAdd", entry._repo, { entry: stripRepo(entry), label: `Undo delete: ${entry.title}` }));
      renderTree();
    },
  });
}

// Spins up a fresh active task from a completed history entry — just title and
// category, same as typing it into the add-bar again. Notes/images/subtasks stay
// with the history entry rather than carrying over, since a duplicate is a new
// attempt at the task, not a copy of the old one's record.
async function duplicateHistoryEntry(entry) {
  if (!requireToken()) return;
  const id = entry.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") + "-" + Date.now().toString(36);
  const task = { id, title: entry.title, category: entry.category, created: new Date().toISOString().slice(0, 10), notes: "" };

  try {
    await saveOrQueue(makeOp("add", entry._repo, { task, label: `Add task: ${entry.title}` }));
    playBlip();
    renderActive();
    renderCategoryOptions();
    renderAssistList();
    renderAssistTabCount();
    showToast({ message: `Duplicated "${entry.title}" to Active` });
  } catch (err) {
    alert(`Couldn't save to GitHub: ${err.message}`);
  }
}

// ---------- assistance tab: suggestions + scratchpad per task ----------
const expandedAssistParents = persistentSet("tasks_expanded_assist_parents");

function renderAssistList() {
  saveUiState();
  const container = el("#assist-list");
  container.innerHTML = "";
  const tasks = assistTasks();
  if (tasks.length === 0) {
    container.innerHTML = `<div class="empty-state">No tasks opted in yet. Tap the ✦ on any task in the Active tab to have an AI assistant work on it.</div>`;
    return;
  }
  const keys = new Set(tasks.map(taskKey));
  const children = new Map();
  const roots = [];
  for (const task of tasks) {
    const parentKey = taskKey({ _repo: task._repo, id: task.parentId });
    if (!task.parentId || parentKey === taskKey(task) || !keys.has(parentKey)) {
      roots.push(task);
    } else {
      if (!children.has(parentKey)) children.set(parentKey, []);
      children.get(parentKey).push(task);
    }
  }

  let branchNumber = 0;
  function appendBranch(target, task) {
    const key = taskKey(task);
    const kids = children.get(key) || [];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "assist-item" + (key === state.selectedAssistKey ? " selected" : "");
    const badges = [];
    if ((task.suggestions || []).length) badges.push(`<span class="badge badge-sug" title="${task.suggestions.length} suggestion(s)">✦ ${task.suggestions.length}</span>`);
    if (claudeNoteItems(task).some((n) => !n.done)) badges.push(`<span class="badge badge-note" title="An agent did something here you haven't checked off yet">🤖</span>`);
    if (noteItems(task).length) badges.push(`<span class="badge badge-note" title="${noteItems(task).length} note(s)">✎ ${noteItems(task).length}</span>`);
    btn.innerHTML = `<span class="assist-item-title">${esc(task.title)}</span>${badges.join("")}`;
    btn.addEventListener("click", () => selectAssistTask(task));
    if (!kids.length) {
      target.appendChild(btn);
      return;
    }

    const row = document.createElement("div");
    row.className = "assist-branch-row";
    const group = document.createElement("div");
    group.className = "assist-subtasks";
    group.id = `assist-subtasks-${++branchNumber}`;
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "assist-branch-toggle";
    toggle.setAttribute("aria-controls", group.id);
    function showExpanded(expanded) {
      group.hidden = !expanded;
      toggle.setAttribute("aria-expanded", String(expanded));
      const label = `${expanded ? "Hide" : "Show"} ${kids.length} ${kids.length === 1 ? "subtask" : "subtasks"} for ${task.title}`;
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
      toggle.textContent = `${expanded ? "▾" : "▸"} ${kids.length}`;
    }
    toggle.addEventListener("click", () => {
      const expanded = group.hidden;
      if (expanded) expandedAssistParents.add(key);
      else expandedAssistParents.delete(key);
      showExpanded(expanded);
    });
    showExpanded(expandedAssistParents.has(key));
    row.append(btn, toggle);
    kids.forEach((child) => appendBranch(group, child));
    target.append(row, group);
  }

  const groups = groupBy(roots, "category");
  Object.keys(groups).sort().forEach((cat) => {
    const catEl = document.createElement("div");
    catEl.className = "assist-cat";
    catEl.textContent = cat;
    container.appendChild(catEl);
    groups[cat].forEach((task) => appendBranch(container, task));
  });
}

function selectAssistTask(task) {
  state.selectedAssistKey = taskKey(task);
  renderAssistList();
  renderAssistDetail();
}

// Notes used to be one big scratchpad string. They're now a list of individually
// addable/editable/completable items, like the suggestions list next to them —
// this reads any task, migrated or not, so old data keeps working until it's touched.
function noteItems(task) {
  if (task.noteItems) return task.noteItems;
  if (task.scratchpad && task.scratchpad.trim()) {
    return [{
      id: "legacy", text: task.scratchpad, done: false,
      created: task.scratchpadUpdated || task.created, updated: task.scratchpadUpdated || task.created,
    }];
  }
  return [];
}

function newNoteId() {
  return "n-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function notesChange(base, newItems) {
  const before = new Map(base.map((n) => [n.id, JSON.stringify(n)]));
  return {
    upserts: newItems.filter((n) => before.get(n.id) !== JSON.stringify(n)),
    deletes: base.filter((n) => !newItems.some((m) => m.id === n.id)).map((n) => n.id),
  };
}

// Every note write also drops the legacy scratchpad fields, so a task migrates to the
// new shape the first time anyone touches its notes — no separate migration step needed.
// Only what changed relative to the notes as they were before this edit is sent, and merged by id into the task's current notes: a stale page can't wipe a note added on
// another device, and the same change can wait in the outbox while offline.
async function saveNoteItems(task, newItems, message) {
  await saveOrQueue(makeOp("notes", task._repo, { taskId: task.id, ...notesChange(noteItems(task), newItems), label: message }));
  task.noteItems = newItems;
  delete task.scratchpad;
  delete task.scratchpadUpdated;
}

function renderAssistDetail() {
  const container = el("#assist-detail");
  const task = assistTasks().find((t) => taskKey(t) === state.selectedAssistKey);
  if (!task) {
    container.innerHTML = assistTasks().length
      ? `<div class="empty-state">Pick a task on the left to see what an AI assistant has worked out and to jot down your own thinking.</div>`
      : `<div class="empty-state">Nothing here yet. Go to the Active tab and tap ✦ on a task you want help with — it'll show up here with the agent's findings.</div>`;
    return;
  }
  const suggestions = task.suggestions || [];
  const items = noteItems(task);
  const cNotes = claudeNoteItems(task);

  container.innerHTML = `
    <div class="assist-head">
      <div class="assist-head-row">
        <div class="assist-head-top">
          <button class="check" aria-label="Complete task">
            <svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>
          </button>
          <h2 class="assist-title" title="Double-click to rename">${esc(task.title)}</h2>
          <button class="task-menu-btn" aria-label="More options" title="More options (or right-click)">⋮</button>
        </div>
      </div>
      ${subtaskParentLinkHtml(task)}
      <div class="assist-meta">
        ${esc(task.category)} · ${visTagHtml(task._repo)} · added ${esc(task.created || "—")}
        ${assistInherited(task) ? `<span class="assist-inherited-note">· assisted via its parent task</span>` : `<button class="assist-stop-btn" type="button">Stop assistance</button>`}
      </div>
    </div>

    <div class="assist-section">
      <h3>✦ Agent suggestions${suggestions.length ? ` <span class="count" role="img" aria-label="${suggestions.length} items">${suggestions.length}</span>` : ""}</h3>
      ${suggestions.length
        ? `<ul class="suggestion-list">${suggestions.map((s, i) => `
            <li>
              <div class="suggestion-main">
                <div class="suggestion-text">${linkify(suggestionText(s))}</div>
                ${authorTagHtml(suggestionAuthor(s))}
              </div>
              <button class="suggestion-add" data-i="${i}" type="button" title="Copy this into your notes as its own item">→ notes</button>
            </li>`).join("")}</ul>`
        : `<div class="assist-hint">Nothing yet. Mention this task to an AI assistant in a chat and it can leave findings, next steps or subtasks here for you to come back to.</div>`}
    </div>

    <div class="assist-section">
      <h3>🤖 Agent notes${cNotes.length ? ` <span class="count" role="img" aria-label="${cNotes.length} items">${cNotes.length}</span>` : ""}</h3>
      ${cNotes.length
        ? `<ul class="note-list" id="claude-note-list">${cNotes.map(claudeNoteItemHtml).join("")}</ul>`
        : `<div class="assist-hint">Nothing here yet. When an AI assistant actually does something on this task (not just research), it records it here — tick the box once you've seen it.</div>`}
    </div>

    <div class="assist-section">
      <h3>✎ Your notes${items.length ? ` <span class="count" role="img" aria-label="${items.length} items">${items.length}</span>` : ""}</h3>
      ${items.length ? `<ul class="note-list" id="note-list">${items.map(noteItemHtml).join("")}</ul>` : ""}
      ${items.length === 0 ? `<div class="assist-hint">No notes yet — add one below. Ideas, plans, links, anything you want to remember about this task.</div>` : ""}
      <form id="add-note-form" class="add-note-form">
        <textarea id="add-note-input" rows="1" placeholder="Add a note… (paste an image too)"></textarea>
        <input id="add-note-image" type="file" accept="image/*,application/pdf" title="Attach a photo or PDF (optional) — or just paste an image into the text field" />
        <span class="add-note-attachment-preview" id="add-note-preview"></span>
        <button type="submit">Add</button>
      </form>
      <span class="assist-status" id="assist-status"></span>
    </div>
  `;

  setupTextareaAutoGrow(el("#add-note-input"), { submitOnModEnter: () => el("#add-note-form").requestSubmit() });
  setupPasteImage(el("#add-note-input"), el("#add-note-image"), el("#assist-status"));
  setupAttachmentPreview(el("#add-note-image"), el("#add-note-preview"));

  wireSubtaskParentLink(container, task);
  container.querySelector(".check").addEventListener("click", (e) => completeTask(task, e.currentTarget));
  const menuBtn = container.querySelector(".task-menu-btn");
  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const r = menuBtn.getBoundingClientRect();
    openTaskOptionsMenu(task, r.left, r.bottom + 4);
  });
  const headTop = container.querySelector(".assist-head-top");
  headTop.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openTaskOptionsMenu(task, e.clientX, e.clientY);
  });
  container.querySelector(".assist-stop-btn")?.addEventListener("click", (e) => toggleAssist(task, e.currentTarget));
  const assistTitleEl = container.querySelector(".assist-title");
  assistTitleEl.addEventListener("dblclick", () => {
    renameTaskInline(task, assistTitleEl, {
      inputClassName: "assist-title-edit",
      onDone: () => {
        renderAssistList();
        renderAssistDetail();
        renderActive();
      },
    });
  });

  const noteList = el("#note-list");
  if (noteList) {
    noteList.addEventListener("click", (e) => {
      const li = e.target.closest(".note-item");
      if (!li) return;
      const id = li.dataset.id;
      const note = noteItems(task).find((n) => n.id === id);
      if (!note) return;
      if (e.target.closest(".note-check")) toggleNoteDone(task, id);
      else if (e.target.closest(".note-edit")) enterNoteEditMode(task, li, note);
      else if (e.target.closest(".note-delete")) deleteNoteItem(task, id, li);
    });
  }

  const claudeNoteList = el("#claude-note-list");
  if (claudeNoteList) {
    claudeNoteList.addEventListener("click", (e) => {
      const li = e.target.closest(".note-item");
      if (!li) return;
      const id = li.dataset.id;
      if (e.target.closest(".note-check")) toggleClaudeNoteDone(task, id);
      else if (e.target.closest(".note-delete")) deleteClaudeNoteItem(task, id, li);
    });
  }

  el("#add-note-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = el("#add-note-input");
    const imageInput = el("#add-note-image");
    const text = input.value.trim();
    const file = imageInput.files[0];
    if (!text || !requireToken()) return;
    const now = new Date().toISOString();
    const noteId = newNoteId();
    const newItems = [...noteItems(task), { id: noteId, text, done: false, created: now, updated: now }];
    setAssistStatus("Saving…", "");
    try {
      // Note text saves independently of the photo — a failed image upload should
      // never be able to cost you the words you already wrote (same reasoning as
      // the completion-note dialog's image handling).
      await saveNoteItems(task, newItems, `Add note: ${task.title}`);
      input.value = "";
      renderAssistList();
      renderAssistDetail();

      if (file) {
        try {
          const attachment = await uploadNoteAttachment(task, noteId, file);
          const withAttachment = noteItems(task).map((n) => (n.id === noteId ? { ...n, ...attachment } : n));
          await saveNoteItems(task, withAttachment, `Add attachment for note: ${task.title}`);
          renderAssistList();
          renderAssistDetail();
        } catch (imgErr) {
          alert(`Your note saved, but the attachment didn't upload: ${imgErr.message}\n\nThe note itself is safe.`);
        }
      }
    } catch (err) {
      setAssistStatus(`Couldn't save: ${err.message}`, "error");
    }
  });

  container.querySelectorAll(".suggestion-add").forEach((addBtn) => {
    addBtn.addEventListener("click", async () => {
      if (!requireToken()) return;
      const text = suggestionText(suggestions[Number(addBtn.dataset.i)]);
      const now = new Date().toISOString();
      const newItems = [...noteItems(task), { id: newNoteId(), text, done: false, created: now, updated: now }];
      try {
        await saveNoteItems(task, newItems, `Add note from suggestion: ${task.title}`);
        renderAssistList();
        renderAssistDetail();
      } catch (err) {
        alert(`Couldn't save note: ${err.message}`);
      }
    });
  });
}

// Claude's own record of what it actually did on a task (as opposed to research
// findings in `suggestions`, or the user's own thinking in `noteItems`) — a separate
// checkable list so ticking "seen this" never gets mixed up with the user's own
// to-do checkboxes. Claude only ever adds here; the user is the only one who ticks.
function claudeNoteItems(task) {
  return task.claudeNotes || [];
}

async function saveClaudeNotes(task, newItems, message) {
  await saveOrQueue(makeOp("claudeNotes", task._repo, { taskId: task.id, ...notesChange(claudeNoteItems(task), newItems), label: message }));
  task.claudeNotes = newItems;
}

function claudeNoteItemHtml(n) {
  return `
    <li class="note-item${n.done ? " done" : ""}" data-id="${esc(n.id)}">
      <button class="note-check" aria-label="${n.done ? "Mark not seen" : "Mark seen"}" title="${n.done ? "Mark not seen" : "Mark seen"}">${n.done ? "✓" : ""}</button>
      <div class="note-body">
        <div class="note-text">${linkify(n.text)}</div>
        ${noteAttachmentHtml(n)}
        <div class="note-time">${formatWhen(n.updated || n.created)}${n.author ? ` · ${esc(n.author)}` : ""}</div>
      </div>
      <div class="note-actions">
        <button class="note-delete" aria-label="Delete note" title="Delete">🗑</button>
      </div>
    </li>`;
}

async function toggleClaudeNoteDone(task, id) {
  if (!requireToken()) return;
  const now = new Date().toISOString();
  const items = claudeNoteItems(task).map((n) => (n.id === id ? { ...n, done: !n.done, updated: now } : n));
  try {
    await saveClaudeNotes(task, items, `Check off Claude's note: ${task.title}`);
    renderAssistDetail();
    renderActive();
  } catch (err) {
    alert(`Couldn't update note: ${err.message}`);
  }
}

async function deleteClaudeNoteItem(task, id, liEl) {
  await deleteNote(task, id, liEl, { kind: "claudeNotes", key: "claudeNotes", items: claudeNoteItems, deleted: "Deleted agent note", label: "Delete Claude's note" });
}

// Same instant + undo pattern as everywhere else deletion happens in this app.
async function deleteNote(task, id, liEl, { kind, key, items, deleted, label }) {
  if (!requireToken()) return;
  const note = items(task).find((n) => n.id === id);
  if (!note) return;
  const before = idAfter(items(task), id);
  const op = makeOp(kind, task._repo, { taskId: task.id, upserts: [], deletes: [id], ...undoHold(), label: `${label}: ${task.title}` });
  // `task` can be an older copy than the one in state; keep both in step.
  const keepInStep = () => {
    const now = state.tasks.find((t) => taskKey(t) === taskKey(task));
    if (now) task[key] = items(now);
  };
  try {
    await saveOrQueue(op);
  } catch (err) {
    alert(`Couldn't delete note: ${err.message}`);
    return;
  }
  keepInStep();
  liEl.classList.add("completing");
  renderAssistList();
  renderActive();
  setTimeout(() => liEl.remove(), 300);

  showToast({
    message: deleted,
    actionLabel: "Undo",
    duration: DELETE_UNDO_MS,
    onAction: () => {
      undoOp(op, makeOp(kind, task._repo, { taskId: task.id, upserts: [note], deletes: [], before, label: `Undo delete note: ${task.title}` }));
      keepInStep();
      renderAssistList();
      renderAssistDetail();
      renderActive();
    },
  });
}

function noteItemHtml(n) {
  return `
    <li class="note-item${n.done ? " done" : ""}" data-id="${esc(n.id)}">
      <button class="note-check" aria-label="${n.done ? "Mark not done" : "Mark done"}" title="${n.done ? "Mark not done" : "Mark done"}">${n.done ? "✓" : ""}</button>
      <div class="note-body">
        <div class="note-text">${linkify(n.text)}</div>
        ${noteAttachmentHtml(n)}
        <div class="note-time">${formatWhen(n.updated || n.created)}</div>
      </div>
      <div class="note-actions">
        <button class="note-edit" aria-label="Edit note" title="Edit">✎</button>
        <button class="note-delete" aria-label="Delete note" title="Delete">🗑</button>
      </div>
    </li>`;
}

function enterNoteEditMode(task, li, note) {
  li.innerHTML = `
    <div class="note-edit-row">
      <textarea class="note-edit-input">${esc(note.text)}</textarea>
      <div class="note-edit-actions">
        <button type="button" class="note-cancel">Cancel</button>
        <button type="button" class="note-save">Save</button>
      </div>
    </div>
  `;
  const textarea = li.querySelector(".note-edit-input");
  textarea.focus();
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  const save = () => editNoteItem(task, note.id, textarea.value);
  const cancel = () => { renderAssistDetail(); renderActive(); };
  li.querySelector(".note-cancel").addEventListener("click", cancel);
  li.querySelector(".note-save").addEventListener("click", save);
  textarea.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); save(); }
    if (e.key === "Escape") { e.preventDefault(); cancel(); }
  });
}

async function editNoteItem(task, id, newText) {
  if (!requireToken()) return;
  const trimmed = newText.trim();
  if (!trimmed) return;
  const now = new Date().toISOString();
  const items = noteItems(task).map((n) => (n.id === id ? { ...n, text: trimmed, updated: now } : n));
  try {
    await saveNoteItems(task, items, `Edit note: ${task.title}`);
    renderAssistList();
    renderAssistDetail();
    renderActive();
  } catch (err) {
    alert(`Couldn't save note: ${err.message}`);
    renderAssistDetail();
    renderActive();
  }
}

async function toggleNoteDone(task, id) {
  if (!requireToken()) return;
  const now = new Date().toISOString();
  const items = noteItems(task).map((n) => (n.id === id ? { ...n, done: !n.done, updated: now } : n));
  try {
    await saveNoteItems(task, items, `Update note: ${task.title}`);
    renderAssistDetail();
    renderActive();
  } catch (err) {
    alert(`Couldn't update note: ${err.message}`);
  }
}

async function deleteNoteItem(task, id, liEl) {
  await deleteNote(task, id, liEl, { kind: "notes", key: "noteItems", items: noteItems, deleted: "Deleted note", label: "Delete note" });
}

function setAssistStatus(text, kind) {
  const statusEl = el("#assist-status");
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.className = "assist-status" + (kind ? ` ${kind}` : "");
}

function formatWhen(iso) {
  const then = new Date(iso);
  if (isNaN(then)) return iso;
  const mins = Math.round((Date.now() - then.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}h ago`;
  return then.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

// ---------- small helpers ----------
function esc(str) {
  return String(str)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Turns plain note/suggestion text into readable HTML: bare URLs become links
// (as before), plus the handful of markdown markers people (and agents) type
// without thinking — **bold**, *italic*, `code`, "- "/"1. " lists — render
// instead of showing up as literal asterisks and dashes. Deliberately not a
// full markdown parser (no headers, tables, nested lists): notes here are
// short and casual, not documents. URLs are protected behind placeholders
// before the markdown pass so formatting characters that happen to appear
// inside one (an underscore in a path, say) can never be misread as markup.
// Bare domain mentions ("vietclimb.vn", "facebook.com/VietClimb") are common in
// agent suggestions, which cite a site without bothering to spell out https://.
// Matched only against a curated TLD list (rather than "any word.word") so
// ordinary sentence punctuation ("e.g.", "Node.js", "3.5 apples") never gets
// mistaken for a link — and never right after "@", so email addresses don't
// get their domain half linkified as if it were a website.
const BARE_DOMAIN_TLDS = "com|net|org|io|co|gov|edu|app|dev|ai|info|biz|me|xyz|vn|th|id|my|sg|uk|au|nz|us|ca|de|fr|jp|in|cn|hk|tw|kr|es|it|nl|ie|ch|se|no|dk|fi|pl|br|mx|za|tv|to";
const BARE_DOMAIN_RE = new RegExp(
  `(?<!@)\\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${BARE_DOMAIN_TLDS})(?:\\/[^\\s<]*)?\\b`,
  "gi"
);

function linkify(str) {
  const escaped = esc(str);
  const urls = [];
  const withUrls = escaped.replace(/(https?:\/\/[^\s<]+)/g, (url) => {
    urls.push(url);
    return `\u0000U${urls.length - 1}\u0000`;
  });
  const domains = [];
  const withPlaceholders = withUrls.replace(BARE_DOMAIN_RE, (domain) => {
    domains.push(domain);
    return `\u0000D${domains.length - 1}\u0000`;
  });
  const withMarkdown = renderInlineMarkdown(withPlaceholders);
  return withMarkdown
    .replace(/\u0000U(\d+)\u0000/g, (_, i) => {
      const url = urls[i];
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
    })
    .replace(/\u0000D(\d+)\u0000/g, (_, i) => {
      const domain = domains[i];
      return `<a href="https://${domain}" target="_blank" rel="noopener noreferrer">${domain}</a>`;
    });
}

function renderInlineMarkdown(text) {
  const lines = text.split("\n");
  const out = [];
  let listType = null; // "ul" | "ol" | null while inside a list
  const closeList = () => {
    if (listType) { out.push(`</${listType}>`); listType = null; }
  };

  lines.forEach((line, i) => {
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    const numbered = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (bullet) {
      if (listType !== "ul") { closeList(); out.push("<ul>"); listType = "ul"; }
      out.push(`<li>${inlineMarkdown(bullet[1])}</li>`);
    } else if (numbered) {
      if (listType !== "ol") { closeList(); out.push("<ol>"); listType = "ol"; }
      out.push(`<li>${inlineMarkdown(numbered[1])}</li>`);
    } else {
      closeList();
      if (line.trim() === "") { if (i > 0 && i < lines.length - 1) out.push("<br>"); }
      else out.push(i < lines.length - 1 ? `${inlineMarkdown(line)}<br>` : inlineMarkdown(line));
    }
  });
  closeList();
  return out.join("");
}

function inlineMarkdown(text) {
  return text
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a || b}</strong>`)
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)|\b_([^_]+)_\b/g, (_, a, b) => `<em>${a || b}</em>`);
}

// ---------- tabs ----------
// Active/Assistance/History, in that order — Assistance sits next to Active
// (rather than after History) so the two tabs you switch between most while
// working a task are a single swipe apart.
const TAB_ORDER = ["active", "assist", "tree"];
let currentTab = "active";

function switchToTab(tab) {
  currentTab = tab;
  queueMicrotask(joyHere);
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  el("#active-view").classList.toggle("hidden", tab !== "active");
  el("#tree-view").classList.toggle("hidden", tab !== "tree");
  el("#assist-view").classList.toggle("hidden", tab !== "assist");
  el("#categories-menu-btn").classList.toggle("hidden", tab !== "active");
  if (tab !== "active") closeCategoriesSheet();
  saveUiState();
  if (tab === "tree" && treeStale) renderTree();
  if (tab === "assist") {
    renderAssistList();
    renderAssistDetail();
  }
}

// Only real tabs switch views here; the Journal and Research tabs are plain links to
// journal/ and research/ (separate apps on this same site, so they share the token and
// home-screen icon).
document.querySelectorAll(".tab-btn[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchToTab(btn.dataset.tab));
});

// Swipe left/right (touch only) steps through TAB_ORDER, mirroring a tap on
// the tab bar. A rightward pan is also the browser's own swipe-back gesture,
// so just watching passively and deciding at touchend (as a first pass at
// this did) isn't enough — the browser can already be mid-navigation by
// then. Instead this direction-locks like a real carousel: once a touch's
// movement is clearly horizontal (past a small tolerance, dominant over
// vertical), every further touchmove in that gesture calls preventDefault()
// to claim it away from the browser (both page scroll and back/forward
// navigation) before deciding the outcome at touchend. A gesture that turns
// out vertical instead is released immediately and never touched — normal
// list scrolling is completely unaffected.
(function setupTabSwipe() {
  const SWIPE_THRESHOLD = 60;
  const LOCK_THRESHOLD = 10;
  // iOS Safari's edge swipe-back is a system-level gesture that can preempt
  // page JS even with preventDefault() — direction-locking isn't guaranteed
  // to win there, so also just stay out of its way entirely near the edges.
  const EDGE_MARGIN = 24;
  let startX = 0;
  let startY = 0;
  let tracking = false;
  let horizontalLock = false;

  document.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = startX > EDGE_MARGIN && startX < window.innerWidth - EDGE_MARGIN;
      horizontalLock = false;
    },
    { passive: true }
  );

  document.addEventListener(
    "touchmove",
    (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!horizontalLock && (Math.abs(dx) > LOCK_THRESHOLD || Math.abs(dy) > LOCK_THRESHOLD)) {
        horizontalLock = Math.abs(dx) > Math.abs(dy) * 1.5;
        if (!horizontalLock) {
          tracking = false; // vertical gesture — hands off, let it scroll
          return;
        }
      }
      if (horizontalLock) e.preventDefault();
    },
    { passive: false }
  );

  document.addEventListener(
    "touchend",
    (e) => {
      const wasTracking = tracking;
      tracking = false;
      if (!wasTracking || !horizontalLock || document.querySelector("dialog[open]")) return;
      const dx = e.changedTouches[0].clientX - startX;
      if (Math.abs(dx) < SWIPE_THRESHOLD) return;
      const currentTab = document.querySelector(".tab-btn.active")?.dataset.tab;

      // A right swipe means something contextual on the Active tab before it
      // means "previous tab": back out of an open task's detail (same as the
      // ‹ Back button), or — with no detail open — reveal the categories
      // sheet (same as ☰). Both read naturally as "swipe right" on a list
      // screen, and neither collides with tab-navigation: swiping right from
      // Active normally has nowhere to go anyway, since it's already first.
      if (dx > 0 && currentTab === "active") {
        if (el("#active-col-detail").classList.contains("showing")) {
          closeActiveDetail();
        } else {
          openCategoriesSheet();
        }
        return;
      }

      const index = TAB_ORDER.indexOf(currentTab);
      if (index === -1) return;
      const nextIndex = dx < 0 ? index + 1 : index - 1;
      if (nextIndex < 0 || nextIndex >= TAB_ORDER.length) return;
      switchToTab(TAB_ORDER[nextIndex]);
    },
    { passive: true }
  );
})();

// ---------- Active tab: hamburger sheet + detail back button ----------
el("#categories-menu-btn").addEventListener("click", openCategoriesSheet);
el("#active-backdrop").addEventListener("click", closeCategoriesSheet);
el("#active-detail-back").addEventListener("click", closeActiveDetail);

// ---------- settings ----------
el("#settings-btn").addEventListener("click", () => {
  renderInstallStatus();
  el("#settings-token").value = localStorage.getItem(tokenKey) || "";
  el("#settings-quest-flare").checked = questFlareOn();
  el("#settings-quest-nominate").checked = questNominateOn();
  el("#settings-dialog").showModal();
});
el("#settings-close").addEventListener("click", () => el("#settings-dialog").close());

// App install help. Chrome decides "installed" itself (Android keeps a hidden app, a WebAPK,
// on record), so this can only offer its install prompt when Chrome has one to give, say how
// this page is running, and reset the site's workers and caches. That reset never touches
// localStorage or the journal's own storage, so the key, settings and data all stay.
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; renderInstallStatus(); });
window.addEventListener("appinstalled", () => { installPrompt = null; renderInstallStatus(); });

function renderInstallStatus() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  el("#install-status").textContent = standalone ? "You're in the installed app."
    : installPrompt ? "Chrome can install Tasks on this device." : "Running in the browser. If Chrome won't offer to install, follow these steps:";
  el("#install-btn").hidden = !installPrompt;
}
el("#install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => null);
  installPrompt = null;
  renderInstallStatus();
});
el("#reset-app-btn").addEventListener("click", async (e) => {
  if (!confirm("Reset this site's app files? Your key, settings and data stay. The page reloads.")) return;
  e.currentTarget.disabled = true;
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations()) || [];
    await Promise.all(regs.map((r) => r.unregister()));
    if (window.caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  } catch { /* reload anyway: whatever was cleared stays cleared */ }
  location.reload();
});
el("#settings-dialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }); // tap outside the box
el("#settings-clear").addEventListener("click", () => {
  localStorage.removeItem(tokenKey);
  el("#settings-token").value = "";
});
el("#settings-form").addEventListener("submit", () => {
  localStorage.setItem(tokenKey, el("#settings-token").value.trim());
  localStorage.setItem(questFlareKey, el("#settings-quest-flare").checked ? "on" : "off");
  localStorage.setItem(questNominateKey, el("#settings-quest-nominate").checked ? "on" : "off");
  // A new token is the fix for a rejected one, so let the waiting changes try again.
  state.syncError = null;
  state.tokenRejected = false;
  loadData();
});

// ---------- satisfying fx: confetti burst + pop sound ----------
const canvas = el("#fx-canvas");
const ctx = canvas.getContext("2d");
function resizeCanvas() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
}
window.addEventListener("resize", resizeCanvas);
resizeCanvas();

let particles = [];
const GLITCH_GLYPHS = ["0", "1", "/", "\\", "#", "_", "▓", "░", "■", "<", ">"];
function burst(originEl) {
  const rect = originEl.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const colors = ["#1de9b6", "#ff2e63", "#1fae74", "#dcffe1"];
  for (let i = 0; i < 18; i++) {
    const angle = (Math.PI * 2 * i) / 18 + Math.random() * 0.4;
    const speed = 2.5 + Math.random() * 4;
    particles.push({
      x, y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 0.5,
      life: 1,
      size: 10 + Math.random() * 6,
      color: colors[Math.floor(Math.random() * colors.length)],
      glyph: GLITCH_GLYPHS[Math.floor(Math.random() * GLITCH_GLYPHS.length)],
    });
  }
  if (!animating) requestAnimationFrame(tick);
}

let animating = false;
function tick() {
  animating = true;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  particles.forEach((p) => {
    p.x += p.vx + (Math.random() - 0.5) * 0.8;
    p.y += p.vy;
    p.vy += 0.08;
    p.life -= 0.02;
  });
  particles = particles.filter((p) => p.life > 0);
  particles.forEach((p) => {
    // static-flicker instead of a smooth fade — dropped frames read as digital noise
    if (p.life < 0.75 && Math.random() < 0.25) return;
    ctx.globalAlpha = Math.max(p.life, 0);
    ctx.fillStyle = p.color;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 6;
    ctx.font = `bold ${p.size}px "Courier New", monospace`;
    ctx.fillText(p.glyph, p.x, p.y);
  });
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
  if (particles.length > 0) {
    requestAnimationFrame(tick);
  } else {
    animating = false;
  }
}

function playComplete() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();

    // a short burst of filtered noise reads as a relay/data-write click
    const bufferSize = Math.floor(audioCtx.sampleRate * 0.03);
    const buffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
    const noise = audioCtx.createBufferSource();
    noise.buffer = buffer;
    const noiseGain = audioCtx.createGain();
    noiseGain.gain.setValueAtTime(0.12, audioCtx.currentTime);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.03);
    noise.connect(noiseGain).connect(audioCtx.destination);
    noise.start();

    // descending sawtooth zap — a process-terminated tone, not a happy chime
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(1100, audioCtx.currentTime + 0.02);
    osc.frequency.exponentialRampToValueAtTime(140, audioCtx.currentTime + 0.22);
    gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.1, audioCtx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.24);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(audioCtx.currentTime + 0.02);
    osc.stop(audioCtx.currentTime + 0.26);
  } catch (e) { /* audio not available, no big deal */ }
}

function playBlip() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const audioCtx = new AudioCtx();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(660, audioCtx.currentTime);
    osc.frequency.setValueAtTime(990, audioCtx.currentTime + 0.05);
    gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.12);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.13);
  } catch (e) { /* audio not available, no big deal */ }
}

function updateHudClock() {
  const el = document.getElementById("hud-clock");
  if (!el) return;
  el.textContent = new Date().toLocaleTimeString("en-GB", { hour12: false });
}
updateHudClock();
setInterval(updateHudClock, 1000);

// "Request a change": the same file Research uses (its source is src/ui/request-change.js in Journal_system).
// If it can't load, only its button goes.
import("./request-change.js?v=1").then((m) => m.installRequestChange({
  button: el("#request-change-btn"), app: "Tasks", repo: () => PRIVATE_REPO, token: getToken,
  toast: (message) => showToast({ message, duration: 5000 }),
})).catch(() => el("#request-change-btn").remove());

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  window.addEventListener("load", () => setTimeout(warmApps, 3000));
}

// Restore the last-viewed tab/category/task before the initial load, so a
// refresh picks back up where you left off instead of resetting to the
// Active tab's "All tasks" list. A restored task/category that no longer
// exists is harmless — renderActive()/renderAssistList() fall back to the
// empty state once state.tasks is populated.
const savedUiState = loadUiState();
if (savedUiState.selectedCategory) state.selectedCategory = savedUiState.selectedCategory;
if (savedUiState.selectedActiveTaskKey) state.selectedActiveTaskKey = savedUiState.selectedActiveTaskKey;
if (savedUiState.selectedAssistKey) state.selectedAssistKey = savedUiState.selectedAssistKey;
// sortMode replaced the old Group-by-category switch (showCategoryHeaders), which carries over as "category".
if (SORTS[savedUiState.sortMode]) state.sortMode = savedUiState.sortMode;
else if (savedUiState.showCategoryHeaders) state.sortMode = "category";
if (savedUiState.tab && TAB_ORDER.includes(savedUiState.tab)) switchToTab(savedUiState.tab);

// After the whole script has run: it draws the saved copy straight away.
queueMicrotask(() => loadData());

// ---------- desktop Joy rides along (local only) ----------
// When desktop Joy runs on this PC, she listens on 127.0.0.1 and answers only this site. The page tells
// her which tab and task you're on (it stays on the PC) and goes where she sends it ("open my tax task").
// Phones and the Android app never look for her.
const JOY_LINK = "http://127.0.0.1:47321";
const joyLink = { on: false, after: 0 };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function joyHere() {
  if (!joyLink.on) return;
  const t = state.selectedActiveTaskKey ? state.tasks.find((x) => taskKey(x) === state.selectedActiveTaskKey) : null;
  fetch(`${JOY_LINK}/here`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app: "tasks", view: currentTab, task: t ? { id: t.id, title: t.title } : null }) }).catch(() => {});
}
async function joyListen() {
  for (;;) {
    if (document.visibilityState !== "visible") { await pause(3000); continue; }
    try {
      const j = await (await fetch(`${JOY_LINK}/next?after=${joyLink.after}`)).json();
      joyLink.after = j.seq ?? joyLink.after;
      if (j.url && j.url.startsWith(`${location.origin}/tasks/`)) {
        const [page, hash = ""] = j.url.split("#");
        if (page === location.href.split("#")[0]) location.hash = hash; else location.assign(j.url);
      }
    } catch { await pause(30000); }
  }
}
(async () => {
  if (matchMedia("(pointer: coarse)").matches) return;
  try {
    const r = await fetch(`${JOY_LINK}/hello`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return;
    joyLink.after = (await r.json()).seq || 0;
    joyLink.on = true;
    joyHere();
    joyListen();
  } catch { /* no desktop Joy here */ }
})();
