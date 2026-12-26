/**
 * Reads one day of the weekly schedule (from the uploaded schedule PDFs) for the site.
 * Only the newest live upload that covers a day is used for that day.
 */
import { addDaysIso, easternToIso } from "./_schedule-parse";

const ENTRY_COLS = "id, upload_id, work_date, kind, person_name, person_key, is_unassigned, employee_id, start_at, end_at, start_label, end_label, role, flags, status_text, sort_no";

export async function loadScheduleDay(supabase: any, date: string) {
  const yesterday = addDaysIso(date, -1);
  const { data: uploads, error } = await supabase
    .from("schedule_pdf_uploads")
    .select("id, week_start, week_end, file_name, uploaded_at, uploaded_by, valid_as_of, stage, activated_at")
    .eq("status", "active")
    .order("activated_at", { ascending: false });
  if (error) throw new Error(error.message);
  const live: any[] = uploads || [];
  const pick = (d: string) => live.find(u => u.week_start <= d && u.week_end >= d) || null;
  const uDay = pick(date);
  const uPrev = pick(yesterday);

  async function entriesFor(u: any, d: string): Promise<any[]> {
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
  const shifts = dayRows.filter(r => r.kind === "shift").sort(byStart);
  // Shifts from the day before that end after this day's midnight (e.g. 3:00 PM - 2:00 AM).
  const midnight = new Date(easternToIso(date, 0)).getTime();
  const overnight = prevRows.filter(r => r.kind === "shift" && r.end_at && new Date(r.end_at).getTime() > midnight).sort(byStart);
  const off = dayRows.filter(r => r.kind !== "shift").sort((a, b) => (a.person_name || "").localeCompare(b.person_name || ""));
  const range = live.length
    ? { first: live.reduce((m: string, u: any) => (u.week_start < m ? u.week_start : m), live[0].week_start), last: live.reduce((m: string, u: any) => (u.week_end > m ? u.week_end : m), live[0].week_end) }
    : null;
  return { upload: uDay, shifts, overnight, off, range };
}
