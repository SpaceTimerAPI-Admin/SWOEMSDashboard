/**
 * GET /api/office-dashboard
 * Public endpoint — no auth required.
 * Aggregates everything for the office display: stats, today's events, who is on
 * shift with their task progress, open Christmas tickets (phone GPS) and open EMS work
 * orders (AI-placed park spots) for the park map, work orders completed today, and today's
 * shifts from the uploaded weekly schedule PDF.
 */
import type { Handler } from "@netlify/functions";
import { supabaseAdmin } from "./_supabase";
import { json } from "./_shared";
import { loadTasks } from "./_shift-tasks";
import { queueUnplacedTickets } from "./_map-place";
import { loadScheduleDay } from "./_schedule-read";

const TZ = "America/New_York";

function todayET(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}

function todayRange() {
  const now = new Date();
  const dateStr = todayET();
  // Build 4 AM ET boundary correctly using the businessDayRange approach
  // Netlify runs in UTC — we cannot use new Date(`${date}T04:00:00`) as that's 4 AM UTC not ET
  const etOffset = (() => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: TZ, hour: "2-digit", hour12: false, timeZoneName: "shortOffset",
    }).formatToParts(now);
    const tzName = parts.find(p => p.type === "timeZoneName")?.value || "GMT-4";
    const match = tzName.match(/GMT([+-]\d+)/);
    return match ? parseInt(match[1]) * 60 : -240;
  })();
  const offsetMs = etOffset * 60 * 1000;
  // 4 AM ET = 4 AM local ET time = 4*60 - etOffset minutes in UTC
  const cutoffUtcMs = new Date(`${dateStr}T04:00:00Z`).getTime() - offsetMs;
  const start = cutoffUtcMs > now.getTime()
    ? new Date(cutoffUtcMs - 86400000)
    : new Date(cutoffUtcMs);
  return { start: start.toISOString(), end: now.toISOString() };
}

