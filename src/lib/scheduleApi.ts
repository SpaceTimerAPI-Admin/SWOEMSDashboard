// Weekly schedule read from the schedule PDF (see netlify/functions/_schedule-parse.ts).
import { getToken } from "./auth";

export type Issue = { level: "error" | "warning" | "info"; code: string; message: string; page?: number; person?: string };
export type ParsedEntry = {
  person_key: string; work_date: string; kind: "shift" | "off" | "pto" | "other";
  start_label: string | null; end_label: string | null; start_min: number | null; end_min: number | null;
  role: string | null; flags: string[]; status_text: string | null; page: number; row: number; sort: number;
};
export type ParsedPerson = {
  key: string; raw: string; display: string; first: string; last: string; is_unassigned: boolean;
  stated_hours: number | null; type: string | null; counted_hours: number; hours_check: "ok" | "pto" | "mismatch" | "na";
  shift_count: number; extra_rows: number; pages: number[];
};
export type ParseResult = {
  ok: boolean; title: string | null; stage: string | null; valid_as_of: string | null; page_count: number;
  week: { start: string; end: string; dates: string[]; days: string[] } | null;
  people: ParsedPerson[]; entries: ParsedEntry[]; issues: Issue[];
};
export type Match = {
  person_key: string; employee_id: string | null; employee_name: string | null;
  how: "saved" | "exact" | "suggested" | "ambiguous" | "none" | "open"; candidates: { id: string; name: string }[];
};
export type ExistingUpload = { id: string; week_start: string; week_end: string; file_name: string | null; uploaded_at: string; uploaded_by_name: string | null; shift_count: number };
export type Preview = {
  sha256: string; file_name: string; parsed: ParseResult; matches: Match[]; existing: ExistingUpload[];
  employees: { id: string; name: string; role: string | null }[];
};
export type UploadRow = {
  id: string; week_start: string; week_end: string; status: "active" | "replaced" | "removed"; file_name: string | null;
  uploaded_at: string; uploaded_by_name: string | null; shift_count: number; people_count: number | null;
  valid_as_of: string | null; stage: string | null; warning_count: number;
};
export type ScheduleEntry = {
  id: string; upload_id: string; work_date: string; kind: "shift" | "off" | "pto" | "other";
  person_name: string; person_key: string; is_unassigned: boolean; employee_id: string | null;
  start_at: string | null; end_at: string | null; start_label: string | null; end_label: string | null;
  role: string | null; flags: string[]; status_text: string | null;
};
export type ScheduleDay = {
  date: string; today: string; now: string;
  shifts: ScheduleEntry[]; overnight: ScheduleEntry[]; off: ScheduleEntry[];
  upload: { id: string; week_start: string; week_end: string; file_name: string | null; uploaded_at: string; uploaded_by_name: string | null; valid_as_of: string | null; stage: string | null } | null;
  range: { first: string; last: string } | null;
  me: string;
};

type Res<T> = { ok: true; data: T } | { ok: false; error: string; status?: number; body?: any };

async function call<T>(path: string, method = "GET", body?: unknown): Promise<Res<T>> {
  try {
    const token = getToken();
    const res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j?.ok === false) return { ok: false, error: j?.error || `Request failed (${res.status})`, status: res.status, body: j };
    return { ok: true, data: j as T };
  } catch (e: any) {
    return { ok: false, error: e?.message || "Network error" };
  }
}

export const getScheduleDay = (date?: string) =>
  call<ScheduleDay>(`/api/schedule-day${date ? `?date=${encodeURIComponent(date)}` : ""}`);

export const previewSchedulePdf = (pdf_base64: string, file_name: string) =>
  call<Preview>("/api/schedule-pdf", "POST", { action: "preview", pdf_base64, file_name });

export const saveSchedulePdf = (input: { pdf_base64: string; file_name: string; sha256: string; links: Record<string, string | null>; replace: boolean }) =>
  call<{ id: string; week: { start: string; end: string }; shift_count: number; replaced: number; linked: number }>(
    "/api/schedule-pdf", "POST", { action: "save", ...input });

export const listSchedulePdfs = () => call<{ uploads: UploadRow[] }>("/api/schedule-pdf", "POST", { action: "list" });
export const openSchedulePdf = (id: string) => call<{ url: string }>("/api/schedule-pdf", "POST", { action: "original", id });
export const removeSchedulePdf = (id: string) => call<{}>("/api/schedule-pdf", "POST", { action: "remove", id });

/** Reads a File into base64 (no data: prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error || new Error("Couldn't read the file"));
    r.readAsDataURL(file);
  });
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-31" -> "Thu, Dec 31" (no time zone involved). */
export function fmtDay(iso: string, withDow = true) {
  const [y, m, d] = iso.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${withDow ? DOW[dow] + ", " : ""}${MON[m - 1]} ${d}`;
}
export function addDays(iso: string, n: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}
