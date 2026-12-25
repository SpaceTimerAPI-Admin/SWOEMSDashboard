import { useLayoutEffect } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { currentIdx, flushScroll, recordEntry, savedScroll, saveScroll } from "../lib/navHistory";

// We put pages back where they were ourselves, after their data has loaded.
if (typeof window !== "undefined" && "scrollRestoration" in window.history) {
  window.history.scrollRestoration = "manual";
}

let lastPathname: string | null = null;

/**
 * Keeps scroll positions per history entry:
 * - opening a new page starts it at the top
 * - going back or forward (button, browser or phone gesture) returns to the
 *   spot that entry was scrolled to, waiting for the page's content to load
 *   so there is room to scroll to it
 * Renders nothing.
 */
export default function ScrollManager() {
  const loc = useLocation();
  const navType = useNavigationType();

  // Remember what's at this history position (used by work order Back buttons).
  useLayoutEffect(() => {
    recordEntry(currentIdx(), loc.pathname + loc.search);
  }, [loc.key, loc.pathname, loc.search]);

  // Save this entry's scroll position while it's showing.
  // A layout effect, so the listener is swapped in the same step as the page
  // change and the old entry never picks up the new page's position.
  useLayoutEffect(() => {
    const key = loc.key;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; saveScroll(key, window.scrollY); });
    };
    const onHide = () => { saveScroll(key, window.scrollY); flushScroll(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", onHide);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", onHide);
    };
  }, [loc.key]);

  // Restore or reset the position for the entry we just arrived at.
  useLayoutEffect(() => {
    const pathChanged = lastPathname !== loc.pathname;
    lastPathname = loc.pathname;

    if (navType !== "POP") {
      // New page: start at the top. A filter or page change on the same
      // screen (replacing the address with a new query) keeps the position.
      if (pathChanged || navType === "PUSH") window.scrollTo(0, 0);
      return;
    }

    const target = savedScroll(loc.key);
    if (target === undefined || target <= 0) {
      if (pathChanged) window.scrollTo(0, 0);
      return;
    }

    // Wait for the page to be tall enough, then jump. Stop if the user starts
    // scrolling themselves, or after a few seconds.
    let cancelled = false;
    let frame = 0;
    const started = performance.now();
    const stop = () => { cancelled = true; };
    const opts: AddEventListenerOptions = { passive: true, once: true };
    window.addEventListener("wheel", stop, opts);
    window.addEventListener("touchstart", stop, opts);
    window.addEventListener("keydown", stop, opts);

    const tryRestore = () => {
      if (cancelled) return;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (max >= target) { window.scrollTo(0, target); return; }
      if (performance.now() - started > 5000) { window.scrollTo(0, Math.max(0, max)); return; }
      frame = requestAnimationFrame(tryRestore);
    };
    tryRestore();

    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchstart", stop);
      window.removeEventListener("keydown", stop);
    };
  }, [loc.key]);

  return null;
}
