// Stands in for GitHub in the tests, so they never touch real tasks. Loaded before app.js.
const fakeGitHub = {
  real: window.fetch.bind(window), files: {}, old: {}, commits: [], clash: 0, stale: 0, down: 0, offline: false,
  READ: 350, WRITE: 900, // ms
};
(() => {
  const g = fakeGitHub;
  const hash = (t) => { let h = 5381; for (const c of t) h = (h * 33 + c.codePointAt(0)) >>> 0; return `${h}-${t.length}`; };
  const put = (k, text) => { g.old[k] = g.files[k]; g.files[k] = { sha: hash(text), text }; };
  const T = (id, title, category, extra) => ({ id, title, category, created: "2026-01-01", notes: "", ...extra });
  const text = (x) => JSON.stringify(x, null, 2) + "\n";
  const big = !!g.measure || new URLSearchParams(location.search).has("measure");
  g.measure = big;
  const filler = "words ".repeat(200);
  const extra = big ? Array.from({ length: 70 }, (_, i) => T(`t${i}`, `Task ${i}`, "Groceries", { noteItems: [{ id: `n${i}`, text: filler, done: false, created: "2026-01-01", updated: "2026-01-01" }] })) : [];
  const past = Array.from({ length: big ? 500 : 5 }, (_, i) => ({ id: `h${i}`, title: `Done ${i}`, category: "Projects", completedDate: "2026-01-02", note: big ? filler.slice(0, 400) : "", images: [] }));
  put("sandstormveg/tasks:data/tasks.json", text({ tasks: [T("p1", "Paint the shed", "Projects")] }));
  put("sandstormveg/tasks-data:data/tasks.json", text({ tasks: [T("g1", "Milk", "Groceries"), T("g2", "Bread", "Groceries"), T("s1", "Lamp", "Groceries"), ...extra] }));
  put("sandstormveg/tasks:data/history.json", text({ entries: past.slice(0, past.length / 2) }));
  put("sandstormveg/tasks-data:data/history.json", text({ entries: past.slice(past.length / 2) }));
  put("sandstormveg/tasks:data/categories.json", text({ categories: {} }));
  const KEY = { tasks: "tasks", history: "entries" };
  g.listOf = (repo, file) => JSON.parse(g.files[`${repo}:data/${file}.json`].text)[KEY[file]];
  g.edit = (repo, file, f) => put(`${repo}:data/${file}.json`, text({ [KEY[file]]: f(g.listOf(repo, file)) }));

  if (!new URLSearchParams(location.search).has("again")) localStorage.clear();
  localStorage.setItem("tasks_gh_token", "practice-only");
  Object.defineProperty(navigator, "serviceWorker", { value: { register: async () => ({}), addEventListener() {}, ready: new Promise(() => {}), getRegistrations: async () => [] } });
  const reply = (o, status = 200) => new Response(JSON.stringify(o), { status });
  const b64 = (t) => btoa(unescape(encodeURIComponent(t))), un = (t) => decodeURIComponent(escape(atob(t)));
  window.fetch = async (u, o = {}) => {
    u = String(u);
    const m = u.match(/api[.]github[.]com[/]repos[/](sandstormveg[/][a-z-]+)[/]contents[/]([^?]+)/);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    if (g.offline) throw new TypeError("offline");
    if (!m) { if (u.includes("rate_limit")) return reply({}); throw new TypeError("not in the tests"); }
    const k = `${m[1]}:${m[2]}`, write = o.method === "PUT";
    if (g.down) { await sleep(50); return reply({}, g.down); }
    if (!write) {
      const f = g.stale > 0 && g.old[k] ? (g.stale--, g.old[k]) : g.files[k];   // what it was when asked
      await sleep(g.READ);
      return f ? reply({ sha: f.sha, content: b64(f.text) }) : reply({}, 404);
    }
    const b = JSON.parse(o.body);
    await sleep(g.WRITE);
    if (g.clash > 0) { g.clash--; return reply({}, 409); }
    if (g.files[k] && b.sha !== g.files[k].sha) return reply({}, 409);
    put(k, un(b.content));
    g.commits.push(`${k} ${b.message}`);
    return reply({ content: { sha: g.files[k].sha } });
  };
  const began = performance.now();
  addEventListener("DOMContentLoaded", () => {
    const look = () => { if (document.querySelector("#active-view .task-card")) g.firstCard = performance.now() - began; else setTimeout(look, 4); };
    look();
  });
})();
