import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import AdminTabs from "../components/admin/AdminTabs";
import "./admin.css";
import "./schedule.css";
import {
  fileToBase64, fmtDay, listSchedulePdfs, openSchedulePdf, previewSchedulePdf, removeSchedulePdf, saveSchedulePdf,
  type Match, type ParsedEntry, type Preview, type UploadRow,
} from "../lib/scheduleApi";

/**
 * Admin: upload the weekly schedule PDF. The server reads it and shows everything it read, laid out
 * like the PDF, so it can be checked before it goes on the site. Nothing is saved until "Save".
 */
const sel: React.CSSProperties = {
  height: 34, padding: "0 8px", borderRadius: 8, border: "1px solid var(--border-strong)",
  background: "rgba(0,0,0,0.25)", color: "var(--text)", fontSize: 13, maxWidth: 220,
};

function howLabel(m: Match): { text: string; tone: string } {
  switch (m.how) {
    case "saved": return { text: "Linked before", tone: "ok" };
    case "exact": return { text: "Same name", tone: "ok" };
    case "suggested": return { text: "Check", tone: "warn" };
    case "ambiguous": return { text: "More than one match", tone: "warn" };
    case "none": return { text: "No SWOEMS account", tone: "muted" };
    default: return { text: "", tone: "muted" };
  }
}

