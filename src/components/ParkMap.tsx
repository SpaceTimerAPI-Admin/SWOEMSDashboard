import React, { useEffect, useRef, useState } from "react";

/**
 * Satellite park map for the shop dashboard. Shows open Christmas tickets that have a
 * GPS location as red pins; clicking a pin calls onSelect with that ticket.
 * Leaflet is loaded from a CDN the first time the map is shown (same as the Christmas page).
 */
export type MapTicket = {
  id: number | string;
  location: string | null;
  description: string | null;
  reported_by: string | null;
  photo_url: string | null;
  lat: number | null;
  lon: number | null;
  created_at: string;
};

const PARK_CENTER: [number, number] = [28.4117, -81.4626]; // SeaWorld Orlando
const PARK_ZOOM = 16;

declare const L: any;

function loadLeaflet(): Promise<void> {
  return new Promise((resolve, reject) => {
    if ((window as any).L) return resolve();
    if (!document.getElementById("leaflet-css")) {
      const css = document.createElement("link");
      css.id = "leaflet-css";
      css.rel = "stylesheet";
      css.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      document.head.appendChild(css);
    }
    const existing = document.getElementById("leaflet-js") as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("Leaflet failed to load")));
      return;
    }
    const script = document.createElement("script");
    script.id = "leaflet-js";
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Leaflet failed to load"));
    document.head.appendChild(script);
  });
}

export default function ParkMap({ tickets, onSelect }: { tickets: MapTicket[]; onSelect: (t: MapTicket) => void }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layerRef = useRef<any>(null);
  const fittedFor = useRef<string>("");
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Create the map once.
  useEffect(() => {
    let alive = true;
    loadLeaflet()
      .then(() => {
        if (!alive || !boxRef.current || mapRef.current) return;
        const map = L.map(boxRef.current, { zoomControl: true, attributionControl: true }).setView(PARK_CENTER, PARK_ZOOM);
        L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
          maxZoom: 19,
          attribution: "Imagery © Esri",
        }).addTo(map);
        layerRef.current = L.layerGroup().addTo(map);
        mapRef.current = map;
        // The grid cell may finish sizing after the map is created.
        setTimeout(() => map.invalidateSize(), 300);
        setReady(true);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; }
    };
  }, []);

  // Keep the map sized to its box (TV resolution changes, window resizes).
  useEffect(() => {
    if (!ready || !boxRef.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => mapRef.current?.invalidateSize());
    ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, [ready]);

  // Draw pins whenever the tickets change.
  useEffect(() => {
    if (!ready || !layerRef.current) return;
    layerRef.current.clearLayers();
    const pins = tickets.filter(t => t.lat != null && t.lon != null && Number.isFinite(t.lat) && Number.isFinite(t.lon));
    for (const t of pins) {
      const m = L.circleMarker([t.lat, t.lon], {
        radius: 9, weight: 2, color: "#fff", fillColor: "#ef4444", fillOpacity: 0.95,
      });
      m.bindTooltip(`#${t.id} · ${t.location || "Christmas ticket"}`, { direction: "top", offset: [0, -8] });
      m.on("click", () => selectRef.current(t));
      m.addTo(layerRef.current);
    }
    // Re-fit only when the set of pins changes, so the 60-second refresh doesn't jump the view.
    const key = pins.map(p => p.id).sort().join(",");
    if (key !== fittedFor.current) {
      fittedFor.current = key;
      if (pins.length > 1) mapRef.current.fitBounds(pins.map(p => [p.lat, p.lon]), { padding: [40, 40], maxZoom: 18 });
      else if (pins.length === 1) mapRef.current.setView([pins[0].lat, pins[0].lon], 17);
      else mapRef.current.setView(PARK_CENTER, PARK_ZOOM);
    }
  }, [tickets, ready]);

  const withGps = tickets.filter(t => t.lat != null && t.lon != null).length;
  const noGps = tickets.length - withGps;

  return (
    <div style={{ position: "relative", flex: 1, minHeight: 0 }}>
      <div ref={boxRef} style={{ position: "absolute", inset: 0, background: "#0b0e17" }} />
      {failed && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280", fontSize: 12 }}>
          Map unavailable right now
        </div>
      )}
      {noGps > 0 && (
        <div style={{
          position: "absolute", left: 10, bottom: 10, zIndex: 500, background: "rgba(6,8,15,0.85)",
          border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "5px 9px", fontSize: 10, color: "#9ca3af",
        }}>
          {noGps} open ticket{noGps === 1 ? "" : "s"} without a GPS pin
        </div>
      )}
    </div>
  );
}
