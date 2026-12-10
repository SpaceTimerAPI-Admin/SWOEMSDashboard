// Park map spots for EMS work orders (see netlify/functions/_map-place.ts).
import { getToken } from "./auth";

export type ParkPlace = {
  id: string; name: string; aliases: string[]; lat: number | null; lon: number | null;
  off_map: boolean; checked?: boolean; active?: boolean;
};
export type TicketMap = {
  id: string; location: string | null; map_place_id: string | null; map_lat: number | null; map_lon: number | null;
  map_confidence: "high" | "low" | "none" | null; map_source: "match" | "ai" | "admin" | null; map_input: string | null;
};

async function call<T>(path: string, method = "GET", body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const token = getToken();
    const res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j?.ok === false) return { ok: false, error: j?.error || `Request failed (${res.status})` };
    return { ok: true, data: j as T };
  } catch (e: any) {
    return { ok: false, error: e?.message || "Network error" };
  }
}

export const getTicketMap = (id: string) =>
  call<{ map: TicketMap; places: ParkPlace[]; can_edit: boolean }>(`/api/ticket-map?id=${encodeURIComponent(id)}`);
export const setTicketMap = (body: { id: string; place_id?: string; lat?: number; lon?: number; clear?: boolean; auto?: boolean; save_alias?: boolean }) =>
  call<{ map: TicketMap }>("/api/ticket-map", "POST", body);
export const listParkPlaces = () => call<{ places: ParkPlace[]; can_edit: boolean }>("/api/park-places");
export const saveParkPlace = (body: Partial<ParkPlace> & { id: string }) => call<{ place: ParkPlace }>("/api/park-places", "POST", body);
