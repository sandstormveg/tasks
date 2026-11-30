// The Android shell's Checkin bridge (a Capacitor plugin, app version 5): geofences
// around quest places. On the web, or an older app, this is null and calls do nothing.

function checkin(scope = globalThis) {
  const win = scope.window || scope;
  const cap = win.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== "function" || !cap.isNativePlatform()) return null;
  return cap.Plugins?.Checkin || null;
}

export const canAutoCheckin = () => !!checkin();

/** {location, background} or null without the plugin. */
export async function checkinStatus() {
  try { return (await checkin()?.status()) || null; } catch { return null; }
}

/** Asks for location, then "Allow all the time". {location, background} or null. */
export async function requestAlways() {
  try { return (await checkin()?.requestAlways()) || null; } catch { return null; }
}

export async function setTargets(targets) {
  try { await checkin()?.setTargets({ targets }); } catch {}
}

/** Places reached while the app was closed: [{key, at}]. */
export async function takeHits() {
  try { return (await checkin()?.takeHits())?.hits || []; } catch { return []; }
}
