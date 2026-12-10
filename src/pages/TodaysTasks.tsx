import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getToken, getRole } from "../lib/auth";

async function apiFetch(path: string, opts: RequestInit = {}) {
  const token = getToken();
  const res = await fetch(path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
  });
  return res.json();
}

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true,
  });
}
function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric",
  });
}
function shiftDay(day: string, by: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

export type Task = {
  kind: "xmas" | "work_order" | "project";
  ticket_id: string; link: string; title: string; location: string | null; description: string | null;
  reported_by: string | null; created_at: string | null; status: string;
  updated: boolean; closed: boolean; done: boolean;
  last_update: { author: string; body: string; created_at: string } | null;
};
type TeamRow = {
  employee_id: string; name: string; role: string; started_at: string;
  total: number; done: number; is_me: boolean;
  opened?: number; closed?: number; // admins only (show techs' Christmas tickets)
  tasks?: Task[];
};

const roleLabel = (role: string) => (role === "show_tech" ? "Show Tech" : "EMS");

export default function TodaysTasks() {
  const navigate = useNavigate();
  const role = getRole();
  const isShowTech = role === "show_tech";
  const isAdmin    = role === "admin";

  const [day, setDay]           = useState<string | null>(null);   // admins: the day being viewed
  const [todayDay, setTodayDay] = useState<string | null>(null);
  const [state, setState]       = useState<"loading" | "ready" | "error">("loading");
  const [onShift, setOnShift]   = useState(false);
  const [tasks, setTasks]       = useState<Task[]>([]);
  const [team, setTeam]         = useState<TeamRow[]>([]);
  const [open, setOpen]         = useState<Record<string, boolean>>({});
  const [starting, setStarting] = useState(false);
  const [error, setError]       = useState("");

  useEffect(() => {
    if (!getToken()) { navigate("/login", { replace: true }); return; }
    void load();
  }, []);

  function apply(res: any) {
    setOnShift(!!res.on_shift);
    setTasks(res.tasks || []);
    setTeam(res.team || []);
    if (res.business_day) setDay(res.business_day);
    if (res.today) setTodayDay(res.today);
    setState("ready");
  }

  async function load(forDay?: string) {
    try {
      const res = await apiFetch(`/api/shift-tasks${forDay ? `?day=${forDay}` : ""}`);
      if (!res.ok) { setError(res.error || ""); setState("error"); return; }
      apply(res);
    } catch { setState("error"); }
  }

  async function startShift() {
    setStarting(true);
    setError("");
    try {
      const res = await apiFetch("/api/shift-start", { method: "POST", body: "{}" });
      if (res.ok) apply(res);
      else setError(res.error || "Could not start your shift. Please try again.");
    } catch {
      setError("Network error. Please try again.");
    } finally { setStarting(false); }
  }

  const viewingToday = !day || !todayDay || day === todayDay;
  const heading = (isAdmin && day && !viewingToday ? new Date(`${day}T12:00:00Z`) : new Date())
    .toLocaleDateString("en-US", {
      timeZone: isAdmin && day && !viewingToday ? "UTC" : "America/New_York",
      weekday: "long", month: "long", day: "numeric",
    });
  const done = tasks.filter(t => t.done).length;
  const allDone = tasks.length > 0 && done === tasks.length;

  return (
    <div className="page fade-up" style={{ maxWidth: 560, margin: "0 auto" }}>
      <div style={{ marginBottom: 16 }}>
        <div className="page-title">📋 Today's Tasks</div>
        <div className="page-subtitle">{heading}</div>
      </div>

      {/* Admins can step back through earlier days */}
      {isAdmin && day && state !== "error" && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
          <button className="btn" style={{ padding: "7px 12px", fontSize: 13 }} onClick={() => void load(shiftDay(day, -1))}>← Previous day</button>
          <div style={{ flex: 1 }} />
          {!viewingToday && (
            <>
              <button className="btn" style={{ padding: "7px 12px", fontSize: 13 }} onClick={() => void load(shiftDay(day, 1))}>Next day →</button>
              <button className="btn" style={{ padding: "7px 12px", fontSize: 13 }} onClick={() => void load()}>Today</button>
            </>
          )}
        </div>
      )}

      {state === "loading" && (
        <div className="card" style={{ padding: 40, textAlign: "center" }}>
          <span className="spinner" style={{ width: 24, height: 24, borderWidth: 3 }} />
        </div>
      )}

      {state === "error" && (
        <div className="card" style={{ padding: 24, textAlign: "center" }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>⚠️</div>
          <div style={{ fontSize: 14, color: "var(--muted)", marginBottom: 16 }}>
            Could not load today's tasks.{error ? ` (${error})` : ""}
          </div>
          <button className="btn primary" onClick={() => { setState("loading"); void load(); }}>Retry</button>
        </div>
      )}

      {state === "ready" && viewingToday && (
        <>
          {/* The rule */}
          <div style={{
            background: "rgba(255,182,39,0.08)", border: "1px solid rgba(255,182,39,0.3)",
            borderRadius: 12, padding: "13px 15px", marginBottom: 16,
            fontSize: 13, color: "var(--text)", lineHeight: 1.6,
          }}>
            <div style={{ fontWeight: 700, color: "#FFB627", marginBottom: 4 }}>⚠️ Required this shift</div>
            {isShowTech ? (
              <>Every ticket below <strong>must be reviewed during today's shift</strong>. Add an update to
                <strong> each ticket</strong> stating its <strong>current status</strong> and
                <strong> what troubleshooting took place</strong>.</>
            ) : (
              <>Work each of these <strong>during today's shift</strong>. Add an update with
                <strong> what you found and did</strong>, or <strong>close it</strong> if it's fixed.</>
            )}
          </div>

          {/* Not on shift yet */}
          {!onShift && (
            <div className="card" style={{ padding: "20px 18px", textAlign: "center", marginBottom: 16 }}>
              <div style={{ fontSize: 14, color: "var(--muted)", lineHeight: 1.6, marginBottom: 14 }}>
                You haven't started your shift yet. Starting it assigns you{" "}
                {isShowTech ? "about a quarter of the open Christmas tickets" : "5 work orders or projects that are In Rotation"}.
              </div>
              {error && <div style={{ fontSize: 13, color: "#f87171", marginBottom: 10 }}>{error}</div>}
              <button className="btn primary" style={{ width: "100%", padding: "13px 0", fontSize: 15, fontWeight: 700 }}
                onClick={startShift} disabled={starting}>
                {starting ? "Starting shift…" : "Start shift & get my tasks"}
              </button>
            </div>
          )}

          {/* My progress */}
          {onShift && tasks.length > 0 && (
            <div className="card" style={{ padding: "13px 16px", marginBottom: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                <span style={{ color: "var(--text)" }}>{allDone ? "✅ All tasks done" : "My progress"}</span>
                <span style={{ color: allDone ? "#7EEFC4" : "#FFB627" }}>{done} of {tasks.length}</span>
              </div>
              <Bar done={done} total={tasks.length} />
            </div>
          )}

          {onShift && tasks.length === 0 && (
            <div className="card" style={{ padding: 24, textAlign: "center", marginBottom: 16 }}>
              <div style={{ fontSize: 30, marginBottom: 8 }}>{isShowTech ? "🎄" : "🔧"}</div>
              <div style={{ fontSize: 14, color: "var(--muted)", lineHeight: 1.6 }}>
                You're on shift, but there were no unclaimed open {isShowTech ? "Christmas tickets" : "work orders or projects In Rotation"} to assign.
                {!isShowTech && " Anything with an owner (a person or the Show Tech group) is out of the rotation."}
              </div>
              {error && <div style={{ fontSize: 13, color: "#f87171", marginTop: 10 }}>{error}</div>}
              <button className="btn" style={{ marginTop: 14, width: "100%", padding: "11px 0", fontSize: 14 }}
                onClick={startShift} disabled={starting}>
                {starting ? "Checking…" : `Check for ${isShowTech ? "tickets" : "work orders"} again`}
              </button>
            </div>
          )}

          {tasks.map(t => <TaskCard key={t.kind + t.ticket_id} t={t} />)}
        </>
      )}

      {/* Everyone on shift */}
      {state === "ready" && (
        <div style={{ marginTop: viewingToday ? 26 : 0 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 10 }}>
            On shift {viewingToday ? "today" : "this day"}
          </div>
          {team.length === 0 ? (
            <div className="card" style={{ padding: 20, textAlign: "center", fontSize: 14, color: "var(--muted)" }}>
              Nobody started a shift {viewingToday ? "yet today" : "on this day"}.
            </div>
          ) : team.map(m => {
            const isOpen = !!open[m.employee_id];
            return (
              <div key={m.employee_id} className="card" style={{ padding: "12px 14px", marginBottom: 8 }}>
                <button type="button" onClick={() => setOpen(o => ({ ...o, [m.employee_id]: !o[m.employee_id] }))}
                  style={{ all: "unset", display: "block", width: "100%", cursor: "pointer" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, color: "var(--text)" }}>
                      {m.name}{m.is_me ? " (you)" : ""}
                    </div>
                    <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 20,
                      background: m.role === "show_tech" ? "rgba(46,232,160,0.14)" : "rgba(92,107,255,0.18)",
                      color: m.role === "show_tech" ? "#7EEFC4" : "#a5b4fc" }}>{roleLabel(m.role)}</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: m.total > 0 && m.done === m.total ? "#7EEFC4" : "var(--muted)", whiteSpace: "nowrap" }}>
                      {m.done}/{m.total}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--muted)" }}>{isOpen ? "▲" : "▼"}</span>
                  </div>
                  <Bar done={m.done} total={m.total} />
                  <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                    Started {fmtTime(m.started_at)}
                    {isAdmin && m.role === "show_tech" && m.opened != null && ` · Christmas tickets opened ${m.opened} · closed ${m.closed ?? 0}`}
                  </div>
                </button>
                {isOpen && (
                  <div style={{ marginTop: 10, borderTop: "1px solid rgba(255,255,255,0.07)", paddingTop: 6 }}>
                    {(m.tasks || []).length === 0 ? (
                      <div style={{ fontSize: 12, color: "var(--muted)", padding: "6px 0" }}>No tasks assigned.</div>
                    ) : (m.tasks || []).map(t => (
                      <Link key={t.kind + t.ticket_id} to={t.link} style={{ display: "flex", gap: 8, alignItems: "baseline", padding: "6px 0", textDecoration: "none" }}>
                        <span style={{ color: t.done ? "#7EEFC4" : "#FFB627", fontWeight: 700 }}>{t.done ? "✓" : "○"}</span>
                        <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "var(--text)", overflowWrap: "anywhere" }}>
                          {t.kind === "project" ? "📁 " : ""}{t.title}{t.location && t.kind !== "xmas" ? <span style={{ color: "var(--muted)" }}> · {t.location}</span> : null}
                        </span>
                        {t.closed && <span style={{ fontSize: 11, color: "#7EEFC4", whiteSpace: "nowrap" }}>Closed</span>}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Bar({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? (done / total) * 100 : 0;
  const full = total > 0 && done === total;
  return (
    <div style={{ height: 6, borderRadius: 3, background: "rgba(255,255,255,0.08)", overflow: "hidden" }}>
      <div style={{ width: `${pct}%`, height: "100%", borderRadius: 3, background: full ? "#2EE8A0" : "#FFB627" }} />
    </div>
  );
}

function TaskCard({ t }: { t: Task }) {
  const status = t.closed ? "✓ Closed" : t.updated ? "✓ Updated" : "Needs work";
  return (
    <Link to={t.link} className="card" style={{
      display: "block", textDecoration: "none", padding: "14px 16px", marginBottom: 10,
      borderColor: t.done ? "rgba(46,232,160,0.35)" : "rgba(255,182,39,0.35)",
    }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)", overflowWrap: "anywhere" }}>
            {t.kind === "xmas" ? `#${t.ticket_id} — ${t.title}` : t.title}
            {t.kind === "project" && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, padding: "1px 7px", borderRadius: 99, background: "rgba(168,144,255,0.18)", color: "#c4b5fd", verticalAlign: "middle" }}>Project</span>}
          </div>
          {t.kind !== "xmas" && t.location && (
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>📍 {t.location}</div>
          )}
          {t.description && (
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, lineHeight: 1.5, overflowWrap: "anywhere",
              display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
              {t.description}
            </div>
          )}
          {t.created_at && (
            <div style={{ fontSize: 11, color: "var(--muted2, var(--muted))", marginTop: 6 }}>
              Reported {fmtDay(t.created_at)}{t.reported_by ? ` by ${t.reported_by}` : ""}
            </div>
          )}
        </div>
        <span style={{
          flexShrink: 0, fontSize: 11, fontWeight: 700, padding: "4px 10px", borderRadius: 20, whiteSpace: "nowrap",
          background: t.done ? "rgba(126,239,196,0.15)" : "rgba(255,182,39,0.12)",
          color: t.done ? "#7EEFC4" : "#FFB627",
        }}>{status}</span>
      </div>
      {t.last_update ? (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.07)", fontSize: 12, color: "var(--muted)", lineHeight: 1.5, overflowWrap: "anywhere" }}>
          <strong style={{ color: "var(--text)" }}>{t.last_update.author}</strong> · {fmtTime(t.last_update.created_at)} — {t.last_update.body}
        </div>
      ) : !t.closed && (
        <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600, color: "#FFB627" }}>
          Tap to open and add your update →
        </div>
      )}
    </Link>
  );
}
