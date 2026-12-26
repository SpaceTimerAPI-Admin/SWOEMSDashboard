/**
 * Who's on shift, from the weekly schedule PDF an admin uploaded (EMS + admin; show techs get 403).
 *
 * GET /api/schedule-day?date=YYYY-MM-DD   (date defaults to today in Eastern time)
 *   → {
 *       date, today, now,
 *       shifts:    that day's shifts, earliest first (open shifts included, marked is_unassigned)
 *       overnight: shifts from the day before that run past midnight into this day
 *       off:       people marked Off / PTO / other notes that day
 *       upload:    which PDF the day came from (or null when no schedule covers the day)
 *       range:     first and last day any live schedule covers, for the day arrows
 *       me:        the signed-in person's account id
 *     }
 * Only the newest live upload that covers a day is used for that day.
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { easternToday } from "./_schedule-parse";
import { loadScheduleDay } from "./_schedule-read";

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "GET") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    if ((session.employee as any).role === "show_tech") return json({ ok: false, error: "Forbidden" }, 403);

    const today = easternToday();
    const date = String(event.queryStringParameters?.date || today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest("date must be YYYY-MM-DD");
    const supabase = supabaseAdmin();
    const { upload: uDay, shifts, overnight, off, range } = await loadScheduleDay(supabase, date);

    let upload: any = null;
    if (uDay) {
      let by: string | null = null;
      if (uDay.uploaded_by) {
        const { data: emp } = await supabase.from("employees").select("name").eq("id", uDay.uploaded_by).maybeSingle();
        by = emp?.name || null;
      }
      upload = { id: uDay.id, week_start: uDay.week_start, week_end: uDay.week_end, file_name: uDay.file_name, uploaded_at: uDay.uploaded_at, uploaded_by_name: by, valid_as_of: uDay.valid_as_of, stage: uDay.stage };
    }
    return json({ ok: true, date, today, now: new Date().toISOString(), shifts, overnight, off, upload, range, me: session.employee.id });
  } catch (e: any) {
    console.error("[schedule-day]", e?.message || e);
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
