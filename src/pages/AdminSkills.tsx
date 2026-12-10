import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { adminSkills } from "../lib/api";
import AdminTabs from "../components/admin/AdminTabs";
import "./admin.css";

/**
 * Admin-only: hidden skill levels for EMS techs and admins, and the skill each open
 * work order / project needs (rated by AI, or set here). Used to deal tasks at shift start.
 * None of this is shown anywhere outside the admin portal.
 */
type Need = { area: string; level: number; reason: string | null; source: "ai" | "fallback" | "admin" } | null;
type Person = { id: string; name: string; role: string; skills: Record<string, number> };
type Work = { kind: "ticket" | "project"; id: string; title: string; location: string | null; tag: string | null; need: Need };

const sel: React.CSSProperties = {
  height: 34, padding: "0 8px", borderRadius: 8, border: "1px solid var(--border-strong)",
  background: "rgba(0,0,0,0.25)", color: "var(--text)", fontSize: 13, minWidth: 0,
};

export default function AdminSkills() {
  const [areas, setAreas] = useState<string[]>([]);
  const [levels, setLevels] = useState<Record<string, string>>({});
  const [def, setDef] = useState(1);
  const [people, setPeople] = useState<Person[]>([]);
  const [work, setWork] = useState<Work[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [view, setView] = useState<"work" | "people">("work");

  async function load() {
    const res = await adminSkills({ action: "get" });
    setLoading(false);
    if (!res.ok) { setMsg({ ok: false, text: res.error }); return; }
    const d = res.data;
    setAreas(d.areas); setLevels(d.levels); setDef(d.default_level); setPeople(d.people); setWork(d.work);
  }
  useEffect(() => { void load(); }, []);

  async function act(body: Record<string, unknown>, done?: string) {
    const res = await adminSkills(body);
    if (!res.ok) { setMsg({ ok: false, text: res.error }); return; }
    setMsg(done ? { ok: true, text: done } : null);
    await load();
  }

  const levelLabel = (n: number) => `${n} · ${levels[n] || ""}`;
  const unrated = work.filter(w => !w.need).length;

  return (
    <div className="page adm-page fade-up">
      <div className="adm-crumbs">
        <Link to="/">Home</Link>
        <span aria-hidden="true">/</span>
        <Link to="/admin">Administration</Link>
        <span aria-hidden="true">/</span>
        <strong>Skills</strong>
      </div>

      <div className="adm-head">
        <div>
          <h1>Skills</h1>
          <p>Hidden skill matching for shift work orders. Only admins see this page.</p>
        </div>
        <div className="adm-actions">
          <button type="button" className="adm-btn" disabled={unrated === 0}
            onClick={() => void act({ action: "backfill" }, "Rating open work in the background. Refresh in a minute.")}>
            Rate unrated work{unrated ? ` (${unrated})` : ""}
          </button>
        </div>
      </div>

      <AdminTabs />

      {msg && <div className={`adm-msg ${msg.ok ? "ok" : "err"}`} role="status">{msg.text}</div>}

      <div className="adm-list">
        <div className="adm-toolbar">
          <div className="adm-seg" role="group" aria-label="View">
            <button type="button" className={view === "work" ? "on" : ""} onClick={() => setView("work")}>Open work ({work.length})</button>
            <button type="button" className={view === "people" ? "on" : ""} onClick={() => setView("people")}>People ({people.length})</button>
          </div>
          <span style={{ fontSize: 12, color: "var(--muted)" }}>
            Each shift deals work at or below a person's level, plus at most one stretch item one level above when nothing at their level is left. Blank counts as {levelLabel(def)}.
          </span>
        </div>

        {loading ? (
          <div className="adm-empty"><span className="spinner" style={{ display: "inline-block" }} /></div>
        ) : view === "people" ? (
          <div style={{ overflowX: "auto" }}>
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  {areas.map(a => <th key={a} scope="col">{a}</th>)}
                </tr>
              </thead>
              <tbody>
                {people.map(p => (
                  <tr key={p.id} style={{ cursor: "default" }}>
                    <td>
                      <div className="adm-person"><div>
                        <div className="nm">{p.name}</div>
                        <div className="em">{p.role === "admin" ? "Admin" : "EMS"}</div>
                      </div></div>
                    </td>
                    {areas.map(a => (
                      <td key={a}>
                        <select style={sel} value={p.skills[a] ?? ""} aria-label={`${p.name} ${a} level`}
                          onChange={e => void act({ action: "set_skill", employee_id: p.id, area: a, level: e.target.value ? Number(e.target.value) : null })}>
                          <option value="">—</option>
                          {[1, 2, 3].map(n => <option key={n} value={n}>{levelLabel(n)}</option>)}
                        </select>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : work.length === 0 ? (
          <div className="adm-empty">No open work orders or projects.</div>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col" style={{ width: "44%" }}>Work</th>
                  <th scope="col">Skill needed</th>
                  <th scope="col" className="adm-col-hide">Source</th>
                </tr>
              </thead>
              <tbody>
                {work.map(w => (
                  <tr key={`${w.kind}:${w.id}`} style={{ cursor: "default" }}>
                    <td>
                      <Link to={w.kind === "ticket" ? `/tickets/${w.id}` : `/projects/${w.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>
                        {w.title}
                      </Link>
                      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
                        {[w.kind === "ticket" ? "Work order" : "Project", w.location, w.tag].filter(Boolean).join(" · ")}
                      </div>
                      {w.need?.reason && w.need.source !== "admin" && (
                        <div style={{ fontSize: 12, color: "var(--muted2)", marginTop: 4 }}>{w.need.reason}</div>
                      )}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <select style={sel} value={w.need?.area ?? ""} aria-label="Skill area"
                          onChange={e => void act({ action: "set_need", kind: w.kind, id: w.id, area: e.target.value, level: w.need?.level ?? 2 })}>
                          {!w.need && <option value="">Not rated</option>}
                          {areas.map(a => <option key={a} value={a}>{a}</option>)}
                        </select>
                        <select style={sel} value={w.need?.level ?? ""} aria-label="Level needed"
                          onChange={e => void act({ action: "set_need", kind: w.kind, id: w.id, area: w.need?.area ?? "General", level: Number(e.target.value) })}>
                          {!w.need && <option value="">—</option>}
                          {[1, 2, 3].map(n => <option key={n} value={n}>{levelLabel(n)}</option>)}
                        </select>
                      </div>
                    </td>
                    <td className="adm-col-hide">
                      <span style={{ fontSize: 13, color: "var(--muted)" }}>
                        {w.need ? (w.need.source === "admin" ? "Set by admin" : w.need.source === "ai" ? "AI" : "Default (AI unavailable)") : "Not rated yet"}
                      </span>
                      {w.need?.source === "admin" && (
                        <div style={{ marginTop: 6 }}>
                          <button type="button" className="adm-btn sm" onClick={() => void act({ action: "rerate", kind: w.kind, id: w.id }, "Sent back to AI for rating.")}>Let AI rate</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
