import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import SpeakerMap from "../components/SpeakerMap";
import {
  Amp, PinKind, Speaker, SPEAKER_STATUSES, deletePin, distanceM, dropPin, getPosition, listSpeakerProject, pinTitle, updatePin,
} from "../lib/speakersApi";

type Form = Record<string, string>;

const SPEAKER_FIELDS: { key: string; label: string; placeholder?: string; multiline?: boolean }[] = [
  { key: "name", label: "Name", placeholder: "e.g. Sesame entry left" },
  { key: "area", label: "Area", placeholder: "Which part of the park" },
  { key: "location_note", label: "Where exactly", placeholder: "e.g. on the light pole, 12 ft up, facing the queue" },
  { key: "manufacturer", label: "Make", placeholder: "e.g. JBL" },
  { key: "model", label: "Model", placeholder: "e.g. Control 28-1" },
  { key: "serial_number", label: "Serial number" },
  { key: "mounting", label: "Mounting", placeholder: "e.g. pole, rock, building, ground" },
  { key: "notes", label: "Notes", multiline: true },
];
const AMP_FIELDS: { key: string; label: string; placeholder?: string; multiline?: boolean }[] = [
  { key: "name", label: "Name", placeholder: "e.g. Sesame rack room" },
  { key: "area", label: "Area", placeholder: "Which part of the park" },
  { key: "location_note", label: "Where exactly", placeholder: "e.g. back of house closet, rack 2" },
  { key: "manufacturer", label: "Make", placeholder: "e.g. QSC" },
  { key: "model", label: "Model", placeholder: "e.g. CX-Q 4K4" },
  { key: "serial_number", label: "Serial number" },
  { key: "channels", label: "Channels", placeholder: "e.g. 4" },
  { key: "notes", label: "Notes", multiline: true },
];

function toForm(kind: PinKind, item: any): Form {
  const f: Form = {};
  for (const { key } of kind === "speaker" ? SPEAKER_FIELDS : AMP_FIELDS) f[key] = item[key] == null ? "" : String(item[key]);
  if (kind === "speaker") { f.status = item.status || "working"; f.amp_id = item.amp_id || ""; f.amp_channel = item.amp_channel || ""; }
  return f;
}

