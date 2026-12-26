// Speaker Project (private): speakers and amps pinned on the park map.
// The server (netlify/functions/speakers.ts) only answers members of the project.
import { getProfile, getToken } from "./auth";

export type SpeakerStatus = "working" | "needs_repair" | "not_working" | "removed";

export type PinBase = {
  id: string; number: number; name: string | null;
  lat: number; lon: number; accuracy_m: number | null;
  area: string | null; location_note: string | null;
  manufacturer: string | null; model: string | null; serial_number: string | null;
  notes: string | null; created_at: string; updated_at: string;
};
export type Speaker = PinBase & { mounting: string | null; status: SpeakerStatus; amp_id: string | null; amp_channel: string | null };
export type Amp = PinBase & { channels: number | null };
export type PinKind = "speaker" | "amp";

export const SPEAKER_STATUSES: { value: SpeakerStatus; label: string; color: string }[] = [
  { value: "working", label: "Working", color: "#2EE8A0" },
  { value: "needs_repair", label: "Needs repair", color: "#FF8C00" },
  { value: "not_working", label: "Not working", color: "#FF5454" },
  { value: "removed", label: "Removed", color: "#6b7280" },
];

export function pinTitle(kind: PinKind, p: PinBase): string {
  return p.name || `${kind === "amp" ? "Amp" : "Speaker"} ${p.number}`;
}

/** True when nothing beyond the dropped spot has been filled in yet. */
export function needsDetails(kind: PinKind, p: Speaker | Amp): boolean {
  const s = p as Speaker;
  return !p.name && !p.manufacturer && !p.model && !p.serial_number && !p.notes && !p.location_note
    && (kind === "amp" || !s.amp_id);
}

async function call<T>(path: string, method = "GET", body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string; status?: number }> {
  try {
    const token = getToken();
    const res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j?.ok === false) return { ok: false, error: j?.error || `Request failed (${res.status})`, status: res.status };
    return { ok: true, data: j as T };
  } catch (e: any) {
    return { ok: false, error: e?.message || "Network error" };
  }
}

export const listSpeakerProject = () => call<{ speakers: Speaker[]; amps: Amp[] }>("/api/speakers");
export const dropPin = (kind: PinKind, lat: number, lon: number, accuracy_m?: number | null) =>
  call<{ item: Speaker | Amp }>("/api/speakers", "POST", { action: "drop", kind, lat, lon, accuracy_m });
export const updatePin = (kind: PinKind, id: string, fields: Record<string, unknown>) =>
  call<{ item: Speaker | Amp }>("/api/speakers", "POST", { action: "update", kind, id, ...fields });
export const deletePin = (kind: PinKind, id: string) =>
  call<{}>("/api/speakers", "POST", { action: "delete", kind, id });

// Whether this account may open the Speaker Project. Remembered per account so the
// Home tile and the Inventory section don't flicker; the server still checks every call.
const ACCESS_KEY = "swoems_speaker_access";
export function cachedSpeakerAccess(): boolean {
  try {
    const raw = localStorage.getItem(ACCESS_KEY);
    const j = raw ? JSON.parse(raw) : null;
    return !!j && j.id === getProfile()?.id && j.allowed === true;
  } catch { return false; }
}
export async function checkSpeakerAccess(): Promise<boolean> {
  const r = await call<{ allowed: boolean }>("/api/speakers?access=1");
  if (!r.ok) return cachedSpeakerAccess();
  try { localStorage.setItem(ACCESS_KEY, JSON.stringify({ id: getProfile()?.id, allowed: !!r.data.allowed })); } catch {}
  return !!r.data.allowed;
}

/** One GPS reading, as accurate as the phone can give within ~15 s. */
export function getPosition(): Promise<{ lat: number; lon: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("This browser can't share its location."));
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
      err => reject(new Error(
        err.code === 1 ? "Location is blocked for this site. Allow location in your browser settings, or tap the map to place the pin."
        : err.code === 3 ? "Couldn't get a GPS fix in time. Try again, or tap the map to place the pin."
        : "Couldn't read your location. Try again, or tap the map to place the pin.")),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  });
}

export function distanceM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000, toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat), dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