function fmtWhen(iso: string) {
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export default function AdminWeeklySchedule() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileB64, setFileB64] = useState<string | null>(null);
  const [busy, setBusy] = useState<"" | "reading" | "saving">("");
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({}); // person_key -> employee id or "" (none)
  const [replace, setReplace] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [uploads, setUploads] = useState<UploadRow[]>([]);

  async function loadUploads() {
    const r = await listSchedulePdfs();
    if (r.ok) setUploads(r.data.uploads);
  }
  useEffect(() => { void loadUploads(); }, []);

  async function onFile(f: File | undefined) {
    setError(null); setDone(null); setPreview(null); setFileB64(null); setReplace(false);
    if (!f) return;
    if (f.type && f.type !== "application/pdf" && !/\.pdf$/i.test(f.name)) { setError("Choose the schedule PDF (a .pdf file)."); return; }
    if (f.size > 5 * 1024 * 1024) { setError("That file is too big for a weekly schedule (5 MB max)."); return; }
    setBusy("reading");
    try {
      const b64 = await fileToBase64(f);
      const r = await previewSchedulePdf(b64, f.name);
      if (!r.ok) { setError(r.error); return; }
      setFileB64(b64);
      setPreview(r.data);
      const init: Record<string, string> = {};
      for (const m of r.data.matches) if (m.how !== "open") init[m.person_key] = m.employee_id || "";
      setLinks(init);
    } catch (e: any) {
      setError(e?.message || "Couldn't read the file.");
    } finally {
      setBusy("");
    }
  }

  async function save() {
    if (!preview || !fileB64) return;
    setBusy("saving"); setError(null);
    const out: Record<string, string | null> = {};
    for (const m of preview.matches) if (m.how !== "open") out[m.person_key] = links[m.person_key] || null;
    const r = await saveSchedulePdf({ pdf_base64: fileB64, file_name: preview.file_name, sha256: preview.sha256, links: out, replace });
    setBusy("");
    if (!r.ok) { setError(r.error); return; }
    const w = r.data.week;
    setDone(`Saved. The site now shows the schedule for ${fmtDay(w.start)} to ${fmtDay(w.end)} (${r.data.shift_count} shifts).`);
    setPreview(null); setFileB64(null);
    if (fileRef.current) fileRef.current.value = "";
    void loadUploads();
  }

  async function openPdf(id: string) {
    const r = await openSchedulePdf(id);
    if (r.ok) window.open(r.data.url, "_blank", "noopener,noreferrer");
    else alert(r.error);
  }
  async function takeOff(u: UploadRow) {
    if (!confirm(`Take the schedule for ${fmtDay(u.week_start)} to ${fmtDay(u.week_end)} off the site? Those days will show no schedule until a new PDF is uploaded.`)) return;
    const r = await removeSchedulePdf(u.id);
    if (!r.ok) alert(r.error);
    void loadUploads();
  }

  const p = preview?.parsed;
  const errors = p?.issues.filter(i => i.level === "error") || [];
  const warnings = p?.issues.filter(i => i.level === "warning") || [];
  const infos = p?.issues.filter(i => i.level === "info") || [];
  const matchByKey = useMemo(() => new Map((preview?.matches || []).map(m => [m.person_key, m])), [preview]);
  const usedTwice = useMemo(() => {
    const count = new Map<string, number>();
    for (const v of Object.values(links)) if (v) count.set(v, (count.get(v) || 0) + 1);
    return new Set([...count.entries()].filter(([, n]) => n > 1).map(([id]) => id));
  }, [links]);
  const needsReplace = !!preview && preview.existing.length > 0;
  const canSave = !!p && p.ok && !busy && (!needsReplace || replace) && usedTwice.size === 0;

  // Entries by person and day for the grid.
  const grid = useMemo(() => {
    const m = new Map<string, Map<string, ParsedEntry[]>>();
    for (const e of p?.entries || []) {
      const byDay = m.get(e.person_key) || new Map<string, ParsedEntry[]>();
      byDay.set(e.work_date, [...(byDay.get(e.work_date) || []), e]);
      m.set(e.person_key, byDay);
    }
    return m;
  }, [p]);
  const shiftCount = p?.entries.filter(e => e.kind === "shift").length || 0;

  return (
    <div className="page adm-page fade-up">
      <div className="adm-crumbs"><Link to="/">Home</Link><span>›</span><strong>Admin</strong></div>
      <div className="adm-head">
        <div>
          <h1>Schedule</h1>
          <p>Upload the weekly schedule PDF. Check what was read, then save it to show who's on shift.</p>
        </div>
        <div className="adm-actions"><Link to="/schedule" className="adm-btn">View the schedule</Link></div>
      </div>
      <AdminTabs />

      <div className="sch-card">
        <label className="sch-drop">
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" onChange={e => onFile(e.target.files?.[0])} disabled={!!busy} />
          <span className="sch-drop-icon">📄</span>
          <span>
            <strong>{busy === "reading" ? "Reading the PDF…" : "Choose the weekly schedule PDF"}</strong>
            <span className="sch-muted"> The "Weekly Schedule" export, all pages. Photos and screenshots won't work.</span>
          </span>
        </label>
        {error && <div className="sch-alert error">{error}</div>}
        {done && <div className="sch-alert ok">{done} <Link to="/schedule">See it</Link></div>}
      </div>

      {preview && p && (
        <div className="sch-card">
          <div className="sch-preview-head">
            <div>
              <div className="sch-h2">{p.week ? `Week of ${fmtDay(p.week.start)} to ${fmtDay(p.week.end)}` : "This PDF couldn't be read"}</div>
              <div className="sch-muted">
                {preview.file_name} · {p.page_count} page{p.page_count === 1 ? "" : "s"}
                {p.week && <> · {p.people.filter(x => !x.is_unassigned).length} people · {shiftCount} shifts</>}
                {p.stage && <> · {p.stage}</>}
                {p.valid_as_of && <> · data as of {p.valid_as_of}</>}
              </div>
            </div>
          </div>

          {errors.length > 0 && (
            <div className="sch-alert error">
              <strong>This PDF can't be saved.</strong> It doesn't match the schedule template in these places:
              <ul>{errors.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
            </div>
          )}
          {warnings.length > 0 && (
            <div className="sch-alert warn">
              <strong>Check {warnings.length === 1 ? "this" : `these ${warnings.length} things`} against the PDF before saving:</strong>
              <ul>{warnings.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
            </div>
          )}
          {infos.length > 0 && (
            <div className="sch-alert info"><ul>{infos.map((i, n) => <li key={n}>{i.message}</li>)}</ul></div>
          )}

          {p.week && (
            <>
              <div className="sch-grid-wrap">
                <table className="sch-grid">
                  <thead>
                    <tr>
                      <th>Name</th>
                      {p.week.dates.map((d, i) => <th key={d}>{p.week!.days[i].slice(0, 3)}<span>{fmtDay(d, false)}</span></th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {p.people.map(person => {
                      const byDay = grid.get(person.key);
                      return (
                        <tr key={person.key} className={person.is_unassigned ? "open" : ""}>
                          <th scope="row">
                            <div className="nm">{person.is_unassigned ? "Open shifts" : person.display}</div>
                            <div className="raw">{person.raw}</div>
                            {person.hours_check === "ok" && <div className="hrs ok">✓ {person.stated_hours?.toFixed(2)} hours match</div>}
                            {person.hours_check === "pto" && <div className="hrs ok">✓ {person.counted_hours.toFixed(2)} hours + PTO = {person.stated_hours?.toFixed(2)}</div>}
                            {person.hours_check === "mismatch" && <div className="hrs bad">⚠ PDF {person.stated_hours?.toFixed(2)} h, read {person.counted_hours.toFixed(2)} h</div>}
                          </th>
                          {p.week!.dates.map(d => (
                            <td key={d}>
                              {(byDay?.get(d) || []).map((e, n) => e.kind === "shift" ? (
                                <div key={n} className="sch-cell-shift">
                                  <div className="t">{e.start_label} – {e.end_label}{e.end_min! > 1440 ? " ⁺¹" : ""}</div>
                                  {e.role && <div className="r">{e.role}</div>}
                                  {e.flags.map(f => <span key={f} className="sch-flag">also says {f}</span>)}
                                </div>
                              ) : (
                                <div key={n} className={`sch-cell-status ${e.kind}`}>{e.status_text}</div>
                              ))}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="sch-muted" style={{ marginTop: 6 }}>⁺¹ ends the next morning. Extra shifts printed in a row with no name are shown under the person above, as the PDF intends.</div>

              <div className="sch-h3">SWOEMS accounts</div>
              <div className="sch-muted" style={{ marginBottom: 8 }}>
                Names on the site always come from the PDF. Linking a name to an account lets that person see their own shifts highlighted. Your picks are remembered for next week.
              </div>
              <div className="sch-links">
                {p.people.filter(x => !x.is_unassigned).map(person => {
                  const m = matchByKey.get(person.key)!;
                  const lab = howLabel(m);
                  const v = links[person.key] || "";
                  return (
                    <div key={person.key} className="sch-link-row">
                      <div className="who"><strong>{person.display}</strong><span>{person.raw}</span></div>
                      <span className={`sch-pill ${lab.tone}`}>{lab.text}</span>
                      <select style={sel} value={v} onChange={e => setLinks(s => ({ ...s, [person.key]: e.target.value }))}>
                        <option value="">No SWOEMS account</option>
                        {preview.employees.map(emp => <option key={emp.id} value={emp.id}>{emp.name}</option>)}
                      </select>
                      {!v && m.candidates.length > 0 && (
                        <span className="sch-suggest">Maybe {m.candidates.map((c, i) => (
                          <button key={c.id} type="button" onClick={() => setLinks(s => ({ ...s, [person.key]: c.id }))}>{c.name}{i < m.candidates.length - 1 ? "," : ""}</button>
                        ))}?</span>
                      )}
                      {v && usedTwice.has(v) && <span className="sch-pill bad">Same account picked twice</span>}
                    </div>
                  );
                })}
              </div>

              {needsReplace && (
                <div className="sch-alert warn">
                  {preview.existing.map(u => (
                    <div key={u.id}>The site already shows a schedule for {fmtDay(u.week_start)} to {fmtDay(u.week_end)}, uploaded {fmtWhen(u.uploaded_at)}{u.uploaded_by_name ? ` by ${u.uploaded_by_name}` : ""}.</div>
                  ))}
                  <label className="adm-check" style={{ marginTop: 8 }}>
                    <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> Replace it with this PDF
                  </label>
                </div>
              )}

              <div className="sch-save-row">
                <button className="adm-btn" type="button" onClick={() => { setPreview(null); setFileB64(null); if (fileRef.current) fileRef.current.value = ""; }} disabled={!!busy}>Cancel</button>
                <button className="adm-btn primary" type="button" onClick={save} disabled={!canSave}>
                  {busy === "saving" ? "Saving…" : "Save and show on the site"}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="sch-card">
        <div className="sch-h3" style={{ marginTop: 0 }}>Uploaded schedules</div>
        {uploads.length === 0 ? <div className="sch-muted">No schedule PDFs uploaded yet.</div> : (
          <div className="sch-uploads">
            {uploads.map(u => (
              <div key={u.id} className="sch-upload-row">
                <div className="what">
                  <strong>{fmtDay(u.week_start)} to {fmtDay(u.week_end)}</strong>
                  <span>{u.shift_count} shifts · uploaded {fmtWhen(u.uploaded_at)}{u.uploaded_by_name ? ` by ${u.uploaded_by_name}` : ""}{u.warning_count ? ` · ${u.warning_count} warning${u.warning_count === 1 ? "" : "s"}` : ""}</span>
                </div>
                <span className={`sch-pill ${u.status === "active" ? "ok" : "muted"}`}>{u.status === "active" ? "On the site" : u.status === "replaced" ? "Replaced" : "Taken off"}</span>
                <button className="adm-btn sm" type="button" onClick={() => openPdf(u.id)}>Open PDF</button>
                {u.status === "active" && <button className="adm-btn sm danger" type="button" onClick={() => takeOff(u)}>Take off</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
