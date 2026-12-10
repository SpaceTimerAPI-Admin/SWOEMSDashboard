/**
 * Park map spot for one EMS work order.
 *
 * GET  /api/ticket-map?id=<ticket id>        (signed in)  -> { map, places, can_edit }
 * POST /api/ticket-map                       (admins only)
 *   { id, place_id }                 put it at a named place
 *   { id, lat, lon }                 put it at an exact point tapped on the map
 *   { id, clear: true }              no pin
 *   { id, auto: true }               hand it back to the AI (re-reads the location)
 *   save_alias: true (with place_id) also remember this ticket's typed location as a nickname for that place
 * An admin's choice is never overwritten by the AI.
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { loadPlaces, normalizePlaceText, queuePlacement } from "./_map-place";

const MAP_COLS = "id, location, map_place_id, map_lat, map_lon, map_confidence, map_source, map_input, map_placed_at";

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const isAdmin = (session.employee as any).role === "admin";
    const supabase = supabaseAdmin();

    if (event.httpMethod === "GET") {
      const id = String(event.queryStringParameters?.id || "").trim();
      if (!id) return badRequest("id required");
      const { data: t, error } = await supabase.from("tickets").select(MAP_COLS).eq("id", id).maybeSingle();
      if (error) return json({ ok: false, error: error.message }, 500);
      if (!t) return json({ ok: false, error: "Ticket not found" }, 404);
      const places = await loadPlaces(supabase);
      return json({ ok: true, map: t, places, can_edit: isAdmin });
    }

    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    if (!isAdmin) return json({ ok: false, error: "Forbidden" }, 403);

    const body = event.body ? JSON.parse(event.body) : {};
    const id = String(body.id || "").trim();
    if (!id) return badRequest("id required");

    const { data: t } = await supabase.from("tickets").select("id, location").eq("id", id).maybeSingle();
    if (!t) return json({ ok: false, error: "Ticket not found" }, 404);
    const now = new Date().toISOString();
    let update: any;

    if (body.auto === true) {
      update = { map_place_id: null, map_lat: null, map_lon: null, map_confidence: null, map_source: null, map_input: null, map_placed_at: null };
    } else if (body.clear === true) {
      update = { map_place_id: null, map_lat: null, map_lon: null, map_confidence: "none", map_source: "admin", map_input: t.location, map_placed_at: now };
    } else if (body.place_id) {
      const { data: place } = await supabase.from("park_places").select("id, lat, lon, off_map, aliases").eq("id", String(body.place_id)).maybeSingle();
      if (!place) return badRequest("Unknown place");
      update = {
        map_place_id: place.id,
        map_lat: place.off_map ? null : place.lat, map_lon: place.off_map ? null : place.lon,
        map_confidence: "high", map_source: "admin", map_input: t.location, map_placed_at: now,
      };
      if (body.save_alias === true) {
        const alias = normalizePlaceText(t.location || "");
        const aliases: string[] = place.aliases || [];
        if (alias && alias.length <= 60 && !aliases.map(normalizePlaceText).includes(alias)) {
          await supabase.from("park_places").update({ aliases: [...aliases, alias], updated_at: now }).eq("id", place.id);
        }
      }
    } else if (Number.isFinite(Number(body.lat)) && Number.isFinite(Number(body.lon))) {
      const lat = Number(body.lat), lon = Number(body.lon);
      if (Math.abs(lat - 28.41) > 0.05 || Math.abs(lon + 81.46) > 0.05) return badRequest("That point is outside the park");
      update = { map_place_id: null, map_lat: lat, map_lon: lon, map_confidence: "high", map_source: "admin", map_input: t.location, map_placed_at: now };
    } else {
      return badRequest("Nothing to change");
    }

    const { data: saved, error } = await supabase.from("tickets").update(update).eq("id", id).select(MAP_COLS).single();
    if (error) return json({ ok: false, error: error.message }, 500);
    if (body.auto === true) await queuePlacement(event, id);
    return json({ ok: true, map: saved });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
