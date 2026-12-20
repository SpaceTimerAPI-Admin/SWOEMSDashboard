/**
 * Quotes on work orders: a PDF quote is emailed to leadership for PO approval, with
 * every active EMS + Admin account CC'd. Approval itself stays in email. Until someone
 * ticks "PO response received" on the work order, the quote is re-sent as a follow-up
 * every 2 weeks (quote-follow-up, scheduled daily).
 *
 * Leadership = the active accounts named in QUOTE_APPROVERS (Branden Tolley, Andrew Valdes).
 * Their email addresses come from their SWOEMS accounts, so they stay current if changed in Admin.
 * Set the QUOTE_APPROVER_NAMES env var (comma-separated names) to change who approves without a code change.
 */
import { emsEmails, escapeHtml, replyAddress, sendEmail, shortId, SITE_URL } from "./_requester";

export const QUOTE_BUCKET = "ticket-quotes";
export const MAX_QUOTE_BYTES = 15 * 1024 * 1024; // 15 MB (bucket limit too)
export const FOLLOW_UP_DAYS = 14;
const TZ = "America/New_York";

export const QUOTE_APPROVERS: string[] = (process.env.QUOTE_APPROVER_NAMES || "Branden Tolley, Andrew Valdes")
  .split(",").map((s: string) => s.trim()).filter(Boolean);

export type Approver = { id: string; name: string; email: string };

/** A work order lives in tickets or in projects (the site treats both as work orders). */
export type WorkKind = "ticket" | "project";
export type Work = { kind: WorkKind; id: string; title: string; location?: string | null; tag?: string | null; status?: string | null };

export const workTable = (k: WorkKind) => (k === "ticket" ? "tickets" : "projects");
export const workPath = (w: { kind: WorkKind; id: string }) => `${SITE_URL}/${w.kind === "ticket" ? "tickets" : "projects"}/${w.id}`;
export const isClosedStatus = (s?: string | null) => s === "closed" || s === "done";

/** Loads a work order (ticket or project) by kind + id. */
export async function getWork(supabase: any, kind: WorkKind, id: string): Promise<Work | null> {
  const { data } = await supabase.from(workTable(kind)).select("id, title, location, tag, status").eq("id", id).maybeSingle();
  return data ? { kind, ...data } : null;
}

/** Adds a staff-only line to the work order's history. Projects have no internal flag; their history is staff-only anyway. */
export async function addHistoryNote(supabase: any, w: { kind: WorkKind; id: string }, employeeId: string, comment: string) {
  if (w.kind === "ticket") await supabase.from("ticket_comments").insert({ ticket_id: w.id, employee_id: employeeId, comment, is_internal: true });
  else await supabase.from("project_comments").insert({ project_id: w.id, employee_id: employeeId, comment });
}

/** Leadership accounts (active, with an email). Missing names are returned so the caller can say who. */
export async function getApprovers(supabase: any): Promise<{ approvers: Approver[]; missing: string[] }> {
  const { data } = await supabase.from("employees").select("id, name, email, is_active").eq("is_active", true);
  const approvers: Approver[] = [];
  const missing: string[] = [];
  for (const want of QUOTE_APPROVERS) {
    const hit = (data || []).find((e: any) =>
      String(e.name || "").trim().toLowerCase() === want.toLowerCase() && String(e.email || "").includes("@"));
    if (hit) approvers.push({ id: hit.id, name: hit.name, email: String(hit.email).trim() });
    else missing.push(want);
  }
  return { approvers, missing };
}

/** Safe file name for storage and for the attachment. Always ends in .pdf. */
export function safePdfName(name: string): string {
  const base = String(name || "").trim().replace(/\.pdf$/i, "").replace(/[^a-zA-Z0-9._ -]/g, "_").replace(/\s+/g, " ").trim().slice(0, 100);
  return `${base || "quote"}.pdf`;
}

/**
 * When the next follow-up is due: FOLLOW_UP_DAYS after `from`, at 12:00 UTC on that day
 * (before the daily 8 AM ET run), so a quote sent on a Tuesday is followed up on a Tuesday morning.
 */
export function nextFollowUpAt(from: Date): string {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + FOLLOW_UP_DAYS, 12, 0, 0));
  // If `from` is late evening ET it's already the next UTC day; that just makes it 14 calendar days by UTC date.
  return d.toISOString();
}

