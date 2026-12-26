/**
 * Reads the "Weekly Schedule" PDF (Crystal Reports, "Weekly Schedule for ENT Maintenance Support")
 * from the text pieces pdf.js finds on each page, using where each piece sits on the page.
 *
 * Layout of the template:
 *   - a header row of 7 day names (Thursday … Wednesday) with the date under each one
 *   - a name column on the left: "LAST, FIRST M", then "NN.NN Hours", then "Type: X"
 *   - one table row per person; a row with no name holds another shift of the person above
 *     (it can also start the next page)
 *   - in a day cell: "6:00 AM - 2:30 PM" on the row's top line, then the position (1-2 lines),
 *     sometimes "Off" under it; a cell holding only "Off", "OFF" or "PTO" means not working
 *
 * Nothing here guesses. Anything that doesn't fit the template becomes an error (the upload is
 * refused) or a warning (the admin sees it in the preview before saving).
 *
 * Pure code: no pdf.js, no database, so it can be tested on its own.
 */

export type TextItem = { str: string; x: number; y: number; w: number; h: number };
export type PageText = { page: number; width: number; height: number; items: TextItem[] };

export type IssueLevel = "error" | "warning" | "info";
export type Issue = { level: IssueLevel; code: string; message: string; page?: number; person?: string };

export type EntryKind = "shift" | "off" | "pto" | "other";

export type ParsedEntry = {
  person_key: string;          // the name exactly as printed (asterisks removed), used to remember account links
  work_date: string;           // YYYY-MM-DD, the day column the shift is in
  kind: EntryKind;
  start_label: string | null;  // "6:00 AM" exactly as printed
  end_label: string | null;
  start_min: number | null;    // minutes after midnight of work_date
  end_min: number | null;      // minutes after midnight of work_date; past 1440 when it ends the next day
  role: string | null;         // "SWF TECH EMS CHR Park Tech Lead"
  flags: string[];             // extra words printed under the shift, like "Off"
  status_text: string | null;  // for off / pto / other: the word printed in the cell
  page: number;
  row: number;                 // table row number across the whole PDF (1 = first row)
  sort: number;
};

export type HoursCheck = "ok" | "pto" | "mismatch" | "na";

export type ParsedPerson = {
  key: string;
  raw: string;                 // as printed, e.g. "CARTELLI, AIDEN *"
  display: string;             // "Aiden Cartelli"
  first: string;
  last: string;
  is_unassigned: boolean;
  stated_hours: number | null; // "40.00 Hours"
  type: string | null;         // "Type: T" -> "T"
  counted_hours: number;       // from the shifts read, with the 30 minute break rule
  hours_check: HoursCheck;
  shift_count: number;
  extra_rows: number;          // rows with no name that were given to this person
  pages: number[];
};

export type ParseResult = {
  ok: boolean;                 // true when there are no errors
  title: string | null;
  stage: string | null;
  valid_as_of: string | null;
  page_count: number;
  week: { start: string; end: string; dates: string[]; days: string[] } | null;
  people: ParsedPerson[];
  entries: ParsedEntry[];
  issues: Issue[];
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DATE_RE = /^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})$/;
const TIME_RANGE_RE = /^(\d{1,2}):(\d{2})\s*([AP])\.?\s*M\.?\s*[-–—]\s*(\d{1,2}):(\d{2})\s*([AP])\.?\s*M\.?$/i;
const HAS_TIME_RE = /\d{1,2}:\d{2}\s*[AP]\.?\s*M/i;
const HOURS_RE = /^(\d+(?:\.\d+)?)\s*Hours?$/i;
const TYPE_RE = /^Type:\s*(.*)$/i;
const STATUS_WORDS: Record<string, EntryKind> = {
  "off": "off", "day off": "off", "request off": "off", "requested off": "off",
  "pto": "pto", "vacation": "pto", "holiday": "pto", "sick": "pto", "loa": "pto",
};
const FOOTER_RE = /^(Scheduled Hours:|Unassigned Hours:|Key:|Data valid as of|Page \d+ of \d+)/i;

