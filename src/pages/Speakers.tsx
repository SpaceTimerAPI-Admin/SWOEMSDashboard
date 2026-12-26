import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import SpeakerMap from "../components/SpeakerMap";
import {
  Amp, PinKind, Speaker, SPEAKER_STATUSES, deletePin, dropPin, getPosition, listSpeakerProject, needsDetails, pinTitle,
} from "../lib/speakersApi";

type Fix = { lat: number; lon: number; accuracy: number; at: number };
type Dropped = { kind: PinKind; item: Speaker | Amp; accuracy: number | null };

/**
 * Speaker Project (private): one tap drops a speaker (or amp) pin at the phone's GPS spot.
 * The page keeps a live GPS fix while open, so a tap usually drops instantly and accurately.
 */
export default function Speakers() {
  const nav = useNavigate();
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [amps, setAmps] = useState<Amp[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<PinKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dropped, setDropped] = useState<Dropped | null>(null);
  const [placing, setPlacing] = useState<PinKind | null>(null);
  const [me, setMe] = useState<Fix | null>(null);
  const [tab, setTab] = useState<PinKind>("speaker");
  const meRef = useRef<Fix | null>(null);

  async function load() {
    const r = await listSpeakerProject();
    if (r.ok) { setSpeakers(r.data.speakers); setAmps(r.data.amps); setLoadError(null); }
    else if (r.status === 403) setDenied(true);
    else setLoadError(r.error);
    setLoading(false);
  }
  useEffect(() => { void load(); }, []);

  // Live GPS while the page is open: shows "you are here" and warms up the fix for the next tap.
  useEffect(() => {
    if (denied || !("geolocation" in navigator)) return;
    const id = navigator.geolocation.watchPosition(
      p => {
        const f = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() };
        meRef.current = f; setMe(f);
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [denied]);

  async function place(kind: PinKind, lat: number, lon: number, accuracy: number | null) {
    const r = await dropPin(kind, lat, lon, accuracy);
    if (!r.ok) { setError(r.error); return; }
    const item = r.data.item;
    if (kind === "speaker") setSpeakers(s => [...s, item as Speaker]);
    else setAmps(a => [...a, item as Amp]);
    setDropped({ kind, item, accuracy });
    setTab(kind);
    if (navigator.vibrate) navigator.vibrate(40);
  }

  async function drop(kind: PinKind) {
    if (busy) return;
    setBusy(kind); setError(null); setDropped(null); setPlacing(null);
    try {
      // Use the live fix if it is fresh and tight; otherwise ask the phone for a new one.
      let fix = meRef.current;
      if (!fix || Date.now() - fix.at > 10000 || fix.accuracy > 25) {
        try {
          const p = await getPosition();
          fix = { ...p, at: Date.now() };
          meRef.current = fix; setMe(fix);
        } catch (e: any) {
          if (fix && Date.now() - fix.at < 60000) { /* fall back to the last fix we had */ }
          else { setError(e?.message || "Couldn't read your location."); setPlacing(kind); return; }
        }
      }
      await place(kind, fix!.lat, fix!.lon, fix!.accuracy);
    } finally { setBusy(null); }
  }

  async function pickOnMap(lat: number, lon: number) {
    if (!placing || busy) return;
    const kind = placing;
    setBusy(kind); setError(null); setPlacing(null);
    try { await place(kind, lat, lon, null); } finally { setBusy(null); }
  }

  async function undo() {
    if (!dropped) return;
    const { kind, item } = dropped;
    const r = await deletePin(kind, item.id);
    if (!r.ok) { setError(r.error); return; }
    if (kind === "speaker") setSpeakers(s => s.filter(x => x.id !== item.id));
    else setAmps(a => a.filter(x => x.id !== item.id));
    setDropped(null);
  }

  if (denied) {
    return (
      <div className="page fade-up">
        <div className="page-title">Speaker Project</div>
        <div className="card" style={{ padding: 24, textAlign: "center", marginTop: 12 }}>
          <div style={{ fontSize: 28, marginBottom: 8 }}>🔒</div>
          <div style={{ fontSize: 14, color: "var(--muted)" }}>This page is private.</div>
          <Link to="/" className="btn small" style={{ marginTop: 12, display: "inline-flex" }}>Back home</Link>
        </div>
      </div>
    );
  }

  const ampById = new Map(amps.map(a => [a.id, a]));
  const toFill = speakers.filter(s => needsDetails("speaker", s)).length + amps.filter(a => needsDetails("amp", a)).length;
  const unlinked = speakers.filter(s => !s.amp_id && s.status !== "removed").length;
  const roughGps = dropped?.accuracy != null && dropped.accuracy > 20;

  return (
    <div className="page fade-up">
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8, marginBottom: 12 }}>
        <div>
          <div className="page-title">Speaker Project</div>
          <div className="page-subtitle">
            {loading ? "Loading…" : `${speakers.length} speaker${speakers.length === 1 ? "" : "s"} · ${amps.length} amp${amps.length === 1 ? "" : "s"}`}
          </div>
        </div>
        <span style={{ fontSize: 10, fontWeight: 700, padding: "3px 10px", borderRadius: 99, background: "rgba(255,255,255,0.06)", border: "1px solid var(--border)", color: "var(--muted)", whiteSpace: "nowrap" }}>
          🔒 Private · only you
        </span>
      </div>

      {/* The one-tap buttons */}
      <button onClick={() => drop("speaker")} disabled={!!busy} className="btn primary"
        style={{ width: "100%", padding: "22px 16px", fontSize: 18, fontWeight: 700, borderRadius: 16, marginBottom: 8, justifyContent: "center" }}>
        {busy === "speaker" ? <><span className="spinner" style={{ marginRight: 8 }} />Getting your spot…</> : "📍 Drop speaker here"}
      </button>
      <button onClick={() => drop("amp")} disabled={!!busy} className="btn"
        style={{ width: "100%", padding: "14px 16px", fontSize: 15, fontWeight: 600, borderRadius: 14, justifyContent: "center", borderColor: "rgba(245,158,11,0.5)", color: "#fcd34d" }}>
        {busy === "amp" ? <><span className="spinner" style={{ marginRight: 8 }} />Getting your spot…</> : "🔌 Drop amp here"}
      </button>
      <div style={{ fontSize: 11, color: "var(--muted2)", marginTop: 6, textAlign: "center" }}>
        {me ? `GPS ready · about ±${Math.round(me.accuracy)} m` : "Waiting for GPS…"}
      </div>

      {dropped && (
        <div className="card" style={{ marginTop: 12, padding: "12px 14px", borderColor: "rgba(46,232,160,0.35)", background: "rgba(46,232,160,0.07)" }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>✓ {pinTitle(dropped.kind, dropped.item)} dropped</div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>
            {dropped.accuracy != null ? `About ±${Math.round(dropped.accuracy)} m` : "Placed on the map"}
            {dropped.item.area ? ` · near ${dropped.item.area}` : ""}
          </div>
          {roughGps && <div style={{ fontSize: 12, color: "#fcd34d", marginTop: 4 }}>GPS was rough here. You can fix the spot on its page.</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <Link to={`/speakers/${dropped.kind}/${dropped.item.id}`} className="btn primary small">Add details</Link>
            <button onClick={undo} className="btn small">Undo</button>
          </div>
        </div>
      )}

      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}
      {loadError && <div className="error" style={{ marginTop: 12 }}>{loadError}</div>}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 18, marginBottom: 8, gap: 8 }}>
        <div className="section-title" style={{ margin: 0 }}>Park map</div>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="btn small" onClick={() => setPlacing(placing === "speaker" ? null : "speaker")}
            style={placing === "speaker" ? { borderColor: "var(--primary2)", color: "var(--primary2)" } : undefined}>
            {placing === "speaker" ? "Cancel" : "Tap to place speaker"}
          </button>
          <button className="btn small" onClick={() => setPlacing(placing === "amp" ? null : "amp")}
            style={placing === "amp" ? { borderColor: "#f59e0b", color: "#fcd34d" } : undefined}>
            {placing === "amp" ? "Cancel" : "Tap to place amp"}
          </button>
        </div>
      </div>
      {placing && (
        <div style={{ fontSize: 12, color: "#7dd3fc", marginBottom: 6 }}>
          Tap the map where the {placing === "amp" ? "amp" : "speaker"} is.
        </div>
      )}
      <SpeakerMap
        speakers={speakers} amps={amps} me={me}
        onSelect={(kind, id) => nav(`/speakers/${kind}/${id}`)}
        onPick={placing ? pickOnMap : undefined}
        height={420}
      />
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11, color: "var(--muted2)", marginTop: 6 }}>
        <span>● Speaker (ring = status)</span><span style={{ color: "#fcd34d" }}>■ Amp</span>
        <span style={{ color: "#fcd34d" }}>- - wired to amp</span><span style={{ color: "#7dd3fc" }}>● You</span>
      </div>

      <div style={{ display: "flex", gap: 6, marginTop: 18, marginBottom: 8, alignItems: "center", flexWrap: "wrap" }}>
        {(["speaker", "amp"] as PinKind[]).map(k => (
          <button key={k} onClick={() => setTab(k)} className="chip"
            style={{ cursor: "pointer", fontWeight: 600, ...(tab === k ? { borderColor: "var(--primary2)", color: "var(--text)", background: "rgba(0,163,224,0.12)" } : {}) }}>
            {k === "speaker" ? `Speakers · ${speakers.length}` : `Amps · ${amps.length}`}
          </button>
        ))}
        <span style={{ fontSize: 11, color: "var(--muted2)", marginLeft: "auto" }}>
          {toFill > 0 ? `${toFill} need details` : ""}{toFill > 0 && unlinked > 0 ? " · " : ""}{unlinked > 0 ? `${unlinked} not linked to an amp` : ""}
        </span>
      </div>

      {tab === "speaker" ? (
        speakers.length === 0 ? (
          <div className="card" style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--muted)" }}>
            No speakers yet. Stand by one and tap "Drop speaker here".
          </div>
        ) : (
          <div className="cards">
            {[...speakers].reverse().map(s => {
              const amp = s.amp_id ? ampById.get(s.amp_id) : null;
              const st = SPEAKER_STATUSES.find(x => x.value === s.status);
              return (
                <Link key={s.id} to={`/speakers/speaker/${s.id}`} className="item-card" style={{ textDecoration: "none" }}>
                  <div className="item-top">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="item-title">{pinTitle("speaker", s)}</div>
                      <div className="item-sub" style={{ marginTop: 2 }}>
                        {[s.manufacturer, s.model].filter(Boolean).join(" ") || <span style={{ color: "#fcd34d" }}>Needs details</span>}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted2)", marginTop: 3 }}>
                        {s.area ? `📍 ${s.area}` : "📍 Pinned"}
                        <span className="dot">·</span>
                        {amp ? `🔌 ${pinTitle("amp", amp)}${s.amp_channel ? ` ch ${s.amp_channel}` : ""}` : "No amp yet"}
                      </div>
                    </div>
                    {st && s.status !== "working" && (
                      <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 9px", borderRadius: 99, color: st.color, border: `1px solid ${st.color}55`, whiteSpace: "nowrap" }}>{st.label}</span>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        )
      ) : (
        amps.length === 0 ? (
          <div className="card" style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--muted)" }}>
            No amps yet. Stand at the amp rack and tap "Drop amp here".
          </div>
        ) : (
          <div className="cards">
            {[...amps].reverse().map(a => {
              const n = speakers.filter(s => s.amp_id === a.id).length;
              return (
                <Link key={a.id} to={`/speakers/amp/${a.id}`} className="item-card" style={{ textDecoration: "none" }}>
                  <div className="item-top">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="item-title">{pinTitle("amp", a)}</div>
                      <div className="item-sub" style={{ marginTop: 2 }}>
                        {[a.manufacturer, a.model].filter(Boolean).join(" ") || <span style={{ color: "#fcd34d" }}>Needs details</span>}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted2)", marginTop: 3 }}>
                        {a.area ? `📍 ${a.area}` : "📍 Pinned"}<span className="dot">·</span>{n} speaker{n === 1 ? "" : "s"}
                      </div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}
