/**
 * Quotes on a work order — a ticket or a project (EMS + Admin only; Show Techs get 403).
 * Every request names the work order with ticket_id OR project_id.
 *
 * GET  /api/ticket-quotes?ticket_id=…  (or ?project_id=…)
 *      → { quotes: [...with a 1-hour view link], approvers: [{ name }], missing_approvers }
 * POST /api/ticket-quotes { action: "upload_url", ticket_id|project_id, file_name, size }
 *      → { upload_url, storage_path }   (client PUTs the PDF straight to private storage)
 * POST /api/ticket-quotes { action: "send", ticket_id|project_id, storage_path, file_name, note? }
 *      → checks the upload is a PDF, emails it to leadership (CC all EMS), schedules the 2-week follow-up,
 *        adds a staff-only note to the work order history.
 * POST /api/ticket-quotes { action: "po_received", quote_id, received: true|false }
 *      → ticks / unticks "PO response received". Ticked = no more follow-ups. Unticked = follow-ups resume.
 * POST /api/ticket-quotes { action: "after_close", quote_id, enabled: true|false }
 *      → keep following up even after the work order is closed (off by default).
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import {
  addHistoryNote, downloadQuote, getApprovers, getWork, isClosedStatus, looksLikePdf, MAX_QUOTE_BYTES, nextFollowUpAt,
  QUOTE_BUCKET, safePdfName, sendQuoteEmail, type WorkKind,
} from "./_quotes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUOTE_COLS = "id, ticket_id, project_id, file_name, storage_path, file_size, note, uploaded_by, created_at, sent_to, sent_cc, first_sent_at, last_sent_at, next_follow_up_at, follow_up_count, last_error, po_received_at, po_received_by, follow_up_after_close";

/** Which work order a request is about: { kind, id } or null. */
function target(src: any): { kind: WorkKind; id: string } | null {
  const t = String(src?.ticket_id || "").trim();
  const p = String(src?.project_id || "").trim();
  if (t && !p && UUID.test(t)) return { kind: "ticket", id: t };
  if (p && !t && UUID.test(p)) return { kind: "project", id: p };
  return null;
}
const rowWork = (r: any) => (r.ticket_id ? { kind: "ticket" as WorkKind, id: r.ticket_id } : { kind: "project" as WorkKind, id: r.project_id });

async function names(supabase: any, ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter(Boolean) as string[])];
  const out = new Map<string, string>();
  if (!list.length) return out;
  const { data } = await supabase.from("employees").select("id, name").in("id", list);
  for (const e of data || []) out.set(e.id, e.name);
  return out;
}

async function shape(supabase: any, rows: any[], workClosed: boolean) {
  const who = await names(supabase, rows.flatMap(r => [r.uploaded_by, r.po_received_by]));
  const paths = rows.map(r => r.storage_path);
  const links = new Map<string, string>();
  if (paths.length) {
    const { data } = await supabase.storage.from(QUOTE_BUCKET).createSignedUrls(paths, 3600);
    for (const s of data || []) if (s?.path && s?.signedUrl) links.set(s.path, s.signedUrl);
  }
  return rows.map(r => {
    const paused = workClosed && !r.follow_up_after_close;
    return {
      id: r.id, ticket_id: r.ticket_id, project_id: r.project_id, file_name: r.file_name, file_size: r.file_size, note: r.note,
      created_at: r.created_at, uploaded_by_name: who.get(r.uploaded_by) || null,
      sent_to: r.sent_to, sent_cc_count: (r.sent_cc || []).length,
      first_sent_at: r.first_sent_at, last_sent_at: r.last_sent_at,
      next_follow_up_at: r.po_received_at || paused ? null : r.next_follow_up_at,
      follow_up_count: r.follow_up_count, last_error: r.last_error,
      po_received_at: r.po_received_at, po_received_by_name: who.get(r.po_received_by) || null,
      follow_up_after_close: !!r.follow_up_after_close, paused_closed: paused && !r.po_received_at,
      view_url: links.get(r.storage_path) || null,
    };
  });
}

async function shapeOne(supabase: any, row: any) {
  const w = rowWork(row);
  const work = await getWork(supabase, w.kind, w.id);
  return (await shape(supabase, [row], isClosedStatus(work?.status)))[0];
}