const LINE_TOL = 2.5;          // pieces this close vertically are on the same line
const ROW_MIN_GAP = 30;        // a new table row starts at least this far below the last one (rows are ~44pt)
const ROW_TYPICAL_MIN = 38;    // rows closer than this get a warning

type Line = { text: string; y: number; x: number; right: number };

function centerX(it: TextItem) { return it.x + it.w / 2; }
function norm(s: string) { return s.replace(/\s+/g, " ").trim(); }

/** Groups pieces into lines (same height on the page), left to right. */
function toLines(items: TextItem[]): Line[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: { y: number; items: TextItem[] }[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(it.y - last.y) <= LINE_TOL) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  return lines.map(l => {
    const its = l.items.sort((a, b) => a.x - b.x);
    return {
      text: norm(its.map(i => i.str).join(" ")),
      y: Math.min(...its.map(i => i.y)),
      x: Math.min(...its.map(i => i.x)),
      right: Math.max(...its.map(i => i.x + i.w)),
    };
  });
}

function pad(n: number) { return String(n).padStart(2, "0"); }
function isoDate(y: number, m: number, d: number) { return `${y}-${pad(m)}-${pad(d)}`; }
function addDays(iso: string, n: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return isoDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
function weekdayOf(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function validDate(y: number, m: number, d: number) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** "6:00 AM - 2:30 PM" -> minutes. End before (or at) start means it ends the next day. */
export function parseTimeRange(text: string): { start: number; end: number; startLabel: string; endLabel: string } | null {
  const m = norm(text).match(TIME_RANGE_RE);
  if (!m) return null;
  const toMin = (h: string, mi: string, ap: string) => {
    const hh = Number(h), mm = Number(mi);
    if (hh < 1 || hh > 12 || mm > 59) return null;
    const pm = ap.toUpperCase() === "P";
    return ((hh % 12) + (pm ? 12 : 0)) * 60 + mm;
  };
  const s = toMin(m[1], m[2], m[3]);
  const e0 = toMin(m[4], m[5], m[6]);
  if (s == null || e0 == null) return null;
  const e = e0 <= s ? e0 + 1440 : e0;
  const label = (h: string, mi: string, ap: string) => `${Number(h)}:${mi} ${ap.toUpperCase()}M`;
  return { start: s, end: e, startLabel: label(m[1], m[2], m[3]), endLabel: label(m[4], m[5], m[6]) };
}

/** Paid hours for one shift: 30 minute unpaid break on shifts of 6 hours or more (matches the PDF's totals). */
export function paidHours(startMin: number, endMin: number) {
  const h = (endMin - startMin) / 60;
  return h >= 6 ? h - 0.5 : h;
}

/** "MCHUGH" -> "McHugh", "O'NEIL" -> "O'Neil", "SMITH-JONES" -> "Smith-Jones". */
export function smartCase(word: string): string {
  return word
    .toLowerCase()
    .replace(/(^|[\s\-'’])([a-z])/g, (_, p, c) => p + c.toUpperCase())
    .replace(/\bMc([a-z])/g, (_, c) => "Mc" + c.toUpperCase());
}

/** Splits "CARTELLI, AIDEN *" into its parts. */
export function parsePersonName(raw: string): { key: string; first: string; last: string; display: string; unassigned: boolean; ok: boolean } {
  const key = norm(raw.replace(/\*+\s*$/, ""));
  if (/^unassigned$/i.test(key)) return { key: "UNASSIGNED", first: "", last: "", display: "Open shift", unassigned: true, ok: true };
  const m = key.match(/^([^,]+),\s*(.+)$/);
  if (!m) return { key, first: key, last: "", display: smartCase(key), unassigned: false, ok: false };
  const last = norm(m[1]);
  const rest = norm(m[2]).split(" ");
  // A lone trailing letter is a middle initial: "OSBORNE, ANDY M" -> first "ANDY"
  const firstParts = rest.length > 1 && /^[A-Za-z]\.?$/.test(rest[rest.length - 1]) ? rest.slice(0, -1) : rest;
  const first = firstParts.join(" ");
  return { key, first, last, display: `${smartCase(first)} ${smartCase(last)}`, unassigned: false, ok: true };
}

type Header = {
  colCenters: number[];
  bounds: { left: number; right: number }[];
  dayIdx: number[];            // weekday number of each column (0 = Sunday)
  dates: (string | null)[];    // date printed under each column on this page
  bodyTop: number;
  bodyBottom: number;
};

function findHeader(p: PageText, issues: Issue[]): Header | null {
  const lines = p.items.filter(it => it.str.trim());
  const dayItems: { idx: number; it: TextItem }[] = [];
  for (const it of lines) {
    const idx = DAY_NAMES.findIndex(d => d.toLowerCase() === it.str.trim().toLowerCase());
    if (idx >= 0 && it.y < p.height * 0.35) dayItems.push({ idx, it });
  }
  // Keep only the header line: the topmost occurrence of each day name.
  const byDay = new Map<number, TextItem>();
  for (const d of dayItems) {
    const cur = byDay.get(d.idx);
    if (!cur || d.it.y < cur.y) byDay.set(d.idx, d.it);
  }
  if (byDay.size !== 7) {
    issues.push({ level: "error", code: "no_header", page: p.page, message: `Page ${p.page} doesn't have the 7 day names across the top, so it doesn't look like the weekly schedule template.` });
    return null;
  }
  const cols = [...byDay.entries()].map(([idx, it]) => ({ idx, it, cx: centerX(it) })).sort((a, b) => a.cx - b.cx);
  const ys = cols.map(c => c.it.y);
  if (Math.max(...ys) - Math.min(...ys) > 6) {
    issues.push({ level: "error", code: "header_uneven", page: p.page, message: `The day names on page ${p.page} aren't on one line, so the columns can't be trusted.` });
    return null;
  }
  for (let i = 1; i < 7; i++) {
    if (cols[i].idx !== (cols[i - 1].idx + 1) % 7) {
      issues.push({ level: "error", code: "header_order", page: p.page, message: `The day columns on page ${p.page} aren't in day order (${cols.map(c => DAY_NAMES[c.idx]).join(", ")}).` });
      return null;
    }
  }
  const centers = cols.map(c => c.cx);
  const gaps = centers.slice(1).map((c, i) => c - centers[i]);
  const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  if (gaps.some(g => g < avgGap * 0.7 || g > avgGap * 1.3)) {
    issues.push({ level: "error", code: "header_spacing", page: p.page, message: `The day columns on page ${p.page} aren't evenly spaced like the template.` });
    return null;
  }
  const bounds = centers.map((c, i) => ({
    left: i === 0 ? c - gaps[0] / 2 : (centers[i - 1] + c) / 2,
    right: i === 6 ? c + gaps[5] / 2 : (c + centers[i + 1]) / 2,
  }));

  // Dates sit just under each day name.
  const dates: (string | null)[] = cols.map(() => null);
  let dateBottom = Math.max(...ys);
  for (const it of lines) {
    const m = it.str.trim().match(DATE_RE);
    if (!m) continue;
    const col = cols.findIndex(c => Math.abs(centerX(it) - c.cx) < avgGap * 0.4 && it.y > c.it.y && it.y - c.it.y < 25);
    if (col < 0) continue;
    const mo = Number(m[1]), d = Number(m[2]), y = Number(m[3]);
    if (!validDate(y, mo, d)) {
      issues.push({ level: "error", code: "bad_date", page: p.page, message: `"${it.str.trim()}" on page ${p.page} isn't a real date.` });
      continue;
    }
    if (dates[col]) {
      issues.push({ level: "error", code: "two_dates", page: p.page, message: `Two dates are printed under ${DAY_NAMES[cols[col].idx]} on page ${p.page}.` });
      continue;
    }
    dates[col] = isoDate(y, mo, d);
    dateBottom = Math.max(dateBottom, it.y);
  }

  // Body starts under the "Park Close" line (or under the dates), ends at the footer.
  const parkClose = lines.find(it => /park close/i.test(it.str) && centerX(it) < bounds[0].left);
  const bodyTop = (parkClose ? parkClose.y : dateBottom) + 8;
  const footerYs = lines.filter(it => FOOTER_RE.test(it.str.trim()) && it.y > bodyTop).map(it => it.y);
  const bodyBottom = footerYs.length ? Math.min(...footerYs) - 3 : p.height;

  return { colCenters: centers, bounds, dayIdx: cols.map(c => c.idx), dates, bodyTop, bodyBottom };
}

type PersonBlock = { y: number; nameParts: string[]; hours: number | null; type: string | null; hasHours: boolean; hasType: boolean };

/** Walks the name column top to bottom: a block is name line(s), then "NN.NN Hours", then "Type: X". */
function readNameColumn(lines: Line[], page: number, issues: Issue[]): PersonBlock[] {
  const blocks: PersonBlock[] = [];
  let cur: PersonBlock | null = null;
  let stage: "name" | "hours" | "type" = "type";
  for (const l of lines) {
    const hm = l.text.match(HOURS_RE);
    const tm = l.text.match(TYPE_RE);
    if (hm) {
      if (!cur || stage !== "name") {
        issues.push({ level: "error", code: "stray_hours", page, message: `"${l.text}" on page ${page} isn't under a name.` });
        continue;
      }
      cur.hours = Number(hm[1]); cur.hasHours = true; stage = "hours";
    } else if (tm) {
      if (!cur || stage === "type") {
        issues.push({ level: "error", code: "stray_type", page, message: `"${l.text}" on page ${page} isn't under a name.` });
        continue;
      }
      cur.type = tm[1].trim() || null; cur.hasType = true; stage = "type";
    } else if (cur && stage === "name") {
      cur.nameParts.push(l.text); // a long name wrapped onto a second line
    } else {
      cur = { y: l.y, nameParts: [l.text], hours: null, type: null, hasHours: false, hasType: false };
      blocks.push(cur);
      stage = "name";
    }
  }
  return blocks;
}

/**
 * Reads the whole PDF. `pages` must be every page, in order.
 */
export function parseSchedule(pages: PageText[]): ParseResult {
  const issues: Issue[] = [];
  const result: ParseResult = { ok: false, title: null, stage: null, valid_as_of: null, page_count: pages.length, week: null, people: [], entries: [], issues };
  if (!pages.length) {
    issues.push({ level: "error", code: "empty", message: "The PDF has no pages." });
    return result;
  }

  // ----- Document checks: title, stage, page numbers -----
  const allItems = pages.flatMap(p => p.items.map(it => ({ ...it, page: p.page })));
  const titleIt = allItems.find(it => /^Weekly Schedule for /i.test(it.str.trim()));
  result.title = titleIt ? norm(titleIt.str) : null;
  if (!titleIt) issues.push({ level: "error", code: "no_title", message: `This PDF doesn't have the "Weekly Schedule for …" title, so it isn't the weekly schedule template.` });
  const stageIt = allItems.find(it => /^Schedule Stage:/i.test(it.str.trim()));
  result.stage = stageIt ? norm(stageIt.str.replace(/^Schedule Stage:/i, "")) : null;
  if (result.stage && !/^published$/i.test(result.stage)) {
    issues.push({ level: "warning", code: "not_published", message: `The PDF says "Schedule Stage: ${result.stage}", not Published. It may still change.` });
  }
  const validIt = allItems.find(it => /^Data valid as of:/i.test(it.str.trim()));
  result.valid_as_of = validIt ? norm(validIt.str.replace(/^Data valid as of:/i, "")) : null;
  const pageNums = new Map<number, number>();
  let totalPages: number | null = null;
  for (const p of pages) {
    const it = p.items.find(i => /^Page \d+ of \d+$/i.test(i.str.trim()));
    if (!it) { issues.push({ level: "warning", code: "no_page_number", page: p.page, message: `Page ${p.page} has no "Page X of Y" footer.` }); continue; }
    const [, a, b] = it.str.trim().match(/^Page (\d+) of (\d+)$/i)!;
    pageNums.set(p.page, Number(a));
    if (totalPages != null && totalPages !== Number(b)) issues.push({ level: "error", code: "page_total", message: "The pages don't agree on how many pages the schedule has." });
    totalPages = Number(b);
    if (Number(a) !== p.page) issues.push({ level: "error", code: "page_order", page: p.page, message: `Page ${p.page} of the file says it is page ${a}. Pages may be missing or out of order.` });
  }
  if (totalPages != null && totalPages !== pages.length) {
    issues.push({ level: "error", code: "pages_missing", message: `The schedule says it has ${totalPages} pages, but the file has ${pages.length}. Upload the whole PDF.` });
  }

  // ----- Header on every page -----
  const headers: (Header | null)[] = pages.map(p => findHeader(p, issues));
  if (headers.some(h => !h)) { result.ok = false; return result; }
  const hs = headers as Header[];
  const dayIdx = hs[0].dayIdx;
  for (let i = 1; i < hs.length; i++) {
    if (hs[i].dayIdx.join() !== dayIdx.join()) {
      issues.push({ level: "error", code: "header_mismatch", page: pages[i].page, message: `Page ${pages[i].page} has its days in a different order than page 1.` });
      return result;
    }
  }
  // Each column's date: every page that prints one must agree; at least one page must print it.
  const dates: string[] = [];
  for (let c = 0; c < 7; c++) {
    const seen = [...new Set(hs.map(h => h.dates[c]).filter(Boolean) as string[])];
    if (seen.length === 0) {
      issues.push({ level: "error", code: "no_date", message: `No page shows the date for ${DAY_NAMES[dayIdx[c]]}.` });
      return result;
    }
    if (seen.length > 1) {
      issues.push({ level: "error", code: "date_mismatch", message: `The pages show different dates for ${DAY_NAMES[dayIdx[c]]}: ${seen.join(", ")}.` });
      return result;
    }
    dates.push(seen[0]);
    if (weekdayOf(seen[0]) !== dayIdx[c]) {
      issues.push({ level: "error", code: "date_weekday", message: `${seen[0]} is printed under ${DAY_NAMES[dayIdx[c]]}, but that date isn't a ${DAY_NAMES[dayIdx[c]]}.` });
      return result;
    }
    if (c > 0 && dates[c] !== addDays(dates[c - 1], 1)) {
      issues.push({ level: "error", code: "dates_not_consecutive", message: `The dates across the top aren't 7 days in a row.` });
      return result;
    }
  }
  result.week = { start: dates[0], end: dates[6], dates, days: dayIdx.map(i => DAY_NAMES[i]) };

  // ----- People and shifts, page by page -----
  type Person = ParsedPerson & { shiftRows: Set<number> };
  const people = new Map<string, Person>();
  let owner: Person | null = null;
  let rowNo = 0;
  let sort = 0;

  for (let pi = 0; pi < pages.length; pi++) {
    const p = pages[pi];
    const h = hs[pi];
    const body = p.items.filter(it => it.str.trim() && it.y > h.bodyTop && it.y < h.bodyBottom);
    const nameItems: TextItem[] = [];
    const colItems: TextItem[][] = [[], [], [], [], [], [], []];
    for (const it of body) {
      const cx = centerX(it);
      if (cx < h.bounds[0].left) { nameItems.push(it); continue; }
      const c = h.bounds.findIndex(b => cx >= b.left && cx < b.right);
      if (c < 0) {
        issues.push({ level: "error", code: "outside_columns", page: p.page, message: `"${it.str.trim()}" on page ${p.page} is outside the day columns.` });
        continue;
      }
      colItems[c].push(it);
    }

    const blocks = readNameColumn(toLines(nameItems), p.page, issues);
    const colLines = colItems.map(toLines);

    // Row starts: each name, and each time range (a time range sits on its row's top line).
    const anchors: { y: number; block?: PersonBlock }[] = blocks.map(b => ({ y: b.y, block: b }));
    for (const lines of colLines) for (const l of lines) if (HAS_TIME_RE.test(l.text)) anchors.push({ y: l.y });
    anchors.sort((a, b) => a.y - b.y);
    const rows: { top: number; block?: PersonBlock }[] = [];
    for (const a of anchors) {
      const last = rows[rows.length - 1];
      if (last && a.y - last.top < ROW_MIN_GAP) {
        if (a.block) {
          if (last.block) issues.push({ level: "error", code: "two_names", page: p.page, message: `Two names are too close together on page ${p.page}: "${last.block.nameParts.join(" ")}" and "${a.block.nameParts.join(" ")}".` });
          else if (a.y - last.top > 4) issues.push({ level: "error", code: "name_below_shift", page: p.page, message: `"${a.block.nameParts.join(" ")}" on page ${p.page} sits below a shift in the same row, so it's unclear whose shift that is.` });
          last.block = a.block;
        }
        continue;
      }
      rows.push({ top: a.y, block: a.block });
    }
    for (let r = 1; r < rows.length; r++) {
      const gap = rows[r].top - rows[r - 1].top;
      if (gap < ROW_TYPICAL_MIN) {
        issues.push({ level: "warning", code: "tight_rows", page: p.page, message: `Two rows on page ${p.page} are closer together than usual. Check the shifts near "${rows[r].block?.nameParts.join(" ") || owner?.display || "the top"}" against the PDF.` });
      }
    }
    // Any text above the first row would have no owner.
    const firstTop = rows.length ? rows[0].top - 4 : Infinity;
    for (const it of body) {
      if (it.y < firstTop) issues.push({ level: "error", code: "text_above_rows", page: p.page, message: `"${it.str.trim()}" on page ${p.page} is above the first row, so it can't be matched to anyone.` });
    }

    for (let r = 0; r < rows.length; r++) {
      const top = rows[r].top - 4;
      const bottom = r + 1 < rows.length ? rows[r + 1].top - 4 : Infinity;
      rowNo++;
      const blk = rows[r].block;
      if (blk) {
        if (!blk.hasHours || !blk.hasType) {
          issues.push({ level: "warning", code: "name_block", page: p.page, message: `"${blk.nameParts.join(" ")}" on page ${p.page} is missing its ${!blk.hasHours ? "Hours" : "Type"} line. Check this name against the PDF.` });
        }
        const raw = blk.nameParts.join(" ");
        const pn = parsePersonName(raw);
        if (!pn.ok) issues.push({ level: "warning", code: "name_format", page: p.page, person: pn.key, message: `"${raw}" isn't written as "LAST, FIRST", so the name is shown as printed.` });
        if (blk.nameParts.length > 1) issues.push({ level: "warning", code: "name_wrapped", page: p.page, person: pn.key, message: `"${raw}" was printed on ${blk.nameParts.length} lines. Check the name is right.` });
        let person = people.get(pn.key);
        if (person) {
          if (!pn.unassigned) issues.push({ level: "warning", code: "name_twice", page: p.page, person: pn.key, message: `"${raw}" appears twice in the PDF. Both sets of shifts are kept under the same person.` });
        } else {
          person = {
            key: pn.key, raw, display: pn.display, first: pn.first, last: pn.last, is_unassigned: pn.unassigned,
            stated_hours: blk.hours, type: blk.type, counted_hours: 0, hours_check: "na", shift_count: 0, extra_rows: 0, pages: [],
            shiftRows: new Set(),
          };
          people.set(pn.key, person);
        }
        owner = person;
      } else if (!owner) {
        // A row with shifts but no name, and nobody above it.
        const hasText = colLines.some(ls => ls.some(l => l.y >= top && l.y < bottom));
        if (hasText) issues.push({ level: "error", code: "no_owner", page: p.page, message: `The first row on page ${p.page} has shifts but no name, and there's nobody above it.` });
        continue;
      } else {
        owner.extra_rows++;
        if (r === 0 && pi > 0) {
          issues.push({ level: "info", code: "continued", page: p.page, person: owner.key, message: `The row at the top of page ${p.page} has no name, so its shifts were given to ${owner.display} from the end of page ${pages[pi - 1].page}.` });
        }
      }
      const who = owner!;
      if (!who.pages.includes(p.page)) who.pages.push(p.page);

      for (let c = 0; c < 7; c++) {
        const cell = colLines[c].filter(l => l.y >= top && l.y < bottom);
        let block: ParsedEntry | null = null;
        for (const l of cell) {
          if (HAS_TIME_RE.test(l.text)) {
            const tr = parseTimeRange(l.text);
            if (!tr) {
              issues.push({ level: "error", code: "bad_time", page: p.page, person: who.key, message: `Couldn't read "${l.text}" for ${who.display} on ${DAY_NAMES[dayIdx[c]]} ${dates[c]}.` });
              block = null;
              continue;
            }
            if (tr.end - tr.start === 1440) {
              // Same start and end time ("9:30 AM - 9:30 AM"): no hours, so it isn't a shift.
              issues.push({ level: "warning", code: "zero_shift", page: p.page, person: who.key, message: `${who.display} has "${l.text}" on ${DAY_NAMES[dayIdx[c]]} ${dates[c]}. It starts and ends at the same time, so it's shown as a note, not a shift.` });
              block = {
                person_key: who.key, work_date: dates[c], kind: "other",
                start_label: null, end_label: null, start_min: null, end_min: null,
                role: null, flags: [], status_text: l.text, page: p.page, row: rowNo, sort: sort++,
              };
              result.entries.push(block);
              continue;
            }
            if (tr.end - tr.start > 16 * 60) {
              issues.push({ level: "warning", code: "long_shift", page: p.page, person: who.key, message: `${who.display} has a ${((tr.end - tr.start) / 60).toFixed(1)} hour shift on ${DAY_NAMES[dayIdx[c]]} ${dates[c]} (${l.text}). Check it.` });
            }
            block = {
              person_key: who.key, work_date: dates[c], kind: "shift",
              start_label: tr.startLabel, end_label: tr.endLabel, start_min: tr.start, end_min: tr.end,
              role: null, flags: [], status_text: null, page: p.page, row: rowNo, sort: sort++,
            };
            result.entries.push(block);
            who.shift_count++;
            who.shiftRows.add(rowNo);
            continue;
          }
          const statusKind = STATUS_WORDS[l.text.toLowerCase()];
          if (block) {
            if (statusKind) block.flags.push(l.text);
            else block.role = block.role ? `${block.role} ${l.text}` : l.text;
            continue;
          }
          // No shift in this cell (yet): a status like Off / PTO.
          result.entries.push({
            person_key: who.key, work_date: dates[c], kind: statusKind || "other",
            start_label: null, end_label: null, start_min: null, end_min: null, role: null, flags: [],
            status_text: l.text, page: p.page, row: rowNo, sort: sort++,
          });
          if (!statusKind) {
            issues.push({ level: "warning", code: "unknown_text", page: p.page, person: who.key, message: `"${l.text}" is written for ${who.display} on ${DAY_NAMES[dayIdx[c]]} ${dates[c]} without a shift time. It's shown as a note, not a shift.` });
          }
        }
      }
    }
  }

  // ----- Checks across the week -----
  const shifts = result.entries.filter(e => e.kind === "shift");
  // Same person, same day, overlapping times.
  const byPersonDay = new Map<string, ParsedEntry[]>();
  for (const e of shifts) {
    const k = `${e.person_key}|${e.work_date}`;
    byPersonDay.set(k, [...(byPersonDay.get(k) || []), e]);
  }
  for (const list of byPersonDay.values()) {
    const p0 = people.get(list[0].person_key)!;
    if (p0.is_unassigned) continue;
    const s = [...list].sort((a, b) => a.start_min! - b.start_min!);
    for (let i = 1; i < s.length; i++) {
      if (s[i].start_min! < s[i - 1].end_min!) {
        issues.push({ level: "warning", code: "overlap", person: p0.key, message: `${p0.display} has two shifts that overlap on ${s[i].work_date} (${s[i - 1].start_label} - ${s[i - 1].end_label} and ${s[i].start_label} - ${s[i].end_label}).` });
      }
    }
  }
  // Hours each person adds up to vs the total printed under their name.
  for (const person of people.values()) {
    const mine = shifts.filter(e => e.person_key === person.key);
    person.counted_hours = Math.round(mine.reduce((a, e) => a + paidHours(e.start_min!, e.end_min!), 0) * 100) / 100;
    if (person.is_unassigned || person.stated_hours == null) { person.hours_check = "na"; continue; }
    if (Math.abs(person.counted_hours - person.stated_hours) < 0.01) person.hours_check = "ok";
    else if (person.stated_hours > person.counted_hours && result.entries.some(e => e.person_key === person.key && e.kind === "pto")) person.hours_check = "pto";
    else {
      person.hours_check = "mismatch";
      issues.push({ level: "warning", code: "hours_mismatch", person: person.key, message: `The PDF says ${person.display} has ${person.stated_hours.toFixed(2)} hours, but the shifts read add up to ${person.counted_hours.toFixed(2)}. Check ${person.display}'s row against the PDF.` });
    }
  }

  result.people = [...people.values()].map(({ shiftRows, ...rest }) => rest);
  if (!result.people.length) issues.push({ level: "error", code: "no_people", message: "No names were found in the schedule." });
  else if (!shifts.length) issues.push({ level: "error", code: "no_shifts", message: "No shifts were found in the schedule." });
  result.ok = !issues.some(i => i.level === "error");
  return result;
}

// ----- Matching PDF names to SWOEMS accounts -----

export type Employee = { id: string; name: string; role?: string | null; is_active?: boolean | null };
export type Match = {
  person_key: string;
  employee_id: string | null;
  employee_name: string | null;
  how: "saved" | "exact" | "suggested" | "ambiguous" | "none" | "open";
  candidates: { id: string; name: string }[];
};

function letters(s: string) { return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, ""); }
function nameTokens(name: string) {
  return name.replace(/\([^)]*\)/g, " ").split(/\s+/).map(letters).filter(Boolean);
}

/**
 * Links each PDF name to an account only when it's certain: a link an admin saved earlier, or exactly one
 * active account with the same first and last name. Anything else is a suggestion for the admin to confirm.
 */
export function matchPeople(people: ParsedPerson[], employees: Employee[], saved: Record<string, string>): Match[] {
  const active = employees.filter(e => e.is_active !== false);
  const byId = new Map(employees.map(e => [e.id, e]));
  return people.map(p => {
    if (p.is_unassigned) return { person_key: p.key, employee_id: null, employee_name: null, how: "open", candidates: [] };
    const savedId = saved[p.key];
    if (savedId && byId.get(savedId)?.is_active !== false && byId.has(savedId)) {
      return { person_key: p.key, employee_id: savedId, employee_name: byId.get(savedId)!.name, how: "saved", candidates: [] };
    }
    const first = nameTokens(p.first);
    const last = letters(p.last);
    const exact = active.filter(e => {
      const t = nameTokens(e.name);
      return t.length >= 2 && t[t.length - 1] === last && first.length > 0 && t[0] === first[0];
    });
    if (exact.length === 1) return { person_key: p.key, employee_id: exact[0].id, employee_name: exact[0].name, how: "exact", candidates: [] };
    if (exact.length > 1) return { person_key: p.key, employee_id: null, employee_name: null, how: "ambiguous", candidates: exact.map(e => ({ id: e.id, name: e.name })) };
    // Same last name, first name starts the same way (Andy / Andrew) -> suggestion only.
    const similar = active.filter(e => {
      const t = nameTokens(e.name);
      if (t.length < 2 || !last || t[t.length - 1] !== last) return false;
      const f = first[0] || "";
      return !!f && (t[0].startsWith(f.slice(0, 3)) || f.startsWith(t[0].slice(0, 3)));
    });
    if (similar.length) return { person_key: p.key, employee_id: null, employee_name: null, how: "suggested", candidates: similar.map(e => ({ id: e.id, name: e.name })) };
    return { person_key: p.key, employee_id: null, employee_name: null, how: "none", candidates: [] };
  });
}

// ----- Eastern time -----

export const SCHEDULE_TZ = "America/New_York";

function tzOffsetMs(utcMs: number, tz = SCHEDULE_TZ) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(utcMs))) if (x.type !== "literal") parts[x.type] = Number(x.value);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(utcMs / 1000) * 1000;
}

/** A wall-clock time in Eastern time (date + minutes after midnight, may run past 24h) as a UTC ISO string. */
export function easternToIso(date: string, minutes: number) {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, 0, minutes);
  let utc = wall - tzOffsetMs(wall);
  const off2 = tzOffsetMs(utc);
  if (wall - off2 !== utc) utc = wall - off2;
  return new Date(utc).toISOString();
}

/** Today's date in Eastern time, YYYY-MM-DD. */
export function easternToday(now = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: SCHEDULE_TZ });
}

export { addDays as addDaysIso };
