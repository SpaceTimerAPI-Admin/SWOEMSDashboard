import crypto from "crypto";

/**
 * Puts EMS work orders on the park map without GPS.
 *
 * Each ticket's free-typed location (plus its title and details) is matched to one of the
 * named places in `park_places`:
 *   1. an exact nickname match (instant, no AI), else
 *   2. Claude picks the best place from the list, or says it can't tell.
 * The result is saved on the ticket (map_* columns), so it runs once per ticket, not on every view.
 * An admin can override it; admin choices are never overwritten.
 *
 * Christmas tickets are not handled here — they keep their own phone GPS.
 * Placement runs in a Netlify background function (map-place-background), queued by the
 * ticket-creation paths and by the dashboard feed, so nothing waits on the AI.
 * Everything is best effort: if the AI or the new columns aren't available, tickets are created as usual.
 */

export type ParkPlace = {
  id: string;
  name: string;
  aliases: string[];
  lat: number | null;
  lon: number | null;
  off_map: boolean;
};

export type Placement = {
  place_id: string | null;
  confidence: "high" | "low" | "none";
  source: "match" | "ai";
  reason: string;
};

type TicketLike = { id: string; title?: string | null; location?: string | null; details?: string | null };

const MODEL = process.env.MAP_AI_MODEL || "claude-opus-5-5";

export function normalizePlaceText(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9' &/-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function loadPlaces(supabase: any): Promise<ParkPlace[]> {
  const { data, error } = await supabase
    .from("park_places")
    .select("id, name, aliases, lat, lon, off_map")
    .eq("active", true)
    .order("name");
  if (error) throw new Error(error.message);
  return (data || []).map((p: any) => ({
    id: p.id, name: p.name, aliases: p.aliases || [],
    lat: p.lat != null ? Number(p.lat) : null,
    lon: p.lon != null ? Number(p.lon) : null,
    off_map: !!p.off_map,
  }));
}

/** Exact nickname or name match on the typed location. */
export function matchByAlias(location: string, places: ParkPlace[]): ParkPlace | null {
  const loc = normalizePlaceText(location);
  if (!loc) return null;
  for (const p of places) {
    if (normalizePlaceText(p.name) === loc) return p;
    if (p.aliases.some(a => normalizePlaceText(a) === loc)) return p;
  }
  return null;
}

