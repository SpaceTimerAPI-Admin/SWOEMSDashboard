import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getRole, getToken, isAuthed } from "../lib/auth";

/**
 * Show Tech shift gate.
 * Every business day (4 AM ET cutoff, same as the server), a signed-in Show Tech sees the
 * Christmas Shift Briefing on whatever page they open, until they start their shift.
 * Starting the shift puts them on the On Shift board and deals their Christmas tickets.
 * The server decides who is on shift, so it works on any phone and after a reinstall.
 * Checked on app load, on page changes and whenever the app comes back to the screen.
 */

const RECHECK_MS = 5 * 60 * 1000; // while on shift, look again at most every 5 minutes

/** Business day as the server counts it: the ET date, rolling over at 4 AM ET. */
function businessDayNow(): string {
  return new Date(Date.now() - 4 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

async function authFetch(path: string, opts: RequestInit = {}) {
  const token = getToken();
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return res.json();
}

// Paths where the gate never shows (signed-out pages and public screens).
const SKIP_PATHS = ["/login", "/enroll", "/reset-pin", "/work-order", "/dashboard"];

export default function ShiftGate() {
  const loc = useLocation();
  const navigate = useNavigate();
  const [show, setShow] = useState(false);
  const [openCount, setOpenCount] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  // Last confirmed on-shift day and when we checked, so page changes don't hit the server every time.
  const confirmed = useRef<{ day: string; at: number } | null>(null);
  const checking = useRef(false);

  const active = isAuthed() && getRole() === "show_tech"
    && !SKIP_PATHS.includes(loc.pathname)
    && !loc.pathname.startsWith("/register/") && !loc.pathname.startsWith("/request/");

  const check = useCallback(async (force = false) => {
    if (!active || checking.current) return;
    const day = businessDayNow();
    const c = confirmed.current;
    if (!force && c && c.day === day && Date.now() - c.at < RECHECK_MS) return;
    checking.current = true;
    try {
      const res = await authFetch("/api/shift-tasks");
      if (!res?.ok) return; // can't tell — don't block the app
      if (res.role && res.role !== "show_tech") { setShow(false); return; }
      if (res.on_shift) {
        confirmed.current = { day: res.business_day || day, at: Date.now() };
        setShow(false);
      } else {
        confirmed.current = null;
        setShow(true);
        // Open Christmas ticket count for the briefing (public endpoint).
        fetch("/api/xmas-list-tickets").then(r => r.json())
          .then(xr => setOpenCount((xr?.tickets || []).filter((t: any) => t.status === "open").length))
          .catch(() => {});
      }
    } catch { /* offline — try again next time */ }
    finally { checking.current = false; }
  }, [active]);

  // On load and on every page change.
  useEffect(() => { void check(); }, [check, loc.pathname]);

  // When the app comes back to the screen (phones keep the app open overnight).
  useEffect(() => {
    if (!active) return;
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = window.setInterval(() => void check(), RECHECK_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, [active, check]);

  async function startShift() {
    if (starting) return;
    setStarting(true);
    setError("");
    try {
      const res = await authFetch("/api/shift-start", { method: "POST", body: "{}" });
      if (!res?.ok) { setError(res?.error || "Could not start your shift. Please try again."); return; }
      confirmed.current = { day: res.business_day || businessDayNow(), at: Date.now() };
      setShow(false);
      navigate("/todays-tasks");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setStarting(false);
    }
  }

  if (!active || !show) return null;
  return <ShiftBriefing onStart={startShift} openCount={openCount} starting={starting} error={error} />;
}

function ShiftBriefing({ onStart, openCount, starting, error }: {
  onStart: () => void; openCount: number | null; starting: boolean; error: string;
}) {
  return (
    <div role="dialog" aria-modal="true" aria-label="Start your shift" style={{
      position: "fixed", inset: 0, zIndex: 3000, // above the bottom nav and other modals
      background: "rgba(0,0,0,0.85)",
      display: "flex", alignItems: "center", justifyContent: "center",
      padding: "16px", overflowY: "auto",
    }}>
      <div style={{
        width: "100%", maxWidth: 420, margin: "auto",
        background: "var(--surface, #1a1a2e)",
        borderRadius: 16,
        border: "1px solid rgba(46,232,160,0.25)",
        boxShadow: "0 20px 60px rgba(0,0,0,0.6)",
        overflow: "hidden",
      }}>
        <div style={{
          background: "linear-gradient(135deg, rgba(46,232,160,0.15) 0%, rgba(52,211,153,0.08) 100%)",
          padding: "18px 20px 14px",
          borderBottom: "1px solid rgba(46,232,160,0.15)",
        }}>
          <div style={{ fontSize: 24, marginBottom: 6 }}>🎄</div>
          <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text)", marginBottom: 4 }}>
            Start your shift
          </div>
          <div style={{ fontSize: 12, color: "rgba(46,232,160,0.8)" }}>
            Christmas Shift Briefing · read before you begin
          </div>
        </div>

        <div style={{ padding: "16px 20px", display: "flex", flexDirection: "column", gap: 14 }}>
          <Item icon="🚶" title="Walk the park">
            Walking the entire park is required during Christmas shifts. Log any issues with Christmas décor under the <strong style={{ color: "#7EEFC4" }}>Christmas dashboard</strong>.
          </Item>
          <Item icon="⭐" title="Priority at shift start">
            Review open Christmas tickets from previous days. Close out and restore anything that has been resolved before logging new issues.
          </Item>
          <Item icon="📋" title="Today's Tasks — required">
            When you start your shift you are put on today's <strong style={{ color: "var(--text)" }}>On Shift</strong> board
            and assigned about a quarter of the open Christmas tickets.
            <strong style={{ color: "#FFB627" }}> Every assigned ticket must be reviewed during today's shift</strong>, and
            an update must be added to each one stating its <strong style={{ color: "#FFB627" }}>current status</strong> and
            <strong style={{ color: "#FFB627" }}> what troubleshooting took place</strong>.
          </Item>

          <div style={{
            padding: "10px 14px", borderRadius: 10,
            background: openCount && openCount > 0 ? "rgba(248,113,113,0.12)" : "rgba(52,211,153,0.1)",
            border: `1px solid ${openCount && openCount > 0 ? "rgba(248,113,113,0.3)" : "rgba(52,211,153,0.25)"}`,
            fontSize: 13, fontWeight: 700, color: openCount && openCount > 0 ? "#f87171" : "#7EEFC4",
          }}>
            {openCount === null ? "Loading open tickets…" : openCount === 0 ? "✓ No open Christmas tickets right now"
              : `${openCount} open Christmas ticket${openCount === 1 ? "" : "s"} need attention`}
          </div>
        </div>

        <div style={{ padding: "12px 20px 16px", borderTop: "1px solid rgba(255,255,255,0.07)" }}>
          {error && <div style={{ fontSize: 12, color: "#f87171", marginBottom: 8 }}>{error}</div>}
          <button
            onClick={onStart}
            disabled={starting}
            style={{
              width: "100%", padding: "13px", borderRadius: 10, border: "none",
              background: "rgba(46,232,160,0.25)", color: "#7EEFC4",
              fontSize: 14, fontWeight: 700, cursor: "pointer",
            }}
          >
            {starting ? "Starting shift…" : "Got it — start shift & assign my tickets"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Item({ icon, title, children }: { icon: string; title: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
      <span style={{ fontSize: 18, flexShrink: 0 }}>{icon}</span>
      <div>
        <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", marginBottom: 3 }}>{title}</div>
        <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>{children}</div>
      </div>
    </div>
  );
}
