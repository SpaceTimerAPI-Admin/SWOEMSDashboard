/**
 * Admin: the weekly schedule PDF (admins only).
 *
 * POST /api/schedule-pdf { action: "preview", pdf_base64, file_name }
 *      → reads the PDF and returns what was read (people, shifts, warnings, account matches).
 *        Nothing is saved.
 * POST /api/schedule-pdf { action: "save", pdf_base64, file_name, sha256, links, replace }
 *      → reads the same PDF again on the server (sha256 must match the preview), refuses it if it has
 *        errors, keeps the PDF, saves every shift and makes this week's schedule live.
 *        links: { [name as printed]: employee_id | null } — the admin's account choices from the preview.
 *        replace: true is needed when a schedule for any of the same days is already live.
 * POST /api/schedule-pdf { action: "list" }               → recent uploads
 * POST /api/schedule-pdf { action: "original", id }       → 10 minute link to the uploaded PDF
 * POST /api/schedule-pdf { action: "remove", id }         → takes an upload off the site
 */
import type { Handler } from "@netlify/functions";
import crypto from "crypto";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { extractPdfText, looksLikePdf, MAX_SCHEDULE_PDF_BYTES } from "./_schedule-pdf";
import { easternToIso, matchPeople, parseSchedule, type Employee, type ParseResult } from "./_schedule-parse";

const BUCKET = "schedule-pdfs";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decodePdf(body: any): { bytes: Uint8Array; error?: string } {
  const b64 = String(body?.pdf_base64 || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!b64) return { bytes: new Uint8Array(), error: "Choose the schedule PDF to upload." };
  if (b64.length > Math.ceil(MAX_SCHEDULE_PDF_BYTES * 1.37)) return { bytes: new Uint8Array(), error: "That file is too big for a weekly schedule (5 MB max)." };
  const bytes = new Uint8Array(Buffer.from(b64, "base64"));
  if (!looksLikePdf(bytes)) return { bytes, error: "That file isn't a PDF. Upload the schedule PDF itself, not a photo or screenshot." };
  return { bytes };
}

function safeName(name: unknown) {
  const n = String(name || "schedule.pdf").replace(/[^\w.\- ()]/g, "_").slice(0, 120);
  return /\.pdf$/i.test(n) ? n : `${n}.pdf`;
}

async function readPdf(bytes: Uint8Array): Promise<{ parsed: ParseResult | null; error?: string }> {
  try {
    const pages = await extractPdfText(bytes);
    return { parsed: parseSchedule(pages) };
  } catch (e: any) {
    const msg = String(e?.message || e);
    if (/password/i.test(msg)) return { parsed: null, error: "That PDF is password protected. Export it again without a password." };
    if (/pages\. A weekly/.test(msg)) return { parsed: null, error: msg };
    console.error("[schedule-pdf] read error:", msg);
    return { parsed: null, error: "That PDF couldn't be opened. Export the schedule again and try once more." };
  }
}

async function loadEmployees(supabase: any): Promise<Employee[]> {
  const { data, error } = await supabase.from("employees").select("id, name, role, is_active").order("name");
  if (error) throw new Error(error.message);
  return data || [];
}

async function loadSavedLinks(supabase: any, keys: string[]): Promise<Record<string, string>> {
  if (!keys.length) return {};
  const { data, error } = await supabase.from("schedule_name_links").select("person_key, employee_id").in("person_key", keys);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const r of data || []) out[r.person_key] = r.employee_id;
  return out;
}

