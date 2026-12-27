// Opening a file you kept (a PDF, a spreadsheet, a sound). It opens in a tab only if the browser just shows
// it. Anything that could run as a page is downloaded instead: opened here it would run as part of this app.

import { toast } from "../ui/dom.js";

const SHOWN = /^(application\/pdf|image\/(?!svg)|text\/(plain|markdown|csv)|audio\/|video\/)/;
export const opensInTab = (mime) => SHOWN.test(String(mime || "").toLowerCase());

/** The kept file of a source (or null): what a board card names and opens. */
export const fileOf = (s) => s?.media?.find((m) => m.type === "file") || null;

/** "1.2 MB" */
export const fileSize = (n) => (!n ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** "PDF", "XLSX": the file's own ending, or "File". */
export const fileKind = (m) => /\.([a-z0-9]{1,8})$/i.exec(m?.original_name || "")?.[1].toUpperCase() || "File";

/** Open or download a kept file from this device's copy (fetched the first time on a new device). */
export async function openKept(ctx, path, name = "") {
  const u = await ctx.media.url(path);
  if (!u) { toast("That file isn't on this device yet — it downloads when you're online and synced.", { error: true }); return; }
  const a = Object.assign(document.createElement("a"), { href: u, target: "_blank", rel: "noopener", download: name || "file" });
  if (opensInTab(ctx.store.blobMeta.get(path)?.mime)) a.removeAttribute("download");
  a.click();
}
