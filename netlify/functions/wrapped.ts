/**
 * GET /api/wrapped?year=2026
 * "SWOEMS Wrapped": a year-in-review of work orders and the team GroupMe chat,
 * for the animated recap page at /wrapped.
 *
 * Signed-in EMS and admin accounts only (show techs get 403).
 * GroupMe is only ever summarised (counts, busiest times, top posters, top words
 * and emoji). No message text is returned.
 *
 * The team numbers are cached in memory for 10 minutes; the "your year" part is
 * worked out per person on every call from the same cached rows.
 */
import type { Handler } from "@netlify/functions";
import { supabaseAdmin } from "./_supabase";
import { requireSession } from "./_auth";
import { json, unauthorized } from "./_shared";

const TZ = "America/New_York";
const MAIN_GROUP_ID = process.env.GROUPME_GROUP_ID || "110927958";
const CACHE_MS = 10 * 60 * 1000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// ── Time helpers (everything is counted in park time) ──────────────────────────
const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", hour12: false, weekday: "short",
});
const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
type Parts = { year: number; month: number; day: string; hour: number; dow: number };
function etParts(iso: string): Parts | null {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return null;
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  const year = Number(p.year);
  const month = Number(p.month);
  return {
    year, month,
    day: `${p.year}-${p.month}-${p.day}`,
    hour: Number(p.hour) % 24,
    dow: WD[p.weekday] ?? 0,
  };
}

function inc(m: Map<string, number>, k: string, by = 1) { m.set(k, (m.get(k) || 0) + by); }
function top(m: Map<string, number>, n: number) {
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n)
    .map(([label, count]) => ({ label, count }));
}
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function titleCase(s: string) {
  return s.replace(/\s+/g, " ").trim().toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

async function fetchAll(table: string, select: string, apply: (q: any) => any, orderBy?: string) {
  const supabase = supabaseAdmin();
  const out: any[] = [];
  for (let from = 0; from < 50000; from += 1000) {
    let q = apply(supabase.from(table).select(select));
    if (orderBy) q = q.order(orderBy, { ascending: true });
    const { data, error } = await q.range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}
async function countRows(table: string, apply?: (q: any) => any) {
  const supabase = supabaseAdmin();
  let q = supabase.from(table).select("id", { count: "exact", head: true });
  if (apply) q = apply(q);
  const { count, error } = await q;
  return error ? 0 : (count || 0);
}

// ── Words for the chat slide ──────────────────────────────────────────────────
const STOP = new Set(`
a about above after again against all also am an and any are aren't around as at be because been before being below
between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each few for from
further had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how
how's i i'd i'll i'm i've if in into is isn't it it's its itself let's me more most mustn't my myself no nor not of off on
once only or other ought our ours ourselves out over own same shan't she she'd she'll she's should shouldn't so some such
than that that's the their theirs them themselves then there there's these they they'd they'll they're they've this those
through to too under until up very was wasn't we we'd we'll we're we've were weren't what what's when when's where where's
which while who who's whom why why's with won't would wouldn't you you'd you'll you're you've your yours yourself
yourselves just will want know going need like dont im ill cant wont didnt doesnt isnt thats theres youre theyre
get got gonna wanna yeah yea yes yep okay ok thanks thank please today tomorrow tonight morning night anyone someone
something anything everything everyone time come came look take took make made sure still back right good well again
think said says say thing things every even already maybe first last long send sent guys might through able getting
having probably though another believe either currently keep left leave turn turned call called bring find let also
much many really actually gonna lol lmao haha hahaha ill youll weve hey hi new one two three now see go going went
here there around today day days week let lets idea work working worked use used using way need needs needed done
put else ever since mean thats isn't aint wasnt arent yall y'all ya u ur us the and
`.split(/\s+/).filter(Boolean));
const NOT_SAFE = new Set(["fuck", "fucking", "shit", "damn", "bitch", "ass", "hell", "crap", "dick", "piss", "bullshit", "fucked"]);

const EMOJI_RE = /\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])*)*/gu;
const SKIN_RE = /[\u{1F3FB}-\u{1F3FF}]/gu;

