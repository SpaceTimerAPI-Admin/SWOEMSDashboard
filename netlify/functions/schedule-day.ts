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
import { addDaysIso, easternToIso, easternToday } from "./_schedule-parse";

const ENTRY_COLS = "id, upload_id, work_date, kind, person_name, person_key, is_unassigned, employee_id, start_at, end_at, start_label, end_label, role, flags, status_text, sort_no";

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "GET") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    if ((session.employee as any).role === "show_tech") return json({ ok: false, error: "Forbidden" }, 403);

    const today = easternToday();
    const date = String(event.queryStringParameters?.date || today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest("date must be YYYY-MM-DD");
    const yesterday = addDaysIso(date, -1);

    const supabase = supabaseAdmin();
    const { data: uploads, error } = await supabase
      .from("schedule_pdf_uploads")
      .select("id, week_start, week_end, file_name, uploaded_at, uploaded_by, valid_as_of, stage, activated_at")
      .eq("status", "active")
      .order("activated_at", { ascending: false });
    if (error) return json({ ok: false, error: error.message }, 500);
    const live = uploads || [];
    const pick = (d: string) => live.find((u: any) => u.week_start <= d && u.week_end >= d) || null;
    const uDay = pick(date);
    const uPrev = pick(yesterday);

    async function entriesFor(u: any, d: string) {
      if (!u) return [];
      const { data, error: e } = await supabase.from("schedule_pdf_entries").select(ENTRY_COLS)
        .eq("upload_id", u.id).eq("work_date", d).order("sort_no");
      if (e) throw new Error(e.message);
      return data || [];
    }
    const [dayRows, prevRows] = await Promise.all([entriesFor(uDay, date), entriesFor(uPrev, yesterday)]);

    const byStart = (a: any, b: any) =>
      (a.start_at || "").localeCompare(b.start_at || "") || Number(a.is_unassigned) - Number(b.is_unassigned) ||
      (a.person_name || "").localeCompare(b.person_name || "") || a.sort_no - b.sort_no;
    const shifts = dayRows.filter((r: any) => r.kind === "shift").sort(byStart);
    // Shifts from the day before that end after this day's midnight (e.g. 3:00 PM - 2:00 AM).
    const midnight = new Date(easternToIso(date, 0)).getTime();
    const overnight = prevRows
      .filter((r: any) => r.kind === "shift" && r.end_at && new Date(r.end_at).getTime() > midnight)
      .sort(byStart);
    const off = dayRows.filter((r: any) => r.kind !== "shift").sort((a: any, b: any) => (a.person_name || "").localeCompare(b.person_name || ""));

    let upload: any = null;
    if (uDay) {
      let by: string | null = null;
      if (uDay.uploaded_by) {
        const { data: emp } = await supabase.from("employees").select("name").eq("id", uDay.uploaded_by).maybeSingle();
        by = emp?.name || null;
      }
      upload = { id: uDay.id, week_start: uDay.week_start, week_end: uDay.week_end, file_name: uDay.file_name, uploaded_at: uDay.uploaded_at, uploaded_by_name: by, valid_as_of: uDay.valid_as_of, stage: uDay.stage };
    }
    const range = live.length
      ? { first: live.reduce((m: string, u: any) => (u.week_start < m ? u.week_start : m), live[0].week_start), last: live.reduce((m: string, u: any) => (u.week_end > m ? u.week_end : m), live[0].week_end) }
      : null;

    return json({ ok: true, date, today, now: new Date().toISOString(), shifts, overnight, off, upload, range, me: session.employee.id });
  } catch (e: any) {
    console.error("[schedule-day]", e?.message || e);
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
