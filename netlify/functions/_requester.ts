/**
 * Email-request helpers: the requester attached to a ticket, its private status link,
 * and the emails sent to them (received / updated / closed). Sending uses Resend,
 * like the rest of the site. Email failures are logged, never thrown.
 */
import crypto from "crypto";

export const SITE_URL = (process.env.SITE_BASE_URL || "https://www.swoems.com").replace(/\/$/, "");

/** The Resend receiving domain. Replies to ticket emails come back here and are added to the ticket. */
export const INBOUND_DOMAIN = (process.env.RESEND_INBOUND_DOMAIN || "lunarexiof.resend.app").trim().toLowerCase();

export type Requester = {
  ticket_id: string;
  requester_name: string | null;
  requester_email: string | null;
  public_token: string;
  original_subject: string | null;
  forwarded_by: string | null;
  forwarder_email: string | null;
  thread_message_id: string | null;
};

/** 32 URL-safe characters (192 bits) — not guessable. */
export function newToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function statusUrl(token: string): string {
  return `${SITE_URL}/request/${token}`;
}

export function shortId(ticketId: string): string {
  return String(ticketId).replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** The requester for a ticket, or null for ordinary tickets (or before the table exists). */
export async function getRequester(supabase: any, ticketId: string): Promise<Requester | null> {
  try {
    const { data, error } = await supabase
      .from("ticket_requesters")
      .select("ticket_id, requester_name, requester_email, public_token, original_subject, forwarded_by, forwarder_email, thread_message_id")
      .eq("ticket_id", ticketId)
      .maybeSingle();
    if (error) return null;
    return data || null;
  } catch {
    return null;
  }
}

/**
 * For email-request tickets, the name to show as the ticket's owner: the ORIGINAL sender
 * (they usually have no SWOEMS account). Map of ticket id → name; other tickets aren't in it.
 */
export async function requesterNameMap(supabase: any, ticketIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(ticketIds.filter(Boolean))];
  if (ids.length === 0) return out;
  try {
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await supabase
        .from("ticket_requesters")
        .select("ticket_id, requester_name, requester_email")
        .in("ticket_id", ids.slice(i, i + 200));
      if (error) return out; // table not created yet — show normal owners
      for (const r of data || []) {
        const name = displayName(r.requester_name) || r.requester_email;
        if (name) out.set(r.ticket_id, name);
      }
    }
  } catch {}
  return out;
}

/** "Doe, Jane" → "Jane Doe" so names read naturally. */
export function displayName(name?: string | null): string | null {
  const n = String(name || "").trim();
  if (!n) return null;
  const m = n.match(/^([^,]+),\s*(.+)$/);
  return m ? `${m[2].trim()} ${m[1].trim()}` : n;
}

/** Emails of active EMS + Admin accounts (never Show Techs). */
export async function emsEmails(supabase: any): Promise<string[]> {
  const { data } = await supabase
    .from("employees")
    .select("email, role, is_active")
    .eq("is_active", true)
    .in("role", ["ems", "admin"]);
  const out = new Set<string>();
  for (const e of data || []) {
    const em = String(e.email || "").trim();
    if (em.includes("@")) out.add(em);
  }
  return [...out];
}

export async function sendEmail(opts: {
  to: string[]; cc?: string[]; subject: string; html: string;
  replyTo?: string | string[] | null; headers?: Record<string, string>;
  /** Files to attach: content is base64. */
  attachments?: { filename: string; content: string }[];
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) { console.error("[email] RESEND_API_KEY / RESEND_FROM_EMAIL not set"); return false; }

  const lower = (s: string) => s.trim().toLowerCase();
  const to = [...new Set(opts.to.filter(Boolean).map(s => s.trim()))];
  if (to.length === 0) return false;
  const toSet = new Set(to.map(lower));
  const cc = [...new Set((opts.cc || []).filter(Boolean).map(s => s.trim()))].filter(c => !toSet.has(lower(c)));

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        from, to, subject: opts.subject, html: opts.html,
        ...(cc.length ? { cc } : {}),
        ...(opts.replyTo && opts.replyTo.length ? { reply_to: opts.replyTo } : {}),
        ...(opts.headers && Object.keys(opts.headers).length ? { headers: opts.headers } : {}),
        ...(opts.attachments && opts.attachments.length ? { attachments: opts.attachments } : {}),
      }),
    });
    if (!res.ok) { console.error("[email] Resend error:", res.status, (await res.text()).slice(0, 300)); return false; }
    return true;
  } catch (e: any) {
    console.error("[email] send failed:", e?.message);
    return false;
  }
}

// ── Templates ────────────────────────────────────────────────────────────────