/** Ask Claude which place the ticket belongs to. Returns null on any failure (caller retries later). */
export async function aiPickPlace(t: TicketLike, places: ParkPlace[], timeoutMs = 12_000): Promise<Placement | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || !places.length) return null;

  const list = places
    .map(p => `- ${p.id}: ${p.name}${p.off_map ? " [another park, not SeaWorld Orlando]" : ""}${p.aliases.length ? ` (also called: ${p.aliases.join(", ")})` : ""}`)
    .join("\n");

  const system = `You place maintenance work orders on a map of SeaWorld Orlando for its Entertainment Maintenance team (show lighting, sound, video, rides).
Each work order has a location typed by hand by staff: often a nickname, abbreviation, misspelling or a nearby landmark. Pick the ONE place from the list where the work most likely is.
Rules:
- Use the typed location first; use the title and details only to break ties or when the location is vague (e.g. a department name).
- confidence "high": the text clearly names that place or one of its nicknames (spelling mistakes are fine).
- confidence "low": a reasonable best guess (nearby area, partial name, inferred from details).
- place_id "none" with confidence "none": parkwide, an office or back-of-house area you can't place, or nothing points to a place. Do not guess wildly.
- If it is at Aquatica or Discovery Cove, pick that place.
- reason: one short sentence.`;

  const user = `PLACES:\n${list}\n\nWORK ORDER\nLocation: ${String(t.location || "").slice(0, 200)}\nTitle: ${String(t.title || "").slice(0, 200)}\nDetails: ${String(t.details || "").slice(0, 1500)}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 2000,
        system,
        messages: [{ role: "user", content: user }],
        output_config: {
          effort: "low",
          format: {
            type: "json_schema",
            schema: {
              type: "object",
              properties: {
                place_id: { type: "string", enum: [...places.map(p => p.id), "none"] },
                confidence: { type: "string", enum: ["high", "low", "none"] },
                reason: { type: "string" },
              },
              required: ["place_id", "confidence", "reason"],
              additionalProperties: false,
            },
          },
        },
      }),
    });
    if (!res.ok) { console.error("[map-place] API error:", res.status, (await res.text()).slice(0, 200)); return null; }
    const data: any = await res.json();
    if (data?.stop_reason === "refusal") return null;
    const text = (data?.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    const out = JSON.parse(text || "{}");
    const known = places.some(p => p.id === out.place_id);
    if (!known || out.confidence === "none") {
      return { place_id: null, confidence: "none", source: "ai", reason: String(out.reason || "").slice(0, 300) };
    }
    return {
      place_id: out.place_id,
      confidence: out.confidence === "high" ? "high" : "low",
      source: "ai",
      reason: String(out.reason || "").slice(0, 300),
    };
  } catch (e: any) {
    console.error("[map-place] failed:", e?.name === "AbortError" ? "timed out" : e?.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Works out the place for one ticket and saves it. Returns false if it couldn't decide (try again later). */
export async function placeTicket(supabase: any, t: TicketLike, places?: ParkPlace[], timeoutMs?: number): Promise<boolean> {
  const list = places || await loadPlaces(supabase);
  const location = String(t.location || "").trim();

  let placement: Placement | null = null;
  const hit = matchByAlias(location, list);
  if (hit) placement = { place_id: hit.id, confidence: "high", source: "match", reason: "Matched a known name" };
  else placement = await aiPickPlace(t, list, timeoutMs);
  if (!placement) {
    // map_placed_at already records the attempt, so the catch-up waits before trying again.
    return false;
  }

  const place = placement.place_id ? list.find(p => p.id === placement!.place_id) || null : null;
  const { error } = await supabase
    .from("tickets")
    .update({
      map_place_id: place?.id ?? null,
      map_lat: place && !place.off_map ? place.lat : null,
      map_lon: place && !place.off_map ? place.lon : null,
      map_confidence: place ? placement.confidence : "none",
      map_source: placement.source,
      map_input: location,
      map_placed_at: new Date().toISOString(),
    })
    .eq("id", t.id)
    .or("map_source.is.null,map_source.neq.admin"); // never overwrite an admin's choice
  if (error) { console.error("[map-place] save failed:", error.message); return false; }
  return true;
}

// ── Running it without slowing anything down ─────────────────────────────────
// Ticket creation and the dashboard only *queue* a placement: they call the
// map-place-background function (Netlify answers 202 at once) and carry on.

function signature(id: string): string {
  return crypto.createHash("sha256").update(`map-place:${id}:${process.env.SUPABASE_SERVICE_ROLE_KEY || ""}`).digest("hex");
}
export function validSignature(id: string, sig: string): boolean {
  return !!id && !!sig && sig === signature(id);
}

/** The site's own address, taken from the incoming request (works on deploy previews too). */
export function siteBase(event: any): string {
  const h = event?.headers || {};
  const host = h["x-forwarded-host"] || h.host;
  if (host) return `${h["x-forwarded-proto"] || "https"}://${host}`;
  return (process.env.SITE_BASE_URL || "https://www.swoems.com").replace(/\/$/, "");
}

/** Queue one ticket for placement. Never throws; waits at most ~2.5 s. */
export async function queuePlacement(event: any, ticketId: string): Promise<void> {
  if (!ticketId) return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2_500);
  try {
    await fetch(`${siteBase(event)}/.netlify/functions/map-place-background`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: ticketId, sig: signature(ticketId) }),
    });
  } catch (e: any) {
    console.error("[map-place] queue failed:", e?.name === "AbortError" ? "timed out" : e?.message);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Catch-up for the dashboard feed: queues a few open tickets that have never been placed
 * (older tickets, or ones whose first try failed). A failed try waits 30 minutes before the next.
 */
export async function queueUnplacedTickets(event: any, supabase: any, limit = 3): Promise<void> {
  try {
    const { data, error } = await supabase
      .from("tickets")
      .select("id")
      .eq("status", "open")
      .is("map_input", null)
      .or(`map_placed_at.is.null,map_placed_at.lt.${new Date(Date.now() - 30 * 60_000).toISOString()}`)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data?.length) return;
    await Promise.all(data.map((t: any) => queuePlacement(event, t.id)));
  } catch (e: any) {
    console.error("[map-place] catch-up skipped:", e?.message);
  }
}

/**
 * Marks a ticket as being placed, so two dashboards don't place it twice.
 * Returns the ticket if this caller got it, null if it's already placed, admin-set, or in progress.
 */
export async function claimForPlacement(supabase: any, id: string): Promise<TicketLike | null> {
  const recent = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase
    .from("tickets")
    .update({ map_placed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "open")
    .is("map_input", null)
    .or(`map_placed_at.is.null,map_placed_at.lt.${recent}`)
    .select("id, title, location, details")
    .maybeSingle();
  return data || null;
}
