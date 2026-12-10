import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import MiniParkMap from "./MiniParkMap";
import { getTicketMap, setTicketMap, ParkPlace, TicketMap } from "../lib/mapApi";

/**
 * Admin-only card on a work order: where it shows on the park map, and how to fix it.
 * Renders nothing for non-admins, or if the map feature isn't set up yet.
 */
export default function MapSpotEditor({ ticketId }: { ticketId: string }) {
  const [map, setMap] = useState<TicketMap | null>(null);
  const [places, setPlaces] = useState<ParkPlace[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [editing, setEditing] = useState(false);
  const [placeId, setPlaceId] = useState("");
  const [saveAlias, setSaveAlias] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const r = await getTicketMap(ticketId);
    if (r.ok) { setMap(r.data.map); setPlaces(r.data.places); setCanEdit(r.data.can_edit); }
  }
  useEffect(() => { void load(); }, [ticketId]);

  const place = useMemo(() => places.find(p => p.id === map?.map_place_id) || null, [places, map]);
  const point = map?.map_lat != null && map?.map_lon != null ? { lat: Number(map.map_lat), lon: Number(map.map_lon) } : null;

  if (!canEdit || !map) return null;

  async function save(body: Parameters<typeof setTicketMap>[0], done: string) {
    setBusy(true); setMsg(null);
    const r = await setTicketMap(body);
    setBusy(false);
    if (!r.ok) { setMsg(r.error); return; }
    setMap(r.data.map); setEditing(false); setMsg(done);
  }

  let status: string;
  if (map.map_input == null) status = "Not placed yet — the AI will place it shortly.";
  else if (map.map_source === "admin") status = point ? `Set by an admin${place ? `: ${place.name}` : " (exact point)"}` : place?.off_map ? `Set by an admin: ${place.name} — no pin` : "Set by an admin: no pin";
  else if (place?.off_map) status = `${place.name} — no pin on the SeaWorld map`;
  else if (place) status = `${place.name}${map.map_confidence === "low" ? " (AI best guess)" : ""}`;
  else status = "AI couldn't tell where this is — no pin";

  return (
    <div className="card" style={{ padding: "12px 15px", marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div>
          <div className="detail-label">Park map spot <span style={{ fontSize: 10, color: "var(--muted, #6b7280)" }}>· admins only</span></div>
          <div style={{ fontSize: 13, color: "var(--text)", marginTop: 2 }}>📍 {status}</div>
        </div>
        {!editing && <button className="btn small" onClick={() => { setEditing(true); setPlaceId(map.map_place_id || ""); setMsg(null); }}>Change</button>}
      </div>

      {editing && (
        <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <select className="input" style={{ flex: 1, minWidth: 180, fontSize: 13 }} value={placeId} onChange={e => setPlaceId(e.target.value)}>
              <option value="">Pick a park spot…</option>
              {places.map(p => <option key={p.id} value={p.id}>{p.name}{p.off_map ? " (no pin)" : ""}</option>)}
            </select>
            <button className="btn small primary" disabled={!placeId || busy}
              onClick={() => save({ id: ticketId, place_id: placeId, save_alias: saveAlias }, "Spot saved")}>Save spot</button>
          </div>
          {map.location && (
            <label style={{ fontSize: 12, display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" checked={saveAlias} onChange={e => setSaveAlias(e.target.checked)} />
              Also treat “{map.location}” as a name for this spot on future work orders
            </label>
          )}
          <div style={{ fontSize: 12, color: "var(--muted, #9ca3af)" }}>Or tap the exact spot on the map:</div>
          <MiniParkMap point={point} onPick={(lat, lon) => { if (!busy) void save({ id: ticketId, lat, lon }, "Exact spot saved"); }} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn small" disabled={busy} onClick={() => save({ id: ticketId, clear: true }, "Pin removed")}>No pin</button>
            <button className="btn small" disabled={busy} onClick={() => save({ id: ticketId, auto: true }, "Handed back to the AI")}>Let AI decide again</button>
            <button className="btn small" onClick={() => setEditing(false)}>Cancel</button>
            <Link to="/admin/places" style={{ fontSize: 12, marginLeft: "auto", alignSelf: "center" }}>Manage park spots</Link>
          </div>
        </div>
      )}
      {msg && <div style={{ fontSize: 12, marginTop: 6, color: "#7EEFC4" }}>{msg}</div>}
    </div>
  );
}
