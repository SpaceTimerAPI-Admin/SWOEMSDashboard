/**
 * GET /api/shift-tasks
 * The logged-in employee's tasks for today (Christmas tickets for Show Techs, work orders
 * for EMS), whether each is done, and everyone on shift with their progress.
 * Admins can look back at an earlier day (?day=YYYY-MM-DD) and also get, per on-shift
 * show tech, how many Christmas tickets they opened and closed. Auth required.
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { json, unauthorized } from "./_shared";
import { loadTasks } from "./_shift-tasks";
import { todayBusinessDay } from "./_eod-day";

export const handler: Handler = async (event) => {
  try {
    const session = await requireSession(event);
    if (!session) return unauthorized();
    const emp = session.employee as any;
    const isAdmin = emp.role === "admin";

    const asked = event.queryStringParameters?.day || "";
    const day = isAdmin && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : undefined;

    const data = await loadTasks(supabaseAdmin(), emp, { day, withActivity: isAdmin, withTeamTasks: true });
    return json({ ok: true, role: emp.role, today: todayBusinessDay(), ...data });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
