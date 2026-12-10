/**
 * POST /.netlify/functions/skill-rate-background   (Netlify Background Function: answers 202 at once)
 * Rates the skill a work order or project needs, with Claude, and saves it in work_skill_ratings.
 * Body: { kind: "ticket" | "project", id }  — rate one item
 *    or { backfill: true }                  — rate every open work order / project with no rating yet
 *                                             (and retry AI fallbacks older than an hour)
 * Only our own functions can call it (x-skill-token). Never overwrites a rating an admin set.
 * Admin-only data: nothing here is returned to anyone.
 */
import type { BackgroundHandler } from "@netlify/functions";
import crypto from "crypto";
import { supabaseAdmin } from "./_supabase";
import { internalToken, rateAndSave, type WorkKind } from "./_skills";

function tokenOk(event: any): boolean {
  const got = String(event.headers?.["x-skill-token"] || "");
  const want = internalToken();
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export const handler: BackgroundHandler = async (event) => {
  if (event.httpMethod !== "POST" || !tokenOk(event)) { console.warn("[skill-rate] rejected call"); return; }
  const body = (() => { try { return event.body ? JSON.parse(event.body) : {}; } catch { return {}; } })();
  const supabase = supabaseAdmin();

  if (body.kind === "ticket" || body.kind === "project") {
    const id = String(body.id || "");
    if (id) await rateAndSave(supabase, body.kind as WorkKind, id);
    return;
  }

  if (body.backfill === true) {
    const [tRes, pRes, rRes] = await Promise.all([
      supabase.from("tickets").select("id").eq("status", "open"),
      supabase.from("projects").select("id").neq("status", "closed"),
      supabase.from("work_skill_ratings").select("ticket_id, project_id, source, rated_at"),
    ]);
    if (rRes.error) { console.error("[skill-rate] ratings table missing?", rRes.error.message); return; }
    const hourAgo = Date.now() - 60 * 60 * 1000;
    const done = new Set<string>();
    for (const r of rRes.data || []) {
      const stale = r.source === "fallback" && new Date(r.rated_at).getTime() < hourAgo;
      if (!stale) done.add(r.ticket_id ? `ticket:${r.ticket_id}` : `project:${r.project_id}`);
    }
    const todo: { kind: WorkKind; id: string }[] = [
      ...(tRes.data || []).map((t: any) => ({ kind: "ticket" as const, id: String(t.id) })),
      ...(pRes.data || []).map((p: any) => ({ kind: "project" as const, id: String(p.id) })),
    ].filter(x => !done.has(`${x.kind}:${x.id}`)).slice(0, 200);

    // A few at a time, to stay well inside API rate limits.
    let rated = 0;
    for (let i = 0; i < todo.length; i += 4) {
      const results = await Promise.all(todo.slice(i, i + 4).map(x => rateAndSave(supabase, x.kind, x.id)));
      rated += results.filter(Boolean).length;
    }
    console.log(`[skill-rate] backfill rated ${rated} of ${todo.length}.`);
  }
};
