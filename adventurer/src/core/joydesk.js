// Joy at the Guild desk (14 Dec 2026). When desktop Joy runs on this PC, the Guild can show her standing at
// its reception desk while she steps off the desktop. Settings › Receptionist › "Joy's desk":
//   "here"   — at the desk whenever the Guild is open and visible on this PC
//   "visits" — she drops by now and then: the first 4 minutes of every 20
//   "off"    — she stays on the desktop
// Pure, so it's tested in Node.

export const DESK_MODES = { here: "While I'm on the Guild", visits: "Now and then", off: "Off (stay on the desktop)" };
export const DESK_LOOKS = ["guild", "mender", "afterhours", "moonwire", "omni"];

/** Should Joy be at the desk now? */
export function deskWanted(mode, date = new Date()) {
  if (mode === "here") return true;
  if (mode === "visits") return date.getMinutes() % 20 < 4;
  return false;
}

export const deskMode = (m) => (m in DESK_MODES ? m : "here");
export const deskArt = (look) => look === "bloom" ? "icons/joy/desk/bloom.svg" : `icons/joy/desk/${DESK_LOOKS.includes(look) ? look : "guild"}.webp`;
