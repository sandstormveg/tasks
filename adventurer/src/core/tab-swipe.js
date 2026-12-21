// Calculates a route from a single horizontal gesture. Tab order comes from the
// visible navigation, so utility routes like Guild Log don't get inserted here.
export function swipeTarget(tabs, current, { dx, dy, ms }) {
  if (Math.abs(dx) < 70 || Math.abs(dx) < 2 * Math.abs(dy) || ms < 0 || ms > 600) return null;
  const i = tabs.indexOf(current);
  return i < 0 ? null : tabs[i + (dx < 0 ? 1 : -1)] || null;
}