export const handler: Handler = async (event) => {
  try {
    const supabase = supabaseAdmin();
    const { start, end } = todayRange();
    const now = new Date();
    const today = todayET();

    const [
      // Counts: open tickets + open projects (combined = work orders)
      openTicketsCountRes,
      openProjectsCountRes,
      overdueTicketsRes,
      overdueProjectsRes,
      openedTodayRes,
      // Closed today
      closedTodayTicketsRes,
      closedTodayProjectsRes,
      // Open tickets — for the category breakdown and staleness stat
      openTicketsDetailRes,
      // BEO events today
      beoRes,
      // Open Christmas tickets for the park map
      xmasRes,
      // Who is on shift + their tasks
      shiftData,
    ] = await Promise.all([
      supabase.from("tickets").select("id", { count: "exact", head: true }).eq("status", "open"),
      supabase.from("projects").select("id", { count: "exact", head: true }).neq("status", "closed"),
      supabase.from("tickets").select("id", { count: "exact", head: true }).eq("status", "open").lt("sla_due_at", now.toISOString()),
      supabase.from("projects").select("id", { count: "exact", head: true }).neq("status", "closed").lt("sla_due_at", now.toISOString()),
      supabase.from("tickets").select("id", { count: "exact", head: true }).eq("status", "open").gte("created_at", start),

      supabase.from("tickets")
        .select("id, title, location, details, tag, closed_at, employees!tickets_assigned_to_fkey(name)")
        .eq("status", "closed").gte("closed_at", start).lte("closed_at", end)
        .order("closed_at", { ascending: false }).limit(30),

      supabase.from("projects")
        .select("id, title, location, details, tag, closed_at, employees!projects_assigned_to_fkey(name)")
        .eq("status", "closed").gte("closed_at", start).lte("closed_at", end)
        .order("closed_at", { ascending: false }).limit(15),

      supabase.from("tickets")
        .select("id, tag, created_at, ticket_comments(created_at)")
        .eq("status", "open"),

      // BEO events today
      supabase.from("beo_events")
        .select("id, event_name, event_date, pdf_url, beo_actions(id, action_type, completed_at)")
        .eq("event_date", today)
        .is("deleted_at", null)
        .order("event_name"),

      supabase.from("xmas_tickets")
        .select("id, location_friendly, description, tech_name, photo_url, lat, lon, created_at")
        .eq("status", "open")
        .order("created_at", { ascending: false }),

      loadTasks(supabase, { id: "" }, { withTeamTasks: true }).catch((e: any) => {
        console.error("[office-dashboard] shift data:", e?.message);
        return { team: [] as any[] };
      }),
    ]);

    const openTickets  = openTicketsCountRes.count || 0;
    const openProjects = openProjectsCountRes.count || 0;
    const openTotal    = openTickets + openProjects;
    const overdueTotal = (overdueTicketsRes.count || 0) + (overdueProjectsRes.count || 0);
    const openedToday  = openedTodayRes.count || 0;

    // Open tickets: days since each was last updated (for the staleness stat)
    const openTicketsDetail = (openTicketsDetailRes.data || []).map((t: any) => {
      const last = (t.ticket_comments || []).reduce((m: number, c: any) => Math.max(m, new Date(c.created_at).getTime()), 0);
      const since = last || new Date(t.created_at).getTime();
      return { tag: t.tag, days_since_update: Math.round(((now.getTime() - since) / 86400000) * 10) / 10 };
    });

    // Tag breakdown (tickets only since projects rarely have tags)
    const tagCounts: Record<string, number> = {};
    for (const t of openTicketsDetail) {
      const tag = t.tag || "Misc";
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    }

    // Avg age
    const avgAge = openTicketsDetail.length
      ? Math.round(openTicketsDetail.reduce((s, t) => s + t.days_since_update, 0) / openTicketsDetail.length * 10) / 10
      : 0;

    // Closed today — merge tickets + projects
    const closedToday = [
      ...(closedTodayTicketsRes.data || []).map((t: any) => ({
        id: t.id, title: t.title, location: t.location, details: t.details || "",
        tag: t.tag, closed_at: t.closed_at, type: "ticket",
        assigned_name: t.employees?.name || null,
      })),
      ...(closedTodayProjectsRes.data || []).map((p: any) => ({
        id: p.id, title: p.title, location: p.location, details: p.details || "",
        tag: p.tag, closed_at: p.closed_at, type: "project",
        assigned_name: p.employees?.name || null,
      })),
    ].sort((a, b) => new Date(b.closed_at).getTime() - new Date(a.closed_at).getTime());

    // On shift today — public view: names, roles and task progress, tasks kept minimal.
    const onShift = ((shiftData as any).team || []).map((m: any) => ({
      id: m.employee_id,
      name: m.name,
      role: m.role,
      started_at: m.started_at,
      total: m.total,
      done: m.done,
      tasks: (m.tasks || []).map((t: any) => ({
        kind: t.kind, id: t.ticket_id, title: t.title,
        location: t.kind === "xmas" ? null : t.location,
        done: t.done, closed: t.closed,
      })),
    }));

    const xmasOpen = (xmasRes.data || []).map((t: any) => ({
      id: t.id,
      location: t.location_friendly,
      description: t.description,
      reported_by: t.tech_name,
      photo_url: t.photo_url || null,
      lat: typeof t.lat === "number" ? t.lat : (t.lat != null ? Number(t.lat) : null),
      lon: typeof t.lon === "number" ? t.lon : (t.lon != null ? Number(t.lon) : null),
      created_at: t.created_at,
    }));

    // Open EMS work orders for the park map (spot picked by AI or an admin — see _map-place.ts).
    // Kept separate so the dashboard still works if the map columns aren't there yet.
    let emsMap: any[] = [];
    let emsUnplaced = 0;
    try {
      const { data: mapRows, error: mapErr } = await supabase
        .from("tickets")
        .select("id, title, location, details, tag, created_at, sla_due_at, map_lat, map_lon, map_confidence, map_input, employees!tickets_assigned_to_fkey(name)")
        .eq("status", "open")
        .order("created_at", { ascending: false });
      if (mapErr) throw new Error(mapErr.message);
      for (const t of mapRows || []) {
        const lat = t.map_lat != null ? Number(t.map_lat) : null;
        const lon = t.map_lon != null ? Number(t.map_lon) : null;
        const due = t.sla_due_at ? new Date(t.sla_due_at).getTime() : null;
        if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) { emsUnplaced++; continue; }
        emsMap.push({
          id: t.id, title: t.title, location: t.location, details: t.details || "",
          tag: t.tag || "Misc", created_at: t.created_at, sla_due_at: t.sla_due_at,
          is_overdue: due != null && due < now.getTime(),
          hours_left: due != null ? Math.max(0, Math.round((due - now.getTime()) / 3_600_000)) : null,
          assigned_name: (t as any).employees?.name || null,
          lat, lon, confidence: t.map_confidence === "low" ? "low" : "high",
        });
      }
      // Place any open tickets that don't have a spot yet (runs in the background).
      if ((mapRows || []).some((t: any) => t.map_input == null)) await queueUnplacedTickets(event, supabase, 3);
    } catch (e: any) {
      console.error("[office-dashboard] EMS map:", e?.message);
    }

    // Today's shifts from the uploaded weekly schedule PDF — public view: name, times and position only.
    // Includes shifts from last night that run past midnight. Kept separate so the dashboard still
    // works if the schedule tables aren't there.
    let scheduleToday: any = null;
    try {
      const day = await loadScheduleDay(supabase, today);
      const pub = (r: any) => ({
        name: r.person_name, start_at: r.start_at, end_at: r.end_at,
        start_label: r.start_label, end_label: r.end_label, role: r.role, work_date: r.work_date,
      });
      scheduleToday = {
        has_schedule: !!day.upload,
        shifts: [...day.overnight, ...day.shifts].filter((r: any) => !r.is_unassigned).map(pub),
        open_shifts: day.shifts.filter((r: any) => r.is_unassigned).length,
      };
    } catch (e: any) {
      console.error("[office-dashboard] schedule:", e?.message);
    }

    const beoEvents = (beoRes.data || []).map((ev: any) => {
      const actions = ev.beo_actions || [];
      const setup  = actions.find((a: any) => a.action_type === "setup");
      const strike = actions.find((a: any) => a.action_type === "strike");
      return {
        id: ev.id,
        event_name: ev.event_name,
        pdf_url: ev.pdf_url || null,
        setup_done:  !!setup?.completed_at,
        strike_done: !!strike?.completed_at,
      };
    });

    return json({
      ok: true,
      generated_at: now.toISOString(),
      stats: {
        open: openTotal,
        open_tickets: openTickets,
        open_projects: openProjects,
        overdue: overdueTotal,
        opened_today: openedToday,
        closed_today: closedToday.length,
        avg_age_days: avgAge,
        tag_breakdown: tagCounts,
      },
      closed_today: closedToday,
      beo_events: beoEvents,
      on_shift: onShift,
      schedule_today: scheduleToday,
      xmas_open: xmasOpen,
      ems_map: emsMap,
      ems_unplaced: emsUnplaced,
    });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