/** One speaker or amp from the Speaker Project: fill in details, link the amp, fix the spot. */
export default function SpeakerPinDetail() {
  const { kind: kindParam, id } = useParams();
  const kind: PinKind = kindParam === "amp" ? "amp" : "speaker";
  const nav = useNavigate();
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [amps, setAmps] = useState<Amp[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [form, setForm] = useState<Form>({});
  const [saved, setSaved] = useState<Form>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);

  const item: Speaker | Amp | undefined = kind === "speaker" ? speakers.find(s => s.id === id) : amps.find(a => a.id === id);

  async function load() {
    const r = await listSpeakerProject();
    if (r.ok) {
      setSpeakers(r.data.speakers); setAmps(r.data.amps);
      const it = kind === "speaker" ? r.data.speakers.find(s => s.id === id) : r.data.amps.find(a => a.id === id);
      if (it) { const f = toForm(kind, it); setForm(f); setSaved(f); }
    } else if (r.status === 403) setDenied(true);
    else setError(r.error);
    setLoading(false);
  }
  useEffect(() => { setLoading(true); void load(); }, [kind, id]);

  function applyItem(next: Speaker | Amp) {
    if (kind === "speaker") setSpeakers(s => s.map(x => x.id === next.id ? next as Speaker : x));
    else setAmps(a => a.map(x => x.id === next.id ? next as Amp : x));
  }

  const changed = Object.keys(form).filter(k => (form[k] ?? "") !== (saved[k] ?? ""));

  async function save() {
    if (!item || !changed.length) return;
    setSaving(true); setError(null); setMsg(null);
    const fields: Record<string, unknown> = {};
    for (const k of changed) fields[k] = form[k] === "" ? null : form[k];
    const r = await updatePin(kind, item.id, fields);
    setSaving(false);
    if (!r.ok) { setError(r.error); return; }
    applyItem(r.data.item);
    const f = toForm(kind, r.data.item); setForm(f); setSaved(f);
    setMsg("Saved");
    setTimeout(() => setMsg(null), 2000);
  }

  async function moveTo(lat: number, lon: number, accuracy: number | null) {
    if (!item) return;
    setBusy(true); setError(null);
    const r = await updatePin(kind, item.id, { lat, lon, accuracy_m: accuracy });
    setBusy(false); setMoving(false);
    if (!r.ok) { setError(r.error); return; }
    applyItem(r.data.item);
    setMsg("Spot updated"); setTimeout(() => setMsg(null), 2000);
  }

  async function moveToMe() {
    setBusy(true); setError(null);
    try { const p = await getPosition(); await moveTo(p.lat, p.lon, p.accuracy); }
    catch (e: any) { setError(e?.message || "Couldn't read your location."); setBusy(false); }
  }

  /** Stand at the amp, tap once: makes a new amp pin and links this speaker to it. */
  async function dropAmpAndLink() {
    if (!item || kind !== "speaker") return;
    setBusy(true); setError(null);
    try {
      const p = await getPosition();
      const d = await dropPin("amp", p.lat, p.lon, p.accuracy);
      if (!d.ok) { setError(d.error); return; }
      const amp = d.data.item as Amp;
      setAmps(a => [...a, amp]);
      const r = await updatePin("speaker", item.id, { amp_id: amp.id });
      if (!r.ok) { setError(r.error); return; }
      applyItem(r.data.item);
      setForm(f => ({ ...f, amp_id: amp.id })); setSaved(f => ({ ...f, amp_id: amp.id }));
      setMsg(`${pinTitle("amp", amp)} dropped and linked`); setTimeout(() => setMsg(null), 2500);
    } catch (e: any) { setError(e?.message || "Couldn't read your location."); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!item) return;
    const what = pinTitle(kind, item);
    const extra = kind === "amp" ? " Speakers linked to it will be unlinked." : "";
    if (!window.confirm(`Delete ${what}? This can't be undone.${extra}`)) return;
    const r = await deletePin(kind, item.id);
    if (!r.ok) { setError(r.error); return; }
    nav("/speakers", { replace: true });
  }

  // Amps to pick from, closest first.
  const ampChoices = useMemo(() => {
    if (!item || kind !== "speaker") return [];
    return [...amps].map(a => ({ a, d: distanceM(item.lat, item.lon, a.lat, a.lon) })).sort((x, y) => x.d - y.d);
  }, [amps, item?.lat, item?.lon, kind]);
  const linkedSpeakers = kind === "amp" && item ? speakers.filter(s => s.amp_id === item.id) : [];

  if (denied) {
    return (
      <div className="page fade-up">
        <div className="page-title">Speaker Project</div>
        <div className="card" style={{ padding: 24, textAlign: "center", marginTop: 12, color: "var(--muted)" }}>🔒 This page is private.</div>
      </div>
    );
  }
  if (loading) return <div className="page"><div style={{ textAlign: "center", padding: 32 }}><span className="spinner" style={{ width: 24, height: 24, borderWidth: 3 }} /></div></div>;
  if (!item) {
    return (
      <div className="page fade-up">
        <Link to="/speakers" className="back-link">← Speaker Project</Link>
        <div className="card" style={{ padding: 24, textAlign: "center", marginTop: 12, color: "var(--muted)" }}>{error || "This pin no longer exists."}</div>
      </div>
    );
  }

  const fields = kind === "speaker" ? SPEAKER_FIELDS : AMP_FIELDS;
  const label = (t: string) => <div className="field-label" style={{ marginBottom: 4 }}>{t}</div>;

  return (
    <div className="page fade-up" style={{ paddingBottom: changed.length ? 110 : undefined }}>
      <Link to="/speakers" className="back-link">← Speaker Project</Link>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, marginTop: 6, marginBottom: 12 }}>
        <div>
          <div className="page-title">{pinTitle(kind, item)}</div>
          <div className="page-subtitle">
            {kind === "amp" ? "Amp" : "Speaker"} {item.number}
            {item.accuracy_m != null ? ` · pinned within about ±${Math.round(item.accuracy_m)} m` : " · placed on the map"}
            {" · "}{new Date(item.created_at).toLocaleDateString([], { month: "short", day: "numeric" })}
          </div>
        </div>
      </div>

      <SpeakerMap speakers={speakers} amps={amps} focus={{ lat: item.lat, lon: item.lon }} height={240}
        onSelect={(k, pid) => { if (pid !== item.id) nav(`/speakers/${k}/${pid}`); }}
        onPick={moving ? (lat, lon) => void moveTo(lat, lon, null) : undefined} />
      <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
        <button className="btn small" disabled={busy} onClick={() => setMoving(m => !m)}
          style={moving ? { borderColor: "var(--primary2)", color: "var(--primary2)" } : undefined}>
          {moving ? "Cancel move" : "Move: tap the map"}
        </button>
        <button className="btn small" disabled={busy} onClick={moveToMe}>{busy ? "Working…" : "Move to my spot"}</button>
        <a className="btn small" href={`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lon}&travelmode=walking`} target="_blank" rel="noreferrer">Directions</a>
      </div>
      {moving && <div style={{ fontSize: 12, color: "#7dd3fc", marginTop: 6 }}>Tap the map where it really is.</div>}

      {kind === "speaker" && (
        <div className="card" style={{ padding: "14px 16px", marginTop: 14 }}>
          {label("Status")}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {SPEAKER_STATUSES.map(s => (
              <button key={s.value} onClick={() => setForm(f => ({ ...f, status: s.value }))}
                style={{ padding: "5px 12px", borderRadius: 99, fontSize: 12, fontWeight: 600, cursor: "pointer", border: "1px solid",
                  borderColor: form.status === s.value ? `${s.color}88` : "var(--border)",
                  background: form.status === s.value ? `${s.color}22` : "rgba(255,255,255,0.04)",
                  color: form.status === s.value ? s.color : "var(--muted)" }}>
                {s.label}
              </button>
            ))}
          </div>

          <div style={{ marginTop: 14 }}>
            {label("Amp")}
            <select className="input" value={form.amp_id || ""} onChange={e => setForm(f => ({ ...f, amp_id: e.target.value }))}>
              <option value="">Not linked yet</option>
              {ampChoices.map(({ a, d }) => (
                <option key={a.id} value={a.id}>{pinTitle("amp", a)}{a.area ? ` · ${a.area}` : ""} · {d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`} away</option>
              ))}
            </select>
            {form.amp_id && (
              <input className="input" style={{ marginTop: 8 }} placeholder="Amp channel, e.g. 3 or 2A" value={form.amp_channel || ""}
                onChange={e => setForm(f => ({ ...f, amp_channel: e.target.value }))} />
            )}
            <button className="btn small" style={{ marginTop: 8 }} disabled={busy} onClick={dropAmpAndLink}>
              🔌 I'm at its amp: drop amp here and link
            </button>
          </div>
        </div>
      )}

      {kind === "amp" && (
        <div className="card" style={{ padding: "14px 16px", marginTop: 14 }}>
          {label(`Speakers on this amp · ${linkedSpeakers.length}`)}
          {linkedSpeakers.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--muted)" }}>None yet. Open a speaker and pick this amp.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {[...linkedSpeakers].sort((a, b) => (a.amp_channel || "").localeCompare(b.amp_channel || "", undefined, { numeric: true }) || a.number - b.number).map(s => (
                <Link key={s.id} to={`/speakers/speaker/${s.id}`} style={{ fontSize: 13, color: "var(--text)", textDecoration: "none" }}>
                  {s.amp_channel ? `Ch ${s.amp_channel} · ` : ""}{pinTitle("speaker", s)}{s.model ? ` · ${s.model}` : ""} →
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ padding: "14px 16px", marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
        {fields.map(f => (
          <div key={f.key}>
            {label(f.label)}
            {f.multiline ? (
              <textarea className="textarea" rows={3} placeholder={f.placeholder} value={form[f.key] || ""}
                onChange={e => setForm(x => ({ ...x, [f.key]: e.target.value }))} />
            ) : (
              <input className="input" placeholder={f.placeholder} value={form[f.key] || ""}
                inputMode={f.key === "channels" ? "numeric" : undefined}
                onChange={e => setForm(x => ({ ...x, [f.key]: e.target.value }))} />
            )}
          </div>
        ))}
      </div>

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
      {msg && <div style={{ marginTop: 12, fontSize: 13, color: "var(--success)" }}>✓ {msg}</div>}

      <button onClick={remove} style={{ marginTop: 20, background: "none", border: "none", color: "var(--danger)", fontSize: 12, cursor: "pointer", textDecoration: "underline", padding: 0 }}>
        Delete this {kind === "amp" ? "amp" : "speaker"}
      </button>

      {changed.length > 0 && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: "calc(var(--nav-h) + var(--safe-bottom) + 8px)", zIndex: 900, display: "flex", justifyContent: "center", pointerEvents: "none" }}>
          <div style={{ display: "flex", gap: 8, background: "rgba(6,13,24,0.95)", border: "1px solid var(--border-strong)", borderRadius: 14, padding: 8, boxShadow: "var(--shadow)", pointerEvents: "auto" }}>
            <button className="btn small" onClick={() => setForm(saved)} disabled={saving}>Discard</button>
            <button className="btn primary small" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save details"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