/** Next follow-up when follow-ups resume: 2 weeks after the last send, or tomorrow morning if that's already past. */
function resumeAt(lastSentAt: string | null, now: Date): string {
  const due = nextFollowUpAt(new Date(lastSentAt || now));
  return new Date(due) > now ? due : nextFollowUpAt(new Date(now.getTime() - 13 * 86400000));
}

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const me = session.employee;
    if (me.role !== "ems" && me.role !== "admin") return json({ ok: false, error: "Quotes are for EMS and admins" }, 403);
    const supabase = supabaseAdmin();

    if (event.httpMethod === "GET") {
      const w = target(event.queryStringParameters);
      if (!w) return badRequest("ticket_id or project_id required");
      const col = w.kind === "ticket" ? "ticket_id" : "project_id";
      const [{ data, error }, appr, work] = await Promise.all([
        supabase.from("ticket_quotes").select(QUOTE_COLS).eq(col, w.id).order("created_at", { ascending: true }),
        getApprovers(supabase),
        getWork(supabase, w.kind, w.id),
      ]);
      if (error) return json({ ok: true, available: false, quotes: [], approvers: [], missing_approvers: [] }); // table not created yet
      return json({
        ok: true, available: true,
        quotes: await shape(supabase, data || [], isClosedStatus(work?.status)),
        approvers: appr.approvers.map(a => ({ name: a.name })),
        missing_approvers: appr.missing,
      });
    }

    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    let body: any = {};
    try { body = event.body ? JSON.parse(event.body) : {}; } catch { return badRequest("Bad JSON"); }
    const action = String(body.action || "");

    // ── 1. Signed upload link ─────────────────────────────────────────────
    if (action === "upload_url") {
      const w = target(body);
      if (!w) return badRequest("ticket_id or project_id required");
      const rawName = String(body.file_name || "");
      if (rawName && !/\.pdf$/i.test(rawName)) return badRequest("Quotes must be PDF files");
      const size = Number(body.size || 0);
      if (size > MAX_QUOTE_BYTES) return badRequest("That PDF is over 15 MB. Please attach a smaller file.");
      if (!(await getWork(supabase, w.kind, w.id))) return json({ ok: false, error: "Work order not found" }, 404);

      const storage_path = `${w.id}/${Date.now()}-${safePdfName(rawName).replace(/ /g, "_")}`;
      const { data, error } = await supabase.storage.from(QUOTE_BUCKET).createSignedUploadUrl(storage_path, { upsert: false });
      if (error || !data) return json({ ok: false, error: error?.message || "Couldn't create upload link" }, 500);
      return json({ ok: true, upload_url: data.signedUrl, storage_path });
    }

    // ── 2. Send to leadership ─────────────────────────────────────────────
    if (action === "send") {
      const w = target(body);
      if (!w) return badRequest("ticket_id or project_id required");
      const storagePath = String(body.storage_path || "").trim();
      if (!storagePath.startsWith(`${w.id}/`) || storagePath.includes("..")) return badRequest("Bad storage_path");
      const fileName = safePdfName(String(body.file_name || ""));
      const note = String(body.note || "").trim().slice(0, 2000) || null;

      const work = await getWork(supabase, w.kind, w.id);
      if (!work) return json({ ok: false, error: "Work order not found" }, 404);

      const { data: dup } = await supabase.from("ticket_quotes").select("id").eq("storage_path", storagePath).maybeSingle();
      if (dup) return json({ ok: false, error: "This quote was already sent" }, 409);

      const pdf = await downloadQuote(supabase, storagePath);
      if (!pdf) return badRequest("Upload not found. Please attach the PDF again.");
      if (pdf.length > MAX_QUOTE_BYTES) { await supabase.storage.from(QUOTE_BUCKET).remove([storagePath]); return badRequest("That PDF is over 15 MB."); }
      if (!looksLikePdf(pdf)) { await supabase.storage.from(QUOTE_BUCKET).remove([storagePath]); return badRequest("That file isn't a PDF."); }

      const { data: row, error: insErr } = await supabase.from("ticket_quotes").insert({
        ...(w.kind === "ticket" ? { ticket_id: w.id } : { project_id: w.id }),
        file_name: fileName, storage_path: storagePath, file_size: pdf.length, note, uploaded_by: me.id,
      }).select(QUOTE_COLS).single();
      if (insErr || !row) return json({ ok: false, error: insErr?.message || "Couldn't save the quote" }, 500);

      const res = await sendQuoteEmail(supabase, {
        quote: row, ticket: work, sentBy: { name: me.name, email: me.email }, followUp: false, pdf,
      });
      if (!res.ok) {
        // Nothing went out: remove the row and the file so they can simply try again.
        await supabase.from("ticket_quotes").delete().eq("id", row.id);
        await supabase.storage.from(QUOTE_BUCKET).remove([storagePath]);
        return json({ ok: false, error: `Quote not sent: ${res.error}` }, 502);
      }

      const now = new Date();
      const { data: updated } = await supabase.from("ticket_quotes").update({
        sent_to: res.to, sent_cc: res.cc, first_sent_at: now.toISOString(), last_sent_at: now.toISOString(),
        next_follow_up_at: nextFollowUpAt(now), last_error: null,
      }).eq("id", row.id).select(QUOTE_COLS).single();

      const { approvers } = await getApprovers(supabase);
      await addHistoryNote(supabase, w, me.id,
        `📄 Quote sent for PO approval: ${fileName}\nTo ${approvers.map(a => a.name).join(" and ")}, CC ${res.cc.length} EMS.${note ? `\nNote: ${note}` : ""}\nFollow-ups go out every 2 weeks until "PO response received" is ticked or the work order is closed.`);
      if (w.kind === "ticket") await supabase.from("tickets").update({ updated_at: now.toISOString() }).eq("id", w.id);

      return json({ ok: true, quote: (await shape(supabase, [updated || row], isClosedStatus(work.status)))[0] });
    }

    // ── 3. PO response received (stops follow-ups) ────────────────────────
    if (action === "po_received") {
      const quoteId = String(body.quote_id || "").trim();
      if (!UUID.test(quoteId)) return badRequest("quote_id required");
      const received = body.received !== false;
      const { data: q } = await supabase.from("ticket_quotes").select(QUOTE_COLS).eq("id", quoteId).maybeSingle();
      if (!q) return json({ ok: false, error: "Quote not found" }, 404);

      const now = new Date();
      const patch: any = received
        ? { po_received_at: q.po_received_at || now.toISOString(), po_received_by: q.po_received_at ? q.po_received_by : me.id }
        : { po_received_at: null, po_received_by: null, next_follow_up_at: resumeAt(q.last_sent_at, now) };
      const { data: updated, error } = await supabase.from("ticket_quotes").update(patch).eq("id", quoteId).select(QUOTE_COLS).single();
      if (error || !updated) return json({ ok: false, error: error?.message || "Couldn't update" }, 500);

      if (received !== !!q.po_received_at) {
        await addHistoryNote(supabase, rowWork(q), me.id, received
          ? `✅ PO response received for quote ${q.file_name}. Follow-ups stopped.`
          : `↩ PO response unticked for quote ${q.file_name}. Follow-ups resume every 2 weeks.`);
      }
      return json({ ok: true, quote: await shapeOne(supabase, updated) });
    }

    // ── 4. Keep following up after the work order is closed (off by default) ──
    if (action === "after_close") {
      const quoteId = String(body.quote_id || "").trim();
      if (!UUID.test(quoteId)) return badRequest("quote_id required");
      const enabled = body.enabled === true;
      const { data: q } = await supabase.from("ticket_quotes").select(QUOTE_COLS).eq("id", quoteId).maybeSingle();
      if (!q) return json({ ok: false, error: "Quote not found" }, 404);
      const patch: any = { follow_up_after_close: enabled };
      // A paused quote whose date already passed gets its next follow-up tomorrow morning, not straight away.
      if (enabled && !q.po_received_at) patch.next_follow_up_at = resumeAt(q.last_sent_at, new Date());
      const { data: updated, error } = await supabase.from("ticket_quotes").update(patch).eq("id", quoteId).select(QUOTE_COLS).single();
      if (error || !updated) return json({ ok: false, error: error?.message || "Couldn't update" }, 500);
      if (enabled !== !!q.follow_up_after_close) {
        await addHistoryNote(supabase, rowWork(q), me.id, enabled
          ? `⏰ Quote ${q.file_name} will keep following up even after this work order is closed.`
          : `⏸ Quote ${q.file_name} won't be followed up once this work order is closed.`);
      }
      return json({ ok: true, quote: await shapeOne(supabase, updated) });
    }

    return badRequest("Unknown action");
  } catch (e: any) {
    console.error("[ticket-quotes]", e?.message);
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
