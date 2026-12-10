import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import MiniParkMap from "../components/MiniParkMap";
import AdminTabs from "../components/admin/AdminTabs";
import "./admin.css";
import { listParkPlaces, saveParkPlace, ParkPlace } from "../lib/mapApi";

/**
 * Admin page: the park spots the AI uses to pin EMS work orders on the map.
 * Spots marked "estimated" were first guesses and should be checked by tapping the right spot.
 */
export default function AdminPlaces() {
  const [places, setPlaces] = useState<ParkPlace[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ParkPlace | null>(null);
  const [aliasText, setAliasText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "unchecked">("all");

  async function load() {
    const r = await listParkPlaces();
    if (!r.ok) { setError(r.error); return; }
    setPlaces(r.data.places);
  }
  useEffect(() => { void load(); }, []);

  function select(p: ParkPlace | null) {
    setMsg(null);
    if (!p) { setSelId("__new"); setDraft({ id: "", name: "", aliases: [], lat: null, lon: null, off_map: false, checked: true, active: true }); setAliasText(""); return; }
    setSelId(p.id); setDraft({ ...p }); setAliasText((p.aliases || []).join(", "));
  }

  async function save() {
    if (!draft) return;
    if (!draft.name.trim()) { setMsg("Give the spot a name."); return; }
    if (!draft.off_map && (draft.lat == null || draft.lon == null)) { setMsg("Tap the map to set where this spot is, or mark it as outside the park map."); return; }
    setBusy(true); setMsg(null);
    const aliases = aliasText.split(",").map(s => s.trim()).filter(Boolean);
    const r = await saveParkPlace({ ...draft, id: draft.id || draft.name, aliases });
    setBusy(false);
    if (!r.ok) { setMsg(r.error); return; }
    await load();
    select(r.data.place);
    setMsg("Saved");
  }

  const shown = useMemo(() => places
    .filter(p => filter === "all" || (!p.checked && p.active !== false))
    .sort((a, b) => Number(!!a.checked) - Number(!!b.checked) || a.name.localeCompare(b.name)), [places, filter]);
  const unchecked = places.filter(p => !p.checked && p.active !== false).length;
  const others = useMemo(() => places
    .filter(p => p.id !== selId && p.lat != null && p.lon != null && !p.off_map)
    .map(p => ({ lat: Number(p.lat), lon: Number(p.lon), label: p.name })), [places, selId]);

  return (
    <div className="page adm-page fade-up" style={{ paddingBottom: 60 }}>
      <div className="adm-crumbs">
        <Link to="/">Home</Link>
        <span aria-hidden="true">/</span>
        <Link to="/admin">Administration</Link>
        <span aria-hidden="true">/</span>
        <strong>Map spots</strong>
      </div>

      <div className="adm-head">
        <div>
          <h1>Map spots</h1>
          <p>Where EMS work orders land on the dashboard map. Nicknames help the AI match typed locations.</p>
        </div>
      </div>

      <AdminTabs />

      {error && <div className="card" style={{ padding: 14, color: "#FFB0B0", fontSize: 13 }}>{error}</div>}

      {unchecked > 0 && (
        <div className="card" style={{ padding: "10px 14px", marginBottom: 12, fontSize: 13 }}>
          ⚠️ {unchecked} spot{unchecked === 1 ? " is" : "s are"} estimated. Open each one, tap the right place on the map, then save with “Location checked” ticked.
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        <button className={`btn small${filter === "all" ? " primary" : ""}`} onClick={() => setFilter("all")}>All ({places.length})</button>
        <button className={`btn small${filter === "unchecked" ? " primary" : ""}`} onClick={() => setFilter("unchecked")}>Estimated ({unchecked})</button>
        <button className="btn small" style={{ marginLeft: "auto" }} onClick={() => select(null)}>+ New spot</button>
      </div>

      {draft && (
        <div className="card" style={{ padding: "14px 15px", marginBottom: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="detail-label">{selId === "__new" ? "New spot" : `Edit ${draft.name}`}</div>
          <input className="input" placeholder="Name (e.g. Sesame Street)" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} />
          <input className="input" placeholder="Nicknames, comma separated (e.g. Sesame, SS land)" value={aliasText} onChange={e => setAliasText(e.target.value)} />
          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
            <label><input type="checkbox" checked={!!draft.off_map} onChange={e => setDraft({ ...draft, off_map: e.target.checked })} /> Outside the park map (no pin)</label>
            <label><input type="checkbox" checked={!!draft.checked} onChange={e => setDraft({ ...draft, checked: e.target.checked })} /> Location checked</label>
            <label><input type="checkbox" checked={draft.active !== false} onChange={e => setDraft({ ...draft, active: e.target.checked })} /> In use</label>
          </div>
          {!draft.off_map && (
            <>
              <div style={{ fontSize: 12, color: "var(--muted2, #9ca3af)" }}>Tap the map to move this spot. Grey dots are the other spots.</div>
              <MiniParkMap
                height={300}
                point={draft.lat != null && draft.lon != null ? { lat: Number(draft.lat), lon: Number(draft.lon) } : null}
                others={others}
                onPick={(lat, lon) => setDraft({ ...draft, lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 })}
              />
            </>
          )}
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button className="btn small primary" disabled={busy} onClick={save}>Save</button>
            <button className="btn small" onClick={() => { setDraft(null); setSelId(null); setMsg(null); }}>Close</button>
            {msg && <span style={{ fontSize: 12, color: msg === "Saved" ? "#7EEFC4" : "#FFB0B0" }}>{msg}</span>}
          </div>
        </div>
      )}

      <div className="card" style={{ padding: 0, overflow: "hidden" }}>
        {shown.map(p => (
          <button key={p.id} onClick={() => select(p)}
            style={{ display: "flex", width: "100%", textAlign: "left", gap: 10, padding: "11px 15px", background: p.id === selId ? "rgba(92,107,255,0.12)" : "transparent", border: "none", borderBottom: "1px solid rgba(255,255,255,0.06)", color: "var(--text)", cursor: "pointer", opacity: p.active === false ? 0.5 : 1 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{p.name}</div>
              <div style={{ fontSize: 12, color: "var(--muted2, #9ca3af)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {(p.aliases || []).join(", ") || "No nicknames"}
              </div>
            </div>
            <div style={{ fontSize: 11, alignSelf: "center", whiteSpace: "nowrap" }}>
              {p.active === false ? "Not in use" : p.off_map ? "No pin" : p.checked ? "✓ Checked" : <span style={{ color: "#FBBF24" }}>Estimated</span>}
            </div>
          </button>
        ))}
        {!shown.length && !error && <div style={{ padding: 16, fontSize: 13, color: "var(--muted2, #9ca3af)" }}>No spots to show.</div>}
      </div>
    </div>
  );
}
