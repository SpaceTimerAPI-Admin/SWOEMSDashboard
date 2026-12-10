/**
 * POST /api/admin-skills   — admins only. Hidden skill traits for ticket assignment.
 * Body { action: "get" }  → { areas, levels, people: [{ id, name, role, skills: {Area: level} }],
 *                             work: [{ kind, id, title, location, tag, need: { area, level, reason, source } | null }] }
 * Body { action: "get_person", employee_id } → { areas, levels, default_level, skills: {Area: level} }
 * Body { action: "set_skill", employee_id, area, level }      level 1–3, or null to clear (back to default 2)
 * Body { action: "set_need", kind, id, area, level }          admin override of a work item's rating
 * Body { action: "rerate", kind, id }                          clear an admin override and let AI rate again
 * Body { action: "backfill" }                                  AI-rate every open item with no rating yet
 * Show Techs are not included (they work Christmas tickets, which are not rated).
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { AREAS, LEVEL_NAMES, PERSON_DEFAULT_LEVEL, queueSkillRating } from "./_skills";

const isArea = (a: any) => (AREAS as readonly string[]).includes(a);
const isLevel = (n: any) => Number.isInteger(n) && n >= 1 && n <= 3;
const isKind = (k: any) => k === "ticket" || k === "project";

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const me = session.employee as any;
    if (me.role !== "admin") return json({ ok: false, error: "Forbidden" }, 403);

    const body = event.body ? JSON.parse(event.body) : {};
    const supabase = supabaseAdmin();
    const action = String(body.action || "get");

    if (action === "get") {
      const [eRes, sRes, tRes, pRes, rRes] = await Promise.all([
        supabase.from("employees").select("id, name, role").eq("is_active", true).in("role", ["ems", "admin"]).order("name"),
        supabase.from("employee_skills").select("employee_id, area, level"),
        supabase.from("tickets").select("id, title, location, tag, created_at").eq("status", "open").order("created_at", { ascending: false }),
        supabase.from("projects").select("id, title, location, tag, created_at").neq("status", "closed").order("created_at", { ascending: false }),
        supabase.from("work_skill_ratings").select("ticket_id, project_id, area, level, reason, source"),
      ]);
      if (eRes.error) return json({ ok: false, error: eRes.error.message }, 500);
      if (sRes.error || rRes.error) {
        return json({ ok: false, error: "The skills tables haven't been set up yet — run supabase/migrations/20261211_skill_traits.sql in Supabase." }, 500);
      }
      const skillsBy = new Map<string, Record<string, number>>();
      for (const s of sRes.data || []) {
        const m = skillsBy.get(s.employee_id) || {};
        m[s.area] = s.level;
        skillsBy.set(s.employee_id, m);
      }
      const needBy = new Map<string, any>();
      for (const r of rRes.data || []) {
        needBy.set(r.ticket_id ? `ticket:${r.ticket_id}` : `project:${r.project_id}`,
          { area: r.area, level: r.level, reason: r.reason, source: r.source });
      }
      const work = [
        ...(tRes.data || []).map((t: any) => ({ kind: "ticket", ...t })),
        ...(pRes.data || []).map((p: any) => ({ kind: "project", ...p })),
      ].map(w => ({ ...w, need: needBy.get(`${w.kind}:${w.id}`) || null }));
      return json({
        ok: true,
        areas: AREAS, levels: LEVEL_NAMES, default_level: PERSON_DEFAULT_LEVEL,
        people: (eRes.data || []).map((e: any) => ({ ...e, skills: skillsBy.get(e.id) || {} })),
        work,
      });
    }

    if (action === "get_person") {
      const employee_id = String(body.employee_id || "");
      if (!employee_id) return badRequest("employee_id required");
      const { data, error } = await supabase.from("employee_skills").select("area, level").eq("employee_id", employee_id);
      if (error) return json({ ok: false, error: "The skills tables haven't been set up yet — run supabase/migrations/20261211_skill_traits.sql in Supabase." }, 500);
      const skills: Record<string, number> = {};
      for (const r of data || []) skills[r.area] = r.level;
      return json({ ok: true, areas: AREAS, levels: LEVEL_NAMES, default_level: PERSON_DEFAULT_LEVEL, skills });
    }

    if (action === "set_skill") {
      const employee_id = String(body.employee_id || "");
      if (!employee_id || !isArea(body.area)) return badRequest("employee_id and a valid area are required");
      if (body.level === null) {
        const { error } = await supabase.from("employee_skills").delete().eq("employee_id", employee_id).eq("area", body.area);
        if (error) return json({ ok: false, error: error.message }, 500);
        return json({ ok: true });
      }
      if (!isLevel(body.level)) return badRequest("level must be 1, 2 or 3");
      const { error } = await supabase.from("employee_skills").upsert(
        { employee_id, area: body.area, level: body.level, updated_by: me.id, updated_at: new Date().toISOString() },
        { onConflict: "employee_id,area" },
      );
      if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true });
    }

    if (action === "set_need") {
      const id = String(body.id || "");
      if (!isKind(body.kind) || !id || !isArea(body.area) || !isLevel(body.level)) return badRequest("kind, id, area and level are required");
      const col = body.kind === "ticket" ? "ticket_id" : "project_id";
      const { error } = await supabase.from("work_skill_ratings").upsert(
        { [col]: id, area: body.area, level: body.level, reason: `Set by ${me.name}`, source: "admin", model: null, rated_by: me.id, rated_at: new Date().toISOString() },
        { onConflict: col },
      );
      if (error) return json({ ok: false, error: error.message }, 500);
      return json({ ok: true });
    }

    if (action === "rerate") {
      const id = String(body.id || "");
      if (!isKind(body.kind) || !id) return badRequest("kind and id are required");
      const col = body.kind === "ticket" ? "ticket_id" : "project_id";
      const { error } = await supabase.from("work_skill_ratings").delete().eq(col, id);
      if (error) return json({ ok: false, error: error.message }, 500);
      await queueSkillRating({ kind: body.kind, id });
      return json({ ok: true });
    }

    if (action === "backfill") {
      await queueSkillRating({ backfill: true });
      return json({ ok: true });
    }

    return badRequest("Unknown action");
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
