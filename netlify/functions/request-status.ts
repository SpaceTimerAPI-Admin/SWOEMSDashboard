/**
 * GET /api/request-status?token=…   — PUBLIC (no login)
 * What a requester sees from their private status link: their request, its status,
 * and the updates that weren't marked internal. Nothing else about the ticket.
 */
import type { Handler } from "@netlify/functions";
import { supabaseAdmin } from "./_supabase";
import { displayName } from "./_requester";

const out = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
  body: JSON.stringify(body),
});

function firstName(n?: string | null) {
  const s = String(n || "").trim();
  if (!s) return "Entertainment Maintenance";
  if (s.includes(",")) return s.split(",")[1].trim().split(/\s+/)[0] || s;
  return s.split(/\s+/)[0];
}

export const handler: Handler = async (event) => {
  const token = String(event.queryStringParameters?.token || "");
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return out(404, { ok: false, error: "Request not found" });

  try {
    const supabase = supabaseAdmin();
    const { data: r } = await supabase
      .from("ticket_requesters")
      .select("ticket_id, requester_name, original_subject, created_at")
      .eq("public_token", token)
      .maybeSingle();
    if (!r) return out(404, { ok: false, error: "Request not found" });

    const [{ data: t }, { data: comments }] = await Promise.all([
      supabase.from("tickets").select("title, details, status, created_at, closed_at").eq("id", r.ticket_id).maybeSingle(),
      supabase.from("ticket_comments")
        .select("comment, status_change, created_at, is_internal, employees!ticket_comments_employee_id_fkey(name)")
        .eq("ticket_id", r.ticket_id)
        .order("created_at", { ascending: true }),
    ]);
    if (!t) return out(404, { ok: false, error: "Request not found" });

    const updates = (comments || [])
      .filter((c: any) => !c.is_internal)
      .map((c: any) => {
        // Email replies are stored as "📧 Email reply from Name <email>:\n…" — show them as from that person.
        const m = String(c.comment || "").match(/^📧 Email reply from ([^\n]*?):\n([\s\S]*)$/);
        if (m) {
          const name = m[1].replace(/<[^>]*>/, "").trim() || "Email reply";
          return { by: name, at: c.created_at, kind: "reply", text: m[2].trim() };
        }
        return {
        by: firstName(c.employees?.name),
        at: c.created_at,
        kind: c.status_change || "update",
        // Closure notes can list hardware serials — the requester only needs the resolution.
        text: String(c.comment || "").split(/\n\nHardware/)[0].replace(/^Resolution:\s*/i, "").trim(),
        };
      })
      // Skip empty notes and the automatic "Added 2 photos." lines.
      .filter((u: any) => u.text && !/^Added \d+ photos?\.$/.test(u.text));

    return out(200, {
      ok: true,
      request: {
        title: r.original_subject || t.title,
        details: t.details,
        status: t.status === "closed" ? "closed" : "open",
        submitted_at: r.created_at || t.created_at,
        closed_at: t.closed_at || null,
        requester_name: displayName(r.requester_name),
      },
      updates,
    });
  } catch (e: any) {
    return out(500, { ok: false, error: "Server error" });
  }
};
