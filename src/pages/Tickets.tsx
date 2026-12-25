import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router-dom";
import { listTickets, listProjects } from "../lib/api";
import { getProfile, getRole } from "../lib/auth";
import { getLastWorkOrder, setLastWorkOrder } from "../lib/navHistory";

type WorkOrder = any;
type SortOption = "last_updated" | "newest" | "oldest" | "due_soon" | "due_late" | "overdue_first";
const SORT_OPTIONS: SortOption[] = ["last_updated", "newest", "oldest", "due_soon", "due_late", "overdue_first"];

// Last list loaded, kept while the app is open so coming back from a work
// order shows the list straight away (and can scroll back to the same spot)
// while a fresh copy loads quietly.
// Kept per signed-in account, so a different sign-in never sees it.
let listCacheStore: { owner: string; items: WorkOrder[] } | null = null;
function cacheOwner(): string { return String(getProfile()?.id ?? ""); }
function getListCache(): WorkOrder[] | null {
  return listCacheStore && listCacheStore.owner === cacheOwner() ? listCacheStore.items : null;
}

function isClosed(t: WorkOrder): boolean {
  return ["closed", "done"].includes((t?.status || "").toLowerCase()) || !!t?.closed_at;
}

function parseDate(v: any): number {
  const ms = Date.parse(v || "");
  return Number.isFinite(ms) ? ms : 0;
}

function fmtDateTime(v: any): string {
  const ms = parseDate(v);
  if (!ms) return "";
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function dueInfo(t: WorkOrder) {
  if (isClosed(t)) return { label: "Closed", variant: "neutral" as const };
  const due = parseDate(t?.sla_due_at);
  if (!due) return null;
  const diff = due - Date.now();
  const abs = Math.abs(diff);
  const fmt = abs < 3600000 ? `${Math.round(abs/60000)}m` : abs < 172800000 ? `${Math.round(abs/3600000)}h` : `${Math.round(abs/86400000)}d`;
  if (diff < 0) return { label: `Overdue ${fmt}`, variant: "danger" as const };
  if (diff < 3600000) return { label: `Due ${fmt}`, variant: "warn" as const };
  return { label: `Due ${fmt}`, variant: "success" as const };
}

// ── Excel export ──────────────────────────────────────────────────────────────
async function exportToExcel(openAll: WorkOrder[]) {
  // Dynamically load SheetJS from CDN
  if (!(window as any).XLSX) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Failed to load SheetJS"));
      document.head.appendChild(script);
    });
  }
  const XLSX = (window as any).XLSX;

  const rows = openAll.map(t => ({
    "Title":       t.title || "Untitled",
    "Type":        t._type === "project" ? "Project" : "Ticket",
    "Category":    t.tag || "Misc",
    "Location":    t.location || "",
    "Assigned To": t.assigned_to_name || "",
    "Submitted By":t.created_by_name || "",
    "Created":     t.created_at ? new Date(t.created_at).toLocaleString() : "",
    "Due Date":    t.sla_due_at ? new Date(t.sla_due_at).toLocaleString() : "",
    "Status":      t.status || "open",
    "Overdue":     parseDate(t.sla_due_at) > 0 && parseDate(t.sla_due_at) < Date.now() ? "Yes" : "No",
  }));

  const ws = XLSX.utils.json_to_sheet(rows);

  // Column widths
  ws["!cols"] = [
    { wch: 40 }, // Title
    { wch: 10 }, // Type
    { wch: 12 }, // Category
    { wch: 22 }, // Location
    { wch: 20 }, // Assigned To
    { wch: 20 }, // Submitted By
    { wch: 20 }, // Created
    { wch: 20 }, // Due Date
    { wch: 10 }, // Status
    { wch: 8  }, // Overdue
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Open Work Orders");

  const date = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `open-work-orders-${date}.xlsx`);
}

