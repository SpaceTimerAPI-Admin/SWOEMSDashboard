/**
 * POST /.netlify/functions/map-place-background   { id, sig }
 *
 * Netlify Background Function: answers 202 at once, then works out where an EMS work order
 * goes on the park map (see _map-place.ts) and saves it on the ticket.
 * Queued by ticket creation and by the dashboard feed; the signature stops outside callers.
 */
import type { BackgroundHandler } from "@netlify/functions";
import { supabaseAdmin } from "./_supabase";
import { claimForPlacement, placeTicket, validSignature } from "./_map-place";

export const handler: BackgroundHandler = async (event) => {
  let body: any = {};
  try { body = JSON.parse(event.body || "{}"); } catch {}
  const id = String(body.id || "").trim();
  if (!validSignature(id, String(body.sig || ""))) { console.error("[map-place-bg] bad or missing signature"); return; }

  try {
    const supabase = supabaseAdmin();
    const ticket = await claimForPlacement(supabase, id);
    if (!ticket) return; // already placed, set by an admin, closed, or another run has it
    const ok = await placeTicket(supabase, ticket, undefined, 25_000);
    if (!ok) console.error("[map-place-bg] could not place ticket", id, "— will retry later");
  } catch (e: any) {
    console.error("[map-place-bg] failed:", e?.message);
  }
};
