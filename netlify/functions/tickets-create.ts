import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { postGroupMe } from "./_groupme";
import { queueSkillRating } from "./_skills";
import { queuePlacement } from "./_map-place";

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const session = await requireSession(event);
    if (!session) return unauthorized();

    const body = event.body ? JSON.parse(event.body) : {};
    const title = String(body.title || "").trim();
    const location = String(body.location || "").trim();
    const details = String(body.details || "").trim();
    const tag = String(body.tag || "").trim();
    const sla_minutes = body.sla_minutes ? Number(body.sla_minutes) : 60;
    // assigned_to: null | uuid (specific EMS) | "show_tech" (group)
    const assigned_to_raw = body.assigned_to || null;
    const assign_to_show_tech = assigned_to_raw === "show_tech";
    const assigned_to = assign_to_show_tech ? null : (assigned_to_raw || null);

    if (!title) return badRequest("Title required");
    if (!location) return badRequest("Location required");
    if (!details) return badRequest("Details required");
    if (!Number.isFinite(sla_minutes) || sla_minutes <= 0 || sla_minutes > 365 * 24 * 60) {
      return badRequest("Invalid SLA minutes");
    }

    const created_at = new Date().toISOString();
    const sla_due_at = new Date(Date.now() + sla_minutes * 60 * 1000).toISOString();

    const supabase = supabaseAdmin();
    const { data, error } = await supabase
      .from("tickets")
      .insert({
        title, location, details,
        tag: tag || null,
        status: "open",
        created_by: session.employee.id,
        created_at, sla_minutes, sla_due_at,
        assigned_to,
        assigned_to_show_tech: assign_to_show_tech,
      })
      .select("id, title, location, tag, created_at, sla_due_at")
      .single();

    if (error) return json({ ok: false, error: error.message }, 500);

    // Hidden skill rating for shift dealing (admin-only, runs in the background).
    await queueSkillRating({ kind: "ticket", id: data.id });
    // Park map: work out where this goes in the background (doesn't delay the ticket).
    await queuePlacement(event, data.id);

    try {
      const base = (process.env.SITE_BASE_URL || "").replace(/\/$/, "");
      const link = base ? `${base}/tickets/${data.id}` : "";
      const tagLabel = tag ? ` [${tag}]` : "";
      const lines = [
        `🔧 New Work Order${tagLabel}`,
        `📌 ${title}`,
        `📍 ${location}`,
        `👤 Logged by ${session.employee.name}`,
        ...(link ? [`🔗 ${link}`] : []),
      ];
      await postGroupMe(lines.join("\n"));
    } catch {}

    return json({ ok: true, ticket: data });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
