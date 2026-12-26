/**
 * Speaker Project: a private map of park speakers and the amps that drive them.
 * Only employees listed in speaker_project_members may use it (only Anthony McHugh for now).
 * Everyone else gets 403 on every call, so the data never leaves the server for them.
 *
 * GET  /api/speakers?access=1     (signed in)  -> { allowed }   (lets the app decide whether to show the tile)
 * GET  /api/speakers              (members)    -> { speakers, amps }
 * POST /api/speakers              (members)
 *   { action: "drop",   kind: "speaker"|"amp", lat, lon, accuracy_m? }   one-tap pin at the phone's spot
 *   { action: "update", kind, id, ...fields }                            details, move (lat/lon), amp link
 *   { action: "delete", kind, id }                                       remove a pin (an amp's speakers are unlinked)
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";

type Kind = "speaker" | "amp";
const TABLE: Record<Kind, string> = { speaker: "speaker_pins", amp: "speaker_amps" };

const PARK_CENTER = { lat: 28.4117, lon: -81.4626 };
const STATUSES = ["working", "needs_repair", "not_working", "removed"];

// Text fields that may be edited, with their length limits.
const TEXT_FIELDS: Record<Kind, Record<string, number>> = {
  speaker: { name: 80, area: 80, location_note: 300, manufacturer: 80, model: 80, serial_number: 80, mounting: 80, amp_channel: 20, notes: 2000 },
  amp: { name: 80, area: 80, location_note: 300, manufacturer: 80, model: 80, serial_number: 80, notes: 2000 },
};

export async function isMember(supabase: any, employeeId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("speaker_project_members").select("employee_id").eq("employee_id", employeeId).maybeSingle();
  if (error) return false; // table missing or unreadable -> nobody gets in
  return !!data;
}

function distanceM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000, toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat), dLon = toRad(bLon - aLon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Name of the closest park place within 150 m, as a starting "area" for a new pin. */
async function nearestArea(supabase: any, lat: number, lon: number): Promise<string | null> {
  const { data } = await supabase.from("park_places").select("name, lat, lon, off_map, active").eq("active", true);
  let best: { name: string; d: number } | null = null;
  for (const p of data || []) {
    if (p.off_map || p.lat == null || p.lon == null) continue;
    const d = distanceM(lat, lon, p.lat, p.lon);
    if (d <= 150 && (!best || d < best.d)) best = { name: p.name, d };
  }
  return best?.name ?? null;
}

function readPoint(body: any): { lat: number; lon: number } | string {
  const lat = Number(body.lat), lon = Number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return "lat and lon required";
  // Anywhere within about 10 km of the park (covers SeaWorld, Aquatica and Discovery Cove).
  if (Math.abs(lat - PARK_CENTER.lat) > 0.1 || Math.abs(lon - PARK_CENTER.lon) > 0.1) return "That spot is not near the park";
  return { lat, lon };
}

function readKind(v: any): Kind | null {
  return v === "speaker" || v === "amp" ? v : null;
}

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const me = session.employee as any;
    const supabase = supabaseAdmin();
    const allowed = await isMember(supabase, me.id);

    if (event.httpMethod === "GET" && event.queryStringParameters?.access) {
      return json({ ok: true, allowed });
    }
    if (!allowed) return json({ ok: false, error: "Forbidden" }, 403);

    if (event.httpMethod === "GET") {
      const [sp, am] = await Promise.all([
        supabase.from("speaker_pins").select("*").order("number"),
        supabase.from("speaker_amps").select("*").order("number"),
      ]);
      if (sp.error) return json({ ok: false, error: sp.error.message }, 500);
      if (am.error) return json({ ok: false, error: am.error.message }, 500);
      return json({ ok: true, speakers: sp.data || [], amps: am.data || [] });
    }

    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    let body: any = {};
    try { body = event.body ? JSON.parse(event.body) : {}; } catch { return badRequest("Bad JSON"); }
    const kind = readKind(body.kind);
    if (!kind) return badRequest("kind must be speaker or amp");
    const table = TABLE[kind];

    if (body.action === "drop") {
      const pt = readPoint(body);
      if (typeof pt === "string") return badRequest(pt);
      const acc = Number(body.accuracy_m);
      const area = await nearestArea(supabase, pt.lat, pt.lon);
      // Numbers count up (Speaker 1, 2, 3 ...). Two quick taps can race for one number; retry on the unique clash.
      for (let attempt = 0; attempt < 5; attempt++) {
        const { data: last } = await supabase.from(table).select("number").order("number", { ascending: false }).limit(1).maybeSingle();
        const number = ((last as any)?.number || 0) + 1;
        const row: any = {
          number, lat: pt.lat, lon: pt.lon,
          accuracy_m: Number.isFinite(acc) && acc >= 0 ? Math.round(acc * 10) / 10 : null,
          area, created_by: me.id,
        };
        const { data, error } = await supabase.from(table).insert(row).select("*").single();
        if (!error) return json({ ok: true, item: data });
        if ((error as any).code !== "23505") return json({ ok: false, error: error.message }, 500);
      }
      return json({ ok: false, error: "Busy, try again" }, 409);
    }

    const id = String(body.id || "").trim();
    if (!id) return badRequest("id required");

    if (body.action === "delete") {
      // Speakers on a removed amp just lose their link (foreign key sets it to null).
      const { data, error } = await supabase.from(table).delete().eq("id", id).select("id");
      if (error) return json({ ok: false, error: error.message }, 500);
      if (!data || !data.length) return json({ ok: false, error: "Not found" }, 404);
      return json({ ok: true });
    }

    if (body.action === "update") {
      const row: any = { updated_at: new Date().toISOString() };
      for (const [f, max] of Object.entries(TEXT_FIELDS[kind])) {
        if (body[f] === undefined) continue;
        const v = body[f] === null ? "" : String(body[f]).trim();
        row[f] = v ? v.slice(0, max) : null;
      }
      if (body.lat !== undefined || body.lon !== undefined) {
        const pt = readPoint(body);
        if (typeof pt === "string") return badRequest(pt);
        row.lat = pt.lat; row.lon = pt.lon;
        row.accuracy_m = body.accuracy_m != null && Number.isFinite(Number(body.accuracy_m)) ? Number(body.accuracy_m) : null;
      }
      if (kind === "speaker") {
        if (body.status !== undefined) {
          if (!STATUSES.includes(body.status)) return badRequest("Bad status");
          row.status = body.status;
        }
        if (body.amp_id !== undefined) {
          if (body.amp_id === null || body.amp_id === "") {
            row.amp_id = null; row.amp_channel = null;
          } else {
            const { data: amp } = await supabase.from("speaker_amps").select("id").eq("id", String(body.amp_id)).maybeSingle();
            if (!amp) return badRequest("That amp no longer exists");
            row.amp_id = (amp as any).id;
          }
        }
      } else if (body.channels !== undefined) {
        const n = body.channels === null || body.channels === "" ? null : Math.round(Number(body.channels));
        if (n != null && (!Number.isFinite(n) || n < 1 || n > 64)) return badRequest("Channels must be 1 to 64");
        row.channels = n;
      }
      const { data, error } = await supabase.from(table).update(row).eq("id", id).select("*").maybeSingle();
      if (error) return json({ ok: false, error: error.message }, 500);
      if (!data) return json({ ok: false, error: "Not found" }, 404);
      return json({ ok: true, item: data });
    }

    return badRequest("Unknown action");
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