export default function Tickets() {
  const [items, setItems] = useState<WorkOrder[]>(() => getListCache() || []);
  const [loading, setLoading] = useState(() => !getListCache());
  const [error, setError] = useState<string | null>(null);

  // The list's page, filters and sort live in the address (?p=2&tag=Sound…),
  // so going back to the list from a work order lands on the same view.
  // Changes replace the current history entry, so Back still leaves the list.
  const [params, setParams] = useSearchParams();
  const myOnly        = params.get("mine") === "1";
  const filterTag     = params.get("tag") || "";
  const statusParam   = params.get("status");
  const filterStatus: "all" | "open" | "closed" = statusParam === "open" || statusParam === "closed" ? statusParam : "all";
  const typeParam     = params.get("type");
  const filterType: "all" | "ticket" | "project" = typeParam === "ticket" || typeParam === "project" ? typeParam : "all";
  const filterOverdue = params.get("overdue") === "1";
  const showFilters   = params.get("filters") === "1";
  const sortParam     = params.get("sort") as SortOption | null;
  const storedSort    = localStorage.getItem("swoems_sort_pref") as SortOption | null;
  const sortBy: SortOption = sortParam && SORT_OPTIONS.includes(sortParam) ? sortParam
    : storedSort && SORT_OPTIONS.includes(storedSort) ? storedSort : "last_updated";
  const openPageParam   = Math.max(1, parseInt(params.get("p") || "1", 10) || 1);
  const closedPageParam = Math.max(1, parseInt(params.get("cp") || "1", 10) || 1);

  /** Update list settings in the address. Filter changes go back to page 1. */
  function updateParams(changes: Record<string, string | null>, resetPages = true) {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === "") next.delete(k); else next.set(k, v);
      }
      if (resetPages) { next.delete("p"); next.delete("cp"); }
      return next;
    }, { replace: true });
  }
  const setMyOnly        = (v: boolean) => updateParams({ mine: v ? "1" : null });
  const setFilterTag     = (v: string) => updateParams({ tag: v || null });
  const setFilterStatus  = (v: "all" | "open" | "closed") => updateParams({ status: v === "all" ? null : v });
  const setFilterOverdue = (v: boolean) => updateParams({ overdue: v ? "1" : null });
  const setShowFilters   = (f: (v: boolean) => boolean) => updateParams({ filters: f(showFilters) ? "1" : null }, false);
  const setSortBy        = (v: SortOption) => updateParams({ sort: v });
  const setOpenPage      = (n: number) => updateParams({ p: n > 1 ? String(n) : null }, false);
  const setClosedPage    = (n: number) => updateParams({ cp: n > 1 ? String(n) : null }, false);

  const [exporting, setExporting]         = useState(false);
  const profile = getProfile();
  const role = getRole();
  const isShowTech = role === "show_tech";

  // Coming back from a work order: briefly highlight the one just viewed.
  const location = useLocation();
  const navType = useNavigationType();
  const [highlightKey] = useState<string | null>(() =>
    navType === "POP" || (location.state as any)?.fromWorkOrder ? getLastWorkOrder() : null
  );
  const [highlightOn, setHighlightOn] = useState(!!highlightKey);
  const highlightRef = useRef<HTMLAnchorElement | null>(null);

  async function load() {
    // With a list already showing, refresh it quietly instead of flashing "Loading…".
    const hadCache = !!getListCache();
    if (!hadCache) setLoading(true);
    setError(null);
    try {
      const [tr, pr] = await Promise.all([
        listTickets({ includeClosed: true }) as any,
        listProjects({ includeClosed: true }) as any,
      ]);
      if (!tr?.ok) throw new Error(tr?.error || "Failed to load");
      const tickets = (tr?.tickets || tr?.data?.tickets || []).map((t: any) => ({ ...t, _type: "ticket" }));
      const projects = (pr?.ok ? (pr?.projects || pr?.data?.projects || []) : []).map((p: any) => ({ ...p, _type: "project" }));
      const merged = [...tickets, ...projects].sort((a, b) => parseDate(a.sla_due_at) - parseDate(b.sla_due_at));
      listCacheStore = { owner: cacheOwner(), items: merged };
      setItems(merged);
    } catch (e: any) {
      if (!hadCache) setError(e?.message || "Failed to load");
    } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, []);

  const { openAll, closedAll } = useMemo(() => {
    let source = myOnly ? items.filter(t => t.assigned_to === profile?.id) : items;
    if (filterTag)          source = source.filter(t => (t.tag || "Misc") === filterTag);
    if (filterType !== "all") source = source.filter(t => t._type === filterType);
    if (filterOverdue)      source = source.filter(t => !isClosed(t) && parseDate(t.sla_due_at) > 0 && parseDate(t.sla_due_at) < Date.now());
    if (filterStatus === "open")   source = source.filter(t => !isClosed(t));
    if (filterStatus === "closed") source = source.filter(t => isClosed(t));
    const open: WorkOrder[] = [], closed: WorkOrder[] = [];
    for (const t of source) (isClosed(t) ? closed : open).push(t);

    function applySort(arr: WorkOrder[]): WorkOrder[] {
      switch (sortBy) {
        case "last_updated":  return [...arr].sort((a, b) => parseDate(b.updated_at || b.created_at) - parseDate(a.updated_at || a.created_at));
        case "newest":        return [...arr].sort((a, b) => parseDate(b.created_at) - parseDate(a.created_at));
        case "oldest":        return [...arr].sort((a, b) => parseDate(a.created_at) - parseDate(b.created_at));
        case "due_soon":      return [...arr].sort((a, b) => parseDate(a.sla_due_at) - parseDate(b.sla_due_at));
        case "due_late":      return [...arr].sort((a, b) => parseDate(b.sla_due_at) - parseDate(a.sla_due_at));
        case "overdue_first": return [...arr].sort((a, b) => {
          const aOverdue = parseDate(a.sla_due_at) > 0 && parseDate(a.sla_due_at) < Date.now() ? 0 : 1;
          const bOverdue = parseDate(b.sla_due_at) > 0 && parseDate(b.sla_due_at) < Date.now() ? 0 : 1;
          if (aOverdue !== bOverdue) return aOverdue - bOverdue;
          return parseDate(a.sla_due_at) - parseDate(b.sla_due_at);
        });
        default:              return arr;
      }
    }

    return {
      openAll:   applySort(open),
      closedAll: [...closed].sort((a, b) => parseDate(b.closed_at || b.created_at) - parseDate(a.closed_at || a.created_at)),
    };
  }, [items, myOnly, profile?.id, filterTag, filterType, filterOverdue, filterStatus, sortBy]);

  const perPage = 10;
  const openTotal   = Math.max(1, Math.ceil(openAll.length / perPage));
  const closedTotal = Math.max(1, Math.ceil(closedAll.length / perPage));
  // If the list got shorter since the page was saved, show its last page.
  const openPage   = Math.min(openPageParam, openTotal);
  const closedPage = Math.min(closedPageParam, closedTotal);

  // Highlight the work order just viewed, and bring it into view if the saved
  // scroll spot didn't (for example after opening it from a link).
  useEffect(() => {
    if (!highlightKey || loading) return;
    const t1 = window.setTimeout(() => {
      const el = highlightRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) el.scrollIntoView({ block: "center" });
    }, 350);
    const t2 = window.setTimeout(() => setHighlightOn(false), 2600);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [highlightKey, loading]);

  const openItems   = openAll.slice((openPage - 1) * perPage, openPage * perPage);
  const closedItems = closedAll.slice((closedPage - 1) * perPage, closedPage * perPage);

  function Pagination({ total, page, setPage }: { total: number; page: number; setPage: (n: number) => void }) {
    if (total <= 1) return null;
    return (
      <div className="pagination">
        {Array.from({ length: total }, (_, i) => i + 1).map(n => (
          <button key={n} className={"page-btn" + (n === page ? " active" : "")} onClick={() => setPage(n)}>{n}</button>
        ))}
      </div>
    );
  }

  function WorkOrderCard({ t }: { t: WorkOrder }) {
    const due = dueInfo(t);
    const tag = t?.tag || "";
    const assignedName = t?.assigned_to_name || "";
    const isAssignedToMe = t?.assigned_to === profile?.id;
    const submitter = t?.created_by_name || "";
    const isProject = t._type === "project";
    const href = isProject ? `/projects/${t.id}` : `/tickets/${t.id}`;
    const isHighlighted = highlightOn && highlightKey === `${t._type}-${t.id}`;
    return (
      <Link key={t.id} className={"item-card" + (isHighlighted ? " just-viewed" : "")} to={href}
        ref={highlightKey === `${t._type}-${t.id}` ? highlightRef : undefined}
        onClick={() => setLastWorkOrder(isProject ? "project" : "ticket", t.id)}
        style={isAssignedToMe ? { borderLeft: "3px solid rgba(92,107,255,0.5)" } : undefined}>
        <div className="item-top">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="item-title">{t.title || "Untitled"}</div>
          </div>
          <div style={{ display: "flex", gap: 5, flexShrink: 0, alignItems: "center" }}>
            {isProject && (
              <span className="chip neutral" style={{ fontSize: 10, opacity: 0.7 }}>Project</span>
            )}
            {tag ? <span className="chip neutral">{tag}</span> : null}
          </div>
        </div>
        <div className="item-sub">
          {t.location && <span>{t.location}</span>}
          {t.created_at && <><span className="dot">•</span><span>{fmtDateTime(t.created_at)}</span></>}
          {submitter && <><span className="dot">•</span><span>by {submitter}{(t as any).via_email ? " 📧" : ""}</span></>}
        </div>
        {(t.updated_at || t.created_at) && (
          <div style={{ fontSize: 11, color: "var(--muted2)", marginTop: 4 }}>
            Last updated — {fmtDateTime(t.updated_at || t.created_at)}
          </div>
        )}
        <div className="chip-row">
          {due && <span className={`chip ${due.variant}`}>{due.label}</span>}
          {assignedName && (
            <span className="chip neutral" style={isAssignedToMe ? { background: "rgba(92,107,255,0.15)", color: "#B0B8FF" } : undefined}>
              {isAssignedToMe ? "📌 You" : `📌 ${assignedName}`}
            </span>
          )}
          {!t?.assigned_to && !t?.assigned_to_show_tech && t?.status !== "closed" && (
            <span className="chip neutral" style={{ background: "rgba(46,232,160,0.12)", color: "#7EEFC4" }}>🔄 In Rotation</span>
          )}
        </div>
      </Link>
    );
  }

  const activeFilters = [filterTag, filterOverdue ? "overdue" : "", filterStatus !== "all" ? filterStatus : ""].filter(Boolean).length;

  const SORT_LABELS: Record<string, string> = {
    last_updated:  "Last updated",
    newest:        "Newest first",
    oldest:        "Oldest first",
    due_soon:      "Due soonest",
    due_late:      "Due latest",
    overdue_first: "Overdue first",
  };

  function handleSortChange(v: SortOption) {
    setSortBy(v);
    localStorage.setItem("swoems_sort_pref", v);
  }

  async function handleExport() {
    if (exporting || openAll.length === 0) return;
    setExporting(true);
    try {
      await exportToExcel(openAll);
    } catch (err: any) {
      alert("Export failed: " + (err?.message || "Unknown error"));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="page">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 4 }}>
        <div>
          <h1 className="page-title">Work Orders</h1>
          <div className="page-subtitle">All tickets and projects — sorted by due date.</div>
        </div>

        {/* Right-side controls: Export + Filter */}
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {/* Export button */}
          <button
            onClick={handleExport}
            disabled={exporting || loading || openAll.length === 0}
            title={openAll.length === 0 ? "No open tickets to export" : `Export ${openAll.length} open work orders`}
            style={{
              padding: "7px 14px", borderRadius: 99, fontSize: 12, fontWeight: 600, cursor: exporting || openAll.length === 0 ? "default" : "pointer",
              border: "1px solid rgba(52,211,153,0.35)",
              background: "rgba(52,211,153,0.08)",
              color: exporting || openAll.length === 0 ? "rgba(52,211,153,0.4)" : "#34d399",
              display: "flex", alignItems: "center", gap: 6,
              transition: "all 0.15s",
              opacity: loading ? 0.5 : 1,
            }}
          >
            {exporting ? (
              <>
                <span className="spinner" style={{ width: 12, height: 12, borderColor: "#34d399", borderTopColor: "transparent", borderWidth: 2 }} />
                Exporting…
              </>
            ) : (
              <>
                {/* Down-arrow / spreadsheet icon */}
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                Export
              </>
            )}
          </button>

          {/* Filter button */}
          <button onClick={() => setShowFilters(v => !v)} style={{
            padding: "7px 14px", borderRadius: 99, fontSize: 12, fontWeight: 600, cursor: "pointer",
            border: "1px solid", transition: "all 0.15s",
            borderColor: activeFilters > 0 ? "rgba(92,107,255,0.5)" : "var(--border)",
            background: activeFilters > 0 ? "rgba(92,107,255,0.15)" : "rgba(255,255,255,0.05)",
            color: activeFilters > 0 ? "#B0B8FF" : "var(--muted)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="11" y1="18" x2="13" y2="18"/></svg>
            Filter{activeFilters > 0 ? ` (${activeFilters})` : ""} · {SORT_LABELS[sortBy]}
          </button>
        </div>
      </div>

      {/* Filter panel */}
      {showFilters && (
        <div className="card" style={{ padding: "14px 16px", marginBottom: 12 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
            {/* Sort */}
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--muted2)", marginBottom: 7 }}>Sort By</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {(["last_updated", "newest", "oldest", "due_soon", "due_late", "overdue_first"] as const).map(v => (
                  <label key={v} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                    <input type="radio" name="sortBy" checked={sortBy === v} onChange={() => handleSortChange(v)} style={{ accentColor: "var(--primary)" }} />
                    <span style={{ fontSize: 13, color: sortBy === v ? "var(--text)" : "var(--muted)" }}>{SORT_LABELS[v]}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Status */}
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--muted2)", marginBottom: 7 }}>Status</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                {(["all", "open", "closed"] as const).map(v => (
                  <label key={v} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                    <input type="radio" name="filterStatus" checked={filterStatus === v} onChange={() => setFilterStatus(v)} style={{ accentColor: "var(--primary)" }} />
                    <span style={{ fontSize: 13, color: filterStatus === v ? "var(--text)" : "var(--muted)" }}>
                      {v === "all" ? "All" : v === "open" ? "Open" : "Closed"}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {/* Category */}
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--muted2)", marginBottom: 7 }}>Category</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                  <input type="radio" name="filterTag" checked={filterTag === ""} onChange={() => setFilterTag("")} style={{ accentColor: "var(--primary)" }} />
                  <span style={{ fontSize: 13, color: filterTag === "" ? "var(--text)" : "var(--muted)" }}>All</span>
                </label>
                {["Lighting", "Sound", "Video", "Rides", "Misc"].map(tag => (
                  <label key={tag} style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                    <input type="radio" name="filterTag" checked={filterTag === tag} onChange={() => setFilterTag(tag)} style={{ accentColor: "var(--primary)" }} />
                    <span style={{ fontSize: 13, color: filterTag === tag ? "var(--text)" : "var(--muted)" }}>{tag}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Other */}
            <div style={{ flex: 1, minWidth: 130 }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.07em", color: "var(--muted2)", marginBottom: 7 }}>Other</div>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input type="checkbox" checked={filterOverdue} onChange={e => setFilterOverdue(e.target.checked)} style={{ accentColor: "var(--primary)" }} />
                <span style={{ fontSize: 13, color: filterOverdue ? "#f87171" : "var(--muted)" }}>Overdue only</span>
              </label>
            </div>
          </div>

          {activeFilters > 0 && (
            <button onClick={() => updateParams({ tag: null, status: null, type: null, overdue: null })}
              style={{ marginTop: 12, fontSize: 12, color: "var(--muted)", background: "none", border: "none", cursor: "pointer", padding: 0, textDecoration: "underline" }}>
              Clear all filters
            </button>
          )}
        </div>
      )}

      {/* My / All toggle */}
      {!isShowTech && (() => {
        const myCount = items.filter(t => t.assigned_to === profile?.id && !isClosed(t)).length;
        return (
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: showFilters ? 0 : 10, marginBottom: 4 }}>
            <button onClick={() => setMyOnly(false)} style={{ padding: "6px 14px", borderRadius: 99, fontSize: 12, fontWeight: 600, cursor: "pointer", border: "1px solid", transition: "all 0.15s", borderColor: !myOnly ? "rgba(92,107,255,0.4)" : "var(--border)", background: !myOnly ? "rgba(92,107,255,0.14)" : "rgba(255,255,255,0.05)", color: !myOnly ? "#B0B8FF" : "var(--muted)" }}>All Work Orders</button>
            <button onClick={() => setMyOnly(true)} style={{ padding: "6px 14px", borderRadius: 99, fontSize: 12, fontWeight: 600, cursor: "pointer", border: "1px solid", transition: "all 0.15s", borderColor: myOnly ? "rgba(92,107,255,0.4)" : "var(--border)", background: myOnly ? "rgba(92,107,255,0.14)" : "rgba(255,255,255,0.05)", color: myOnly ? "#B0B8FF" : "var(--muted)" }}>
              My Work Orders {myCount > 0 ? <span style={{ marginLeft: 4, background: "rgba(92,107,255,0.3)", borderRadius: 99, padding: "0 6px", fontSize: 11 }}>{myCount}</span> : null}
            </button>
          </div>
        );
      })()}

      {loading && <div className="muted" style={{ marginTop: 12 }}>Loading…</div>}
      {error && <div className="error" style={{ marginTop: 12 }}>{error}</div>}

      {!loading && !error && (
        <>
          <div className="section-head">
            <h2 className="section-title">Open</h2>
            <span className="count-pill">{openAll.length} active</span>
          </div>
          {openItems.length === 0
            ? <div className="muted">{myOnly ? "No work orders assigned to you." : "No open work orders."}</div>
            : <div className="cards">{openItems.map(t => <WorkOrderCard key={`${t._type}-${t.id}`} t={t} />)}</div>}
          <Pagination total={openTotal} page={openPage} setPage={setOpenPage} />

          <div className="section-head" style={{ marginTop: 18 }}>
            <h2 className="section-title">Closed / Past</h2>
            <span className="count-pill">{closedAll.length}</span>
          </div>
          {closedItems.length === 0
            ? <div className="muted">No closed work orders.</div>
            : <div className="cards">{closedItems.map(t => <WorkOrderCard key={`${t._type}-${t.id}`} t={t} />)}</div>}
          <Pagination total={closedTotal} page={closedPage} setPage={setClosedPage} />
        </>
      )}
    </div>
  );
}
