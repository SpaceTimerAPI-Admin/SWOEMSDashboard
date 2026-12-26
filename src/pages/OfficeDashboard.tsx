import React, { useEffect, useRef, useState } from "react";
import ParkHours from "../components/ParkHours";
import ParkMap, { MapTicket, MapWorkOrder } from "../components/ParkMap";

const REFRESH_MS = 60_000;
const TZ = "America/New_York";

const TAG_COLORS: Record<string, { bg: string; text: string; bar: string }> = {
  Lighting: { bg: "rgba(129,140,248,0.18)", text: "#a5b4fc", bar: "#818cf8" },
  Sound:    { bg: "rgba(52,211,153,0.18)",  text: "#6ee7b7", bar: "#34d399" },
  Video:    { bg: "rgba(251,191,36,0.18)",  text: "#fcd34d", bar: "#fbbf24" },
  Rides:    { bg: "rgba(248,113,113,0.18)", text: "#fca5a5", bar: "#f87171" },
  Misc:     { bg: "rgba(156,163,175,0.18)", text: "#d1d5db", bar: "#9ca3af" },
};
const TAG_ORDER = ["Lighting", "Sound", "Video", "Rides", "Misc"];

function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true });
}
function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
}
function fmtFull(iso: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
}
function nowDisplay() {
  return new Date().toLocaleString("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });
}

async function fetchDashboard() {
  const res = await fetch("/api/office-dashboard");
  return res.json();
}

// ── Ticket Detail Modal ───────────────────────────────────────────────────────
function TicketModal({ ticket, onClose, isClosed }: { ticket: any; onClose: () => void; isClosed?: boolean }) {
  const tag = ticket.tag || "Misc";
  const tc = TAG_COLORS[tag] || TAG_COLORS.Misc;
  const photos: any[] = ticket.photos || [];
  const comments: any[] = ticket.comments || [];

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: "#0f1117", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 16,
        width: "100%", maxWidth: 560, maxHeight: "85vh", display: "flex", flexDirection: "column",
        boxShadow: "0 24px 80px rgba(0,0,0,0.7)",
      }}>
        {/* Header */}
        <div style={{ padding: "18px 20px 14px", borderBottom: "1px solid rgba(255,255,255,0.08)", flexShrink: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 10 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 700, color: "#f3f4f6", lineHeight: 1.3, marginBottom: 4 }}>{ticket.title}</div>
              <div style={{ fontSize: 12, color: "#6b7280" }}>
                {ticket.location && <span>📍 {ticket.location}</span>}
                {ticket.assigned_name && <span style={{ marginLeft: 8 }}>· {ticket.assigned_name}</span>}
              </div>
            </div>
            <button onClick={onClose} style={{ background: "rgba(255,255,255,0.07)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, color: "#9ca3af", fontSize: 16, width: 32, height: 32, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
          </div>
          <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
            <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 9px", borderRadius: 99, background: tc.bg, color: tc.text }}>{tag}</span>
            <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 9px", borderRadius: 99,
              background: isClosed ? "rgba(52,211,153,0.15)" : ticket.is_overdue ? "rgba(248,113,113,0.15)" : "rgba(52,211,153,0.1)",
              color: isClosed ? "#6ee7b7" : ticket.is_overdue ? "#f87171" : "#6ee7b7" }}>
              {isClosed ? "✓ Closed" : ticket.is_overdue ? "OVERDUE" : `${ticket.hours_left}h remaining`}
            </span>
            {!isClosed && ticket.sla_due_at && (
              <span style={{ fontSize: 11, padding: "2px 9px", borderRadius: 99, background: "rgba(255,255,255,0.06)", color: "#6b7280" }}>
                Due {fmtFull(ticket.sla_due_at)}
              </span>
            )}
            {isClosed && ticket.closed_at && (
              <span style={{ fontSize: 11, padding: "2px 9px", borderRadius: 99, background: "rgba(255,255,255,0.06)", color: "#6b7280" }}>
                Closed {fmtFull(ticket.closed_at)}
              </span>
            )}
          </div>
        </div>

        {/* Scrollable body */}
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 20px", display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Description */}
          {ticket.details && (
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#4b5563", marginBottom: 6 }}>Description</div>
              <div style={{ fontSize: 13, color: "#d1d5db", lineHeight: 1.65, whiteSpace: "pre-wrap", background: "rgba(255,255,255,0.04)", borderRadius: 8, padding: "10px 12px" }}>
                {ticket.details}
              </div>
            </div>
          )}

          {/* Photos */}
          {photos.length > 0 && (
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#4b5563", marginBottom: 8 }}>Photos ({photos.length})</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
                {photos.map((p: any, i: number) => (
                  <a key={i} href={p.url} target="_blank" rel="noreferrer" style={{ display: "block", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)", aspectRatio: "4/3" }}>
                    <img src={p.url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Comments */}
          {comments.length > 0 && (
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#4b5563", marginBottom: 8 }}>Updates ({comments.length})</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {comments.map((c: any) => (
                  <div key={c.id} style={{ background: "rgba(255,255,255,0.04)", borderRadius: 8, padding: "9px 12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: 600, color: "#c7d2fe" }}>{c.employee_name}</span>
                      <span style={{ fontSize: 10, color: "#4b5563" }}>{fmtFull(c.created_at)}</span>
                    </div>
                    <div style={{ fontSize: 12, color: "#9ca3af", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{c.comment}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {comments.length === 0 && !ticket.details && !photos.length && (
            <div style={{ fontSize: 13, color: "#4b5563", textAlign: "center", padding: "20px 0" }}>No additional details</div>
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: "12px 20px", borderTop: "1px solid rgba(255,255,255,0.07)", flexShrink: 0, background: "rgba(251,191,36,0.06)", borderRadius: "0 0 16px 16px" }}>
          <div style={{ fontSize: 11, color: "#fcd34d", textAlign: "center" }}>
            📱 To add an update, log in to <strong>swoems.com</strong> on your mobile device
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Scheduled today (from the weekly schedule PDF uploaded in Admin > Schedule) ──
function ScheduledToday({ sched }: { sched: any }) {
  const nowMs = Date.now();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const shifts: any[] = sched?.shifts || [];
  const state = (r: any) => {
    const st = Date.parse(r.start_at), en = Date.parse(r.end_at);
    return nowMs >= en ? "done" : nowMs >= st ? "now" : "later";
  };
  const rank = { now: 0, later: 1, done: 2 } as Record<string, number>;
  const rows = shifts
    .map(r => ({ ...r, st: state(r) }))
    .filter(r => !(r.work_date !== today && r.st === "done")) // last night's shift that already ended
    .sort((a, b) => rank[a.st] - rank[b.st] || a.start_at.localeCompare(b.start_at) || a.name.localeCompare(b.name));
  const people = new Set(rows.filter(r => r.work_date === today).map(r => r.name)).size;
  const onNow = rows.filter(r => r.st === "now").length;
  return (
    <>
      <div style={{ padding: "8px 14px 6px", borderBottom: "1px solid rgba(56,189,248,0.15)", flexShrink: 0, display: "flex", alignItems: "center", gap: 7, background: "rgba(56,189,248,0.05)" }}>
        <span style={{ fontSize: 14 }}>🗓️</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#bae6fd" }}>Scheduled Today</span>
        <span style={{ fontSize: 10, color: "#4b5563", marginLeft: "auto" }}>
          {sched?.has_schedule ? `${people} scheduled · ${onNow} on now` : ""}
        </span>
      </div>
      <div style={{ flexShrink: 0, maxHeight: "36%", overflowY: "auto", padding: "6px 12px", borderBottom: "1px solid rgba(251,191,36,0.1)", display: "flex", flexDirection: "column", gap: 4 }}>
        {!sched ? (
          <div style={{ fontSize: 12, color: "#4b5563", padding: "6px 0" }}>Schedule unavailable</div>
        ) : !sched.has_schedule && rows.length === 0 ? (
          <div style={{ fontSize: 12, color: "#4b5563", padding: "6px 0" }}>No schedule uploaded for today</div>
        ) : rows.length === 0 ? (
          <div style={{ fontSize: 12, color: "#4b5563", padding: "6px 0" }}>Nobody is scheduled today</div>
        ) : rows.map((r, i) => (
          <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 8px", borderRadius: 7, background: r.st === "now" ? "rgba(52,211,153,0.08)" : "rgba(255,255,255,0.03)", border: `1px solid ${r.st === "now" ? "rgba(52,211,153,0.22)" : "rgba(255,255,255,0.05)"}`, opacity: r.st === "done" ? 0.45 : 1 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, background: r.st === "now" ? "#34d399" : r.st === "later" ? "#60a5fa" : "#4b5563" }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: "#f3f4f6", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</div>
              {r.role && <div style={{ fontSize: 10, color: "#6b7280", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.role}</div>}
            </div>
            <div style={{ textAlign: "right", flexShrink: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: r.st === "now" ? "#6ee7b7" : "#d1d5db", whiteSpace: "nowrap" }}>{r.start_label} – {r.end_label}</div>
              <div style={{ fontSize: 9, color: "#6b7280" }}>{r.st === "now" ? (r.work_date !== today ? "On now · since last night" : "On now") : r.st === "later" ? "Later" : "Done"}</div>
            </div>
          </div>
        ))}
        {sched?.open_shifts > 0 && (
          <div style={{ fontSize: 10, color: "#fcd34d", padding: "2px 2px 0" }}>+ {sched.open_shifts} open shift{sched.open_shifts === 1 ? "" : "s"} not filled</div>
        )}
      </div>
    </>
  );
}

// ── Main Dashboard ────────────────────────────────────────────────────────────
export default function OfficeDashboard() {
  const [data, setData]       = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [clock, setClock]     = useState(nowDisplay());
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<any>(null);
  const [selectedIsClosed, setSelectedIsClosed] = useState(false);
  const [selectedXmas, setSelectedXmas] = useState<MapTicket | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const timerRef = useRef<any>(null);
  const clockRef = useRef<any>(null);

  useEffect(() => {
    void load();
    timerRef.current = setInterval(() => void load(), REFRESH_MS);
    clockRef.current = setInterval(() => setClock(nowDisplay()), 1000);
    return () => { clearInterval(timerRef.current); clearInterval(clockRef.current); };
  }, []);

  async function load() {
    try {
      const res = await fetchDashboard();
      if (res.ok) {
        setData(res);
        setLastUpdated(new Date().toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }));
      }
    } catch {} finally { setLoading(false); }
  }

  function openTicket(ticket: any, isClosed = false) {
    setSelectedTicket(ticket);
    setSelectedIsClosed(isClosed);
  }

  const stats        = data?.stats || {};
  const closedToday  = data?.closed_today || [];
  const tagBreakdown = stats.tag_breakdown || {};
  const totalOpen    = stats.open || 0;
  const beoEvents    = data?.beo_events || [];
  const onShift: any[]   = data?.on_shift || [];
  const xmasOpen: MapTicket[] = data?.xmas_open || [];
  const emsMap: MapWorkOrder[] = data?.ems_map || [];
  const emsUnplaced: number = data?.ems_unplaced || 0;

  return (
    <div style={{ position: "fixed", inset: 0, background: "#06080f", fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", color: "#e5e7eb", overflow: "hidden", display: "flex", flexDirection: "column" }}>

      {/* ── TOP BAR ──────────────────────────────────────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", gap: 0, background: "rgba(0,0,0,0.55)", borderBottom: "1px solid rgba(255,255,255,0.07)", flexShrink: 0 }}>

        {/* Logo */}
        <div style={{ padding: "10px 18px", borderRight: "1px solid rgba(255,255,255,0.07)", flexShrink: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: "-0.02em", color: "#f3f4f6" }}>🔧 SWOEMS</div>
          <div style={{ fontSize: 9, color: "#4b5563" }}>SeaWorld Maintenance</div>
        </div>

        {/* Stats */}
        <div style={{ display: "flex", gap: 0, flex: 1, borderRight: "1px solid rgba(255,255,255,0.07)" }}>
          {[
            { label: "Open Work Orders", value: stats.open ?? "—", color: "#818cf8", sub: `${stats.opened_today ?? 0} new today` },
            { label: "Overdue", value: stats.overdue ?? "—", color: stats.overdue > 0 ? "#f87171" : "#34d399", sub: stats.overdue > 0 ? "Past due" : "All on track", warn: stats.overdue > 0 },
            { label: "Closed Today", value: stats.closed_today ?? "—", color: "#34d399", sub: "Completed" },
            { label: "Avg Staleness", value: `${stats.avg_age_days ?? "—"}d`, color: "#9ca3af", sub: "Avg days since update" },
          ].map(s => (
            <div key={s.label} style={{ padding: "8px 16px", borderRight: "1px solid rgba(255,255,255,0.05)", background: (s as any).warn ? "rgba(248,113,113,0.06)" : "transparent" }}>
              <div style={{ fontSize: 9, color: (s as any).warn ? "#f87171" : "#4b5563", textTransform: "uppercase", letterSpacing: "0.07em", fontWeight: 600 }}>{s.label}</div>
              <div style={{ fontSize: 26, fontWeight: 800, color: s.color, lineHeight: 1, letterSpacing: "-0.03em" }}>{s.value}</div>
              <div style={{ fontSize: 9, color: "#374151" }}>{s.sub}</div>
            </div>
          ))}

          {/* Tag breakdown */}
          <div style={{ padding: "8px 14px", flex: 1 }}>
            <div style={{ fontSize: 9, color: "#4b5563", textTransform: "uppercase", letterSpacing: "0.07em", fontWeight: 600, marginBottom: 5 }}>By Category</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {TAG_ORDER.filter(t => tagBreakdown[t]).map(tag => {
                const count = tagBreakdown[tag] || 0;
                const pct = totalOpen > 0 ? (count / totalOpen) * 100 : 0;
                const tc = TAG_COLORS[tag] || TAG_COLORS.Misc;
                return (
                  <div key={tag} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ width: 46, fontSize: 9, color: tc.text, fontWeight: 600 }}>{tag}</div>
                    <div style={{ flex: 1, height: 5, background: "rgba(255,255,255,0.06)", borderRadius: 3, overflow: "hidden" }}>
                      <div style={{ width: `${pct}%`, height: "100%", background: tc.bar, borderRadius: 3 }} />
                    </div>
                    <div style={{ width: 14, fontSize: 9, color: "#6b7280", textAlign: "right" }}>{count}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Today's park hours */}
        <ParkHours variant="tv" style={{ padding: "8px 16px", flexShrink: 0 }} />

        {/* Clock */}
        <div style={{ padding: "8px 16px", textAlign: "right", flexShrink: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: "-0.01em" }}>{clock}</div>
          {lastUpdated && <div style={{ fontSize: 9, color: "#374151" }}>Updated {lastUpdated}</div>}
        </div>
      </div>

      {loading && !data ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ fontSize: 13, color: "#6b7280" }}>Loading dashboard…</div>
        </div>
      ) : (
        /* ── MAIN 3-COLUMN GRID ─────────────────────────────────────────── */
        <div style={{ flex: 1, display: "grid", gridTemplateColumns: "1.15fr 2fr 1fr", gap: 0, minHeight: 0, overflow: "hidden" }}>

          {/* COL 1: Events Today + Scheduled Today + On Shift Today */}
          <div style={{ display: "flex", flexDirection: "column", borderRight: "2px solid rgba(251,191,36,0.2)", overflow: "hidden", background: "rgba(251,191,36,0.02)" }}>

            {/* BEO Events — always shown */}
            <>
              <div style={{ padding: "8px 14px 6px", borderBottom: "1px solid rgba(248,113,113,0.15)", flexShrink: 0, display: "flex", alignItems: "center", gap: 7, background: "rgba(248,113,113,0.05)" }}>
                <span style={{ fontSize: 14 }}>🎪</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#fca5a5" }}>Events Today</span>
                <span style={{ fontSize: 10, color: "#4b5563", marginLeft: "auto" }}>{beoEvents.length} event{beoEvents.length !== 1 ? "s" : ""}</span>
              </div>
              <div style={{ flexShrink: 0, padding: "6px 12px", borderBottom: "1px solid rgba(251,191,36,0.1)", display: "flex", flexDirection: "column", gap: 5 }}>
                {beoEvents.length === 0 ? (
                  <div style={{ background: "rgba(248,113,113,0.06)", border: "1px solid rgba(248,113,113,0.12)", borderRadius: 8, padding: "9px 12px", display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 16 }}>📋</span>
                    <span style={{ fontSize: 12, color: "#fca5a5", lineHeight: 1.4 }}>
                      No events logged — verify via <strong>Outlook</strong> and <strong>Event Binder</strong>
                    </span>
                  </div>
                ) : beoEvents.map((ev: any) => (
                  <div key={ev.id} style={{ background: "rgba(248,113,113,0.07)", border: "1px solid rgba(248,113,113,0.15)", borderRadius: 8, padding: "8px 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "#fecaca", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ev.event_name}</div>
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 7px", borderRadius: 99, background: ev.setup_done ? "rgba(52,211,153,0.15)" : "rgba(251,191,36,0.15)", color: ev.setup_done ? "#6ee7b7" : "#fcd34d" }}>
                          {ev.setup_done ? "✓ Setup" : "⏳ Setup needed"}
                        </span>
                        <span style={{ fontSize: 10, fontWeight: 600, padding: "1px 7px", borderRadius: 99, background: ev.strike_done ? "rgba(52,211,153,0.15)" : "rgba(255,255,255,0.06)", color: ev.strike_done ? "#6ee7b7" : "#6b7280" }}>
                          {ev.strike_done ? "✓ Strike" : "Strike pending"}
                        </span>
                      </div>
                    </div>
                    {ev.pdf_url && (
                      <a href={ev.pdf_url} target="_blank" rel="noreferrer" style={{ fontSize: 10, fontWeight: 600, color: "#818cf8", textDecoration: "none", background: "rgba(129,140,248,0.12)", padding: "3px 8px", borderRadius: 6, flexShrink: 0, whiteSpace: "nowrap" }}>
                        📄 BEO PDF
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </>

            {/* Scheduled Today (weekly schedule PDF) */}
            <ScheduledToday sched={data?.schedule_today} />

            {/* On Shift Today */}
            <div style={{ padding: "8px 14px 6px", borderBottom: "1px solid rgba(251,191,36,0.15)", flexShrink: 0, display: "flex", alignItems: "center", gap: 7 }}>
              <span style={{ fontSize: 14 }}>👥</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: "#fde68a" }}>On Shift Today</span>
              <span style={{ fontSize: 10, color: "#4b5563", marginLeft: "auto" }}>
                {onShift.length} on shift{onShift.length ? ` · ${onShift.reduce((n, m) => n + m.done, 0)}/${onShift.reduce((n, m) => n + m.total, 0)} tasks done` : ""}
              </span>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 12px", display: "flex", flexDirection: "column", gap: 7 }}>
              {onShift.length === 0
                ? <div style={{ fontSize: 12, color: "#4b5563", textAlign: "center", paddingTop: 20 }}>Nobody has started a shift yet today</div>
                : onShift.map((m: any) => {
                  const isOpen = !!expanded[m.id];
                  const pct = m.total > 0 ? (m.done / m.total) * 100 : 0;
                  const full = m.total > 0 && m.done === m.total;
                  const isST = m.role === "show_tech";
                  return (
                    <div key={m.id} style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 9, padding: "9px 11px" }}>
                      <div onClick={() => setExpanded(e => ({ ...e, [m.id]: !e[m.id] }))} style={{ cursor: "pointer" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, marginBottom: 6 }}>
                          <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 700, color: "#f3f4f6", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.name}</span>
                          <span style={{ fontSize: 9, fontWeight: 700, padding: "1px 7px", borderRadius: 99, background: isST ? "rgba(52,211,153,0.15)" : "rgba(129,140,248,0.18)", color: isST ? "#6ee7b7" : "#a5b4fc" }}>{isST ? "Show Tech" : "EMS"}</span>
                          <span style={{ fontSize: 12, fontWeight: 800, color: full ? "#34d399" : "#fbbf24", minWidth: 30, textAlign: "right" }}>{m.done}/{m.total}</span>
                          <span style={{ fontSize: 9, color: "#4b5563" }}>{isOpen ? "▲" : "▼"}</span>
                        </div>
                        <div style={{ height: 6, background: "rgba(255,255,255,0.07)", borderRadius: 3, overflow: "hidden" }}>
                          <div style={{ width: `${pct}%`, height: "100%", background: full ? "#34d399" : "#fbbf24", borderRadius: 3, transition: "width .4s" }} />
                        </div>
                        <div style={{ fontSize: 9, color: "#4b5563", marginTop: 4 }}>Started {fmtTime(m.started_at)}</div>
                      </div>
                      {isOpen && (
                        <div style={{ marginTop: 7, paddingTop: 6, borderTop: "1px solid rgba(255,255,255,0.06)", display: "flex", flexDirection: "column", gap: 4 }}>
                          {(m.tasks || []).length === 0
                            ? <div style={{ fontSize: 11, color: "#4b5563" }}>No tasks assigned</div>
                            : m.tasks.map((t: any) => (
                              <div key={t.kind + t.id} style={{ display: "flex", gap: 6, alignItems: "baseline", fontSize: 11 }}>
                                <span style={{ color: t.done ? "#34d399" : "#fbbf24", fontWeight: 700 }}>{t.done ? "✓" : "○"}</span>
                                <span style={{ flex: 1, minWidth: 0, color: t.done ? "#9ca3af" : "#e5e7eb", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {t.kind === "xmas" ? `🎄 #${t.id} ${t.title}` : t.kind === "project" ? `📁 ${t.title}` : t.title}
                                  {t.location ? <span style={{ color: "#6b7280" }}> · {t.location}</span> : null}
                                </span>
                                {t.closed && <span style={{ fontSize: 9, color: "#34d399" }}>Closed</span>}
                              </div>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>

          {/* COL 2: Park map — open Christmas tickets (GPS) and open EMS work orders (AI-placed) */}
          <div style={{ display: "flex", flexDirection: "column", borderRight: "1px solid rgba(255,255,255,0.06)", overflow: "hidden" }}>
            <div style={{ padding: "10px 14px 8px", borderBottom: "1px solid rgba(255,255,255,0.06)", flexShrink: 0, display: "flex", alignItems: "center", gap: 7 }}>
              <span style={{ fontSize: 14 }}>🗺️</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: "#e5e7eb" }}>Park Map</span>
              <span style={{ fontSize: 10, color: "#a5b4fc", fontWeight: 600, marginLeft: 6 }}>🔧 {emsMap.length} work order{emsMap.length === 1 ? "" : "s"} pinned</span>
              <span style={{ fontSize: 10, color: "#fca5a5", fontWeight: 600, marginLeft: 6 }}>🎄 {xmasOpen.length} open Christmas ticket{xmasOpen.length === 1 ? "" : "s"}</span>
              <span style={{ fontSize: 10, color: "#4b5563", marginLeft: "auto" }}>Tap a pin for details</span>
            </div>
            <ParkMap
              tickets={xmasOpen}
              onSelect={setSelectedXmas}
              workOrders={emsMap}
              onSelectWorkOrder={w => openTicket(w, false)}
              workOrdersWithoutSpot={emsUnplaced}
            />
          </div>

          {/* COL 3: Completed Today */}
          <div style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <div style={{ padding: "10px 14px 8px", borderBottom: "1px solid rgba(255,255,255,0.06)", flexShrink: 0, display: "flex", alignItems: "center", gap: 7 }}>
              <span style={{ fontSize: 14 }}>✅</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: "#e5e7eb" }}>Completed Today</span>
              <span style={{ fontSize: 10, color: "#4b5563", marginLeft: "auto" }}>{closedToday.length}</span>
            </div>
            <div style={{ flex: 1, overflowY: "auto", padding: "8px 10px", display: "flex", flexDirection: "column", gap: 5 }}>
              {closedToday.length === 0
                ? <div style={{ fontSize: 11, color: "#4b5563", textAlign: "center", paddingTop: 16 }}>None completed yet today</div>
                : closedToday.map((t: any) => {
                  const tc = TAG_COLORS[t.tag] || TAG_COLORS.Misc;
                  return (
                    <div key={`${t.type}-${t.id}`} onClick={() => openTicket(t, true)}
                      style={{ background: "rgba(52,211,153,0.05)", borderRadius: 8, padding: "8px 10px", borderLeft: "2px solid rgba(52,211,153,0.4)", cursor: "pointer", transition: "background 0.12s" }}
                      onMouseEnter={e => (e.currentTarget.style.background = "rgba(52,211,153,0.1)")}
                      onMouseLeave={e => (e.currentTarget.style.background = "rgba(52,211,153,0.05)")}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: "#d1fae5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</div>
                          <div style={{ fontSize: 10, color: "#6b7280", marginTop: 1 }}>
                            {t.location && <span>📍 {t.location}</span>}
                            {t.assigned_name && <span style={{ marginLeft: 5 }}>· {t.assigned_name}</span>}
                          </div>
                        </div>
                        <div style={{ flexShrink: 0, textAlign: "right" }}>
                          {t.tag && <span style={{ fontSize: 9, fontWeight: 600, padding: "1px 5px", borderRadius: 99, background: tc.bg, color: tc.text, display: "block" }}>{t.tag}</span>}
                          <div style={{ fontSize: 9, color: "#374151", marginTop: 2 }}>{fmtTime(t.closed_at)}</div>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>

        </div>
      )}

      {/* ── BOTTOM BAR ────────────────────────────────────────────────────── */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 16px", background: "rgba(0,0,0,0.6)", borderTop: "1px solid rgba(255,255,255,0.05)", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#34d399", boxShadow: "0 0 6px rgba(52,211,153,0.6)", animation: "pulse 2s infinite" }} />
          <span style={{ fontSize: 9, color: "#374151" }}>Live · Refreshes every 60s · Tap a name to see their tasks · Tap a map pin or completed item for details</span>
        </div>
        <span style={{ fontSize: 9, color: "#1f2937" }}>SWOEMS © SeaWorld Entertainment</span>
      </div>

      {/* ── MODAL ─────────────────────────────────────────────────────────── */}
      {selectedTicket && (
        <TicketModal ticket={selectedTicket} isClosed={selectedIsClosed} onClose={() => setSelectedTicket(null)} />
      )}
      {selectedXmas && <XmasModal ticket={selectedXmas} onClose={() => setSelectedXmas(null)} />}

      <style>{`
        @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
        ::-webkit-scrollbar { width: 3px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.08); border-radius: 2px; }
      `}</style>
    </div>
  );
}

// ── Christmas ticket modal (from a map pin) ──────────────────────────────────
function XmasModal({ ticket, onClose }: { ticket: MapTicket; onClose: () => void }) {
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: "#0f1117", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 16,
        width: "100%", maxWidth: 520, maxHeight: "85vh", display: "flex", flexDirection: "column",
        boxShadow: "0 24px 80px rgba(0,0,0,0.7)", overflow: "hidden",
      }}>
        <div style={{ padding: "16px 20px", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "flex-start", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: "#fca5a5", textTransform: "uppercase", letterSpacing: ".07em", marginBottom: 4 }}>🎄 Christmas ticket #{ticket.id} · Open</div>
            <div style={{ fontSize: 18, fontWeight: 700, color: "#f3f4f6" }}>{ticket.location || "No location given"}</div>
            <div style={{ fontSize: 11, color: "#6b7280", marginTop: 4 }}>
              Reported {fmtTime(ticket.created_at)}, {new Date(ticket.created_at).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" })}
              {ticket.reported_by ? ` by ${ticket.reported_by}` : ""}
            </div>
          </div>
          <button onClick={onClose} style={{ background: "rgba(255,255,255,0.06)", border: "none", color: "#9ca3af", borderRadius: 8, width: 32, height: 32, fontSize: 16, cursor: "pointer" }}>✕</button>
        </div>
        <div style={{ overflowY: "auto", padding: "16px 20px" }}>
          {ticket.photo_url && (
            <img src={ticket.photo_url} alt="" style={{ width: "100%", maxHeight: 320, objectFit: "contain", borderRadius: 10, background: "#000", marginBottom: 14 }} />
          )}
          <div style={{ fontSize: 14, color: "#d1d5db", lineHeight: 1.6, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {ticket.description || "No description"}
          </div>
        </div>
        <div style={{ padding: "10px 20px", borderTop: "1px solid rgba(255,255,255,0.06)", fontSize: 10, color: "#4b5563", textAlign: "center" }}>
          Log in at swoems.com to update this ticket
        </div>
      </div>
    </div>
  );
}
