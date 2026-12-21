// A small GitHub client for the one folder Adventurer owns in tasks-data
// (quests/), plus read-only access to the task lists it builds quests on.
// Contents API, one file per call: the board is dozens of files, not thousands,
// and unchanged files are skipped by their sha.
//
// Safety rules: refuses a public repository (quests can name places and habits),
// and every write path is checked to stay inside the quests folder — except
// writeData, which may write tasks-data's own task and history lists only.
// Research is read for expedition objectives: the file list of research/ and the
// front matter of new sources, never anything outside research/. Of the journal, only journal/activity.json
// (entry counts per day) is read, for the daily Journal quest; entries themselves never are.
// Messages to Joy: new asks in guild-log/asks/. Joy's suggestions: joy-inbox/, decide pending ones only.
// The Broker: reads broker/stall.json, anotherworld/owned.json, anotherworld/commissions.json (the game's quest proposals),
// ledger/parcels.json and ledger/xp_spent.jsonl, and only ever appends a line to ledger/xp_spent.jsonl (never rewrites or removes one).
// The Rift Cache: reads rift/cache.json, ledger/parcels.json, anotherworld/curios.json; only appends to rift/actions.jsonl.

import { INBOX_NAME, decideItem } from "../core/joyinbox.js";

const API = "https://api.github.com";

const JOY_ASK = /^\d{8}-\d{6}-silica\.json$/;

