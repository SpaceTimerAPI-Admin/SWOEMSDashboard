import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { getProfile, getToken } from "../lib/auth";
import ParkHours from "../components/ParkHours";

/**
 * EMS "Start shift" page. Shown the first time an EMS/Admin opens the dashboard each day.
 * Starting the shift assigns 5 random work orders / projects that are In Rotation.
 * "Not working today" hides it for the rest of the day on this device.
 */
const SKIP_KEY = "swoems_shift_skipped";

function todayET() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

export function skippedShiftToday(): boolean {
  try { return localStorage.getItem(SKIP_KEY) === todayET(); } catch { return false; }
}

export default function StartShift() {
  const navigate = useNavigate();
  const profile = getProfile();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");

  const today = new Date().toLocaleDateString("en-US", {
    timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric",
  });

  async function start() {
    setStarting(true);
    setError("");
    try {
      const token = getToken();
      const res = await fetch("/api/shift-start", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: "{}",
      });
      const data = await res.json();
      if (!data?.ok) { setError(data?.error || "Could not start your shift. Please try again."); return; }
      navigate("/todays-tasks", { replace: true });
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setStarting(false);
    }
  }

  function skip() {
    try { localStorage.setItem(SKIP_KEY, todayET()); } catch {}
    navigate("/", { replace: true });
  }

  const first = String(profile?.name || "").trim().split(/\s+/)[0];

  return (
    <div className="page fade-up" style={{ maxWidth: 480, margin: "0 auto" }}>
      <div style={{ marginBottom: 18 }}>
        <div className="page-title">👋 {first ? `Good to see you, ${first}` : "Start your shift"}</div>
        <div className="page-subtitle">{today}</div>
        <ParkHours />
      </div>

      <div className="card" style={{ padding: "18px 18px 20px", marginBottom: 14 }}>
        <div style={{ fontSize: 16, fontWeight: 700, color: "var(--text)", marginBottom: 8 }}>Start your shift</div>
        <div style={{ fontSize: 14, color: "var(--muted)", lineHeight: 1.6 }}>
          Starting your shift puts you on today's <strong style={{ color: "var(--text)" }}>On Shift</strong> board
          and assigns you <strong style={{ color: "var(--text)" }}>5 work orders or projects</strong> from the ones
          that are <strong style={{ color: "var(--text)" }}>In Rotation</strong>, to work during your shift.
        </div>
        <div style={{
          background: "rgba(255,182,39,0.08)", border: "1px solid rgba(255,182,39,0.3)", borderRadius: 10,
          padding: "10px 12px", margin: "14px 0", fontSize: 13, color: "var(--text)", lineHeight: 1.55,
        }}>
          For each one, add an update with <strong>what you found and did</strong>, or <strong>close it</strong> if
          it's fixed. Your progress shows on the shop dashboard.
        </div>
        {error && <div style={{ fontSize: 13, color: "#f87171", marginBottom: 10 }}>{error}</div>}
        <button className="btn primary" style={{ width: "100%", padding: "14px 0", fontSize: 16, fontWeight: 700 }}
          onClick={start} disabled={starting}>
          {starting ? "Starting shift…" : "▶ Start shift"}
        </button>
      </div>

      <button className="btn" style={{ width: "100%", padding: "11px 0", fontSize: 14 }} onClick={skip} disabled={starting}>
        I'm not working today
      </button>
    </div>
  );
}
