import { QuestRemote } from "./github.js";

const FILE = "permit-portrait.json";
const caches = new WeakMap();
const scope = (ctx) => {
  const {owner, repo, folder = "quests"} = ctx.settings();
  return [owner, repo, folder].join("/");
};

export function allowedPortrait(value) {
  return typeof value === "string" && value.length <= 180000
    && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

export const usesSharedPortrait = (ctx) => ctx.store.settings.portraitSync === scope(ctx);
export function permitPortrait(ctx) {
  const cache = caches.get(ctx);
  return (usesSharedPortrait(ctx) && cache?.scope === scope(ctx) && cache?.image)
    || ctx.store.portrait || "";
}

async function remoteFor(ctx) {
  const { token } = ctx.token();
  const { owner, repo, folder = "quests" } = ctx.settings();
  if (!token) throw new Error("Set up private GitHub sync first.");
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)
    || !/^[\w-]+(?:\/[\w-]+)*$/.test(folder)) throw new Error("Check the private sync repository and folder in Settings.");
  const remote = new QuestRemote({ token, owner, repo, folder });
  await remote.checkPrivate();
  return remote;
}

function decode(file) {
  if (!file) return "";
  if (typeof file.text !== "string" || file.text.length > 181000) throw new Error("The shared portrait is too large.");
  let doc;
  try { doc = JSON.parse(file.text); } catch {}
  if (doc?.schema !== 1 || !allowedPortrait(doc.image)) throw new Error("The shared portrait is not a supported image.");
  return doc.image;
}

function use(ctx, current, image, enable = false) {
  if (scope(ctx) !== current || (!enable && !usesSharedPortrait(ctx))) return;
  caches.set(ctx, { scope: current, image });
  if (enable) ctx.store.setSettings({ portraitSync: current });
  ctx.store.emit({ op: "portrait" });
}

export async function receivePermitPortrait(ctx, { enable = false } = {}) {
  if (!enable && !usesSharedPortrait(ctx)) return false;
  const current = scope(ctx);
  const remote = await remoteFor(ctx);
  const image = decode(await remote.read(FILE));
  if (enable && !image) return false;
  use(ctx, current, image, enable);
  return Boolean(image);
}

export async function sharePermitPortrait(ctx, image) {
  if (!allowedPortrait(image)) throw new Error("Choose a small portrait on this device first.");
  const current = scope(ctx);
  const remote = await remoteFor(ctx);
  const path = remote.inside(FILE);
  const prior = await remote.read(FILE);
  const body = { message: "Adventurer: sync permit portrait", content: btoa(JSON.stringify({ schema: 1, image })) };
  if (prior?.sha) body.sha = prior.sha;
  const result = await remote.req("/repos/" + remote.owner + "/" + remote.repo + "/contents/" + path, {
    method: "PUT", body: JSON.stringify(body),
  });
  if (!result?.content?.sha) throw new Error("The private repository did not confirm the portrait write.");
  use(ctx, current, image, true);
}

export function stopPermitPortraitSync(ctx) {
  caches.delete(ctx);
  ctx.store.setSettings({ portraitSync: "" });
}

export async function removeSharedPermitPortrait(ctx) {
  const current = scope(ctx);
  const remote = await remoteFor(ctx);
  const prior = await remote.read(FILE);
  if (prior?.sha) {
    const path = remote.inside(FILE);
    const result = await remote.req("/repos/" + remote.owner + "/" + remote.repo + "/contents/" + path, {
      method: "DELETE", body: JSON.stringify({ message: "Adventurer: remove shared permit portrait", sha: prior.sha }),
    });
    if (!result?.commit?.sha) throw new Error("The repository did not confirm removal.");
  }
  if (scope(ctx) === current) stopPermitPortraitSync(ctx);
}
