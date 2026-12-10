import type { Handler } from "@netlify/functions";
import bcrypt from "bcryptjs";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    if ((session.employee as any).role !== "admin") return json({ ok: false, error: "Forbidden" }, 403);

    const body = event.body ? JSON.parse(event.body) : {};
    const id = String(body.id || "").trim();
    if (!id) return badRequest("id required");

    const updates: any = {};
    if (body.name) updates.name = String(body.name).trim();
    if (body.email) updates.email = String(body.email).trim().toLowerCase();
    if (body.role && ["admin","ems","show_tech"].includes(body.role)) updates.role = body.role;
    if (typeof body.is_active === "boolean") updates.is_active = body.is_active;
    // Email alert preferences — each is an explicit boolean toggle
    if (typeof body.email_overdue_alert === "boolean") updates.email_overdue_alert = body.email_overdue_alert;
    if (typeof body.email_assigned_recap === "boolean") updates.email_assigned_recap = body.email_assigned_recap;
    if (typeof body.email_weekly_summary === "boolean") updates.email_weekly_summary = body.email_weekly_summary;
    if (typeof body.email_assignment_notify === "boolean") updates.email_assignment_notify = body.email_assignment_notify;
    if (typeof body.email_sound_recap === "boolean") updates.email_sound_recap = body.email_sound_recap;
    if (typeof body.email_lighting_recap === "boolean") updates.email_lighting_recap = body.email_lighting_recap;
    // Allow admin to update user preferences (e.g. clear background image)
    if (body.preferences !== undefined && typeof body.preferences === "object") {
      updates.preferences = body.preferences;
    }
    if (body.pin) {
      if (!/^\d{4}$/.test(body.pin)) return badRequest("PIN must be 4 digits");
      updates.pin_hash = await bcrypt.hash(body.pin, 10);
    }

    // An admin can't lock themselves out: no self-deactivation and no dropping their own admin role
    const selfId = (session.employee as any).id;
    if (id === selfId) {
      if (updates.is_active === false) return badRequest("You can't deactivate your own account");
      if (updates.role && updates.role !== "admin") return badRequest("You can't remove your own admin role");
    }

    if (Object.keys(updates).length === 0) return badRequest("Nothing to update");

    const supabase = supabaseAdmin();
    const { data, error } = await supabase
      .from("employees")
      .update(updates)
      .eq("id", id)
      .select("id, employee_id, name, email, role, is_active")
      .single();

    if (error) return json({ ok: false, error: error.message }, 500);
    return json({ ok: true, employee: data });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
