/**
 * POST /api/email-inbound   (Resend "email.received" webhook)
 *
 * Two kinds of email arrive here:
 *
 *  1. A NEW REQUEST — anyone forwards (or sends) a request to the inbound address.
 *     It becomes a work order; the ORIGINAL sender is the requester. They get a
 *     "request received" email with a private status link, with active EMS + Admin
 *     accounts CC'd on the same email, and a GroupMe alert is posted.
 *
 *  2. A REPLY — someone replies to one of the ticket's emails. Those emails carry a
 *     reply address unique to the ticket (t-<ticket id>@inbound-domain), so the reply
 *     is added to that ticket as an update (no GroupMe post).
 *
 * Env: RESEND_API_KEY (must be allowed to read received emails), RESEND_FROM_EMAIL,
 *      RESEND_WEBHOOK_SECRET (whsec_… from the Resend webhook),
 *      RESEND_INBOUND_DOMAIN (optional; defaults to lunarexiof.resend.app).
 */
import type { Handler } from "@netlify/functions";
import crypto from "crypto";
import { supabaseAdmin } from "./_supabase";
import { queuePlacement } from "./_map-place";
import { postGroupMe } from "./_groupme";
import { classifyEmail, knownLocations } from "./_ticket-ai";
import { queueSkillRating } from "./_skills";
import { cleanForwarderNote, isAutoReply, parseAddress, parseForwarded, stripInlineImages, stripQuoted, htmlToText } from "./_email-parse";
import {
  displayName, getRequester, newToken, receivedEmail, sendToRequester, SITE_URL, shortId, ticketIdFromAddress,
} from "./_requester";

const SLA_MINUTES = 3 * 24 * 60;       // normal: 3 days, same as public work orders
const SLA_URGENT_MINUTES = 24 * 60;    // flagged urgent by the AI: 1 day

const reply = (statusCode: number, body: string) => ({ statusCode, headers: { "content-type": "text/plain" }, body });

