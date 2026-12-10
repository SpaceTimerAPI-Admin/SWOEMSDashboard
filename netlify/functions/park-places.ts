/**
 * The named park places EMS work orders are pinned to.
 *
 * GET  /api/park-places            (signed in)   -> { places } (all, including inactive, for admins)
 * POST /api/park-places            (admins only)
 *   { id, name?, aliases?, lat?, lon?, off_map?, checked?, active? }   update a place (or create one with a new id)
 * Moving a place also moves the pins of open tickets placed there (exact points an admin tapped stay put).
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { normalizePlaceText } from "./_map-place";

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const isAdmin = (session.employee as any).role === "admin";
    const supabase = supabaseAdmin();

    if (event.httpMethod === "GET") {
      let q = supabase.from("park_places").select("id, name, aliases, lat, lon, off_map, checked, active, updated_at").order("name");
      if (!isAdmin) q = q.eq("active", true);
      const { data, error } = await q;
      if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true, places: data || [], can_edit: isAdmin });
    }

    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    if (!isAdmin) return json({ ok: false, error: "Forbidden" }, 403);

    const body = event.body ? JSON.parse(event.body) : {};
    const rawId = String(body.id || body.name || "").trim();
    const id = rawId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
    if (!id) return badRequest("id or name required");

    const row: any = { id, updated_at: new Date().toISOString() };
    if (body.name != null) row.name = String(body.name).trim().slice(0, 80);
    if (Array.isArray(body.aliases)) {
      row.aliases = [...new Set(body.aliases.map((a: any) => normalizePlaceText(String(a))).filter((a: string) => a && a.length <= 60))];
    }
    if (body.lat !== undefined || body.lon !== undefined) {
      const lat = body.lat === null ? null : Number(body.lat);
      const lon = body.lon === null ? null : Number(body.lon);
      if (lat != null && (!Number.isFinite(lat) || Math.abs(lat - 28.41) > 0.05)) return badRequest("Bad latitude");
      if (lon != null && (!Number.isFinite(lon) || Math.abs(lon + 81.46) > 0.05)) return badRequest("Bad longitude");
      row.lat = lat; row.lon = lon;
    }
    if (typeof body.off_map === "boolean") row.off_map = body.off_map;
    if (typeof body.checked === "boolean") row.checked = body.checked;
    if (typeof body.active === "boolean") row.active = body.active;

    const { data: existing } = await supabase.from("park_places").select("id").eq("id", id).maybeSingle();
    if (!existing && !row.name) return badRequest("name required for a new place");

    const { data: place, error } = existing
      ? await supabase.from("park_places").update(row).eq("id", id).select("*").single()
      : await supabase.from("park_places").insert(row).select("*").single();
    if (error) return json({ ok: false, error: error.message }, 500);

    // Keep pins in step: open tickets placed at this place follow it.
    if ("lat" in row || "off_map" in row) {
      await supabase.from("tickets")
        .update({ map_lat: place.off_map ? null : place.lat, map_lon: place.off_map ? null : place.lon })
        .eq("map_place_id", id).eq("status", "open");
    }
    return json({ ok: true, place });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
