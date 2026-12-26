import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Amp, Speaker, cachedSpeakerAccess, checkSpeakerAccess, listSpeakerProject, needsDetails, pinTitle,
} from "../lib/speakersApi";

const OPEN_KEY = "swoems_speaker_inv_open";

/**
 * Inventory page: the Speaker Project's pins, for members only (the server refuses everyone else).
 * Pins that still need details come first, so they're easy to fill in later.
 */
export default function SpeakerInventorySection({ search }: { search: string }) {
  const [allowed, setAllowed] = useState(cachedSpeakerAccess());
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [amps, setAmps] = useState<Amp[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(OPEN_KEY) !== "0"; } catch { return true; } });

  useEffect(() => { void checkSpeakerAccess().then(setAllowed); }, []);
  useEffect(() => {
    if (!allowed) return;
    void listSpeakerProject().then(r => {
      if (r.ok) { setSpeakers(r.data.speakers); setAmps(r.data.amps); }
      else if (r.status === 403) setAllowed(false);
      setLoaded(true);
    });
  }, [allowed]);

  if (!allowed) return null;

  function toggle() {
    setOpen(o => { try { localStorage.setItem(OPEN_KEY, o ? "0" : "1"); } catch {} return !o; });
  }

  const ampById = new Map(amps.map(a => [a.id, a]));
  const q = search.trim().toLowerCase();
  const rows = [
    ...speakers.map(s => ({ kind: "speaker" as const, p: s as Speaker | Amp })),
    ...amps.map(a => ({ kind: "amp" as const, p: a as Speaker | Amp })),
  ].filter(({ kind, p }) => !q || [pinTitle(kind, p), p.area, p.manufacturer, p.model, p.serial_number, p.location_note]
    .some(v => v && String(v).toLowerCase().includes(q)))
    .sort((x, y) => Number(needsDetails(y.kind, y.p)) - Number(needsDetails(x.kind, x.p)) || y.p.created_at.localeCompare(x.p.created_at));
  const toFill = speakers.filter(s => needsDetails("speaker", s)).length + amps.filter(a => needsDetails("amp", a)).length;

  return (
    <div style={{ marginBottom: 14, background: "rgba(245,158,11,0.06)", border: "1px solid rgba(245,158,11,0.25)", borderRadius: 12, padding: "12px 14px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button onClick={toggle} style={{ flex: 1, background: "none", border: "none", padding: 0, textAlign: "left", cursor: "pointer", color: "inherit" }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#fde68a" }}>🔊 Speaker Project <span style={{ fontWeight: 500, fontSize: 11, color: "var(--muted2)" }}>· private, only you</span></div>
          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 2 }}>
            {loaded ? `${speakers.length} speaker${speakers.length === 1 ? "" : "s"} · ${amps.length} amp${amps.length === 1 ? "" : "s"}${toFill ? ` · ${toFill} need details` : ""}` : "Loading…"}
            {" "}{open ? "▾" : "▸"}
          </div>
        </button>
        <Link to="/speakers" className="btn small">Map</Link>
      </div>
      {open && loaded && (
        rows.length === 0 ? (
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 10 }}>
            {q ? `No speakers or amps matching "${search}"` : "No pins yet. Open the map and tap \"Drop speaker here\" by a speaker."}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10, maxHeight: 360, overflowY: "auto" }}>
            {rows.map(({ kind, p }) => {
              const amp = kind === "speaker" && (p as Speaker).amp_id ? ampById.get((p as Speaker).amp_id as string) : null;
              const todo = needsDetails(kind, p);
              return (
                <Link key={`${kind}-${p.id}`} to={`/speakers/${kind}/${p.id}`}
                  style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", textDecoration: "none", color: "var(--text)" }}>
                  <span style={{ fontSize: 16 }}>{kind === "amp" ? "🔌" : "🔊"}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{pinTitle(kind, p)}</div>
                    <div style={{ fontSize: 11, color: "var(--muted2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {[[p.manufacturer, p.model].filter(Boolean).join(" "), p.area, amp ? `on ${pinTitle("amp", amp)}` : null].filter(Boolean).join(" · ") || "Pinned, no details yet"}
                    </div>
                  </div>
                  {todo && <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 99, color: "#fcd34d", border: "1px solid rgba(252,211,77,0.4)", whiteSpace: "nowrap" }}>Add details</span>}
                </Link>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}
