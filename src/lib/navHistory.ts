/**
 * Navigation memory for "back" behaviour.
 *
 * - Remembers which path sits at each browser-history position (React Router
 *   stores the position as history.state.idx), so a work order's Back button
 *   can step past detours like "Add to inventory" and land on the page the
 *   user actually came from.
 * - Remembers the scroll position of every history entry (by location.key),
 *   so going back (Back button, browser back or phone back gesture) puts the
 *   page where it was.
 * - Remembers the last work order opened, so the list can highlight it.
 */
import type { NavigateFunction } from "react-router-dom";

const PATHS_KEY = "swoems_nav_paths";
const SCROLL_KEY = "swoems_nav_scroll";
const LAST_WO_KEY = "swoems_last_wo";
const MAX_SCROLL_ENTRIES = 60;

function readJSON<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}

// ── History positions ────────────────────────────────────────────────────────

/** Position of the current entry in this tab's history (0 = first page loaded). */
export function currentIdx(): number {
  const idx = (window.history.state as any)?.idx;
  return typeof idx === "number" ? idx : 0;
}

let paths: Record<string, string> = readJSON(PATHS_KEY, {});

/** Called on every location change: remembers which path is at this position. */
export function recordEntry(idx: number, path: string) {
  paths[String(idx)] = path;
  // Anything after this position belongs to a branch the user left behind.
  for (const k of Object.keys(paths)) if (Number(k) > idx) delete paths[k];
  writeJSON(PATHS_KEY, paths);
}

export function pathAt(idx: number): string | null {
  return paths[String(idx)] ?? null;
}

/**
 * Leave a work order (or other detail page) the way a "back" button should:
 * step back through history past entries for which `skip(path)` is true
 * (the same work order, its inventory detour), keeping the earlier page's
 * own history entry so its filters and scroll come back with it.
 * With nothing earlier in this tab (opened from a link), go to `fallback`.
 */
export function goBack(
  nav: NavigateFunction,
  fallback: string,
  skip: (path: string) => boolean = () => false,
  fallbackState?: unknown,
) {
  const idx = currentIdx();
  const i = backIndex(idx, skip);
  if (i < 0) {
    nav(fallback, { replace: true, state: fallbackState });
    return;
  }
  nav(i - idx);
}

/** History position `goBack` would land on (-1 = nothing earlier, use the fallback). */
function backIndex(idx: number, skip: (path: string) => boolean): number {
  let i = idx - 1;
  while (i >= 0) {
    const p = pathAt(i);
    if (p === null) break;      // unknown entry: stop here and trust the browser
    if (!skip(p)) break;
    i--;
  }
  return i;
}

/**
 * Path `goBack` would return to, `fallback` when there's nothing earlier,
 * or null when the earlier entry isn't known. Used to label the button.
 */
export function backTargetPath(fallback: string, skip: (path: string) => boolean = () => false): string | null {
  const i = backIndex(currentIdx(), skip);
  return i < 0 ? fallback : pathAt(i);
}

/** Path part (no query string) of a "/path?query" string. */
export function pathOnly(p: string): string {
  const q = p.indexOf("?");
  return q === -1 ? p : p.slice(0, q);
}

/** True when `p` is the given work order page, or a detour that came from it. */
export function isSameWorkOrderFlow(p: string, woPath: string): boolean {
  if (pathOnly(p) === woPath) return true;
  if (pathOnly(p) === "/inventory/new") {
    const from = new URLSearchParams(p.slice(p.indexOf("?") + 1)).get("from");
    return from === woPath;
  }
  return false;
}

// ── Scroll positions ─────────────────────────────────────────────────────────

let scroll: Record<string, number> = readJSON(SCROLL_KEY, {});
let scrollOrder: string[] = Object.keys(scroll);
let persistTimer: number | undefined;

export function saveScroll(key: string, y: number) {
  if (!(key in scroll)) {
    scrollOrder.push(key);
    while (scrollOrder.length > MAX_SCROLL_ENTRIES) {
      const old = scrollOrder.shift();
      if (old !== undefined) delete scroll[old];
    }
  }
  scroll[key] = y;
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(flushScroll, 150);
}

export function flushScroll() {
  window.clearTimeout(persistTimer);
  writeJSON(SCROLL_KEY, scroll);
}

export function savedScroll(key: string): number | undefined {
  return scroll[key];
}

// ── Last work order opened ───────────────────────────────────────────────────

export function setLastWorkOrder(type: "ticket" | "project", id: string | number) {
  try { sessionStorage.setItem(LAST_WO_KEY, `${type}-${id}`); } catch { /* ignore */ }
}

export function getLastWorkOrder(): string | null {
  try { return sessionStorage.getItem(LAST_WO_KEY); } catch { return null; }
}

// ── Inventory item made from a work order ────────────────────────────────────

const PENDING_LINK_KEY = "swoems_pending_inventory_link";

/** Hand a new inventory item to the work order page we're stepping back to. */
export function setPendingInventoryLink(workOrderPath: string, itemId: string) {
  try { sessionStorage.setItem(PENDING_LINK_KEY, JSON.stringify({ path: workOrderPath, itemId, at: Date.now() })); } catch { /* ignore */ }
}

/** Take (and clear) a new inventory item waiting for this work order, if any. */
export function takePendingInventoryLink(workOrderPath: string): string | null {
  try {
    const raw = sessionStorage.getItem(PENDING_LINK_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v?.path !== workOrderPath) return null;
    sessionStorage.removeItem(PENDING_LINK_KEY);
    if (Date.now() - (v.at || 0) > 5 * 60 * 1000) return null; // stale
    return v.itemId ? String(v.itemId) : null;
  } catch { return null; }
}