/** Svix signature check (the scheme Resend webhooks use) — proves the call really came from Resend. */
function verify(raw: string, headers: Record<string, string | undefined>, secret: string): boolean {
  const id = headers["svix-id"], ts = headers["svix-timestamp"], sig = headers["svix-signature"];
  if (!id || !ts || !sig) return false;
  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > 5 * 60) return false; // replay protection
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${ts}.${raw}`).digest("base64");
  return sig.split(" ").some(part => {
    const [, value] = part.split(",");
    if (!value) return false;
    const a = Buffer.from(value), b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

function lowerHeaders(h: Record<string, any> = {}) {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v == null ? undefined : String(v);
  return out;
}

/**
 * Claims an email before anything is created, so a webhook retry (or two deliveries at once)
 * can never file it twice. The email id is the table's primary key, so only one caller wins.
 * A claim left behind by a run that crashed or timed out (still "processing" after 2 minutes)
 * can be taken over by the retry. Returns "ok", "taken" (already handled) or "no-table".
 */
async function claimEmail(supabase: any, emailId: string): Promise<"ok" | "taken" | "no-table"> {
  const { error } = await supabase.from("inbound_emails").insert({ email_id: emailId, ticket_id: null, kind: "processing" });
  if (!error) return "ok";
  if (error.code !== "23505") {
    console.error("[email-inbound] Could not record the email (duplicate check off for this one):", error.message);
    return "no-table";
  }
  const stale = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await supabase
    .from("inbound_emails")
    .update({ created_at: new Date().toISOString() })
    .eq("email_id", emailId).eq("kind", "processing").lt("created_at", stale)
    .select("email_id").maybeSingle();
  return data ? "ok" : "taken";
}

async function finishClaim(supabase: any, emailId: string, kind: "request" | "reply" | "ignored", ticketId: string | null) {
  const { error } = await supabase.from("inbound_emails").update({ kind, ticket_id: ticketId }).eq("email_id", emailId);
  if (error) console.error("[email-inbound] Could not update the email record:", error.message);
}

/** Lets a retry try again after a failure that happened before anything was created. */
async function releaseClaim(supabase: any, emailId: string) {
  await supabase.from("inbound_emails").delete().eq("email_id", emailId).eq("kind", "processing");
}

function asList(v: any): string[] {
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).map((x: any) => String(typeof x === "object" ? (x.email || x.address || "") : x));
}

/** Ticket comments need an employee: the matching staff account, else the first active admin. */
async function actingEmployee(supabase: any, email: string) {
  const { data: staff } = await supabase
    .from("employees").select("id, name, email, role, is_active, created_at")
    .eq("is_active", true);
  const list = staff || [];
  const match = list.find((e: any) => String(e.email || "").trim().toLowerCase() === email);
  if (match) return { emp: match, isStaff: true };
  const admin = list.filter((e: any) => e.role === "admin")
    .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)))[0];
  return { emp: admin || null, isStaff: false };
}

export const handler: Handler = async (event) => {
  if (event.httpMethod !== "POST") return reply(405, "Method not allowed");

  const secret = process.env.RESEND_WEBHOOK_SECRET || "";
  const apiKey = process.env.RESEND_API_KEY || "";
  if (!secret || !apiKey) { console.error("[email-inbound] RESEND_WEBHOOK_SECRET / RESEND_API_KEY not set"); return reply(500, "Not configured"); }

  const raw = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "");
  if (!verify(raw, lowerHeaders(event.headers), secret)) return reply(401, "Bad signature");

  let payload: any;
  try { payload = JSON.parse(raw); } catch { return reply(400, "Bad JSON"); }
  if (payload?.type !== "email.received") return reply(200, "Ignored");

  const d = payload?.data || {};
  const emailId = String(d.email_id || "");
  const sender = String(d.from || "").trim().toLowerCase();
  if (!emailId || !sender) return reply(200, "Missing data");

  try {
    const supabase = supabaseAdmin();

    // Webhook retried? Each email is handled once: claim it before creating anything.
    const claim = await claimEmail(supabase, emailId);
    if (claim === "taken") return reply(200, "Already processed");

    // The webhook only carries metadata — fetch the full email.
    const res = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) {
      console.error("[email-inbound] Could not fetch email:", res.status, (await res.text()).slice(0, 300));
      await releaseClaim(supabase, emailId);
      return reply(502, "Fetch failed"); // Resend will retry
    }
    const email: any = await res.json();
    const subject = String(email?.subject || d.subject || "");
    const fromHeader = String(email?.headers?.from || "");
    const senderName = parseAddress(fromHeader).name;

    // ── Reply to an existing ticket? (sent to that ticket's t-<id>@ address) ──
    const addresses = [...asList(d.to), ...asList(d.cc), ...asList(d.received_for), ...asList(email?.to), ...asList(email?.cc)];
    const replyTicketId = addresses.map(ticketIdFromAddress).find(Boolean) || null;

    if (replyTicketId) {
      const { data: ticket } = await supabase.from("tickets").select("id, title, status").eq("id", replyTicketId).maybeSingle();
      if (!ticket) { await finishClaim(supabase, emailId, "ignored", null); return reply(200, "Unknown ticket"); }

      if (isAutoReply(subject, email?.headers)) { await finishClaim(supabase, emailId, "ignored", ticket.id); return reply(200, "Auto-reply ignored"); }

      const full = String(email?.text || "") || htmlToText(email?.html || "");
      const text = stripInlineImages(stripQuoted(full) || full.trim()).slice(0, 6000);
      if (!text) { await finishClaim(supabase, emailId, "ignored", ticket.id); return reply(200, "Empty reply"); }

      const r = await getRequester(supabase, ticket.id);
      const { emp, isStaff } = await actingEmployee(supabase, sender);
      const commenter = (isStaff ? emp?.id : r?.forwarded_by) || emp?.id;
      if (!commenter) { await releaseClaim(supabase, emailId); return reply(500, "No employee to attribute the reply to"); }

      const who = isStaff ? emp.name : `${senderName ? `${senderName} ` : ""}<${sender}>`;
      const { error: cErr } = await supabase.from("ticket_comments").insert({
        ticket_id: ticket.id,
        employee_id: commenter,
        comment: `📧 Email reply from ${who}:\n${text}`,
      });
      if (cErr) { console.error("[email-inbound] Reply comment failed:", cErr.message); await releaseClaim(supabase, emailId); return reply(500, "Comment failed"); }
      await finishClaim(supabase, emailId, "reply", ticket.id);
      await supabase.from("tickets").update({ updated_at: new Date().toISOString() }).eq("id", ticket.id);

      return reply(200, "Reply added");
    }

    // ── New request ──
    if (isAutoReply(subject, email?.headers)) {
      await finishClaim(supabase, emailId, "ignored", null);
      return reply(200, "Auto-reply ignored");
    }

    const { emp, isStaff } = await actingEmployee(supabase, sender);
    if (!emp) { console.error("[email-inbound] No active admin account to create tickets under."); await releaseClaim(supabase, emailId); return reply(500, "No admin"); }
    const forwarderName = isStaff ? emp.name : (senderName || sender);

    const p = parseForwarded({ text: email?.text, html: email?.html, subject, fromEmail: sender, fromName: forwarderName });
    // Outlook puts "[cid:…]" placeholders where pictures were, and the forwarder's signature above the forward.
    p.forwarderNote = cleanForwarderNote(p.forwarderNote, [isStaff ? emp.name : null, senderName]);
    const details = (stripInlineImages(p.body) || "(no message body)").slice(0, 8000);
    const now = new Date();

    // AI fills in title, location, category and urgency (falls back to defaults if unavailable).
    const ai = await classifyEmail({
      subject: p.subject, body: details, forwarderNote: p.forwarderNote, locations: await knownLocations(supabase),
    });
    const title = ai.title;
    const sla = ai.urgent ? SLA_URGENT_MINUTES : SLA_MINUTES;

    const { data: ticket, error: tErr } = await supabase
      .from("tickets")
      .insert({
        title,
        location: ai.location,
        details,
        tag: ai.tag,
        status: "open",
        created_by: emp.id, // the forwarder's account if they have one, otherwise the system admin
        created_at: now.toISOString(),
        sla_minutes: sla,
        sla_due_at: new Date(now.getTime() + sla * 60_000).toISOString(),
        assigned_to: null,
        assigned_to_show_tech: false,
      })
      .select("id")
      .single();
    if (tErr || !ticket) { console.error("[email-inbound] Ticket insert failed:", tErr?.message); await releaseClaim(supabase, emailId); return reply(500, "Insert failed"); }
    if (claim === "ok") await finishClaim(supabase, emailId, "request", ticket.id);
    else await supabase.from("inbound_emails").insert({ email_id: emailId, ticket_id: ticket.id, kind: "request" });

    const token = newToken();
    const requesterRow = {
      ticket_id: ticket.id,
      requester_name: p.requesterName,
      requester_email: p.requesterEmail,
      public_token: token,
      source: "email",
      source_email_id: emailId,
      original_subject: p.subject,
      original_sent: p.sent,
      forwarded_by: isStaff ? emp.id : null,
      forwarder_email: p.forwarded ? sender : null,
      thread_message_id: d.message_id || email?.message_id || null,
    };
    let { error: rErr } = await supabase.from("ticket_requesters").insert(requesterRow);
    if (rErr) {
      // Most likely the newer columns haven't been added yet (setup SQL not re-run).
      // Save the essentials so the status link and update emails still work.
      console.error("[email-inbound] Requester insert failed, retrying without threading columns:", rErr.message);
      const { thread_message_id, forwarder_email, ...basic } = requesterRow;
      ({ error: rErr } = await supabase.from("ticket_requesters").insert(basic));
      if (rErr) console.error("[email-inbound] Requester insert failed again — no status link or emails:", rErr.message);
    }
    const requesterSaved = !rErr;

    // Internal notes: where it came from, and anything the forwarder typed above the forward.
    const who = p.requesterEmail
      ? `${p.requesterName ? `${p.requesterName} ` : ""}<${p.requesterEmail}>`
      : `${p.requesterName || "Unknown sender"} (email address not found — no emails will be sent)`;
    const notes = [
      `📧 Email request${p.forwarded ? ` forwarded by ${forwarderName}${isStaff ? "" : ` <${sender}>`}` : ""}\nFrom: ${who}${p.sent ? `\nSent: ${p.sent}` : ""}\nSubject: ${p.subject}`,
      ...(p.forwarderNote ? [`Note from ${forwarderName}: ${p.forwarderNote.slice(0, 2000)}`] : []),
      ...(requesterSaved || !p.requesterEmail ? [] : [`⚠️ The requester's record didn't save, so they have no working status link and won't get update or closure emails. Check the email-inbound logs.`]),
      ai.ai
        ? `🤖 AI filed this as: ${ai.location} · ${ai.tag}${ai.urgent ? " · URGENT (due in 1 day)" : ""}\n${ai.reason}`
        : `🤖 AI couldn't classify this email — location and category were left as defaults.`,
    ];
    for (const comment of notes) {
      await supabase.from("ticket_comments").insert({ ticket_id: ticket.id, employee_id: emp.id, comment, is_internal: true });
    }

    // "Request received": ONE email to the requester with active EMS + Admin CC'd.
    const msg = receivedEmail({ name: p.requesterName, subject: p.subject, details, ticketId: ticket.id, token });
    // Only email the requester if their record saved — otherwise the status link wouldn't work.
    if (p.requesterEmail && requesterSaved) {
      await sendToRequester(supabase, { ...requesterRow, forwarded_by: requesterRow.forwarded_by } as any, msg);
    }

    try {
      await postGroupMe([
        `📧 New Email Work Order [#${shortId(ticket.id)}]`,
        `📌 ${title}`,
        `📍 ${ai.location} · ${ai.tag}${ai.urgent ? " · ⚠️ Urgent" : ""}`,
        `👤 From ${displayName(p.requesterName) || p.requesterEmail || "unknown sender"}${p.forwarded ? ` · forwarded by ${forwarderName}` : ""}`,
        ...(p.requesterEmail ? [] : [`⚠️ No sender email found — requester won't get updates`]),
        `🔗 ${SITE_URL}/tickets/${ticket.id}`,
      ].join("\n"));
    } catch {}

    // Background extras, last so they never hold up the ticket or the requester's email:
    // hidden skill rating (admin-only) and the park map pin.
    await Promise.all([queueSkillRating({ kind: "ticket", id: ticket.id }), queuePlacement(event, ticket.id)]);

    return reply(200, "Created");
  } catch (e: any) {
    console.error("[email-inbound] Error:", e?.message);
    return reply(500, "Error");
  }
};