export function joyAskId(now) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-silica`;
}

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const b64 = {
  enc: (text) => { const b = new TextEncoder().encode(text); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); },
  dec: (str) => new TextDecoder().decode(Uint8Array.from(atob(String(str).replace(/\s+/g, "")), (c) => c.charCodeAt(0))),
};

export class QuestRemote {
  constructor({ token, owner, repo, folder = "quests", fetch: f = globalThis.fetch.bind(globalThis) }) {
    if (!token) throw new GitHubError("No GitHub token yet: add one in Settings › Access/Key.", 401);
    Object.assign(this, { token, owner, repo, folder: folder.replace(/^\/+|\/+$/g, ""), f });
  }

  async req(path, opts = {}) {
    const res = await this.f(`${API}${path}`, {
      ...opts,
      headers: { Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
      cache: "no-store",
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      const msg = res.status === 401 ? "GitHub rejected the token." : res.status === 403 ? "GitHub refused (rate limit or token scope)." : res.status === 409 ? "Changed elsewhere." : `GitHub error ${res.status}.`;
      throw new GitHubError(msg, res.status);
    }
    return res.json();
  }

  async checkPrivate() {
    const r = await this.req(`/repos/${this.owner}/${this.repo}`);
    if (!r) throw new GitHubError(`Can't see ${this.owner}/${this.repo} with this token.`, 404);
    if (!r.private) throw new GitHubError(`${this.owner}/${this.repo} is public — Adventurer only syncs to a private repo.`, 403);
    return true;
  }

  inside(rel) {
    const p = `${this.folder}/${rel}`.replace(/\/+/g, "/");
    if (rel.includes("..") || !p.startsWith(this.folder + "/")) throw new GitHubError("Path outside the quests folder.", 400);
    return p;
  }

  /** [{name, sha}] of a folder in quests/, or [] if it doesn't exist yet. */
  async list(dir) {
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/${this.inside(dir)}`);
    return Array.isArray(r) ? r.filter((x) => x.type === "file").map(({ name, sha }) => ({ name, sha })) : [];
  }

  async read(rel) { return this.readAny(this.inside(rel)); }

  /**
   * What's in research/, for expedition objectives: {treeSha, sources: [{id, sha, tags, kind, status, added}], boards, pieces}.
   * Lists only that folder's tree, and reads front matter only for sources new since `prev` (by blob sha).
   */
  async researchIndex(prev) {
    const root = await this.req(`/repos/${this.owner}/${this.repo}/contents/`);
    const dir = Array.isArray(root) && root.find((x) => x.type === "dir" && x.name === "research");
    if (!dir) return null;
    if (prev?.treeSha === dir.sha) return prev;
    const tree = await this.req(`/repos/${this.owner}/${this.repo}/git/trees/${dir.sha}?recursive=1`);
    const files = (tree?.tree || []).filter((x) => x.type === "blob");
    const old = new Map((prev?.sources || []).map((s) => [s.id, s]));
    const sources = [];
    for (const f of files) {
      const m = f.path.match(/^sources\/.*?(s-[\w-]+)\.md$/);
      if (!m) continue;
      const had = old.get(m[1]);
      if (had?.sha === f.sha) { sources.push(had); continue; }
      const got = await this.readAny(`research/${f.path}`);
      sources.push({ id: m[1], sha: f.sha, ...frontMatter(got?.text || "") });
    }
    const ids = (re) => files.map((f) => f.path.match(re)?.[1]).filter(Boolean);
    return { treeSha: dir.sha, sources, boards: [...new Set(ids(/^boards\/(b-[\w-]+?)(?:\.md)?$/))], pieces: [...new Set(ids(/^writing\/(w-[\w-]+?)(?:\.md)?$/))] };
  }

  /** Any file of the repo, read-only (the task lists). */
  async readAny(path) {
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/${path}`);
    return r ? { text: b64.dec(r.content), sha: r.sha } : null;
  }

  async write(rel, text, { sha, message }) {
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/${this.inside(rel)}`, {
      method: "PUT",
      body: JSON.stringify({ message, content: b64.enc(text), ...(sha ? { sha } : {}) }),
    });
    return r.content.sha;
  }

  /** The one exception to "only inside quests/": tasks-data's own task and history lists, for quest↔task sync. */
  async writeData(path, text, { sha, message }) {
    if (!["data/tasks.json", "data/history.json"].includes(path)) throw new GitHubError("Only the task lists can be written outside quests/.", 400);
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/${path}`, {
      method: "PUT",
      body: JSON.stringify({ message, content: b64.enc(text), sha }),
    });
    return r.content.sha;
  }

  /** The Broker's five files (any may be missing): {stall, owned, parcels, commissions, ledger: {text, sha}}. */
  async brokerFiles() {
    const json = async (path) => { const got = await this.readAny(path); try { return got ? JSON.parse(got.text) : null; } catch { return null; } };
    const [stall, owned, parcels, commissions, ledger] = await Promise.all([json("broker/stall.json"), json("anotherworld/owned.json"),
      json("ledger/parcels.json"), json("anotherworld/commissions.json"), this.readAny("ledger/xp_spent.jsonl")]);
    return { stall, owned, parcels, commissions, ledger: ledger || { text: "", sha: null } };
  }

  /** Append one spend line to ledger/xp_spent.jsonl. `next(text)` returns the new text, which must start with
   *  the old text exactly: the app can only add. On "changed elsewhere" it re-reads once and tries again. */
  async appendSpend(next, message) {
    return this.appendLines("ledger/xp_spent.jsonl", next, message);
  }

  /** The Rift Cache's files (any may be missing): {cache, parcels, curios, actions: {text, sha}}. */
  async riftFiles() {
    const json = async (path) => { const got = await this.readAny(path); try { return got ? JSON.parse(got.text) : null; } catch { return null; } };
    const [cache, parcels, curios, actions] = await Promise.all([json("rift/cache.json"), json("ledger/parcels.json"),
      json("anotherworld/curios.json"), this.readAny("rift/actions.jsonl")]);
    return { cache, parcels, curios, actions: actions || { text: "", sha: null } };
  }

  /** Append-only writes, for the two line files the app may add to: the XP ledger and the Rift actions. */
  async appendLines(path, next, message) {
    if (!["ledger/xp_spent.jsonl", "rift/actions.jsonl"].includes(path)) throw new GitHubError("Only the ledger and the Rift actions can be appended to.", 400);
    for (let tries = 0; ; tries++) {
      const got = await this.readAny(path);
      const before = got?.text || "", after = next(before);
      if (!after.startsWith(before) || after === before) throw new GitHubError("This file can only be appended to.", 400);
      try {
        const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/${path}`, {
          method: "PUT", body: JSON.stringify({ message, content: b64.enc(after), ...(got?.sha ? { sha: got.sha } : {}) }),
        });
        return { text: after, sha: r.content.sha };
      } catch (e) {
        if (tries || !(e instanceof GitHubError) || ![409, 422].includes(e.status)) throw e;
      }
    }
  }

  /** The journal's Primer feed: the app may only retire a line, never touch themes or delete. */
  async writePrimer(text, { sha, message }) {
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/primer/themes.jsonl`, {
      method: "PUT",
      body: JSON.stringify({ message, content: b64.enc(text), ...(sha ? { sha } : {}) }),
    });
    return r.content.sha;
  }

  // Messages to Joy (desktop Joy on om answers them). The app only lists, reads and creates new asks
  // from "silica" to "joy" in guild-log/asks/; it never edits or answers one.
  async listJoyAsks() {
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/guild-log/asks`);
    return Array.isArray(r) ? r.filter((x) => x.type === "file" && JOY_ASK.test(x.name)).map((x) => x.name).sort() : [];
  }

  async readJoyAsk(name) {
    if (!JOY_ASK.test(name)) throw new GitHubError("Not a message to Joy.", 400);
    const got = await this.readAny(`guild-log/asks/${name}`);
    return got ? JSON.parse(got.text) : null;
  }

  async newJoyAsk(text, now = new Date()) {
    const p = (n) => String(n).padStart(2, "0");
    const id = joyAskId(now);
    const ask = { id, from: "silica", to: "joy", text: String(text).trim().slice(0, 2000), status: "open",
      created: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}T${p(now.getHours())}:${p(now.getMinutes())}` };
    await this.req(`/repos/${this.owner}/${this.repo}/contents/guild-log/asks/${id}.json`, {
      method: "PUT",
      body: JSON.stringify({ message: "ask: silica -> joy (Guild app)", content: b64.enc(JSON.stringify(ask, null, 1)) }),
    });
    return ask;
  }

  // Joy's suggestion inbox (joy-inbox/, written by desktop Joy). The app lists and reads it, and may only
  // decide a pending item: approved or denied. It never creates, edits the text of, or deletes one.
  async listJoyInbox() {
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/joy-inbox`);
    return Array.isArray(r) ? r.filter((x) => x.type === "file" && INBOX_NAME.test(x.name)).map((x) => x.name).sort() : [];
  }

  async readJoyInbox(name) {
    if (!INBOX_NAME.test(name)) throw new GitHubError("Not a Joy suggestion.", 400);
    const got = await this.readAny(`joy-inbox/${name}`);
    return got ? { item: JSON.parse(got.text), sha: got.sha } : null;
  }

  /** Approve or deny one pending suggestion (re-read first, so a decision made elsewhere wins). */
  async decideJoyInbox(name, status, now = new Date()) {
    const got = await this.readJoyInbox(name);
    const next = got && decideItem(got.item, status, now);
    if (!next) return got?.item || null;
    await this.req(`/repos/${this.owner}/${this.repo}/contents/joy-inbox/${name}`, {
      method: "PUT",
      body: JSON.stringify({ message: `joy-inbox: ${status} on the phone (Guild app)`, content: b64.enc(JSON.stringify(next, null, 1)), sha: got.sha }),
    });
    return next;
  }

  async writeBytes(rel, bytes, { message }) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    const r = await this.req(`/repos/${this.owner}/${this.repo}/contents/${this.inside(rel)}`, {
      method: "PUT",
      body: JSON.stringify({ message, content: btoa(s) }),
    });
    return r.content.sha;
  }
}

/** The few front-matter fields an objective can match on: tags, kind, status, added. */
export function frontMatter(text) {
  const head = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || "";
  const out = { tags: [] };
  let list = null;
  const unquote = (s) => s.trim().replace(/^["']|["']$/g, "");
  for (const line of head.split(/\r?\n/)) {
    const item = line.match(/^\s+-\s+(.+)$/);
    if (item && list === "tags") { out.tags.push(unquote(item[1])); continue; }
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    list = kv[1];
    if (["kind", "status", "added"].includes(kv[1])) out[kv[1]] = unquote(kv[2]);
    if (kv[1] === "tags" && kv[2].trim().startsWith("[")) out.tags = kv[2].replace(/[[\]"']/g, "").split(",").map((t) => t.trim()).filter(Boolean);
  }
  return out;
}

/** The public task list needs no token. */
export async function readPublic(owner, repo, path, f = globalThis.fetch.bind(globalThis)) {
  const res = await f(`https://raw.githubusercontent.com/${owner}/${repo}/main/${path}?t=${Date.now()}`, { cache: "no-store" });
  return res.ok ? res.text() : null;
}
