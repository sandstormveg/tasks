// Runs inside the page (see sync_test.py), sharing app.js's own functions and lists.
(async () => {
  const say = (x) => fakeGitHub.real("/log", { method: "POST", body: x });
  const { files, edit, listOf } = fakeGitHub;
  const PUB = "sandstormveg/tasks", PRI = "sandstormveg/tasks-data";
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (what, f, ms = 15000) => {
    const end = performance.now() + ms;
    while (performance.now() < end) { if (await f()) return; await wait(4); }
    throw new Error(`gave up waiting: ${what}`);
  };
  const ok = (cond, what) => { if (!cond) throw new Error(what); };
  const card = (title) => [...document.querySelectorAll("#active-view .task-card")].find((c) => c.querySelector(".task-title")?.textContent.trim() === title);
  const task = (title) => state.tasks.find((t) => t.title === title);
  const titles = (repo) => listOf(repo, "tasks").map((t) => t.title);
  const quiet = () => until("everything saved", () => !JSON.parse(localStorage.getItem("tasks_pending_adds") || "[]").length && !state.syncing, 25000);
  const add = (title, category = "Groceries") => {
    el("#add-category").value = category;
    el("#add-title").value = title;
    el("#add-form").requestSubmit();
  };
  const alerts = [];
  window.alert = (m) => alerts.push(m);
  const timed = async (what, act, seen) => { const t = performance.now(); await act(); await until(what, seen, 30000); return Math.round(performance.now() - t); };

  await until("first load", () => state.privateLoaded);
  if (fakeGitHub.measure) {
    await until("a card", () => fakeGitHub.firstCard);
    const m = { open: Math.round(fakeGitHub.firstCard) };
    if (new URLSearchParams(location.search).has("again")) {
      await say(`MEASURE open again ${m.open}`);
      return say("DONE");
    }
    m.add = await timed("add", () => add("Timing one"), () => card("Timing one"));
    m.tick = await timed("tick", () => card("Task 5").querySelector(".check").click(), () => !task("Task 5"));
    m["five ticks"] = await timed("ticks", () => [6, 7, 8, 9, 10].forEach((n) => card(`Task ${n}`).querySelector(".check").click()),
      () => [6, 7, 8, 9, 10].every((n) => !task(`Task ${n}`)));
    await until("saved", () => ![5, 6, 7, 8, 9, 10].some((n) => titles(PRI).includes(`Task ${n}`)) && titles(PRI).includes("Timing one"), 90000);
    m.commits = fakeGitHub.commits.length;
    await say("MEASURE " + JSON.stringify(m));
    await loadData({ quiet: true });
    location.search = "?measure&again";
    return;
  }

  const tests = {
    async "adding shows at once and clears the box"() {
      const ms = await timed("add", () => add("Oats"), () => card("Oats"));
      ok(ms < 250, `took ${ms} ms`);
      ok(el("#add-title").value === "", "box not cleared");
      ok(!titles(PRI).includes("Oats"), "test isn't testing anything");
      await quiet();
      ok(titles(PRI).filter((t) => t === "Oats").length === 1, "saved once");
    },
    async "quick changes go in one commit"() {
      const n = fakeGitHub.commits.length;
      add("Tea"); await wait(20); add("Jam"); await wait(20); add("Figs");
      await quiet();
      ok(fakeGitHub.commits.length - n === 1, `${fakeGitHub.commits.length - n} commits`);
      ok(["Tea", "Jam", "Figs"].every((t) => titles(PRI).includes(t)), "all there");
    },
    async "ticking keeps a record, in one commit per file"() {
      const n = fakeGitHub.commits.length;
      for (const t of ["Tea", "Jam"]) card(t).querySelector(".check").click();
      ok(!task("Tea") && !task("Jam"), "gone from the list at once");
      await quiet();
      ok(!titles(PRI).includes("Tea") && listOf(PRI, "history").filter((h) => ["Tea", "Jam"].includes(h.title)).length === 2, "logged");
      ok(fakeGitHub.commits.length - n === 2, `${fakeGitHub.commits.length - n} commits`);
      ok(fakeGitHub.commits.slice(n)[0].includes("history"), "history first");
    },
    async "someone else's changes survive ours"() {
      add("Rice");
      edit(PRI, "tasks", (l) => [...l, { id: "x1", title: "From the phone", category: "Groceries", created: "2026-01-01", notes: "" }]);
      await quiet();
      ok(titles(PRI).includes("From the phone") && titles(PRI).includes("Rice"), "both saved");
      ok(card("From the phone"), "and shown");
    },
    async "a write that clashes is read again"() {
      fakeGitHub.clash = 2;
      add("Clash");
      await quiet();
      ok(titles(PRI).filter((t) => t === "Clash").length === 1 && !state.syncError, state.syncError || "saved once");
    },
    async "GitHub answering with an old copy doesn't undo a save"() {
      add("Stale one"); await quiet();
      fakeGitHub.stale = 2;
      await saveOrQueue(makeOp("fields", "private", { taskId: task("Stale one").id, fields: { category: "Shopping" }, label: "Move" }));
      await quiet();
      ok(listOf(PRI, "tasks").find((t) => t.title === "Stale one").category === "Shopping", "change lost");
    },
    async "a refresh that began before a save doesn't bring a ticked task back"() {
      const load = loadData({ quiet: true });
      card("Rice").querySelector(".check").click();
      let back = false;
      const watch = setInterval(() => { back = back || !!task("Rice"); }, 5);
      await load; await quiet(); await wait(1500);
      clearInterval(watch);
      ok(!back && !task("Rice"), "it came back");
    },
    async "deleting can be undone, and a delete left alone happens"() {
      const order = titles(PRI).join();
      await deleteTask(task("Bread"), card("Bread"));
      ok(!task("Bread"), "gone at once");
      await loadData({ quiet: true });
      ok(!task("Bread"), "a refresh brought it back");
      [...document.querySelectorAll(".toast-action")].pop().click();
      ok(task("Bread"), "undo");
      await wait(300);
      ok(state.tasks.filter((t) => t._repo === "private").map((t) => t.title).join() === order, "back in its place");
      await deleteTask(task("Figs"), card("Figs"));
      ok(titles(PRI).includes("Figs"), "waits for the undo time");
      await until("deleted", () => !titles(PRI).includes("Figs"), 12000);
      await quiet();
      ok(titles(PRI).includes("Bread"), "the undone one stays");
    },
    async "undo after it already went to GitHub puts it back"() {
      const t = task("Clash"), op = makeOp("delete", "private", { taskId: t.id, label: "x" });
      await saveOrQueue(op); await quiet();
      undoOp(op, makeOp("add", "private", { task: stripRepo(t), label: "undo" }));
      await quiet();
      ok(titles(PRI).includes("Clash"), "not back");
    },
    async "public and private: copied first, then removed, even back and forth"() {
      const btn = document.createElement("button");
      const seen = [];
      const watch = setInterval(() => seen.push(titles(PUB).includes("Lamp") || titles(PRI).includes("Lamp")), 5);
      await toggleVisibility(task("Lamp"), btn);
      ok(task("Lamp")._repo === "public" && state.tasks.filter((t) => t.title === "Lamp").length === 1, "moved at once");
      await toggleVisibility(task("Lamp"), btn);
      await toggleVisibility(task("Lamp"), btn);
      await quiet();
      clearInterval(watch);
      ok(seen.every(Boolean), "it was in neither for a moment");
      ok(titles(PUB).filter((t) => t === "Lamp").length === 1 && !titles(PRI).includes("Lamp"), "ends up public only");
    },
    async "discarding half of a move drops the other half"() {
      state.syncError = "test"; fakeGitHub.down = 422;
      await toggleVisibility(task("Bread"), document.createElement("button"));
      await until("error shown", () => getOutbox().some((o) => o.error));
      discardOp(getOutbox().find((o) => o.kind === "add").id);
      fakeGitHub.down = 0;
      ok(!getOutbox().length, "the delete is still waiting");
      await until("shown again", () => task("Bread")?._repo === "private");
      ok(titles(PRI).includes("Bread"), "deleted");
    },
    async "a refused save keeps the change and says so"() {
      fakeGitHub.down = 401;
      add("Kept");
      await until("error", () => state.syncError);
      ok(task("Kept") && getOutbox().length === 1 && el("#sync-bar").classList.contains("show"), "kept and shown");
      fakeGitHub.down = 0; state.syncError = null; flushOutbox();
      await quiet();
      ok(titles(PRI).includes("Kept"), "saved later");
    },
    async "offline, then back"() {
      fakeGitHub.offline = true;
      add("On the train");
      await until("offline", () => state.offline);
      ok(task("On the train"), "shown");
      fakeGitHub.offline = false; probe();
      await quiet();
      ok(titles(PRI).filter((t) => t === "On the train").length === 1, "saved once");
    },
    async "notes, agent notes and order"() {
      const t = task("Milk");
      edit(PRI, "tasks", (l) => l.map((x) => (x.title === "Milk" ? { ...x, claudeNotes: [{ id: "c1", text: "one", done: false }, { id: "c2", text: "added since", done: false }] } : x)));
      t.claudeNotes = [{ id: "c1", text: "one", done: false }];
      await toggleClaudeNoteDone(t, "c1");
      await saveNoteItems(task("Milk"), [...noteItems(task("Milk")), { id: "n1", text: "two litres" }], "note");
      await reorderTask(task("Bread"), task("Milk"));
      ok(state.tasks.findIndex((x) => x.title === "Bread") < state.tasks.findIndex((x) => x.title === "Milk"), "order shown at once");
      await quiet();
      const saved = listOf(PRI, "tasks"), milk = saved.find((x) => x.title === "Milk");
      ok(milk.claudeNotes.length === 2 && milk.claudeNotes[0].done, "the newer agent note was wiped");
      ok(milk.noteItems.some((n) => n.id === "n1"), "note saved");
      ok(saved.findIndex((x) => x.title === "Bread") < saved.findIndex((x) => x.title === "Milk"), "order saved");
    },
    async "a save doesn't redraw over a half-written note"() {
      switchToTab("active");
      const box = document.createElement("textarea");
      document.querySelector("#active-view").appendChild(box);
      box.value = "half a thou"; box.focus();
      const before = card("Milk");
      await saveOrQueue(makeOp("fields", "private", { taskId: task("Milk").id, fields: { nudge: true }, label: "Nudge" }));
      edit(PRI, "tasks", (l) => [...l, { id: "x2", title: "Newer", category: "Groceries", created: "2026-01-01", notes: "" }]);
      await quiet();
      ok(card("Milk") === before && state.staleView, "redrawn");
      box.remove(); renderAfterLoad();
    },
    async "renaming a category waits for changes on their way"() {
      add("Just added");
      ok(await renameCategory("Groceries", "Food"), "refused: " + alerts.join());
      ok(listOf(PRI, "tasks").find((t) => t.title === "Just added").category === "Food", "left behind");
      ok(!listOf(PRI, "tasks").some((t) => t.category === "Groceries"), "some not renamed");
    },
    async "history is drawn when you look at it"() {
      switchToTab("tree");
      ok(document.querySelectorAll("#tree-groups .tree-node").length === state.history.length, "not drawn");
      switchToTab("active");
    },
    async "Request a change: click a task, say what, and one private file is saved"() {
      switchToTab("active");
      const root = await until("the button", () => el("#request-change")).then(() => el("#request-change").shadowRoot);
      const before = Object.keys(files).filter((k) => k.includes("requests/")).length;
      const c = card("Paint the shed") || [...document.querySelectorAll("#active-view .task-card")][0], title = c.querySelector(".task-title");
      title.scrollIntoView({ block: "center" });
      el("#request-change-btn").click();
      const r = title.getBoundingClientRect(), at = { bubbles: true, cancelable: true, composed: true, clientX: r.left + 5, clientY: r.top + r.height / 2, button: 0 };
      let heard = 0;
      const hear = () => heard++;
      document.addEventListener("click", hear);
      title.dispatchEvent(new PointerEvent("pointerdown", at)); title.dispatchEvent(new PointerEvent("pointerup", at)); title.dispatchEvent(new MouseEvent("click", at));
      document.removeEventListener("click", hear);
      ok(!heard, "the page heard the click");
      await until("the box", () => !root.querySelector(".panel").hidden);
      root.querySelector("textarea").value = "Make this blue";
      root.querySelector(".panel").requestSubmit();
      await until("saved", () => Object.keys(files).filter((k) => k.includes("requests/")).length === before + 1);
      const key = Object.keys(files).filter((k) => k.includes("requests/")).pop(), saved = JSON.parse(files[key].text);
      ok(key.startsWith(PRI + ":requests/r-"), key);
      ok(saved.change === "Make this blue" && saved.who === "joy" && saved.target.task && saved.target.text, JSON.stringify(saved));
      await until("nothing waiting", () => localStorage.getItem("change_requests_waiting") === "[]");
    },
    async "nothing surprised us with a pop-up"() { ok(!alerts.length, alerts.join(" / ")); },
  };
  for (const [name, test] of Object.entries(tests)) {
    try { await test(); await say("PASS " + name); } catch (err) {
      await say(`FAIL ${name}: ${err.message}`);
      Object.assign(fakeGitHub, { down: 0, offline: false, clash: 0, stale: 0 });
      state.syncError = null; flushOutbox(); await wait(3000);
    }
  }
  say("DONE");
})().catch((err) => fakeGitHub.real("/log", { method: "POST", body: "FAIL " + err.stack }).then(() => fakeGitHub.real("/log", { method: "POST", body: "DONE" })));
