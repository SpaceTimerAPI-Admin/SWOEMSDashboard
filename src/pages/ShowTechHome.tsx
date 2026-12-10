import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import ParkHours from "../components/ParkHours";
import { getToken } from "../lib/auth";

async function authFetch(path: string, opts: RequestInit = {}) {
  const token = getToken();
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return res.json();
}

// The start-shift briefing is shown app-wide by components/ShiftGate.tsx.
export default function ShowTechHome() {
  const [tasks, setTasks] = useState<{ total: number; updated: number; onShift: boolean } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await authFetch("/api/shift-tasks");
        if (!res?.ok) return;
        const list: any[] = res.tasks || [];
        setTasks({ total: list.length, updated: list.filter(t => t.done).length, onShift: !!res.on_shift });
      } catch {}
    })();
  }, []);

  return (
    <div className="page fade-up">
      <div className="page-title">Dashboard</div>
      <div className="page-subtitle">Show Tech Portal</div>
      <ParkHours style={{ marginBottom: 12 }} />

      {/* Quick actions */}
      <div className="home-grid">
        <Link to="/todays-tasks" className="home-tile" style={{ background: "rgba(255,182,39,0.1)" }}>
          <div className="tile-icon" style={{ background: "rgba(255,182,39,0.2)" }}>📋</div>
          <div className="tile-title">Today's Tasks</div>
          <div className="tile-desc">
            {tasks === null ? "Your assigned tickets for this shift"
              : !tasks.onShift ? "Start your shift to get your tickets"
              : tasks.total === 0 ? "No tickets assigned"
              : `${tasks.updated} of ${tasks.total} tickets updated`}
          </div>
        </Link>
        <Link to="/shift-log" className="home-tile" style={{ background: "rgba(168,144,255,0.1)" }}>
          <div className="tile-icon" style={{ background: "rgba(168,144,255,0.2)" }}>📓</div>
          <div className="tile-title">Shift Log</div>
          <div className="tile-desc">Log notes from your shift</div>
        </Link>
        <Link to="/christmas" className="home-tile" style={{ background: "rgba(46,232,160,0.08)" }}>
          <div className="tile-icon" style={{ background: "rgba(46,232,160,0.15)" }}>🎄</div>
          <div className="tile-title">Christmas</div>
          <div className="tile-desc">Holiday lights & decor tickets</div>
        </Link>
        <Link to="/daily-signoffs" className="home-tile" style={{ background: "rgba(92,107,255,0.1)" }}>
          <div className="tile-icon" style={{ background: "rgba(92,107,255,0.2)" }}>✅</div>
          <div className="tile-title">Daily Sign Offs</div>
          <div className="tile-desc">Lake fountains & Snow Moments</div>
        </Link>
      </div>
    </div>
  );
}
