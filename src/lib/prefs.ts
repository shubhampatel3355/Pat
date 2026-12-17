/**
 * Layout preferences kept in long-lived cookies (like the theme), so the server renders the saved layout straight
 * away: no flash of the default before the browser catches up.
 */

/** WIP's layout: "grid" (cards, the default) or "list" (the table). */
export const WIP_VIEW_COOKIE = "pm_wip_view";
/** The menu rail: "open" when it is kept expanded with its labels (it then makes room for itself). */
export const RAIL_COOKIE = "pm_rail";

/** Remembers a preference for a year. Browser only. */
export function savePref(name: string, value: string) {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax${secure}`;
}
