/**
 * POST /api/shift-start
 * Starts the logged-in employee's shift for today's business day and deals their tasks:
 *   - Show Techs: about 1/4 of the open Christmas tickets
 *   - EMS / Admin: 2 work orders / projects that are In Rotation, matched to their hidden skill levels
 *     (open, with no owner and not given to the Show Tech group)
 * Tasks are drawn only from tickets nobody else on shift already has today, so no two
 * people share one. Safe to call more than once: someone already on shift is topped up
 * if they have fewer tasks than they should (e.g. nothing was free earlier, or the
 * assignment table didn't exist yet), otherwise they just get their list back.
 * Resets nightly because everything is keyed by business day. Auth required.
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { json, unauthorized } from "./_shared";
import { todayBusinessDay } from "./_eod-day";
import { EMS_TASKS, loadTasks, shareSize, shuffle } from "./_shift-tasks";
import { STRETCH_PER_SHIFT, gap, loadEmployeeSkills, loadNeeds, queueSkillRating, rankForPerson } from "./_skills";

/**
 * Deal up to `target` tickets from `pool` into `table`. If someone else starts in the
 * same instant and takes some of the same picks, the table's UNIQUE (business_day, ticket_id)
 * drops those — so there is never an overlap — and we go round again from what is left.
 */
async function deal(supabase: any, table: string, day: string, emp: any, pool: string[], target: number, asNumber: boolean) {
  let assigned = 0;
  for (let attempt = 0; attempt < 4 && assigned < target; attempt++) {
    const takenRes = await supabase.from(table).select("ticket_id").eq("business_day", day);
    if (takenRes.error) throw new Error(takenRes.error.message);
    const taken = new Set((takenRes.data || []).map((x: any) => String(x.ticket_id)));
    const picks = shuffle(pool.filter(id => !taken.has(id))).slice(0, target - assigned);
    if (picks.length === 0) break; // everything is already claimed today

    const { data: rows, error } = await supabase
      .from(table)
      .upsert(
        picks.map(id => ({ business_day: day, ticket_id: asNumber ? Number(id) : id, employee_id: emp.id, employee_name: emp.name })),
        { onConflict: "business_day,ticket_id", ignoreDuplicates: true },
      )
      .select("ticket_id");
    if (error) throw new Error(error.message);
    assigned += (rows || []).length;
  }
  return assigned;
}

/**
 * EMS version of deal(): the pool mixes work orders and projects, each with its own
 * uniqueness rule (business_day + ticket_id / business_day + project_id).
 * Picks by hidden skill level: qualified work first (closest level match), plus at most
 * STRETCH_PER_SHIFT item one level above the person. Never two or more levels above.
 */