function normName(s: string) {
  return (s || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z\s-]/g, " ").replace(/\s+/g, " ").trim();
}

// Match an employee to a GroupMe poster by name: "Andy Osborne" ↔ "Andy O",
// "DAN P MERRICK" ↔ "Dan Merrick". Only a single clear match counts.
function matchPoster(empName: string, posters: { id: string; names: Set<string> }[]): string | null {
  const e = normName(empName).split(" ").filter(Boolean);
  if (!e.length) return null;
  const first = e[0];
  const last = e.length > 1 ? e[e.length - 1] : "";
  const exact: string[] = [];
  const loose: string[] = [];
  for (const p of posters) {
    let isExact = false, isLoose = false;
    for (const raw of p.names) {
      const g = normName(raw).split(" ").filter(Boolean);
      if (!g.length || g[0] !== first) continue;
      const gl = g.length > 1 ? g[g.length - 1] : "";
      if (gl && last && gl === last) isExact = true;
      else if (gl && last && (last.startsWith(gl) || gl[0] === last[0])) isLoose = true;
    }
    if (isExact) exact.push(p.id);
    else if (isLoose) loose.push(p.id);
  }
  if (exact.length === 1) return exact[0];
  if (!exact.length && loose.length === 1) return loose[0];
  return null;
}

// ── Cached year data ──────────────────────────────────────────────────────────
type YearData = { at: number; team: any; work: any[]; chat: any[]; posters: { id: string; names: Set<string> }[]; closerRank: Map<string, number>; posterRank: Map<string, number> };
const cache = new Map<number, YearData>();

