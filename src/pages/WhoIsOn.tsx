import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import "./schedule.css";
import { addDays, fmtDay, getScheduleDay, type ScheduleDay, type ScheduleEntry } from "../lib/scheduleApi";
import { getRole } from "../lib/auth";

/** Who's on shift, from the weekly schedule PDF. /schedule shows today; ?date=YYYY-MM-DD shows another day. */

export function shiftState(e: ScheduleEntry, nowMs: number): "done" | "now" | "later" {
  const s = Date.parse(e.start_at || ""), en = Date.parse(e.end_at || "");
  if (nowMs >= en) return "done";
  if (nowMs >= s) return "now";
  return "later";
}

/** True when a shift ends on the calendar day after its start (e.g. 3:00 PM - 2:00 AM). */
function endsNextDay(e: ScheduleEntry) {
  return !!e.end_at && new Date(e.end_at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) !== e.work_date;
}

function ShiftRow({ e, me, nowMs, isToday, carried }: { e: ScheduleEntry; me: string; nowMs: number; isToday: boolean; carried?: boolean }) {
  const st = isToday ? shiftState(e, nowMs) : null;
  const mine = !!e.employee_id && e.employee_id === me;
  return (
    <div className={`sch-row ${st || ""} ${mine ? "mine" : ""} ${e.is_unassigned ? "open" : ""}`}>
      <div className="when">
        <div className="t">{e.start_label}</div>
        <div className="t2">to {e.end_label}{endsNextDay(e) ? " ⁺¹" : ""}</div>
      </div>
      <div className="who">
        <div className="nm">{e.is_unassigned ? "Open shift" : e.person_name}{mine && <span className="sch-pill ok" style={{ marginLeft: 6 }}>You</span>}</div>
        {e.role && <div className="r">{e.role}</div>}
        {e.flags?.length > 0 && <div className="r">The schedule also says {e.flags.join(", ")} here</div>}
      </div>
      {st === "now" && <span className="sch-pill now">On now</span>}
      {st === "done" && <span className="sch-pill muted">Done</span>}
      {carried && <span className="sch-pill muted">From {fmtDay(e.work_date, true).split(",")[0]}</span>}
    </div>
  );
}

