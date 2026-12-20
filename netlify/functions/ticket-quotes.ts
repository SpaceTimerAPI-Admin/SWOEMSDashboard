/**
 * Quotes on a work order (EMS + Admin only; Show Techs get 403).
 *
 * GET  /api/ticket-quotes?ticket_id=…
 *      → { quotes: [...with a 1-hour view link], approvers: [{ name }], missing_approvers }
 * POST /api/ticket-quotes { action: "upload_url", ticket_id, file_name, size }
 *      → { upload_url, storage_path }   (client PUTs the PDF straight to private storage)
 * POST /api/ticket-quotes { action: "send", ticket_id, storage_path, file_name, note? }
 *      → checks the upload is a PDF, emails it to leadership (CC all EMS), schedules the 2-week follow-up,
 *        adds an internal note to the work order history.
 * POST /api/ticket-quotes { action: "po_received", quote_id, received: true|false }
 *      → ticks / unticks "PO response received". Ticked = no more follow-ups. Unticked = follow-ups resume.
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import {
  downloadQuote, getApprovers, looksLikePdf, MAX_QUOTE_BYTES, nextFollowUpAt, QUOTE_BUCKET, safePdfName, sendQuoteEmail,
} from "./_quotes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUOTE_COLS = "id, ticket_id, file_name, storage_path, file_size, note, uploaded_by, created_at, sent_to, sent_cc, first_sent_at, last_sent_at, next_follow_up_at, follow_up_count, last_error, po_received_at, po_received_by";

async function names(supabase: any, ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter(Boolean) as string[])];
  const out = new Map<string, string>();
  if (!list.length) return out;
  const { data } = await supabase.from("employees").select("id, name").in("id", list);
  for (const e of data || []) out.set(e.id, e.name);
  return out;
}

async function shape(supabase: any, rows: any[]) {
  const who = await names(supabase, rows.flatMap(r => [r.uploaded_by, r.po_received_by]));
  const paths = rows.map(r => r.storage_path);
  const links = new Map<string, string>();
  if (paths.length) {
    const { data } = await supabase.storage.from(QUOTE_BUCKET).createSignedUrls(paths, 3600);
    for (const s of data || []) if (s?.path && s?.signedUrl) links.set(s.path, s.signedUrl);
  }
  return rows.map(r => ({
    id: r.id, ticket_id: r.ticket_id, file_name: r.file_name, file_size: r.file_size, note: r.note,
    created_at: r.created_at, uploaded_by_name: who.get(r.uploaded_by) || null,
    sent_to: r.sent_to, sent_cc_count: (r.sent_cc || []).length,
    first_sent_at: r.first_sent_at, last_sent_at: r.last_sent_at,
    next_follow_up_at: r.po_received_at ? null : r.next_follow_up_at,
    follow_up_count: r.follow_up_count, last_error: r.last_error,
    po_received_at: r.po_received_at, po_received_by_name: who.get(r.po_received_by) || null,
    view_url: links.get(r.storage_path) || null,
  }));
}

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const me = session.employee;
    if (me.role !== "ems" && me.role !== "admin") return json({ ok: false, error: "Quotes are for EMS and admins" }, 403);
    const supabase = supabaseAdmin();

    if (event.httpMethod === "GET") {
      const ticketId = String(event.queryStringParameters?.ticket_id || "").trim();
      if (!UUID.test(ticketId)) return badRequest("ticket_id required");
      const [{ data, error }, appr] = await Promise.all([
        supabase.from("ticket_quotes").select(QUOTE_COLS).eq("ticket_id", ticketId).order("created_at", { ascending: true }),
        getApprovers(supabase),
      ]);
      if (error) return json({ ok: true, available: false, quotes: [], approvers: [], missing_approvers: [] }); // table not created yet
      return json({
        ok: true, available: true,
        quotes: await shape(supabase, data || []),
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
      const ticketId = String(body.ticket_id || "").trim();
      if (!UUID.test(ticketId)) return badRequest("ticket_id required");
      const rawName = String(body.file_name || "");
      if (rawName && !/\.pdf$/i.test(rawName)) return badRequest("Quotes must be PDF files");
      const size = Number(body.size || 0);
      if (size > MAX_QUOTE_BYTES) return badRequest("That PDF is over 15 MB. Please attach a smaller file.");
      const { data: t } = await supabase.from("tickets").select("id").eq("id", ticketId).maybeSingle();
      if (!t) return json({ ok: false, error: "Work order not found" }, 404);

      const storage_path = `${ticketId}/${Date.now()}-${safePdfName(rawName).replace(/ /g, "_")}`;
      const { data, error } = await supabase.storage.from(QUOTE_BUCKET).createSignedUploadUrl(storage_path, { upsert: false });
      if (error || !data) return json({ ok: false, error: error?.message || "Couldn't create upload link" }, 500);
      return json({ ok: true, upload_url: data.signedUrl, storage_path });
    }

    // ── 2. Send to leadership ─────────────────────────────────────────────
    if (action === "send") {
      const ticketId = String(body.ticket_id || "").trim();
      const storagePath = String(body.storage_path || "").trim();
      if (!UUID.test(ticketId)) return badRequest("ticket_id required");
      if (!storagePath.startsWith(`${ticketId}/`) || storagePath.includes("..")) return badRequest("Bad storage_path");
      const fileName = safePdfName(String(body.file_name || ""));
      const note = String(body.note || "").trim().slice(0, 2000) || null;

      const { data: ticket } = await supabase.from("tickets").select("id, title, location, tag").eq("id", ticketId).maybeSingle();
      if (!ticket) return json({ ok: false, error: "Work order not found" }, 404);

      const { data: dup } = await supabase.from("ticket_quotes").select("id").eq("storage_path", storagePath).maybeSingle();
      if (dup) return json({ ok: false, error: "This quote was already sent" }, 409);

      const pdf = await downloadQuote(supabase, storagePath);
      if (!pdf) return badRequest("Upload not found. Please attach the PDF again.");
      if (pdf.length > MAX_QUOTE_BYTES) { await supabase.storage.from(QUOTE_BUCKET).remove([storagePath]); return badRequest("That PDF is over 15 MB."); }
      if (!looksLikePdf(pdf)) { await supabase.storage.from(QUOTE_BUCKET).remove([storagePath]); return badRequest("That file isn't a PDF."); }

      const { data: row, error: insErr } = await supabase.from("ticket_quotes").insert({
        ticket_id: ticketId, file_name: fileName, storage_path: storagePath, file_size: pdf.length, note, uploaded_by: me.id,
      }).select(QUOTE_COLS).single();
      if (insErr || !row) return json({ ok: false, error: insErr?.message || "Couldn't save the quote" }, 500);

      const res = await sendQuoteEmail(supabase, {
        quote: row, ticket, sentBy: { name: me.name, email: me.email }, followUp: false, pdf,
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
      await supabase.from("ticket_comments").insert({
        ticket_id: ticketId, employee_id: me.id, is_internal: true,
        comment: `📄 Quote sent for PO approval: ${fileName}\nTo ${approvers.map(a => a.name).join(" and ")}, CC ${res.cc.length} EMS.${note ? `\nNote: ${note}` : ""}\nFollow-ups go out every 2 weeks until "PO response received" is ticked.`,
      });
      await supabase.from("tickets").update({ updated_at: now.toISOString() }).eq("id", ticketId);

      return json({ ok: true, quote: (await shape(supabase, [updated || row]))[0] });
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
        : {
            po_received_at: null, po_received_by: null,
            // Resume: next one 2 weeks after the last send, or tomorrow morning if that's already past.
            next_follow_up_at: (() => {
              const due = nextFollowUpAt(new Date(q.last_sent_at || now));
              return new Date(due) > now ? due : nextFollowUpAt(new Date(now.getTime() - 13 * 86400000));
            })(),
          };
      const { data: updated, error } = await supabase.from("ticket_quotes").update(patch).eq("id", quoteId).select(QUOTE_COLS).single();
      if (error || !updated) return json({ ok: false, error: error?.message || "Couldn't update" }, 500);

      if (received !== !!q.po_received_at) {
        await supabase.from("ticket_comments").insert({
          ticket_id: q.ticket_id, employee_id: me.id, is_internal: true,
          comment: received
            ? `✅ PO response received for quote ${q.file_name}. Follow-ups stopped.`
            : `↩ PO response unticked for quote ${q.file_name}. Follow-ups resume every 2 weeks.`,
        });
      }
      return json({ ok: true, quote: (await shape(supabase, [updated]))[0] });
    }

    return badRequest("Unknown action");
  } catch (e: any) {
    console.error("[ticket-quotes]", e?.message);
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