export function fmtDate(iso: string | Date) {
  return new Date(iso).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function firstNames(approvers: Approver[]): string {
  const names = approvers.map(a => String(a.name).trim().split(/\s+/)[0]).filter(Boolean);
  if (names.length <= 1) return names[0] || "there";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function quoteSubject(ticketTitle: string, ticketId: string, followUp: boolean) {
  return `${followUp ? "Re: " : ""}PO approval needed: ${ticketTitle} [SWOEMS #${shortId(ticketId)}]`;
}

export function quoteEmailHtml(o: {
  approvers: Approver[]; ticket: Work;
  fileName: string; note?: string | null; sentBy: string; followUp?: { number: number; firstSentAt: string } | null;
}) {
  const t = o.ticket;
  const intro = o.followUp
    ? `Hi ${escapeHtml(firstNames(o.approvers))}, following up on this quote. It was first sent on ${escapeHtml(fmtDate(o.followUp.firstSentAt))} and is still waiting on a PO response. The quote is attached again.`
    : `Hi ${escapeHtml(firstNames(o.approvers))}, ${escapeHtml(o.sentBy)} attached a quote to this work order for PO approval. The quote is attached as a PDF.`;
  const block = (label: string, body: string) => `
    <div style="background:#161827;border-radius:12px;border:1px solid #2d3147;padding:18px 20px;margin-bottom:14px;">
      <div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">${escapeHtml(label)}</div>
      <div style="font-size:14px;color:#e5e7eb;line-height:1.6;white-space:pre-wrap;">${escapeHtml(body)}</div>
    </div>`;
  const where = [t.location, t.tag].filter(Boolean).join(" · ");
  return `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#0d0f1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
<div style="max-width:560px;margin:0 auto;padding:24px 16px 40px;">
  <div style="text-align:center;margin-bottom:22px;">
    <div style="font-size:11px;color:#6b7280;margin-bottom:4px;text-transform:uppercase;letter-spacing:0.08em;">SeaWorld Entertainment Maintenance</div>
    <h1 style="margin:0;font-size:21px;color:#e5e7eb;font-weight:800;">${o.followUp ? "⏰ PO approval still needed" : "📄 PO approval needed"}</h1>
  </div>
  <div style="font-size:14px;color:#c7cad6;line-height:1.6;margin-bottom:18px;">${intro}</div>
  ${block("Work order", `${t.title}${where ? `\n${where}` : ""}\n#${shortId(t.id)}`)}
  ${block("Quote", o.fileName)}
  ${o.note ? block(`Note from ${o.sentBy}`, o.note) : ""}
  <div style="font-size:14px;color:#c7cad6;line-height:1.6;margin:18px 0;">
    Please reply all with the PO or your decision, so the EMS team sees it.
  </div>
  <div style="text-align:center;margin-top:22px;">
    <a href="${escapeHtml(workPath(t))}" style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:700;padding:12px 28px;border-radius:10px;text-decoration:none;">Open work order →</a>
  </div>
  <div style="font-size:11px;color:#4b5563;text-align:center;margin-top:20px;line-height:1.6;">
    A reminder goes out every 2 weeks until EMS marks the PO response as received on the work order.<br/>
    SWOEMS · SeaWorld Entertainment Maintenance System
  </div>
</div></body></html>`;
}

/** Downloads the stored PDF. Returns null if it's gone. */
export async function downloadQuote(supabase: any, storagePath: string): Promise<Buffer | null> {
  const { data, error } = await supabase.storage.from(QUOTE_BUCKET).download(storagePath);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

export function looksLikePdf(buf: Buffer): boolean {
  return buf.length > 4 && buf.subarray(0, 1024).toString("latin1").includes("%PDF-");
}

/**
 * Sends the quote email (first send or a follow-up). Recipients are worked out fresh each time:
 * To = leadership, CC = every active EMS + Admin account (leadership left out of CC).
 * Replies go to whoever attached the quote and to the work order (added to its history).
 */
export async function sendQuoteEmail(supabase: any, o: {
  quote: { id: string; file_name: string; note?: string | null; storage_path: string; first_sent_at?: string | null; follow_up_count?: number };
  ticket: Work;
  sentBy: { name: string; email?: string | null };
  followUp: boolean;
  pdf?: Buffer | null;
}): Promise<{ ok: true; to: string[]; cc: string[] } | { ok: false; error: string }> {
  const { approvers, missing } = await getApprovers(supabase);
  if (approvers.length === 0) return { ok: false, error: `No active account with an email for ${missing.join(" or ")}` };
  const to = approvers.map(a => a.email);
  const toSet = new Set(to.map(s => s.toLowerCase()));
  const cc = (await emsEmails(supabase)).filter(e => !toSet.has(e.toLowerCase()));

  const pdf = o.pdf || await downloadQuote(supabase, o.quote.storage_path);
  if (!pdf) return { ok: false, error: "The quote PDF couldn't be read from storage" };

  // Replies to a ticket's own address are added to its history by email-inbound (tickets only).
  const replyTo: string[] = o.ticket.kind === "ticket" ? [replyAddress(o.ticket.id)] : [];
  if (o.sentBy.email && o.sentBy.email.includes("@")) replyTo.unshift(o.sentBy.email.trim());

  const html = quoteEmailHtml({
    approvers, ticket: o.ticket, fileName: o.quote.file_name, note: o.quote.note, sentBy: o.sentBy.name,
    followUp: o.followUp ? { number: (o.quote.follow_up_count || 0) + 1, firstSentAt: o.quote.first_sent_at || new Date().toISOString() } : null,
  });

  const sent = await sendEmail({
    to, cc, subject: quoteSubject(o.ticket.title, o.ticket.id, o.followUp), html, replyTo,
    attachments: [{ filename: o.quote.file_name, content: pdf.toString("base64") }],
  });
  if (!sent) return { ok: false, error: "The email service didn't accept the email" };
  if (missing.length) console.warn("[quotes] approver(s) not found, sent without them:", missing.join(", "));
  return { ok: true, to, cc };
}
