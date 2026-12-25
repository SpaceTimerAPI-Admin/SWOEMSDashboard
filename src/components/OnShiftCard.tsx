import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { getScheduleDay, type ScheduleDay } from "../lib/scheduleApi";
import { shiftState } from "../pages/WhoIsOn";

/** Home page card: who's on shift right now and how many people work today, from the schedule PDF. */
export default function OnShiftCard() {
  const [data, setData] = useState<ScheduleDay | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const r = await getScheduleDay();
      if (alive && r.ok) { setData(r.data); setNowMs(Date.parse(r.data.now) || Date.now()); }
    };
    void load();
    const t = setInterval(() => setNowMs(Date.now()), 60_000);
    const r = setInterval(() => void load(), 10 * 60_000);
    return () => { alive = false; clearInterval(t); clearInterval(r); };
  }, []);

  if (!data) return null;
  const people = data.shifts.filter(s => !s.is_unassigned);
  const onNow = [...data.overnight, ...people].filter(s => !s.is_unassigned && shiftState(s, nowMs) === "now");
  const later = people.filter(s => shiftState(s, nowMs) === "later");
  const names = [...new Set(people.map(s => s.person_name))];

  return (
    <Link to="/schedule" className="card sch-home" style={{ display: "block", textDecoration: "none", marginBottom: 16 }}>
      <div className="sch-home-top">
        <span className="sch-home-title">🗓️ On shift today</span>
        <span className="sch-home-more">Schedule ›</span>
      </div>
      {!data.upload ? (
        <div className="sch-home-line muted">No schedule uploaded for today.</div>
      ) : (
        <>
          <div className="sch-home-line">
            {onNow.length ? <><strong>Now:</strong> {onNow.map(s => `${s.person_name} (until ${s.end_label})`).join(", ")}</> : <span className="muted">Nobody is on shift right now.</span>}
          </div>
          {later.length > 0 && (
            <div className="sch-home-line"><strong>Later:</strong> {later.map(s => `${s.person_name} ${s.start_label}`).join(", ")}</div>
          )}
          <div className="sch-home-line muted">{names.length} {names.length === 1 ? "person" : "people"} scheduled today</div>
        </>
      )}
    </Link>
  );
}