type PoolItem = { kind: "ticket" | "project"; id: string; tag: string | null };
async function dealEms(supabase: any, day: string, emp: any, pool: PoolItem[], target: number) {
  const [skills, { needs, unrated }] = await Promise.all([loadEmployeeSkills(supabase, emp.id), loadNeeds(supabase, pool)]);
  if (unrated > 0) await queueSkillRating({ backfill: true }); // rate anything new before the next person starts

  let assigned = 0;
  for (let attempt = 0; attempt < 4 && assigned < target; attempt++) {
    const takenRes = await supabase.from("ems_task_assignments").select("ticket_id, project_id, employee_id").eq("business_day", day);
    if (takenRes.error) throw new Error(takenRes.error.message);
    const takenRows: any[] = takenRes.data || [];
    const key = (x: any) => x.ticket_id ? `ticket:${x.ticket_id}` : `project:${x.project_id}`;
    const taken = new Set(takenRows.map(key));
    // Stretch items this person already has today (counts toward the one-per-shift limit on top-ups).
    // Items no longer in the pool were closed or claimed; they don't free up a stretch slot.
    const stretchHave = takenRows.filter(x => x.employee_id === emp.id)
      .filter(x => { const n = needs.get(key(x)); return n ? gap(skills, n) === 1 : false; }).length;
    const free = pool.filter(p => !taken.has(`${p.kind}:${p.id}`));
    const want = target - assigned;
    const picks = rankForPerson(free, skills, needs, STRETCH_PER_SHIFT - stretchHave, want, shuffle).slice(0, want);
    if (picks.length === 0) break;

    const base = { business_day: day, employee_id: emp.id, employee_name: emp.name };
    const tickets = picks.filter(p => p.kind === "ticket").map(p => ({ ...base, ticket_id: p.id }));
    const projects = picks.filter(p => p.kind === "project").map(p => ({ ...base, project_id: p.id }));
    for (const [rows, conflict] of [[tickets, "business_day,ticket_id"], [projects, "business_day,project_id"]] as const) {
      if (!rows.length) continue;
      const { data, error } = await supabase.from("ems_task_assignments")
        .upsert(rows, { onConflict: conflict, ignoreDuplicates: true }).select("id");
      if (error) throw new Error(error.message);
      assigned += (data || []).length;
    }
  }
  return assigned;
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const session = await requireSession(event);
    if (!session) return unauthorized();
    const emp = session.employee as any;
    const isShowTech = emp.role === "show_tech";

    const supabase = supabaseAdmin();
    const day = todayBusinessDay();

    // Already on shift today? Then tasks were already handed out — don't deal again.
    const { data: existing, error: shiftErr } = await supabase
      .from("showtech_shifts").select("id")
      .eq("business_day", day).eq("employee_id", emp.id).maybeSingle();
    if (shiftErr) return json({ ok: false, error: shiftErr.message }, 500);

    let newlyAssigned = 0;

    if (!existing) {
      // ignoreDuplicates: a double-tap can't create two shifts.
      const { error: insErr } = await supabase
        .from("showtech_shifts")
        .upsert({ business_day: day, employee_id: emp.id, employee_name: emp.name },
                { onConflict: "business_day,employee_id", ignoreDuplicates: true });
      if (insErr) return json({ ok: false, error: insErr.message }, 500);
    }

    // How many tasks this person already has today.
    const table = isShowTech ? "xmas_task_assignments" : "ems_task_assignments";
    const mineRes = await supabase.from(table).select("ticket_id").eq("business_day", day).eq("employee_id", emp.id);
    if (mineRes.error) {
      return json({ ok: false, error: isShowTech
        ? mineRes.error.message
        : "The EMS task table hasn't been set up yet — run supabase/migrations/20261210_rotation_projects.sql in Supabase, then try again." }, 500);
    }
    const have = (mineRes.data || []).length;

    if (isShowTech) {
      // Show techs are dealt once; only retry if they ended up with nothing.
      if (have === 0) {
        const openRes = await supabase.from("xmas_tickets").select("id").eq("status", "open");
        if (openRes.error) return json({ ok: false, error: openRes.error.message }, 500);
        const pool = (openRes.data || []).map((t: any) => String(t.id));
        newlyAssigned = await deal(supabase, table, day, emp, pool, shareSize(pool.length), true);
        console.log(`[shift-start] ${emp.name} (show tech) ${day}: ${newlyAssigned} of ${pool.length} Christmas tickets.`);
      }
    } else if (have < EMS_TASKS) {
      // In Rotation: open work orders and projects with no owner and not given to the Show Tech group.
      const [tRes, pRes] = await Promise.all([
        supabase.from("tickets").select("id, tag, assigned_to, assigned_to_show_tech").eq("status", "open"),
        supabase.from("projects").select("id, tag, assigned_to, assigned_to_show_tech, status").neq("status", "closed"),
      ]);
      if (tRes.error) return json({ ok: false, error: tRes.error.message }, 500);
      const inRotation = (x: any) => !x.assigned_to && !x.assigned_to_show_tech;
      const pool = [
        ...(tRes.data || []).filter(inRotation).map((t: any) => ({ kind: "ticket" as const, id: String(t.id), tag: t.tag ?? null })),
        ...(pRes.error ? [] : (pRes.data || []).filter(inRotation).map((p: any) => ({ kind: "project" as const, id: String(p.id), tag: p.tag ?? null }))),
      ];
      newlyAssigned = await dealEms(supabase, day, emp, pool, EMS_TASKS - have);
      console.log(`[shift-start] ${emp.name} (EMS) ${day}: +${newlyAssigned} (had ${have}) from ${pool.length} in rotation.`);
    }

    const data = await loadTasks(supabase, emp);
    return json({ ok: true, newly_assigned: newlyAssigned, ...data });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