export function escapeHtml(s: string) {
  return String(s || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function layout(opts: { heading: string; intro: string; blocks: { label: string; body: string }[]; link: string; linkLabel: string }) {
  const blocks = opts.blocks.map(b => `
    <div style="background:#161827;border-radius:12px;border:1px solid #2d3147;padding:18px 20px;margin-bottom:14px;">
      <div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">${escapeHtml(b.label)}</div>
      <div style="font-size:14px;color:#e5e7eb;line-height:1.6;white-space:pre-wrap;">${escapeHtml(b.body)}</div>
    </div>`).join("");
  return `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#0d0f1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
<div style="max-width:560px;margin:0 auto;padding:24px 16px 40px;">
  <div style="text-align:center;margin-bottom:22px;">
    <div style="font-size:11px;color:#6b7280;margin-bottom:4px;text-transform:uppercase;letter-spacing:0.08em;">SeaWorld Entertainment Maintenance</div>
    <h1 style="margin:0;font-size:21px;color:#e5e7eb;font-weight:800;">${escapeHtml(opts.heading)}</h1>
  </div>
  <div style="font-size:14px;color:#c7cad6;line-height:1.6;margin-bottom:18px;">${opts.intro}</div>
  ${blocks}
  <div style="text-align:center;margin-top:22px;">
    <a href="${escapeHtml(opts.link)}" style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:700;padding:12px 28px;border-radius:10px;text-decoration:none;">${escapeHtml(opts.linkLabel)}</a>
  </div>
  <div style="font-size:11px;color:#4b5563;text-align:center;margin-top:20px;line-height:1.6;">
    This status link is private to your request — anyone with it can see the status, so please don't share it.<br/>
    SWOEMS · SeaWorld Entertainment Maintenance System
  </div>
</div></body></html>`;
}

function firstName(name?: string | null) {
  const n = String(name || "").trim();
  if (!n) return "there";
  if (n.includes(",")) return n.split(",")[1].trim().split(/\s+/)[0] || n; // "Doe, John"
  return n.split(/\s+/)[0];
}

/** Same subject on every email for a ticket, so mail apps keep them in one conversation. */
export function threadSubject(subject: string, ticketId: string, isFollowUp: boolean) {
  return `${isFollowUp ? "Re: " : ""}${subject} [SWOEMS #${shortId(ticketId)}]`;
}

export function receivedEmail(r: { name?: string | null; subject: string; details: string; ticketId: string; token: string }) {
  return {
    subject: threadSubject(r.subject, r.ticketId, false),
    html: layout({
      heading: "✅ We've received your request",
      intro: `Hi ${escapeHtml(firstName(r.name))}, your request has been logged as a work order with Entertainment Maintenance. Updates will arrive in this same email thread, and you can reply here any time — your reply is added to the work order.`,
      blocks: [
        { label: "Request", body: r.subject },
        { label: "Details", body: r.details.length > 1500 ? r.details.slice(0, 1500) + "…" : r.details },
      ],
      link: statusUrl(r.token),
      linkLabel: "Check request status →",
    }),
  };
}

export function updateEmail(r: { name?: string | null; subject: string; update: string; by: string; ticketId: string; token: string }) {
  return {
    subject: threadSubject(r.subject, r.ticketId, true),
    html: layout({
      heading: "🔧 Update on your request",
      intro: `Hi ${escapeHtml(firstName(r.name))}, there's a new update on your request.`,
      blocks: [
        { label: "Request", body: r.subject },
        { label: `Update from ${firstName(r.by)}`, body: r.update },
      ],
      link: statusUrl(r.token),
      linkLabel: "View request status →",
    }),
  };
}

export function closedEmail(r: { name?: string | null; subject: string; resolution: string; by: string; ticketId: string; token: string }) {
  return {
    subject: threadSubject(r.subject, r.ticketId, true),
    html: layout({
      heading: "🎉 Your request has been completed",
      intro: `Hi ${escapeHtml(firstName(r.name))}, Entertainment Maintenance has closed your request. If anything still isn't right, just reply to this email and the team will see it.`,
      blocks: [
        { label: "Request", body: r.subject },
        ...(r.resolution ? [{ label: `Resolution from ${firstName(r.by)}`, body: r.resolution }] : []),
      ],
      link: statusUrl(r.token),
      linkLabel: "View request →",
    }),
  };
}

/** Reply address for a ticket: replies sent here are added to that ticket. */
export function replyAddress(ticketId: string): string {
  return `t-${String(ticketId).replace(/-/g, "").toLowerCase()}@${INBOUND_DOMAIN}`;
}

/** Ticket id from a reply address (t-<32 hex>@inbound-domain), or null. */
export function ticketIdFromAddress(addr: string): string | null {
  const m = String(addr || "").toLowerCase().match(/(?:^|<|\s)t-([0-9a-f]{32})@([a-z0-9.-]+)/);
  if (!m || m[2] !== INBOUND_DOMAIN) return null;
  const h = m[1];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Send one of the requester emails for a ticket. Every email for the ticket:
 *   - goes to the requester with active EMS + Admin accounts CC'd (one shared chain),
 *   - has the same subject and threading headers, so mail apps keep it in one conversation,
 *   - has replies directed to the ticket's reply address (added to the ticket) and to the forwarder.
 */
export async function sendToRequester(supabase: any, r: Requester, msg: { subject: string; html: string }) {
  if (!r.requester_email) return false;
  const cc = await emsEmails(supabase);
  const replyTo = [replyAddress(r.ticket_id)];
  if (r.forwarder_email && r.forwarder_email.toLowerCase() !== r.requester_email.toLowerCase()) replyTo.push(r.forwarder_email);
  const anchor = r.thread_message_id ? (r.thread_message_id.startsWith("<") ? r.thread_message_id : `<${r.thread_message_id}>`) : null;
  return sendEmail({
    to: [r.requester_email], cc, subject: msg.subject, html: msg.html, replyTo,
    headers: anchor ? { "In-Reply-To": anchor, References: anchor } : undefined,
  });
}
