/**
 * Dashboard ticket reminder ("Did you forget to close these?").
 *
 * GET  /api/ticket-reminders  — the signed-in person's own open tickets that have been
 *                               open more than 24 hours and that they haven't been
 *                               reminded about yet.
 * POST /api/ticket-reminders  — { ids: string[] } marks those tickets as reminded, so
 *                               the pop-up never shows them to this person again.
 *
 * "Open 24 hours" is measured from the ticket's created_at.
 * Reminders are remembered per person per ticket in ticket_reminders_shown, so they
 * hold across refreshes and devices.
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { json, unauthorized } from "./_shared";

const REMINDER_AFTER_MS = 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const empId = (session as any).employee?.id as string | undefined;
    if (!empId) return unauthorized();

    const supabase = supabaseAdmin();

    if (event.httpMethod === "GET") {
      const cutoff = new Date(Date.now() - REMINDER_AFTER_MS).toISOString();
      const { data: tickets, error } = await supabase
        .from("tickets")
        .select("id, title, details, location, tag, status, created_at")
        .eq("created_by", empId)
        .eq("status", "open")
        .lte("created_at", cutoff)
        .order("created_at", { ascending: true });
      if (error) return json({ ok: false, error: error.message }, 500);
      if (!tickets?.length) return json({ ok: true, tickets: [] });

      const { data: shown, error: shownErr } = await supabase
        .from("ticket_reminders_shown")
        .select("ticket_id")
        .eq("employee_id", empId)
        .in("ticket_id", tickets.map((t: any) => t.id));
      if (shownErr) return json({ ok: false, error: shownErr.message }, 500);

      const already = new Set((shown || []).map((r: any) => String(r.ticket_id)));
      return json({ ok: true, tickets: tickets.filter((t: any) => !already.has(String(t.id))) });
    }

    if (event.httpMethod === "POST") {
      let ids: string[] = [];
      try {
        const body = event.body ? JSON.parse(event.body) : {};
        if (Array.isArray(body?.ids)) ids = body.ids.map((x: any) => String(x));
      } catch { /* bad JSON */ }
      ids = [...new Set(ids.filter((id) => UUID_RE.test(id)))].slice(0, 200);
      if (!ids.length) return json({ ok: false, error: "ids required" }, 400);

      // Only the person's own tickets can be marked.
      const { data: own, error: ownErr } = await supabase
        .from("tickets")
        .select("id")
        .eq("created_by", empId)
        .in("id", ids);
      if (ownErr) return json({ ok: false, error: ownErr.message }, 500);
      const rows = (own || []).map((t: any) => ({ employee_id: empId, ticket_id: t.id }));
      if (rows.length) {
        const { error } = await supabase
          .from("ticket_reminders_shown")
          .upsert(rows, { onConflict: "employee_id,ticket_id", ignoreDuplicates: true });
        if (error) return json({ ok: false, error: error.message }, 500);
      }
      return json({ ok: true, marked: rows.length });
    }

    return json({ ok: false, error: "Method not allowed" }, 405);
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
