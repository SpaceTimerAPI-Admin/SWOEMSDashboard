/**
 * Shared logic for shifts and "Today's Tasks", for both EMS and Show Techs.
 *  - Show Techs get about 1/4 of the open Christmas tickets at shift start.
 *  - EMS (and Admins) get 2 skill-matched work orders / projects that are "In Rotation" at shift start.
 *    In Rotation = open and not owned by anyone (no assigned person, not the Show Tech group).
 *    Assigning a person as owner takes an item out of the rotation.
 * Shifts live in showtech_shifts (one row per person per business day, any role).
 * Everything is keyed by business day (4 AM ET cutoff), so it resets by itself each night.
 */
import { todayBusinessDay, businessDayRange } from "./_eod-day";

export const SHARE = 4;        // each show tech gets about 1/4 of the open Christmas tickets
export const EMS_TASKS = 2;    // each EMS tech gets 2 work orders

/** How many Christmas tickets one show tech should get out of `openCount` open tickets. */
export function shareSize(openCount: number): number {
  if (openCount <= 0) return 0;
  return Math.max(1, Math.round(openCount / SHARE));
}

export function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export type Task = {
  kind: "xmas" | "work_order" | "project";
  employee_id: string;
  ticket_id: string;            // Christmas ids are numbers, work order / project ids are uuids — all as strings
  link: string;                 // where the ticket opens in SWOEMS
  assigned_at: string;
  title: string;
  location: string | null;
  description: string | null;
  reported_by: string | null;
  created_at: string | null;
  status: string;
  photo_url: string | null;
  updated: boolean;             // an update was added after it was assigned
  closed: boolean;              // fixed / closed
  done: boolean;                // updated or closed — what the progress bars count
  last_update: { author: string; body: string; created_at: string } | null;
};

export type TeamRow = {
  employee_id: string;
  name: string;
  role: string;
  started_at: string;
  total: number;
  done: number;
  updated: number;              // kept for older screens
  is_me: boolean;
  opened?: number;
  closed?: number;
  tasks?: Task[];
};