async function loadYear(year: number): Promise<YearData> {
  const hit = cache.get(year);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;

  const start = new Date(Date.UTC(year, 0, 1, 5)).toISOString(); // Jan 1, 00:00 ET
  const end = new Date(Date.UTC(year + 1, 0, 1, 5)).toISOString();
  const inYear = (q: any) => q.gte("created_at", start).lt("created_at", end);

  const [tickets, projects, employees, places, chatRows, ticketComments, projectComments,
    ticketPhotos, projectPhotos, xmasTotal, xmasFixed, beoEvents, inventoryItems, inventoryEvents, elijah, eods, shiftLogs] = await Promise.all([
    fetchAll("tickets", "id,title,location,tag,status,created_by,closed_by,created_at,closed_at,sla_due_at", inYear, "id"),
    fetchAll("projects", "id,title,location,tag,status,created_by,closed_by,created_at,closed_at,sla_due_at", inYear, "id"),
    fetchAll("employees", "id,name,role", (q) => q),
    fetchAll("park_places", "name,aliases", (q) => q),
    fetchAll("groupme_messages", "id,sender_user_id,sender_name,text,created_at,attachments_json,sender_type:raw_payload->>sender_type",
      (q) => inYear(q).eq("group_id", MAIN_GROUP_ID), "id"),
    countRows("ticket_comments", inYear),
    countRows("project_comments", inYear),
    countRows("ticket_photos"),
    countRows("project_photos"),
    countRows("xmas_tickets", inYear),
    countRows("xmas_tickets", (q) => inYear(q).eq("status", "fixed")),
    countRows("beo_events", (q) => q.gte("event_date", `${year}-01-01`).lte("event_date", `${year}-12-31`)),
    countRows("inventory_items"),
    countRows("inventory_events", inYear),
    countRows("elijah_conversations", inYear),
    countRows("end_of_day_reports", inYear),
    countRows("shift_log_entries", inYear),
  ]);

  const empName = new Map<string, string>(employees.map((e: any) => [e.id, e.name]));
  const firstNames = new Set<string>();
  for (const e of employees) for (const w of normName(e.name).split(/[\s-]+/)) if (w.length >= 3) firstNames.add(w);

  // Location spellings → one park spot
  const alias = new Map<string, string>();
  for (const p of places) {
    alias.set(String(p.name).toLowerCase(), p.name);
    for (const a of (p.aliases || [])) {
      const k = String(a).toLowerCase().trim();
      if (k && !k.includes("unknown")) alias.set(k, p.name);
    }
  }
  const spot = (loc: string) => {
    const k = (loc || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!k || k.includes("unknown") || k === "n/a" || k === "na") return "";
    return alias.get(k) || titleCase(loc);
  };

  // ── Work orders ──
  const work = [
    ...tickets.map((t: any) => ({ ...t, _kind: "ticket" })),
    ...projects.map((p: any) => ({ ...p, _kind: "project" })),
  ];
  const months = new Array(12).fill(0);
  const dows = new Array(7).fill(0);
  const hours = new Array(24).fill(0);
  const tags = new Map<string, number>();
  const spots = new Map<string, number>();
  const days = new Map<string, number>();
  const closers = new Map<string, number>();
  const reporters = new Map<string, number>();
  const closeMins: number[] = [];
  let closed = 0, onTime = 0, late = 0, firstAt: string | null = null;
  for (const w of work) {
    const p = etParts(w.created_at);
    if (!p) continue;
    if (!firstAt || w.created_at < firstAt) firstAt = w.created_at;
    months[p.month - 1]++; dows[p.dow]++; hours[p.hour]++;
    inc(days, p.day);
    if (w.tag) inc(tags, w.tag);
    const s = spot(w.location);
    if (s) inc(spots, s);
    if (w.created_by && empName.has(w.created_by)) inc(reporters, w.created_by);
    if (w.status === "closed" || w.closed_at) {
      closed++;
      if (w.closed_by && empName.has(w.closed_by)) inc(closers, w.closed_by);
      if (w.closed_at) {
        const mins = (Date.parse(w.closed_at) - Date.parse(w.created_at)) / 60000;
        if (Number.isFinite(mins) && mins >= 0 && w._kind === "ticket") closeMins.push(mins);
        if (w.sla_due_at) (Date.parse(w.closed_at) <= Date.parse(w.sla_due_at) ? onTime++ : late++);
      }
    }
  }
  const busiestMonth = months.indexOf(Math.max(...months));
  const busiestDow = dows.indexOf(Math.max(...dows));
  const peakHour = hours.indexOf(Math.max(...hours));
  const dayList = top(days, 50);
  const bestDayCount = dayList[0]?.count || 0;
  const bestDays = dayList.filter((d) => d.count === bestDayCount).map((d) => d.label).sort();
  const name = (id: string) => empName.get(id) || "Someone";
  const closerList = top(closers, 50);
  const closerRank = new Map<string, number>(closerList.map((c, i) => [c.label, i + 1]));

  // ── GroupMe ──
  const chat = chatRows.filter((m: any) => (m.sender_type || "user") === "user" && m.sender_user_id);
  const botPosts = chatRows.filter((m: any) => m.sender_type === "bot").length;
  const cMonths = new Array(12).fill(0);
  const cDows = new Array(7).fill(0);
  const cHours = new Array(24).fill(0);
  const cDays = new Map<string, number>();
  const posterCount = new Map<string, number>();
  const posterNames = new Map<string, Set<string>>();
  const posterLatest = new Map<string, { name: string; at: string }>();
  const words = new Map<string, number>();
  const emoji = new Map<string, number>();
  let photos = 0, videos = 0, mentions = 0, replies = 0, questions = 0, laughs = 0, thanks = 0, shouts = 0;
  for (const m of chat) {
    const p = etParts(m.created_at);
    if (!p) continue;
    cMonths[p.month - 1]++; cDows[p.dow]++; cHours[p.hour]++;
    inc(cDays, p.day);
    const id = String(m.sender_user_id);
    inc(posterCount, id);
    if (m.sender_name) {
      if (!posterNames.has(id)) posterNames.set(id, new Set());
      posterNames.get(id)!.add(m.sender_name);
      const prev = posterLatest.get(id);
      if (!prev || m.created_at > prev.at) posterLatest.set(id, { name: m.sender_name, at: m.created_at });
    }
    const atts = Array.isArray(m.attachments_json) ? m.attachments_json : [];
    for (const a of atts) {
      if (a?.type === "image") photos++;
      else if (a?.type === "video") videos++;
      else if (a?.type === "mentions") mentions++;
      else if (a?.type === "reply") replies++;
    }
    const text: string = m.text || "";
    if (!text) continue;
    if (text.includes("?")) questions++;
    if (/\b(lol|lmao|lmfao|haha\w*|hehe\w*)\b|😂|🤣|😭/i.test(text)) laughs++;
    if (/\b(thanks|thank you|thx|ty|appreciate it)\b/i.test(text)) thanks++;
    const letters = text.replace(/[^A-Za-z]/g, "");
    if (letters.length >= 6 && letters === letters.toUpperCase()) shouts++;
    for (const e of text.match(EMOJI_RE) || []) {
      const k = e.replace(SKIN_RE, "").replace(/\u200D[\u2640\u2642]\uFE0F?/g, "");
      if (k && !/^[\u2640\u2642\u00A9\u00AE\u2122]/.test(k)) inc(emoji, k);
    }
    const clean = text.toLowerCase().replace(/https?:\/\/\S+/g, " ").replace(/[’]/g, "'");
    for (const raw of clean.match(/[a-z][a-z']{3,}/g) || []) {
      const w = raw.replace(/'s$/, "").replace(/'/g, "");
      if (w.length < 4 || STOP.has(w) || STOP.has(raw) || NOT_SAFE.has(w) || firstNames.has(w)) continue;
      inc(words, w);
    }
  }
  // Leave people's names out of the word list
  for (const names of posterNames.values()) for (const n of names) for (const tok of normName(n).split(/[\s-]+/)) words.delete(tok);
  const posterList = top(posterCount, 50).map((p) => ({ id: p.label, name: posterLatest.get(p.label)?.name || "Someone", count: p.count }));
  const posterRank = new Map<string, number>(posterList.map((p, i) => [p.id, i + 1]));
  const cDayList = top(cDays, 1);
  const cBusiestMonth = cMonths.indexOf(Math.max(...cMonths));

  const team = {
    year,
    generated_at: new Date().toISOString(),
    first_day: firstAt ? etParts(firstAt)?.day : null,
    work: {
      total: work.length,
      tickets: tickets.length,
      projects: projects.length,
      closed,
      open: work.length - closed,
      months: months.map((n, i) => ({ label: MONTHS[i], count: n })),
      busiest_month: { label: MONTHS[busiestMonth], full: new Date(Date.UTC(year, busiestMonth, 15)).toLocaleString("en-US", { month: "long", timeZone: "UTC" }), count: months[busiestMonth] },
      weekdays: dows.map((n, i) => ({ label: DAYS[i].slice(0, 3), count: n })),
      busiest_weekday: { label: DAYS[busiestDow], count: dows[busiestDow] },
      peak_hour: peakHour,
      busiest_days: { days: bestDays.slice(0, 3), tied: bestDays.length, count: bestDayCount },
      tags: top(tags, 8),
      spots: top(spots, 5),
      spot_count: spots.size,
      median_close_minutes: median(closeMins),
      on_time_pct: onTime + late ? Math.round((onTime / (onTime + late)) * 100) : null,
      closers: closerList.slice(0, 5).map((c) => ({ name: name(c.label), count: c.count })),
      reporters: top(reporters, 3).map((c) => ({ name: name(c.label), count: c.count })),
      comments: ticketComments + projectComments,
      photos: ticketPhotos + projectPhotos,
    },
    extras: {
      xmas_total: xmasTotal,
      xmas_fixed: xmasFixed,
      beo_events: beoEvents,
      inventory_items: inventoryItems,
      inventory_moves: inventoryEvents,
      elijah_questions: elijah,
      eod_reports: eods,
      shift_log_notes: shiftLogs,
    },
    chat: {
      total: chat.length,
      bot_posts: botPosts,
      posters: posterList.length,
      top_posters: posterList.slice(0, 5).map((p) => ({ name: p.name, count: p.count })),
      months: cMonths.map((n, i) => ({ label: MONTHS[i], count: n })),
      busiest_month: { label: MONTHS[cBusiestMonth], full: new Date(Date.UTC(year, cBusiestMonth, 15)).toLocaleString("en-US", { month: "long", timeZone: "UTC" }), count: cMonths[cBusiestMonth] },
      busiest_day: cDayList[0] ? { day: cDayList[0].label, count: cDayList[0].count } : null,
      busiest_weekday: { label: DAYS[cDows.indexOf(Math.max(...cDows))] },
      peak_hour: cHours.indexOf(Math.max(...cHours)),
      hours: cHours,
      photos, videos, mentions, replies, questions, laughs, thanks, shouts,
      top_words: top(words, 12),
      top_emoji: top(emoji, 6),
    },
  };

  const posters = [...posterNames.entries()].map(([id, names]) => ({ id, names }));
  const data: YearData = { at: Date.now(), team, work, chat, posters, closerRank, posterRank };
  cache.set(year, data);
  return data;
}

function personal(d: YearData, emp: { id: string; name: string }) {
  const mine = d.work.filter((w) => w.closed_by === emp.id);
  const logged = d.work.filter((w) => w.created_by === emp.id).length;
  const tags = new Map<string, number>();
  const hours = new Array(24).fill(0);
  for (const w of mine) {
    if (w.tag) inc(tags, w.tag);
    const p = etParts(w.closed_at || w.created_at);
    if (p) hours[p.hour]++;
  }
  const posterId = matchPoster(emp.name, d.posters);
  let messages = 0, chatPeak: number | null = null;
  if (posterId) {
    const ch = new Array(24).fill(0);
    for (const m of d.chat) if (String(m.sender_user_id) === posterId) {
      messages++;
      const p = etParts(m.created_at);
      if (p) ch[p.hour]++;
    }
    chatPeak = messages ? ch.indexOf(Math.max(...ch)) : null;
  }
  const first = (emp.name || "").replace(/\(.*?\)/g, "").trim().split(/\s+/)[0] || "you";
  return {
    first_name: first.charAt(0).toUpperCase() + first.slice(1).toLowerCase(),
    closed: mine.length,
    logged,
    closer_rank: d.closerRank.get(emp.id) || null,
    closer_count: d.closerRank.size,
    top_tag: top(tags, 1)[0]?.label || null,
    peak_hour: mine.length ? hours.indexOf(Math.max(...hours)) : null,
    messages,
    poster_rank: posterId ? d.posterRank.get(posterId) || null : null,
    poster_count: d.posterRank.size,
    chat_peak_hour: chatPeak,
    chat_matched: !!posterId,
  };
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "GET") return json({ ok: false, error: "Method not allowed" }, 405);
    const session = await requireSession(event);
    if (!session) return unauthorized();
    if (session.employee.role === "show_tech") return json({ ok: false, error: "Not available for show tech accounts" }, 403);

    const y = Number(event.queryStringParameters?.year || 2026);
    const year = Number.isInteger(y) && y >= 2026 && y <= 2100 ? y : 2026;
    const d = await loadYear(year);
    return json({ ok: true, team: d.team, me: personal(d, session.employee as any) });
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
