import React, { useEffect, useRef, useState } from "react";

/**
 * Satellite park map for the shop dashboard.
 * - Open Christmas tickets that have a GPS location: red pins (unchanged); click calls onSelect.
 * - Open EMS work orders: pins at the park spot the AI (or an admin) picked from the typed location,
 *   coloured by category; hollow when the AI was unsure; red ring when overdue. Click calls onSelectWorkOrder.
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

export type MapWorkOrder = {
  id: string;
  title: string;
  location: string | null;
  tag: string;
  lat: number;
  lon: number;
  confidence: "high" | "low";
  is_overdue: boolean;
  [key: string]: any;
};

const WO_COLORS: Record<string, string> = {
  Lighting: "#818cf8", Sound: "#34d399", Video: "#fbbf24", Rides: "#f87171", Misc: "#9ca3af",
};

/** Spread pins that share one spot around it, so each can be tapped. */
function fanOut<T extends { lat: number; lon: number }>(items: T[]): (T & { pLat: number; pLon: number })[] {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const k = `${it.lat.toFixed(5)},${it.lon.toFixed(5)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }
  const out: (T & { pLat: number; pLon: number })[] = [];
  for (const g of groups.values()) {
    if (g.length === 1) { out.push({ ...g[0], pLat: g[0].lat, pLon: g[0].lon }); continue; }
    const r = 0.00009 + g.length * 0.000006; // ~10–20 m
    g.forEach((it, i) => {
      const a = (2 * Math.PI * i) / g.length;
      out.push({ ...it, pLat: it.lat + r * Math.sin(a), pLon: it.lon + (r * Math.cos(a)) / Math.cos((it.lat * Math.PI) / 180) });
    });
  }
  return out;
}

const PARK_CENTER: [number, number] = [28.4117, -81.4626]; // SeaWorld Orlando
const PARK_ZOOM = 16;

declare const L: any;

export function loadLeaflet(): Promise<void> {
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

export default function ParkMap({ tickets, onSelect, workOrders = [], onSelectWorkOrder, workOrdersWithoutSpot = 0 }: {
  tickets: MapTicket[];
  onSelect: (t: MapTicket) => void;
  workOrders?: MapWorkOrder[];
  onSelectWorkOrder?: (w: MapWorkOrder) => void;
  workOrdersWithoutSpot?: number;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layerRef = useRef<any>(null);
  const fittedFor = useRef<string>("");
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const selectWoRef = useRef(onSelectWorkOrder);
  selectWoRef.current = onSelectWorkOrder;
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
    // EMS work orders, at the spot picked from their typed location.
    const woPins = fanOut(workOrders.filter(w => Number.isFinite(w.lat) && Number.isFinite(w.lon)));
    for (const w of woPins) {
      const color = WO_COLORS[w.tag] || WO_COLORS.Misc;
      const unsure = w.confidence === "low";
      const m = L.circleMarker([w.pLat, w.pLon], {
        radius: 8,
        weight: w.is_overdue ? 4 : 2,
        color: w.is_overdue ? "#ef4444" : unsure ? color : "#fff",
        dashArray: unsure ? "3 3" : undefined,
        fillColor: color,
        fillOpacity: unsure ? 0.25 : 0.95,
      });
      m.bindTooltip(`${w.title}${w.location ? ` · ${w.location}` : ""}${unsure ? " (approximate spot)" : ""}${w.is_overdue ? " · OVERDUE" : ""}`, { direction: "top", offset: [0, -8] });
      m.on("click", () => selectWoRef.current?.(w));
      m.addTo(layerRef.current);
    }

    // Re-fit only when the set of pins changes, so the 60-second refresh doesn't jump the view.
    const all: [number, number][] = [...pins.map(p => [p.lat as number, p.lon as number] as [number, number]), ...woPins.map(w => [w.pLat, w.pLon] as [number, number])];
    const key = [...pins.map(p => `x${p.id}`), ...woPins.map(w => `w${w.id}`)].sort().join(",");
    if (key !== fittedFor.current) {
      fittedFor.current = key;
      if (all.length > 1) mapRef.current.fitBounds(all, { padding: [40, 40], maxZoom: 18 });
      else if (all.length === 1) mapRef.current.setView(all[0], 17);
      else mapRef.current.setView(PARK_CENTER, PARK_ZOOM);
    }
  }, [tickets, workOrders, ready]);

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
      {(noGps > 0 || workOrdersWithoutSpot > 0) && (
        <div style={{
          position: "absolute", left: 10, bottom: 10, zIndex: 500, background: "rgba(6,8,15,0.85)",
          border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "5px 9px", fontSize: 10, color: "#9ca3af",
          display: "flex", flexDirection: "column", gap: 2,
        }}>
          {noGps > 0 && <span>{noGps} open ticket{noGps === 1 ? "" : "s"} without a GPS pin</span>}
          {workOrdersWithoutSpot > 0 && <span>{workOrdersWithoutSpot} open work order{workOrdersWithoutSpot === 1 ? "" : "s"} without a map spot</span>}
        </div>
      )}
    </div>
  );
}