/** Everyone on shift for a business day, with all of their tasks. */
export async function loadDay(supabase: any, day: string): Promise<{ shifts: any[]; tasks: Task[]; roles: Map<string, string> }> {
  const [shiftsRes, xRes, eRes] = await Promise.all([
    supabase.from("showtech_shifts").select("employee_id, employee_name, started_at")
      .eq("business_day", day).order("started_at", { ascending: true }),
    supabase.from("xmas_task_assignments").select("ticket_id, employee_id, assigned_at").eq("business_day", day),
    supabase.from("ems_task_assignments").select("*").eq("business_day", day),
  ]);
  if (shiftsRes.error) throw new Error(shiftsRes.error.message);
  const shifts = shiftsRes.data || [];
  const xAssigns = xRes.error ? [] : (xRes.data || []);
  const eAssigns = eRes.error ? [] : (eRes.data || []); // empty until the EMS table is created

  const empIds = [...new Set(shifts.map((s: any) => s.employee_id))];
  const xIds = xAssigns.map((a: any) => a.ticket_id);
  const eIds = eAssigns.filter((a: any) => a.ticket_id).map((a: any) => a.ticket_id);
  const pIds = eAssigns.filter((a: any) => a.project_id).map((a: any) => a.project_id);

  const [empRes, xtRes, xcRes, etRes, ecRes, ptRes, pcRes] = await Promise.all([
    empIds.length ? supabase.from("employees").select("id, role").in("id", empIds) : { data: [] },
    xIds.length ? supabase.from("xmas_tickets")
      .select("id, location_friendly, description, tech_name, status, created_at, photo_url").in("id", xIds) : { data: [] },
    xIds.length ? supabase.from("xmas_ticket_comments")
      .select("ticket_id, author, body, created_at").in("ticket_id", xIds).order("created_at", { ascending: true }) : { data: [] },
    eIds.length ? supabase.from("tickets")
      .select("id, title, location, details, status, created_at, closed_at").in("id", eIds) : { data: [] },
    eIds.length ? supabase.from("ticket_comments")
      .select("ticket_id, comment, created_at, employees!ticket_comments_employee_id_fkey(name)")
      .in("ticket_id", eIds).order("created_at", { ascending: true }) : { data: [] },
    pIds.length ? supabase.from("projects")
      .select("id, title, location, details, status, created_at, closed_at").in("id", pIds) : { data: [] },
    pIds.length ? supabase.from("project_comments")
      .select("project_id, comment, created_at, employees!project_comments_employee_id_fkey(name)")
      .in("project_id", pIds).order("created_at", { ascending: true }) : { data: [] },
  ]);

  const roles = new Map<string, string>((empRes.data || []).map((e: any) => [e.id, e.role || "ems"]));
  const tasks: Task[] = [];

  const xTickets = new Map((xtRes.data || []).map((t: any) => [String(t.id), t]));
  for (const a of xAssigns) {
    const t: any = xTickets.get(String(a.ticket_id));
    if (!t) continue; // ticket was deleted
    const since = new Date(a.assigned_at).getTime();
    const ups = (xcRes.data || []).filter((c: any) => String(c.ticket_id) === String(a.ticket_id) && new Date(c.created_at).getTime() >= since);
    const last = ups[ups.length - 1] || null;
    const closed = t.status === "fixed";
    tasks.push({
      kind: "xmas", employee_id: a.employee_id, ticket_id: String(a.ticket_id), link: `/christmas/${a.ticket_id}`,
      assigned_at: a.assigned_at, title: t.location_friendly || `Christmas ticket #${a.ticket_id}`,
      location: t.location_friendly, description: t.description, reported_by: t.tech_name, created_at: t.created_at,
      status: t.status, photo_url: t.photo_url || null, updated: !!last, closed, done: !!last || closed,
      last_update: last ? { author: last.author, body: last.body, created_at: last.created_at } : null,
    });
  }

  const eTickets = new Map((etRes.data || []).map((t: any) => [String(t.id), t]));
  for (const a of eAssigns.filter((x: any) => x.ticket_id)) {
    const t: any = eTickets.get(String(a.ticket_id));
    if (!t) continue;
    const since = new Date(a.assigned_at).getTime();
    const ups = (ecRes.data || []).filter((c: any) => String(c.ticket_id) === String(a.ticket_id) && new Date(c.created_at).getTime() >= since);
    const last = ups[ups.length - 1] || null;
    const closed = t.status === "closed";
    tasks.push({
      kind: "work_order", employee_id: a.employee_id, ticket_id: String(a.ticket_id), link: `/tickets/${a.ticket_id}`,
      assigned_at: a.assigned_at, title: t.title, location: t.location, description: t.details, reported_by: null,
      created_at: t.created_at, status: t.status, photo_url: null, updated: !!last, closed, done: !!last || closed,
      last_update: last ? { author: last.employees?.name || "Staff", body: last.comment, created_at: last.created_at } : null,
    });
  }

  const pRows = new Map((ptRes.data || []).map((p: any) => [String(p.id), p]));
  for (const a of eAssigns.filter((x: any) => x.project_id)) {
    const p: any = pRows.get(String(a.project_id));
    if (!p) continue;
    const since = new Date(a.assigned_at).getTime();
    const ups = (pcRes.data || []).filter((c: any) => String(c.project_id) === String(a.project_id) && new Date(c.created_at).getTime() >= since);
    const last = ups[ups.length - 1] || null;
    const closed = p.status === "closed";
    tasks.push({
      kind: "project", employee_id: a.employee_id, ticket_id: String(a.project_id), link: `/projects/${a.project_id}`,
      assigned_at: a.assigned_at, title: p.title, location: p.location, description: p.details, reported_by: null,
      created_at: p.created_at, status: p.status, photo_url: null, updated: !!last, closed, done: !!last || closed,
      last_update: last ? { author: last.employees?.name || "Staff", body: last.comment, created_at: last.created_at } : null,
    });
  }

  return { shifts, tasks, roles };
}