export default function WhoIsOn() {
  const [params, setParams] = useSearchParams();
  const date = params.get("date") || "";
  const [data, setData] = useState<ScheduleDay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  const load = useCallback(async () => {
    const r = await getScheduleDay(date || undefined);
    if (!r.ok) { setError(r.error); return; }
    setError(null); setData(r.data);
    setNowMs(Date.parse(r.data.now) || Date.now());
  }, [date]);
  useEffect(() => { void load(); }, [load]);
  // Keep "On now" right while the page stays open.
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    const r = setInterval(() => void load(), 5 * 60_000);
    return () => { clearInterval(t); clearInterval(r); };
  }, [load]);

  const go = (d: string | null) => setParams(d ? { date: d } : {}, { replace: true });

  const isToday = !!data && data.date === data.today;
  const people = data?.shifts.filter(s => !s.is_unassigned) || [];
  const open = data?.shifts.filter(s => s.is_unassigned) || [];
  const carried = (data?.overnight || []).filter(s => !s.is_unassigned && (!isToday || shiftState(s, nowMs) !== "done"));
  const onNow = isToday ? [...(data?.overnight || []), ...people].filter(s => !s.is_unassigned && shiftState(s, nowMs) === "now") : [];
  const offByPerson = new Map<string, string[]>();
  for (const o of data?.off || []) {
    if (o.is_unassigned) continue;
    offByPerson.set(o.person_name, [...(offByPerson.get(o.person_name) || []), o.status_text || o.kind]);
  }
  // Don't list someone as off when they also have a shift that day.
  const working = new Set(people.map(s => s.person_name));
  const offList = [...offByPerson.entries()].filter(([n]) => !working.has(n));

  return (
    <div className="page fade-up sch-page">
      <div className="page-title">Schedule</div>
      <div className="page-subtitle">Who's on shift, from the weekly schedule</div>

      <div className="sch-daybar">
        <button type="button" className="sch-nav" onClick={() => data && go(addDays(data.date, -1))} aria-label="Day before">‹</button>
        <div className="sch-daylabel">
          <strong>{data ? (isToday ? `Today, ${fmtDay(data.date, false)}` : fmtDay(data.date)) : "…"}</strong>
          {data && !isToday && <button type="button" className="sch-linkbtn" onClick={() => go(null)}>Back to today</button>}
        </div>
        <button type="button" className="sch-nav" onClick={() => data && go(addDays(data.date, 1))} aria-label="Next day">›</button>
      </div>

      {error && <div className="sch-alert error">{error}</div>}

      {data && !data.upload && (
        <div className="sch-card sch-empty">
          <div className="sch-h3" style={{ marginTop: 0 }}>No schedule for {fmtDay(data.date)}</div>
          <div className="sch-muted">
            {data.range ? `Uploaded schedules cover ${fmtDay(data.range.first)} to ${fmtDay(data.range.last)}.` : "No schedule PDF has been uploaded yet."}
            {getRole() === "admin" && <> <Link to="/admin/schedule">Upload the schedule PDF</Link></>}
          </div>
        </div>
      )}

      {data?.upload && (
        <>
          {isToday && (
            <div className="sch-card sch-now">
              <div className="sch-h3" style={{ marginTop: 0 }}>On shift now</div>
              {onNow.length === 0 ? <div className="sch-muted">Nobody is on shift right now.</div> : (
                <div className="sch-now-list">
                  {onNow.map(s => (
                    <div key={s.id} className={`sch-now-item ${s.employee_id && s.employee_id === data.me ? "mine" : ""}`}>
                      <strong>{s.person_name}</strong><span>until {s.end_label}{s.role ? ` · ${s.role}` : ""}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="sch-card">
            <div className="sch-h3" style={{ marginTop: 0 }}>{isToday ? "Today's shifts" : "Shifts"} ({people.length})</div>
            {carried.length > 0 && (
              <>
                <div className="sch-sub">Still on from the night before</div>
                {carried.map(s => <ShiftRow key={s.id} e={s} me={data.me} nowMs={nowMs} isToday={isToday} carried />)}
                <div className="sch-sub">Starting {isToday ? "today" : fmtDay(data.date, false)}</div>
              </>
            )}
            {people.length === 0 ? <div className="sch-muted">Nobody is scheduled this day.</div>
              : people.map(s => <ShiftRow key={s.id} e={s} me={data.me} nowMs={nowMs} isToday={isToday} />)}
          </div>

          {open.length > 0 && (
            <details className="sch-card sch-open">
              <summary><span className="sch-h3">Open shifts ({open.length})</span><span className="sch-muted"> not given to anyone yet</span></summary>
              {open.map(s => <ShiftRow key={s.id} e={s} me={data.me} nowMs={nowMs} isToday={isToday} />)}
            </details>
          )}

          {offList.length > 0 && (
            <div className="sch-card">
              <div className="sch-h3" style={{ marginTop: 0 }}>Off</div>
              <div className="sch-off">{offList.map(([n, w]) => <span key={n}>{n}{w.some(x => !/^off$/i.test(x)) ? ` (${w.filter(x => !/^off$/i.test(x)).join(", ")})` : ""}</span>)}</div>
            </div>
          )}

          <div className="sch-source">
            From the schedule for {fmtDay(data.upload.week_start)} to {fmtDay(data.upload.week_end)}
            {data.upload.valid_as_of ? `, data as of ${data.upload.valid_as_of}` : ""}
            {data.upload.uploaded_by_name ? `, uploaded by ${data.upload.uploaded_by_name}` : ""}.
            {data.upload.stage && !/^published$/i.test(data.upload.stage) ? ` The PDF was marked "${data.upload.stage}", so it may change.` : ""}
          </div>
        </>
      )}
    </div>
  );
}
