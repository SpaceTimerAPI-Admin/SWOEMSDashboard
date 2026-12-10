import React, { useEffect, useRef, useState } from "react";
import { loadLeaflet } from "./ParkMap";

declare const L: any;
const PARK_CENTER: [number, number] = [28.41, -81.4618];

/**
 * Small satellite map with one point. Tapping the map calls onPick (when given).
 * `others` are drawn as small grey dots for reference (e.g. the other park places).
 */
export default function MiniParkMap({ point, onPick, others = [], height = 220 }: {
  point: { lat: number; lon: number } | null;
  onPick?: (lat: number, lon: number) => void;
  others?: { lat: number; lon: number; label: string }[];
  height?: number;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layerRef = useRef<any>(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    loadLeaflet().then(() => {
      if (!alive || !boxRef.current || mapRef.current) return;
      const map = L.map(boxRef.current, { zoomControl: true }).setView(PARK_CENTER, 16);
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19, attribution: "Imagery © Esri",
      }).addTo(map);
      layerRef.current = L.layerGroup().addTo(map);
      map.on("click", (e: any) => pickRef.current?.(e.latlng.lat, e.latlng.lng));
      mapRef.current = map;
      setTimeout(() => map.invalidateSize(), 300);
      setReady(true);
    }).catch(() => alive && setFailed(true));
    return () => { alive = false; if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; } };
  }, []);

  useEffect(() => {
    if (!ready) return;
    layerRef.current.clearLayers();
    for (const o of others) {
      L.circleMarker([o.lat, o.lon], { radius: 4, weight: 1, color: "#fff", fillColor: "#6b7280", fillOpacity: 0.9 })
        .bindTooltip(o.label, { direction: "top" }).addTo(layerRef.current);
    }
    if (point) {
      L.circleMarker([point.lat, point.lon], { radius: 9, weight: 3, color: "#fff", fillColor: "#5c6bff", fillOpacity: 1 }).addTo(layerRef.current);
      mapRef.current.setView([point.lat, point.lon], Math.max(mapRef.current.getZoom(), 17));
    }
  }, [ready, point?.lat, point?.lon, others]);

  return (
    <div style={{ position: "relative", height, borderRadius: 10, overflow: "hidden", border: "1px solid rgba(255,255,255,0.1)" }}>
      <div ref={boxRef} style={{ position: "absolute", inset: 0, background: "#0b0e17", cursor: onPick ? "crosshair" : undefined }} />
      {failed && <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280", fontSize: 12 }}>Map unavailable right now</div>}
    </div>
  );
}
