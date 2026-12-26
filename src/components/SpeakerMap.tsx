import React, { useEffect, useRef, useState } from "react";
import { loadLeaflet } from "./ParkMap";
import type { Amp, PinKind, Speaker } from "../lib/speakersApi";
import { SPEAKER_STATUSES, pinTitle } from "../lib/speakersApi";

declare const L: any;
const PARK_CENTER: [number, number] = [28.4117, -81.4626];

function esc(s: string) {
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

/**
 * Satellite map of the Speaker Project: numbered round badges for speakers (coloured by status),
 * orange squares for amps, and a dashed line from each speaker to the amp that drives it.
 * Tap a badge -> onSelect. When onPick is given, tapping empty map calls it (used to place or move a pin).
 */
export default function SpeakerMap({ speakers, amps, onSelect, onPick, me, focus, height = 420 }: {
  speakers: Speaker[];
  amps: Amp[];
  onSelect?: (kind: PinKind, id: string) => void;
  onPick?: (lat: number, lon: number) => void;
  me?: { lat: number; lon: number; accuracy: number } | null;
  focus?: { lat: number; lon: number } | null;
  height?: number | string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const layerRef = useRef<any>(null);
  const meLayerRef = useRef<any>(null);
  const fitted = useRef(false);
  const selectRef = useRef(onSelect); selectRef.current = onSelect;
  const pickRef = useRef(onPick); pickRef.current = onPick;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    loadLeaflet().then(() => {
      if (!alive || !boxRef.current || mapRef.current) return;
      const map = L.map(boxRef.current, { zoomControl: true }).setView(PARK_CENTER, 16);
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 20, maxNativeZoom: 19, attribution: "Imagery © Esri",
      }).addTo(map);
      layerRef.current = L.layerGroup().addTo(map);
      meLayerRef.current = L.layerGroup().addTo(map);
      map.on("click", (e: any) => pickRef.current?.(e.latlng.lat, e.latlng.lng));
      mapRef.current = map;
      setTimeout(() => map.invalidateSize(), 300);
      setReady(true);
    }).catch(() => alive && setFailed(true));
    return () => { alive = false; if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; } };
  }, []);

  useEffect(() => {
    if (!ready || !boxRef.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => mapRef.current?.invalidateSize());
    ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    const layer = layerRef.current;
    layer.clearLayers();
    const ampById = new Map(amps.map(a => [a.id, a]));

    // Lines first, so badges sit on top.
    for (const s of speakers) {
      const a = s.amp_id ? ampById.get(s.amp_id) : null;
      if (!a) continue;
      L.polyline([[s.lat, s.lon], [a.lat, a.lon]], { color: "#fbbf24", weight: 2, opacity: 0.8, dashArray: "5 5", interactive: false }).addTo(layer);
    }
    for (const a of amps) {
      const icon = L.divIcon({
        className: "",
        html: `<div style="width:26px;height:26px;border-radius:6px;background:#f59e0b;border:2px solid #fff;color:#1f1300;font:700 11px/22px system-ui;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.6)">A${a.number}</div>`,
        iconSize: [26, 26], iconAnchor: [13, 13],
      });
      L.marker([a.lat, a.lon], { icon, zIndexOffset: 500 })
        .bindTooltip(esc(pinTitle("amp", a)) + (a.area ? ` · ${esc(a.area)}` : ""), { direction: "top", offset: [0, -12] })
        .on("click", () => selectRef.current?.("amp", a.id))
        .addTo(layer);
    }
    for (const s of speakers) {
      const color = SPEAKER_STATUSES.find(x => x.value === s.status)?.color || "#2EE8A0";
      const icon = L.divIcon({
        className: "",
        html: `<div style="width:24px;height:24px;border-radius:50%;background:#0066B3;border:3px solid ${color};color:#fff;font:700 10px/18px system-ui;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.6)">${s.number}</div>`,
        iconSize: [24, 24], iconAnchor: [12, 12],
      });
      L.marker([s.lat, s.lon], { icon, zIndexOffset: 1000 })
        .bindTooltip(esc(pinTitle("speaker", s)) + (s.model ? ` · ${esc(s.model)}` : "") + (s.area ? ` · ${esc(s.area)}` : ""), { direction: "top", offset: [0, -12] })
        .on("click", () => selectRef.current?.("speaker", s.id))
        .addTo(layer);
    }

    // Fit to the pins once, the first time there are any.
    if (!fitted.current && !focus) {
      const pts: [number, number][] = [...speakers.map(s => [s.lat, s.lon] as [number, number]), ...amps.map(a => [a.lat, a.lon] as [number, number])];
      if (pts.length) {
        fitted.current = true;
        if (pts.length === 1) mapRef.current.setView(pts[0], 18);
        else mapRef.current.fitBounds(pts, { padding: [30, 30], maxZoom: 19 });
      }
    }
  }, [ready, speakers, amps]);

  useEffect(() => {
    if (!ready || !focus) return;
    fitted.current = true;
    mapRef.current.setView([focus.lat, focus.lon], Math.max(mapRef.current.getZoom(), 18));
  }, [ready, focus?.lat, focus?.lon]);

  useEffect(() => {
    if (!ready) return;
    meLayerRef.current.clearLayers();
    if (!me) return;
    if (me.accuracy > 0 && me.accuracy < 300) {
      L.circle([me.lat, me.lon], { radius: me.accuracy, color: "#38bdf8", weight: 1, fillColor: "#38bdf8", fillOpacity: 0.12, interactive: false }).addTo(meLayerRef.current);
    }
    L.circleMarker([me.lat, me.lon], { radius: 6, color: "#fff", weight: 2, fillColor: "#38bdf8", fillOpacity: 1, interactive: false }).addTo(meLayerRef.current);
  }, [ready, me?.lat, me?.lon, me?.accuracy]);

  return (
    <div style={{ position: "relative", height, borderRadius: 12, overflow: "hidden", border: "1px solid var(--border)" }}>
      <div ref={boxRef} style={{ position: "absolute", inset: 0, background: "#0b0e17", cursor: onPick ? "crosshair" : undefined }} />
      {failed && <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280", fontSize: 12 }}>Map unavailable right now</div>}
    </div>
  );
}