/** Live uploads that share any day with this week. */
async function overlapping(supabase: any, start: string, end: string) {
  const { data, error } = await supabase
    .from("schedule_pdf_uploads")
    .select("id, week_start, week_end, file_name, uploaded_at, uploaded_by, shift_count")
    .eq("status", "active").lte("week_start", end).gte("week_end", start)
    .order("uploaded_at", { ascending: false });
  if (error) throw new Error(error.message);
  const ids = [...new Set((data || []).map((u: any) => u.uploaded_by).filter(Boolean))];
  const names: Record<string, string> = {};
  if (ids.length) {
    const { data: emps } = await supabase.from("employees").select("id, name").in("id", ids);
    for (const e of emps || []) names[e.id] = e.name;
  }
  return (data || []).map((u: any) => ({ ...u, uploaded_by_name: names[u.uploaded_by] || null }));
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    if ((session.employee as any).role !== "admin") return json({ ok: false, error: "Only admins can upload the schedule." }, 403);

    let body: any = {};
    try { body = JSON.parse(event.body || "{}"); } catch { return badRequest("Bad request"); }
    const action = String(body.action || "");
    const supabase = supabaseAdmin();

    if (action === "preview" || action === "save") {
      const { bytes, error: decodeError } = decodePdf(body);
      if (decodeError) return badRequest(decodeError);
      const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
      const { parsed, error: readError } = await readPdf(bytes);
      if (!parsed) return json({ ok: false, error: readError }, 422);

      const employees = await loadEmployees(supabase);
      const saved = await loadSavedLinks(supabase, parsed.people.map(p => p.key));
      const matches = matchPeople(parsed.people, employees, saved);
      const existing = parsed.week ? await overlapping(supabase, parsed.week.start, parsed.week.end) : [];

      if (action === "preview") {
        return json({
          ok: true, sha256, file_name: safeName(body.file_name), parsed, matches, existing,
          employees: employees.filter(e => e.is_active !== false).map(e => ({ id: e.id, name: e.name, role: e.role })),
        });
      }

      // ----- save -----
      if (String(body.sha256 || "") !== sha256) return json({ ok: false, error: "The file changed since the preview. Upload it again." }, 409);
      if (!parsed.ok || !parsed.week) return json({ ok: false, error: "This PDF has problems that have to be fixed first.", parsed }, 422);
      if (existing.length && body.replace !== true) {
        return json({ ok: false, error: "A schedule for some of these days is already on the site. Confirm you want to replace it.", existing }, 409);
      }

      // Final account links: the admin's choices win; otherwise only certain matches (saved or exact).
      const activeIds = new Set(employees.filter(e => e.is_active !== false).map(e => e.id));
      const choices: Record<string, unknown> = body.links && typeof body.links === "object" ? body.links : {};
      const linkOf: Record<string, string | null> = {};
      const newLinks: { person_key: string; employee_id: string }[] = [];
      const dropLinks: string[] = [];
      for (const m of matches) {
        if (m.how === "open") { linkOf[m.person_key] = null; continue; }
        if (Object.prototype.hasOwnProperty.call(choices, m.person_key)) {
          const v = choices[m.person_key];
          if (v === null || v === "") {
            linkOf[m.person_key] = null;
            if (m.how === "saved") dropLinks.push(m.person_key);
          } else if (typeof v === "string" && UUID.test(v) && activeIds.has(v)) {
            linkOf[m.person_key] = v;
            if (v !== m.employee_id || m.how !== "saved") newLinks.push({ person_key: m.person_key, employee_id: v });
          } else {
            return badRequest(`The account picked for ${m.person_key} isn't an active account.`);
          }
        } else {
          linkOf[m.person_key] = m.how === "saved" || m.how === "exact" ? m.employee_id : null;
        }
      }
      // One account can't be two different people on the schedule.
      const seen = new Map<string, string>();
      for (const [key, id] of Object.entries(linkOf)) {
        if (!id) continue;
        if (seen.has(id)) return badRequest(`${seen.get(id)} and ${key} are both linked to the same account. Pick a different account for one of them.`);
        seen.set(id, key);
      }
      const empName = new Map(employees.map(e => [e.id, e.name]));
      const personByKey = new Map(parsed.people.map(p => [p.key, p]));

      // Keep the PDF.
      const uploadId = crypto.randomUUID();
      const storagePath = `${parsed.week.start}/${uploadId}.pdf`;
      const up = await supabase.storage.from(BUCKET).upload(storagePath, Buffer.from(bytes), { contentType: "application/pdf", upsert: false });
      if (up.error) {
        console.error("[schedule-pdf] storage upload:", up.error.message);
        return json({ ok: false, error: "Couldn't store the PDF. Try again." }, 500);
      }

      const shifts = parsed.entries.filter(e => e.kind === "shift");
      const { error: upErr } = await supabase.from("schedule_pdf_uploads").insert({
        id: uploadId, week_start: parsed.week.start, week_end: parsed.week.end, status: "saving",
        file_name: safeName(body.file_name), file_sha256: sha256, file_size: bytes.length, storage_path: storagePath,
        title: parsed.title, stage: parsed.stage, valid_as_of: parsed.valid_as_of, page_count: parsed.page_count,
        shift_count: shifts.length, people_count: parsed.people.filter(p => !p.is_unassigned).length,
        issues: parsed.issues, uploaded_by: session.employee.id,
      });
      if (upErr) {
        await supabase.storage.from(BUCKET).remove([storagePath]);
        return json({ ok: false, error: upErr.message }, 500);
      }

      const rows = parsed.entries.map(e => {
        const p = personByKey.get(e.person_key)!;
        const empId = linkOf[e.person_key] || null;
        return {
          upload_id: uploadId, work_date: e.work_date, kind: e.kind,
          person_key: e.person_key, person_raw: p.raw,
          person_name: p.is_unassigned ? "Open shift" : (empId ? empName.get(empId) || p.display : p.display),
          is_unassigned: p.is_unassigned, employee_id: empId,
          start_at: e.kind === "shift" ? easternToIso(e.work_date, e.start_min!) : null,
          end_at: e.kind === "shift" ? easternToIso(e.work_date, e.end_min!) : null,
          start_label: e.start_label, end_label: e.end_label, role: e.role, flags: e.flags,
          status_text: e.status_text, page: e.page, row_no: e.row, sort_no: e.sort,
        };
      });
      const fail = async (msg: string) => {
        await supabase.from("schedule_pdf_uploads").delete().eq("id", uploadId); // entries go with it
        await supabase.storage.from(BUCKET).remove([storagePath]);
        return json({ ok: false, error: msg }, 500);
      };
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await supabase.from("schedule_pdf_entries").insert(rows.slice(i, i + 200));
        if (error) return fail(`Couldn't save the shifts: ${error.message}`);
      }
      // Read back: every row must be there before the week goes live.
      const { count, error: cntErr } = await supabase.from("schedule_pdf_entries").select("id", { count: "exact", head: true }).eq("upload_id", uploadId);
      if (cntErr || count !== rows.length) return fail("The saved shifts didn't check out, so nothing was changed. Try again.");

      // Go live, then retire the older uploads for the same days. (Readers always pick the newest live
      // upload for a day, so there's no moment with no schedule or a mixed one.)
      const now = new Date().toISOString();
      const { error: actErr } = await supabase.from("schedule_pdf_uploads").update({ status: "active", activated_at: now }).eq("id", uploadId);
      if (actErr) return fail(actErr.message);
      if (existing.length) {
        await supabase.from("schedule_pdf_uploads").update({ status: "replaced", replaced_by: uploadId })
          .in("id", existing.map((u: any) => u.id)).eq("status", "active");
      }

      // Remember the admin's account choices for next week's PDF.
      if (newLinks.length) {
        await supabase.from("schedule_name_links").upsert(
          newLinks.map(l => ({ ...l, created_by: session.employee.id, created_at: now })), { onConflict: "person_key" });
      }
      if (dropLinks.length) await supabase.from("schedule_name_links").delete().in("person_key", dropLinks);

      return json({
        ok: true, id: uploadId, week: parsed.week, shift_count: shifts.length,
        replaced: existing.length, linked: Object.values(linkOf).filter(Boolean).length,
      });
    }

    if (action === "list") {
      const { data, error } = await supabase
        .from("schedule_pdf_uploads")
        .select("id, week_start, week_end, status, file_name, uploaded_at, uploaded_by, shift_count, people_count, valid_as_of, stage, issues")
        .neq("status", "saving").order("uploaded_at", { ascending: false }).limit(20);
      if (error) return json({ ok: false, error: error.message }, 500);
      const ids = [...new Set((data || []).map((u: any) => u.uploaded_by).filter(Boolean))];
      const names: Record<string, string> = {};
      if (ids.length) {
        const { data: emps } = await supabase.from("employees").select("id, name").in("id", ids);
        for (const e of emps || []) names[e.id] = e.name;
      }
      return json({
        ok: true,
        uploads: (data || []).map((u: any) => ({
          ...u, uploaded_by_name: names[u.uploaded_by] || null,
          warning_count: Array.isArray(u.issues) ? u.issues.filter((i: any) => i?.level === "warning").length : 0,
          issues: undefined,
        })),
      });
    }

    if (action === "original" || action === "remove") {
      const id = String(body.id || "");
      if (!UUID.test(id)) return badRequest("Missing upload");
      const { data: row, error } = await supabase.from("schedule_pdf_uploads").select("id, status, storage_path, file_name").eq("id", id).maybeSingle();
      if (error) return json({ ok: false, error: error.message }, 500);
      if (!row) return json({ ok: false, error: "Upload not found" }, 404);
      if (action === "original") {
        const { data: signed, error: sErr } = await supabase.storage.from(BUCKET).createSignedUrl(row.storage_path, 600, { download: row.file_name || true });
        if (sErr || !signed) return json({ ok: false, error: "Couldn't open the PDF." }, 500);
        return json({ ok: true, url: signed.signedUrl });
      }
      if (row.status !== "active") return badRequest("Only the live schedule can be taken off.");
      const { error: rmErr } = await supabase.from("schedule_pdf_uploads")
        .update({ status: "removed", removed_at: new Date().toISOString(), removed_by: session.employee.id }).eq("id", id);
      if (rmErr) return json({ ok: false, error: rmErr.message }, 500);
      return json({ ok: true });
    }

    return badRequest("Unknown action");
  } catch (e: any) {
    console.error("[schedule-pdf]", e?.message || e);
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
