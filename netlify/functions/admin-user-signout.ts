import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";

/**
 * Admin only: signs an employee out of every device by deleting their sessions.
 * An admin can't use this on their own account (they would be signed out mid-request).
 */
export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    if ((session.employee as any).role !== "admin") return json({ ok: false, error: "Forbidden" }, 403);

    const body = event.body ? JSON.parse(event.body) : {};
    const id = String(body.id || "").trim();
    if (!id) return badRequest("id required");
    if (id === (session.employee as any).id) return badRequest("Use Log out to sign yourself out");

    const supabase = supabaseAdmin();
    const { data, error } = await supabase.from("sessions").delete().eq("employee_id", id).select("id");
    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true, signed_out: (data || []).length });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