/** One person's tasks, plus everyone on shift with their progress. */
export async function loadTasks(
  supabase: any,
  emp: { id: string },
  opts: { day?: string; withActivity?: boolean; withTeamTasks?: boolean } = {},
) {
  const day = opts.day || todayBusinessDay();
  const { shifts, tasks, roles } = await loadDay(supabase, day);

  const sortTasks = (list: Task[]) =>
    [...list].sort((a, b) => Number(a.done) - Number(b.done) || a.title.localeCompare(b.title));

  // Admin view: Christmas tickets each on-shift show tech opened and closed that day.
  const activity = opts.withActivity ? await loadActivity(supabase, day, shifts) : null;

  const team: TeamRow[] = shifts.map((s: any) => {
    const theirs = tasks.filter(t => t.employee_id === s.employee_id);
    const role = roles.get(s.employee_id) || "ems";
    return {
      employee_id: s.employee_id,
      name: s.employee_name,
      role,
      started_at: s.started_at,
      total: theirs.length,
      done: theirs.filter(t => t.done).length,
      updated: theirs.filter(t => t.done).length,
      is_me: s.employee_id === emp.id,
      ...(activity && role === "show_tech" ? activity.get(s.employee_id) : {}),
      ...(opts.withTeamTasks ? { tasks: sortTasks(theirs) } : {}),
    };
  });

  return {
    business_day: day,
    on_shift: shifts.some((s: any) => s.employee_id === emp.id),
    tasks: sortTasks(tasks.filter(t => t.employee_id === emp.id)),
    team,
  };
}

/**
 * Per on-shift tech for one business day:
 *   opened — Christmas tickets they created that day
 *   closed — Christmas tickets they marked fixed that day (and that are still fixed)
 * Uses the recorded opened/fixed events. A ticket with no recorded opener (created
 * before tracking existed, or while logged out) is matched on the name typed on it.
 */
async function loadActivity(supabase: any, day: string, shifts: any[]) {
  const { start, end } = businessDayRange(day);
  const out = new Map<string, { opened: number; closed: number }>();
  for (const s of shifts) out.set(s.employee_id, { opened: 0, closed: 0 });
  if (shifts.length === 0) return out;

  const [createdRes, eventsRes] = await Promise.all([
    supabase.from("xmas_tickets").select("id, tech_name, created_at")
      .gte("created_at", start).lte("created_at", end),
    supabase.from("xmas_ticket_events").select("ticket_id, action, employee_id, created_at")
      .gte("created_at", start).lte("created_at", end)
      .order("created_at", { ascending: true }),
  ]);
  const created: any[] = createdRes.data || [];
  const events: any[]  = eventsRes.data || []; // empty if the events table doesn't exist yet

  // Opened
  const openerByTicket = new Map<number, string | null>();
  for (const e of events) if (e.action === "opened") openerByTicket.set(Number(e.ticket_id), e.employee_id);
  const idByName = new Map<string, string>(
    shifts.map((s: any): [string, string] => [String(s.employee_name || "").trim().toLowerCase(), s.employee_id]));
  for (const t of created) {
    const recorded = openerByTicket.get(Number(t.id));
    const who = recorded || idByName.get(String(t.tech_name || "").trim().toLowerCase());
    if (who && out.has(who)) out.get(who)!.opened++;
  }

  // Closed — the last fixed/reopened event of the day decides; reopened tickets don't count.
  const lastByTicket = new Map<number, any>();
  for (const e of events) if (e.action === "fixed" || e.action === "reopened") lastByTicket.set(Number(e.ticket_id), e);
  for (const e of lastByTicket.values()) {
    if (e.action === "fixed" && e.employee_id && out.has(e.employee_id)) out.get(e.employee_id)!.closed++;
  }
  return out;
}
