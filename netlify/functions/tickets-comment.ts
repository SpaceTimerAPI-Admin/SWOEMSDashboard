import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { getRequester, sendToRequester, updateEmail } from "./_requester";

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const session = await requireSession(event);
    if (!session) return unauthorized();

    const body = event.body ? JSON.parse(event.body) : {};
    const ticket_id = String(body.ticket_id || body.ticketId || body.ticket_ID || body.id || "").trim();
    const comment = String(body.comment || "").trim();
    const photo_keys: string[] = Array.isArray(body.photo_keys) ? body.photo_keys.map((x: any) => String(x)).filter(Boolean) : [];

    if (!ticket_id) return badRequest("ticket_id required");
    if (!comment && photo_keys.length === 0) return badRequest("comment required");

    const finalComment = comment || `Added ${photo_keys.length} photo${photo_keys.length === 1 ? "" : "s"}.`;
    // Internal = never emailed to an email requester or shown on their status page.
    const internal = body.internal === true;

    const supabase = supabaseAdmin();

    const { data, error } = await supabase
      .from("ticket_comments")
      .insert({
        ticket_id,
        employee_id: session.employee.id,
        comment: finalComment,
        status_change: null,
        ...(internal ? { is_internal: true } : {}),
      })
      .select("id, created_at")
      .single();

    if (error) return json({ ok: false, error: error.message }, 500);

    // Reset SLA to 2 days from now and record updated_at on every comment/update
    const now = new Date();
    const sla_due_at = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString();
    await supabase
      .from("tickets")
      .update({ updated_at: now.toISOString(), sla_due_at, sla_minutes: 2880 })
      .eq("id", ticket_id);

    // no GroupMe on every comment (spam) - can change later

    // Email requests: send the requester this update (not internal notes, not photo-only adds).
    if (!internal && comment) {
      try {
        const r = await getRequester(supabase, ticket_id);
        if (r?.requester_email) {
          const { data: t } = await supabase.from("tickets").select("title").eq("id", ticket_id).maybeSingle();
          const msg = updateEmail({
            name: r.requester_name, subject: r.original_subject || t?.title || "Your request",
            update: comment, by: session.employee.name, ticketId: ticket_id, token: r.public_token,
          });
          await sendToRequester(supabase, r, msg);
        }
      } catch (e: any) {
        console.error("[tickets-comment] requester email failed:", e?.message);
      }
    }

    return json({ ok: true, comment: data });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
