/**
 * Scheduled daily at 8 AM ET (13:00 UTC, see netlify.toml).
 * Re-sends every quote that still has no PO response and whose follow-up is due
 * (2 weeks after it was last sent), to leadership with all EMS CC'd, PDF attached again.
 * Closed work orders are skipped, unless "keep following up after it's closed" is ticked on that quote.
 * (If the work order is reopened, an overdue follow-up goes out at the next morning run.)
 * Each quote is claimed first (its next date moved 2 weeks on) so two runs can't send it twice.
 * If a send fails, it is retried at the next daily run.
 */
import type { Handler } from "@netlify/functions";
import { supabaseAdmin } from "./_supabase";
import { addHistoryNote, getWork, isClosedStatus, nextFollowUpAt, sendQuoteEmail, type WorkKind } from "./_quotes";

export const handler: Handler = async () => {
  const supabase = supabaseAdmin();
  const now = new Date();

  const { data: due, error } = await supabase
    .from("ticket_quotes")
    .select("id, ticket_id, project_id, file_name, note, storage_path, uploaded_by, first_sent_at, last_sent_at, next_follow_up_at, follow_up_count, follow_up_after_close")
    .is("po_received_at", null)
    .not("next_follow_up_at", "is", null)
    .lte("next_follow_up_at", now.toISOString())
    .order("next_follow_up_at", { ascending: true })
    .limit(500);
  if (error) { console.error("[quote-follow-up] query failed:", error.message); return { statusCode: 200, body: "error" }; }

  let sent = 0, failed = 0, paused = 0;
  for (const q of due || []) {
    if (sent + failed >= 20) break; // stay well inside the function time limit; the rest go tomorrow
    const kind: WorkKind = q.ticket_id ? "ticket" : "project";
    const work = await getWork(supabase, kind, q.ticket_id || q.project_id);
    if (!work) continue;
    if (isClosedStatus(work.status) && !q.follow_up_after_close) { paused++; continue; }

    // Claim: only proceeds if nobody else moved this quote's date since we read it.
    const { data: claimed } = await supabase.from("ticket_quotes")
      .update({ next_follow_up_at: nextFollowUpAt(now) })
      .eq("id", q.id).eq("next_follow_up_at", q.next_follow_up_at).is("po_received_at", null)
      .select("id").maybeSingle();
    if (!claimed) continue;

    const { data: uploader } = q.uploaded_by
      ? await supabase.from("employees").select("name, email, is_active").eq("id", q.uploaded_by).maybeSingle()
      : { data: null as any };

    const res = await sendQuoteEmail(supabase, {
      quote: q, ticket: work,
      sentBy: { name: uploader?.name || "EMS", email: uploader?.is_active ? uploader?.email : null },
      followUp: true,
    });

    if (res.ok) {
      sent++;
      await supabase.from("ticket_quotes").update({
        last_sent_at: now.toISOString(), follow_up_count: (q.follow_up_count || 0) + 1,
        sent_to: res.to, sent_cc: res.cc, last_error: null,
      }).eq("id", q.id);
      if (q.uploaded_by) {
        await addHistoryNote(supabase, work, q.uploaded_by,
          `⏰ Follow-up ${(q.follow_up_count || 0) + 1} sent to leadership for quote ${q.file_name} (no PO response yet).`);
      }
    } else {
      failed++;
      console.error("[quote-follow-up]", q.id, res.error);
      // Try again at the next daily run.
      await supabase.from("ticket_quotes").update({
        next_follow_up_at: new Date(now.getTime() + 20 * 3600 * 1000).toISOString(), last_error: res.error,
      }).eq("id", q.id);
    }
  }

  console.log(`[quote-follow-up] due ${(due || []).length}, sent ${sent}, failed ${failed}, paused (closed) ${paused}`);
  return { statusCode: 200, body: `sent ${sent}, failed ${failed}, paused ${paused}` };
};
