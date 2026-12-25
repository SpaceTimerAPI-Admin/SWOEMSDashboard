import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  addTicketComment,
  assignTicket,
  closeTicket,
  confirmTicketPhoto,
  getTicket,
  getTicketPhotoUploadUrl,
  getItemReviews,
  listEmployees,
  reopenTicket,
  updateTicketDue,
} from "../lib/api";
import { getProfile, getRole } from "../lib/auth";
import BarcodeInput from "../components/BarcodeInput";
import MapSpotEditor from "../components/MapSpotEditor";
import QuotesCard from "../components/QuotesCard";
import { backTargetPath, goBack, isSameWorkOrderFlow, pathOnly, setLastWorkOrder, takePendingInventoryLink } from "../lib/navHistory";

type Ticket = any;

function pickData(res: any) {
  if (!res) return null;
  if (res.ok && "data" in res) return res.data;
  return res;
}

export default function TicketDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const ticketId = id || "";

  // Remember this work order so the list can highlight it when you go back.
  useEffect(() => { if (ticketId) setLastWorkOrder("ticket", ticketId); }, [ticketId]);

  // Back: return to the page you came from (the list keeps its page, filters
  // and scroll spot), stepping past this work order's own detours such as
  // adding an inventory item. Opened from a link with nothing to go back to:
  // go to the work order list.
  const isThisWorkOrder = (p: string) => isSameWorkOrderFlow(p, `/tickets/${ticketId}`);
  function handleBack() {
    goBack(nav, "/tickets", isThisWorkOrder, { fromWorkOrder: true });
  }
  // Name where Back goes: the work order list, Home, or just "Back".
  const backTo = backTargetPath("/tickets", isThisWorkOrder);
  const backLabel = backTo === null || pathOnly(backTo) === "/tickets" ? "Work Orders"
    : pathOnly(backTo) === "/" ? "Home" : "Back";

  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reviews, setReviews] = useState<any[]>([]);

  const [comment, setComment] = useState("");
  const [internalNote, setInternalNote] = useState(false);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [resolution, setResolution] = useState("");
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Hardware deployment tracking on close
  type HwItem = {
    serial: string;
    lookupResult: any;   // null=not looked up, false=not found, object=found
    name: string;
    model: string;
    manufacturer: string;
    looking: boolean;
  };
  const emptyHw = (): HwItem => ({ serial: "", lookupResult: null, name: "", model: "", manufacturer: "", looking: false });
  const [hwInvolved, setHwInvolved] = useState<"replaced" | "installed" | "no_change" | null>(null);
  const [hwItems, setHwItems]       = useState<HwItem[]>([emptyHw()]);

  // Always-visible inventory card on open tickets
  const [invSerial, setInvSerial]           = useState("");
  const [invLookup, setInvLookup]           = useState<any>(null); // null=idle, false=not found, object=found
  const [invLooking, setInvLooking]         = useState(false);
  const [invLinked, setInvLinked]           = useState<any[]>([]); // items linked so far this session
  const [invError, setInvError]             = useState<string | null>(null);
  const [invSuccess, setInvSuccess]         = useState<string | null>(null);

  async function lookupInvSerial() {
    const serial = invSerial.trim();
    if (!serial) return;
    setInvLooking(true);
    setInvLookup(null);
    setInvError(null);
    try {
      const token = localStorage.getItem("md_session_token") || localStorage.getItem("swoems_token") || "";
      const res = await fetch(`/api/inventory-lookup?serial=${encodeURIComponent(serial)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      setInvLookup(data.found ? data.item : false);
    } catch { setInvLookup(false); }
    finally { setInvLooking(false); }
  }

  async function linkInvItem() {
    const serial = invSerial.trim();
    if (!invLookup || invLookup === false) return;
    setInvError(null);
    try {
      const token = localStorage.getItem("md_session_token") || localStorage.getItem("swoems_token") || "";
      const res = await fetch("/api/inventory-event", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          item_id: invLookup.id,
          event_type: "note",
          linked_ticket_id: ticketId,
          note: `Linked to work order`,
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Failed to link");
      setInvLinked(prev => [...prev, invLookup]);
      setInvSerial("");
      setInvLookup(null);
      setInvSuccess(`✓ ${invLookup.name} linked`);
      setTimeout(() => setInvSuccess(null), 3000);
    } catch (e: any) {
      setInvError(e?.message || "Failed to link item");
    }
  }

  // Due date editing
  const [editingDue, setEditingDue] = useState(false);
  const [newDueDate, setNewDueDate] = useState("");
  const [dueSaving, setDueSaving] = useState(false);

  // Assignment
  const [employees, setEmployees] = useState<any[]>([]);
  const [assigning, setAssigning] = useState(false);
  const profile = getProfile();

  useEffect(() => {
    listEmployees().then((res: any) => {
      if (res?.ok) setEmployees(res.data?.assignment_options || res.data?.employees || []);
    });
  }, []);

  async function handleAssign(assignedTo: string | null) {
    setAssigning(true);
    try {
      const res: any = await assignTicket(ticketId, assignedTo);
      if (!res?.ok) throw new Error(res?.error || "Failed to assign");
      await load();
    } catch (e: any) {
      alert(e?.message || "Failed to assign");
    } finally { setAssigning(false); }
  }

  async function handleReopen() {
    setBusy(true);
    try {
      const res: any = await reopenTicket(ticketId);
      if (!res?.ok) throw new Error(res?.error || "Failed to reopen");
      await load();
    } catch (e: any) {
      alert(e?.message || "Failed to reopen");
    } finally { setBusy(false); }
  }

  async function load(quiet = false) {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const res: any = await getTicket(ticketId);
      if (!res?.ok) throw new Error(res?.error || "Failed to load ticket");
      const data: any = pickData(res);
      const t = data?.ticket || data;
      const merged = {
        ...(t || {}),
        comments: data?.comments ?? t?.comments ?? t?.history ?? [],
        photos: data?.photos ?? t?.photos ?? t?.photo_urls ?? [],
      };
      setTicket(merged);
    } catch (e: any) {
      setError(e?.message || "Failed to load ticket");
    } finally {
      setLoading(false);
    }
  }

  const [linkedItemBanner, setLinkedItemBanner] = useState<string | null>(null);

  // Inventory items linked to this ticket (fetched from DB)
  const [ticketInventory, setTicketInventory] = useState<any[]>([]);

  async function loadTicketInventory() {
    if (!ticketId) return;
    try {
      const token = localStorage.getItem("md_session_token") || localStorage.getItem("swoems_token") || "";
      const res = await fetch(`/api/ticket-inventory?ticket_id=${ticketId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.ok) setTicketInventory(data.items || []);
    } catch { /* silent */ }
  }

  useEffect(() => {
    if (ticketId) {
      void load();
      void loadTicketInventory();
      getItemReviews(ticketId).then((res: any) => {
        const data = res?.ok ? (res.data?.reviews ?? res.reviews) : [];
        setReviews(data || []);
      });
    }
  }, [ticketId]);

  // Auto-attach inventory item returned from /inventory/new
  useEffect(() => {
    if (!ticketId) return;
    const fromUrl = searchParams.get("linked_item");
    // A new item can also arrive by stepping back from /inventory/new.
    const linkedItem = fromUrl || takePendingInventoryLink(`/tickets/${ticketId}`);
    if (!linkedItem) return;
    // Clear the param from the URL immediately so a refresh doesn't re-trigger
    if (fromUrl) setSearchParams(prev => { const n = new URLSearchParams(prev); n.delete("linked_item"); return n; }, { replace: true });

    const token = localStorage.getItem("md_session_token") || localStorage.getItem("swoems_token") || "";
    fetch("/api/inventory-event", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        item_id: linkedItem,
        event_type: "note",
        linked_ticket_id: ticketId,
        note: "Linked from work order",
      }),
    })
      .then(r => r.json())
      .then(res => {
        if (res.ok) {
          setLinkedItemBanner(`✓ Inventory item linked to this work order.`);
          setTimeout(() => setLinkedItemBanner(null), 5000);
        }
      })
      .catch(() => {});
  }, [ticketId, searchParams]);

  const photos = useMemo(() => {
    const arr = ticket?.photos || [];
    return Array.isArray(arr) ? arr : [];
  }, [ticket]);

  async function handleAddComment() {
    setCommentError(null);
    const c = comment.trim();
    if (!c) { setCommentError("Comment required."); return; }
    setBusy(true);
    try {
      const res: any = await addTicketComment({ ticket_id: ticketId, id: ticketId, comment: c, internal: internalNote });
      if (!res?.ok) throw new Error(res?.error || "Failed to add comment");
      setComment("");
      setInternalNote(false);
      await load();
    } catch (e: any) {
      setCommentError(e?.message || "Failed to add comment");
    } finally { setBusy(false); }
  }

  function updateHwItem(idx: number, patch: Partial<HwItem>) {
    setHwItems(prev => prev.map((it, i) => i === idx ? { ...it, ...patch } : it));
  }

  async function lookupHwSerial(idx: number) {
    const serial = hwItems[idx]?.serial.trim();
    if (!serial) return;
    updateHwItem(idx, { looking: true });
    try {
      const token = localStorage.getItem("md_session_token") || "";
      const res = await fetch(`/api/inventory-lookup?serial=${encodeURIComponent(serial)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      updateHwItem(idx, {
        looking: false,
        lookupResult: data.found ? data.item : false,
        name: data.found ? (data.item?.name || "") : "",
      });
    } catch {
      updateHwItem(idx, { looking: false, lookupResult: false });
    }
  }

  async function confirmClose() {
    const trimmed = resolution.trim();
    if (!trimmed) { setResolutionError("Please enter a resolution note."); return; }
    if (hwInvolved === null) { setResolutionError("Please answer the hardware question."); return; }
    if (hwInvolved === "replaced" || hwInvolved === "installed") {
      for (let i = 0; i < hwItems.length; i++) {
        const hw = hwItems[i];
        if (!hw.serial.trim()) { setResolutionError(`Item ${i + 1}: Serial number required.`); return; }
        if (hw.lookupResult === null) { setResolutionError(`Item ${i + 1}: Please look up the serial number first.`); return; }
        if (hw.lookupResult === false && !hw.name.trim()) { setResolutionError(`Item ${i + 1}: Name required for new item.`); return; }
      }
    }
    setBusy(true); setResolutionError(null);
    try {
      let resolutionComment = `Resolution: ${trimmed}`;
      if ((hwInvolved === "replaced" || hwInvolved === "installed") && hwItems.length > 0) {
        const hwLabel = hwInvolved === "replaced" ? "Hardware replaced" : "Hardware installed";
        resolutionComment += `\n\n${hwLabel} (${hwItems.length}):\n` +
          hwItems.map((hw, i) => `  ${i + 1}. ${hw.serial.trim()}${hw.name ? ` — ${hw.name}` : ""}`).join("\n");
      } else if (hwInvolved === "no_change") {
        resolutionComment += `\n\nHardware: No change`;
      }
      // The close call saves the resolution note too, so an email requester gets one
      // closure email (with just the resolution) instead of an update email plus a closure email.
      const res: any = await closeTicket(ticketId, { comment: resolutionComment, public_note: trimmed });
      if (!res?.ok) throw new Error(res?.error || "Failed to close work order");

      // Log inventory event for each hardware item
      if (hwInvolved === "replaced" || hwInvolved === "installed") {
        const token = localStorage.getItem("md_session_token") || "";
        for (const hw of hwItems) {
          if (!hw.serial.trim()) continue;
          await fetch("/api/inventory-event", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              item_id: hw.lookupResult && hw.lookupResult !== false ? hw.lookupResult.id : null,
              event_type: hwInvolved === "replaced" ? "replaced" : "deployed",
              location: ticket?.location || "",
              note: `${hwInvolved === "replaced" ? "Replaced" : "Installed"} via work order: ${ticket?.title || ticketId}`,
              linked_ticket_id: ticketId,
              create_if_missing: hw.lookupResult === false,
              new_item_serial: hw.serial.trim(),
              new_item_name: hw.name.trim(),
              new_item_model: hw.model.trim() || undefined,
              new_item_manufacturer: hw.manufacturer.trim() || undefined,
            }),
          });
        }
      }

      setShowCloseModal(false);
      setHwInvolved(null);
      setHwItems([emptyHw()]);
      await Promise.all([load(), loadTicketInventory()]);
    } catch (e: any) {
      setResolutionError(e?.message || String(e));
    } finally { setBusy(false); }
  }

  async function handleUpdateDue() {
    if (!newDueDate) return;
    setDueSaving(true);
    try {
      const res: any = await updateTicketDue(ticketId, newDueDate);
      if (!res?.ok) throw new Error(res?.error || "Failed to update due date");
      setEditingDue(false);
      await load();
    } catch (e: any) {
      setError(e?.message || "Failed to update due date");
    } finally { setDueSaving(false); }
  }

  async function uploadPhoto(file: File): Promise<void> {
    const safeName = (file?.name?.trim()) ? file.name : `photo_${Date.now()}.jpg`;
    const res: any = await getTicketPhotoUploadUrl({ ticket_id: ticketId, filename: safeName, file_name: safeName, content_type: file.type || "application/octet-stream" });
    if (!res?.ok) throw new Error(res?.error || "Failed to get upload URL");
    const data: any = pickData(res);
    const uploadUrl = data?.upload_url;
    const storageKey = data?.storage_key || data?.storage_path;
    if (!uploadUrl || !storageKey) throw new Error("Upload URL missing");
    const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
    if (!put.ok) throw new Error("Upload failed");
    const conf: any = await confirmTicketPhoto({ ticket_id: ticketId, storage_key: storageKey, storage_path: storageKey });
    if (!conf?.ok) throw new Error(conf?.error || "Confirm failed");
  }

  async function onPickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    setBusy(true);
    try { for (const f of files) await uploadPhoto(f); await load(); }
    catch (err: any) { alert(err?.message || "Photo upload failed"); }
    finally { setBusy(false); }
  }

  const history = useMemo(() => {
    const arr = ticket?.comments || ticket?.history || [];
    return Array.isArray(arr) ? arr : [];
  }, [ticket]);

  const isClosed = ticket?.status === "closed" || ticket?.status === "done";

  return (
    <div className="page fade-up">
      <button type="button" className="back-link" onClick={handleBack}
        style={{ cursor: "pointer", background: "none", border: "none", padding: "4px 0", font: "inherit", fontSize: 13 }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
        {backLabel}
      </button>

      {loading && <div className="muted">Loading…</div>}
      {error && <div className="error" style={{ marginTop: 8 }}>{error}</div>}

      {linkedItemBanner && (
        <div style={{ background: "rgba(52,211,153,0.12)", border: "1px solid rgba(52,211,153,0.3)", borderRadius: 8, padding: "10px 14px", marginBottom: 12, fontSize: 13, color: "#6ee7b7", fontWeight: 600 }}>
          {linkedItemBanner}
        </div>
      )}

      {!loading && ticket && (
        <>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, marginBottom: 4 }}>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: "-0.025em", flex: 1 }}>{ticket.title}</h1>
            <span className={`chip ${isClosed ? "neutral" : "success"}`} style={{ marginTop: 4 }}>
              <span className={`status-dot ${isClosed ? "closed" : "open"}`} />
              {isClosed ? "Closed" : "Open"}
            </span>
          </div>

          <div className="muted" style={{ marginBottom: 6, fontSize: 13 }}>
            {ticket.location}
            {ticket.tag ? <><span className="dot">•</span><span>{ticket.tag}</span></> : null}
            {ticket.created_by_name ? <><span className="dot">•</span><span>by {ticket.created_by_name}{ticket.requester ? " 📧" : ""}</span></> : null}
          </div>

          {/* Review schedule indicator */}
          {reviews.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
              {reviews.map((r: any) => {
                const d = new Date(r.review_date + "T12:00:00");
                const label = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
                const isOverdue = new Date(r.review_date + "T23:59:59") < new Date();
                return (
                  <div key={r.id} style={{
                    display: "inline-flex", alignItems: "center", gap: 5,
                    padding: "4px 10px", borderRadius: 99, fontSize: 12, fontWeight: 600,
                    background: isOverdue ? "rgba(255,182,39,0.12)" : "rgba(129,140,248,0.12)",
                    color: isOverdue ? "#FFD07A" : "#c7d2fe",
                    border: `1px solid ${isOverdue ? "rgba(255,182,39,0.3)" : "rgba(129,140,248,0.3)"}`,
                  }}>
                    📅 Review {isOverdue ? "overdue" : "scheduled"}: {label}
                    {r.note && <span style={{ fontWeight: 400, color: isOverdue ? "#FFD07A" : "#a5b4fc", fontSize: 11 }}>· {r.note}</span>}
                  </div>
                );
              })}
            </div>
          )}

          {/* Assigned person in header */}
          {(ticket.assigned_to || ticket.assigned_to_name || ticket.assigned_to_show_tech) && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 5, marginBottom: 14,
              padding: "3px 10px", borderRadius: 99, fontSize: 12, fontWeight: 600,
              background: "rgba(92,107,255,0.12)", color: "#B0B8FF",
              border: "1px solid rgba(92,107,255,0.25)" }}>
              📌 {ticket.assigned_to_show_tech
                ? "Assigned to Show Tech"
                : ticket.assigned_to === profile?.id
                  ? "Assigned to you"
                  : `Assigned to ${ticket.assigned_to_name || employees.find((e: any) => e.id === ticket.assigned_to)?.name || "someone"}`}
            </div>
          )}

          {!isClosed && (
            <div className="btn-row" style={{ marginBottom: 16 }}>
              <button className="btn small danger" onClick={() => { setResolutionError(null); setResolution(""); setShowCloseModal(true); }} disabled={busy}>
                Close Work Order
              </button>
            </div>
          )}

          {isClosed && (
            <div className="btn-row" style={{ marginBottom: 16 }}>
              <button className="btn small" onClick={handleReopen} disabled={busy}>
                {busy ? <span className="spinner" /> : "↩ Reopen"}
              </button>
            </div>
          )}

          {/* Editable Due Date */}
          {getRole() !== "show_tech" && (
            <div className="card" style={{ padding: "12px 15px", marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <div className="detail-label">Due Date</div>
                  <div style={{ fontSize: 13, color: "var(--text)", marginTop: 2 }}>
                    {ticket.sla_due_at
                      ? new Date(ticket.sla_due_at).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", year: "numeric" })
                      : <span className="muted">Not set</span>}
                    {ticket.sla_due_at && new Date(ticket.sla_due_at) < new Date() && !isClosed && (
                      <span style={{ marginLeft: 8, fontSize: 11, background: "rgba(255,84,84,0.15)", color: "#f87171", padding: "1px 7px", borderRadius: 99, fontWeight: 600 }}>OVERDUE</span>
                    )}
                  </div>
                </div>
                {!isClosed && !editingDue && (
                  <button className="btn small" onClick={() => {
                    const d = ticket.sla_due_at ? new Date(ticket.sla_due_at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : "";
                    setNewDueDate(d);
                    setEditingDue(true);
                  }}>
                    Edit
                  </button>
                )}
              </div>
              {editingDue && (
                <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input
                    type="date" className="input" value={newDueDate}
                    onChange={e => setNewDueDate(e.target.value)}
                    style={{ flex: 1, minWidth: 150 }}
                  />
                  <button className="btn primary small" onClick={handleUpdateDue} disabled={dueSaving || !newDueDate}>
                    {dueSaving ? <span className="spinner" /> : "Save"}
                  </button>
                  <button className="btn small" onClick={() => setEditingDue(false)}>Cancel</button>
                </div>
              )}
            </div>
          )}

          {/* Assign */}
          <div className="card" style={{ padding: "12px 15px", marginBottom: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div>
                <div className="detail-label">Assigned To</div>
                <div style={{ fontSize: 13, color: "var(--text)", marginTop: 2 }}>
                  {ticket.assigned_to_show_tech
                    ? "Show Tech"
                    : ticket.assigned_to
                      ? employees.find((e: any) => e.id === ticket.assigned_to)?.name || "Someone"
                      : <span style={{ color: "#7EEFC4" }}>🔄 In Rotation</span>}
                  {ticket.assigned_to === profile?.id && (
                    <span style={{ marginLeft: 6, fontSize: 11, background: "rgba(92,107,255,0.15)", color: "#B0B8FF", padding: "1px 7px", borderRadius: 99, fontWeight: 600 }}>You</span>
                  )}
                </div>
              </div>
              {getRole() !== "show_tech" && (
                <select
                  className="input"
                  style={{ minWidth: 140, fontSize: 13, padding: "7px 10px" }}
                  value={ticket.assigned_to_show_tech ? "show_tech" : (ticket.assigned_to || "")}
                  disabled={assigning}
                  onChange={e => handleAssign(e.target.value || null)}
                >
                  <option value="">🔄 In Rotation</option>
                  {employees.map((emp: any) => (
                    emp.role === "show_tech"
                      ? <option key="show_tech" value="show_tech">── Show Tech ──</option>
                      : <option key={emp.id} value={emp.id}>{emp.name}</option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Park map spot (admins only; renders nothing for others) */}
          {getRole() === "admin" && ticket.id && <MapSpotEditor ticketId={ticket.id} />}

          {ticket.details && (
            <div className="card" style={{ padding: "14px 15px", marginBottom: 10 }}>
              <div className="detail-label">Details</div>
              <div className="prewrap detail-value" style={{ marginTop: 4 }}>{ticket.details}</div>
            </div>
          )}

          {/* Quotes for PO approval (EMS + Admin) */}
          {(getRole() === "ems" || getRole() === "admin") && ticket.id && (
            <QuotesCard work={{ kind: "ticket", id: ticket.id }} isClosed={isClosed} onChanged={() => void load(true)} />
          )}

          {/* Always-visible inventory card — scan to attach items any time the ticket is open */}
          {!isClosed && <div className="card" style={{ padding: "14px 15px", marginBottom: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <div className="detail-label" style={{ margin: 0 }}>🗂️ Inventory</div>
              {invLinked.length > 0 && (
                <span style={{ fontSize: 11, background: "rgba(52,211,153,0.12)", color: "#6ee7b7", borderRadius: 99, padding: "2px 8px", fontWeight: 600 }}>
                  {invLinked.length} linked
                </span>
              )}
            </div>

            {/* Items linked this session */}
            {invLinked.map((item, i) => (
              <div key={i} style={{ background: "rgba(52,211,153,0.06)", border: "1px solid rgba(52,211,153,0.15)", borderRadius: 7, padding: "6px 10px", marginBottom: 6, fontSize: 12, color: "#6ee7b7" }}>
                ✓ {item.name}{item.serial_number ? ` · ${item.serial_number}` : ""}
              </div>
            ))}

            {invSuccess && (
              <div style={{ fontSize: 12, color: "#6ee7b7", marginBottom: 8, fontWeight: 600 }}>{invSuccess}</div>
            )}

            <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
              <BarcodeInput
                value={invSerial}
                onChange={val => { setInvSerial(val); setInvLookup(null); setInvError(null); }}
                placeholder="Scan or type serial number…"
                onEnter={lookupInvSerial}
              />
              <button className="btn small" type="button" onClick={lookupInvSerial} disabled={invLooking || !invSerial.trim()}
                style={{ flexShrink: 0 }}>
                {invLooking ? <span className="spinner" /> : "Look up"}
              </button>
            </div>

            {invLookup && invLookup !== false && (
              <div style={{ marginTop: 8, background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.2)", borderRadius: 7, padding: "8px 10px" }}>
                <div style={{ fontSize: 12, color: "#6ee7b7", marginBottom: 6 }}>
                  ✓ Found: <strong>{invLookup.name}</strong>
                  {invLookup.serial_number && <span style={{ color: "#9ca3af" }}> · {invLookup.serial_number}</span>}
                  <span style={{ marginLeft: 6, color: "#9ca3af" }}>{invLookup.status?.replace("_", " ")} · {invLookup.location}</span>
                </div>
                <button className="btn primary small" type="button" onClick={linkInvItem}>
                  Link to this work order
                </button>
              </div>
            )}

            {invLookup === false && (
              <div style={{ marginTop: 8, background: "rgba(251,191,36,0.06)", border: "1px solid rgba(251,191,36,0.2)", borderRadius: 7, padding: "8px 10px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 12, color: "#fcd34d" }}>⚠ Serial not found in inventory</span>
                <Link
                  to={`/inventory/new?serial=${encodeURIComponent(invSerial.trim())}&from=/tickets/${ticketId}`}
                  style={{ fontSize: 12, color: "#818cf8", fontWeight: 600, textDecoration: "none" }}
                >
                  Add to inventory first →
                </Link>
              </div>
            )}

            {invError && <div className="error" style={{ marginTop: 6, fontSize: 12 }}>{invError}</div>}
          </div>}

          {ticket?.requester && (
            <div className="card" style={{ padding: "14px 15px", marginBottom: 10, borderColor: "rgba(92,107,255,0.35)" }}>
              <div className="detail-label" style={{ marginBottom: 8 }}>📧 Email Request</div>
              <div style={{ fontSize: 14, color: "var(--text)", fontWeight: 600 }}>
                {ticket.requester.name || "Unknown sender"}
              </div>
              <div style={{ fontSize: 13, color: ticket.requester.email ? "var(--muted)" : "var(--danger, #f87171)", marginTop: 2, overflowWrap: "anywhere" }}>
                {ticket.requester.email || "No email address found — the requester won't receive updates"}
              </div>
              {ticket.requester.email && (
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 8, lineHeight: 1.5 }}>
                  Updates you add are emailed to them unless marked internal. Closing the work order sends a closure email.
                </div>
              )}
              <div className="btn-row" style={{ marginTop: 10 }}>
                <button className="btn small" onClick={() => {
                  try { void navigator.clipboard.writeText(ticket.requester.status_url); alert("Status link copied"); }
                  catch { prompt("Status link:", ticket.requester.status_url); }
                }}>🔗 Copy status link</button>
                <a className="btn small" href={ticket.requester.status_url} target="_blank" rel="noreferrer">View as requester</a>
              </div>
            </div>
          )}

          <div className="card" style={{ padding: "14px 15px", marginBottom: 10 }}>
            <div className="detail-label" style={{ marginBottom: 8 }}>Add Update</div>
            <textarea
              className="textarea"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Add a note, update, or status change…"
              rows={3}
              style={{ minHeight: 70 }}
            />
            {ticket?.requester?.email && (
              <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 13, color: "var(--muted)", cursor: "pointer" }}>
                <input type="checkbox" checked={internalNote} onChange={(e) => setInternalNote(e.target.checked)} />
                🔒 Internal note — don't email the requester
              </label>
            )}
            <div className="btn-row" style={{ marginTop: 10 }}>
              <label className="btn small" style={{ cursor: "pointer" }}>
                📎 Photos
                <input type="file" accept="image/*" multiple style={{ display: "none" }} onChange={onPickFiles} />
              </label>
              <button className="btn primary small" disabled={busy} onClick={handleAddComment}>
                {busy ? <span className="spinner" /> : "Add comment"}
              </button>
            </div>
            {commentError && <div className="error" style={{ marginTop: 8 }}>{commentError}</div>}
          </div>

          {photos.length > 0 && (
            <div className="card" style={{ padding: "14px 15px", marginBottom: 10 }}>
              <div className="detail-label" style={{ marginBottom: 8 }}>Photos</div>
              <div className="photos-grid">
                {photos.map((p: any, idx: number) => {
                  const url = p?.public_url || p?.url || p;
                  if (!url) return null;
                  return (
                    <a key={idx} className="photo-item" href={url} target="_blank" rel="noreferrer">
                      <img src={url} alt="" />
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* Linked inventory items — shown on all tickets that have any */}
          {ticketInventory.length > 0 && (
            <div className="card" style={{ padding: "14px 15px", marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                <div className="detail-label" style={{ margin: 0 }}>🗂️ Linked Inventory</div>
                <span style={{ fontSize: 11, background: "rgba(129,140,248,0.12)", color: "#c7d2fe", borderRadius: 99, padding: "2px 8px", fontWeight: 600 }}>
                  {ticketInventory.length} item{ticketInventory.length !== 1 ? "s" : ""}
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {ticketInventory.map((invItem: any) => {
                  const displayId = invItem.serial_number || invItem.asset_tag;
                  const lastEvent = invItem.events?.[invItem.events.length - 1];
                  const eventLabels: Record<string, { label: string; icon: string; color: string }> = {
                    deployed:  { label: "Deployed",   icon: "🔧", color: "#818cf8" },
                    replaced:  { label: "Replaced",   icon: "🔄", color: "#fcd34d" },
                    note:      { label: "Linked",     icon: "📝", color: "#9ca3af" },
                    received:  { label: "Received",   icon: "📦", color: "#6ee7b7" },
                  };
                  const em = eventLabels[lastEvent?.event_type] || { label: lastEvent?.event_type || "Linked", icon: "📦", color: "#9ca3af" };
                  return (
                    <Link key={invItem.id} to={`/inventory/${invItem.id}`} style={{ textDecoration: "none" }}>
                      <div style={{ padding: "10px 12px", borderRadius: 8, background: "rgba(129,140,248,0.05)", border: "1px solid rgba(129,140,248,0.15)", cursor: "pointer" }}
                        onMouseEnter={e => (e.currentTarget.style.background = "rgba(129,140,248,0.1)")}
                        onMouseLeave={e => (e.currentTarget.style.background = "rgba(129,140,248,0.05)")}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>{invItem.name}</div>
                            <div style={{ fontSize: 11, color: "var(--muted2)", marginTop: 2, fontFamily: "monospace" }}>{displayId}</div>
                          </div>
                          <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 99, flexShrink: 0, background: `${em.color}18`, color: em.color, border: `1px solid ${em.color}33` }}>
                            {em.icon} {em.label}
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: 10, marginTop: 5, fontSize: 11, color: "var(--muted2)", flexWrap: "wrap" }}>
                          {invItem.category_name && <span>📂 {invItem.category_name}</span>}
                          {invItem.manufacturer && <span>· {invItem.manufacturer}</span>}
                          {invItem.model && <span>· {invItem.model}</span>}
                          {invItem.location && <span>· 📍 {invItem.location}</span>}
                        </div>
                        {lastEvent?.note && (
                          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 4, fontStyle: "italic" }}>"{lastEvent.note}"</div>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          <div className="card" style={{ padding: "14px 15px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <div className="detail-label" style={{ margin: 0 }}>History</div>
              <span className="count-pill">{history.length}</span>
            </div>
            {history.length === 0 && <div className="muted">No updates yet.</div>}
            {history.map((c: any, idx: number) => (
              <div key={idx} style={{
                padding: "10px 0",
                borderTop: idx === 0 ? "none" : "1px solid var(--border)",
              }}>
                {c.is_internal && ticket?.requester && (
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 3 }}>🔒 Internal</div>
                )}
                <div style={{ fontSize: 14, color: "var(--text)", lineHeight: 1.45, whiteSpace: "pre-wrap" }}>{c.comment || c.text || c.message}</div>
                <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>
                  {(c.employee_name || c.employees?.name || "").toString()}
                  {c.created_at ? <><span className="dot">•</span>{new Date(c.created_at).toLocaleString()}</> : null}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {showCloseModal && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="card modal-card">
            <div className="modal-head">
              <h3 className="modal-title">Close Work Order</h3>
            </div>
            <div className="modal-body">
              <div className="field-label">Resolution note</div>
              <textarea
                className="textarea"
                value={resolution}
                onChange={(e) => { setResolution(e.target.value); setResolutionError(null); }}
                placeholder="What was done? Any follow-up needed?"
                style={{ minHeight: 80 }}
              />

              {/* Hardware question */}
              <div style={{ marginTop: 14, padding: "12px 14px", background: "rgba(129,140,248,0.08)", border: "1px solid rgba(129,140,248,0.2)", borderRadius: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#c7d2fe", marginBottom: 10 }}>
                  📦 Hardware change?
                </div>
                <div style={{ display: "flex", gap: 8, marginBottom: (hwInvolved === "replaced" || hwInvolved === "installed") ? 12 : 0 }}>
                  {([
                    ["replaced",  "🔄 Replaced"],
                    ["installed", "➕ Installed"],
                    ["no_change", "— No Change"],
                  ] as const).map(([v, label]) => (
                    <button key={v} type="button"
                      onClick={() => { setHwInvolved(v); setResolutionError(null); if (v === "replaced" || v === "installed") setHwItems([emptyHw()]); }}
                      style={{ flex: 1, padding: "7px 4px", borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: "pointer", border: "1px solid", transition: "all 0.15s",
                        background: hwInvolved === v
                          ? (v === "replaced"  ? "rgba(251,191,36,0.15)"
                           : v === "installed" ? "rgba(129,140,248,0.2)"
                           :                    "rgba(255,255,255,0.06)")
                          : "rgba(255,255,255,0.04)",
                        borderColor: hwInvolved === v
                          ? (v === "replaced"  ? "rgba(251,191,36,0.35)"
                           : v === "installed" ? "rgba(129,140,248,0.4)"
                           :                    "rgba(255,255,255,0.15)")
                          : "rgba(255,255,255,0.08)",
                        color: hwInvolved === v
                          ? (v === "replaced"  ? "#fcd34d"
                           : v === "installed" ? "#c7d2fe"
                           :                    "#e5e7eb")
                          : "#6b7280" }}>
                      {label}
                    </button>
                  ))}
                </div>

                {(hwInvolved === "replaced" || hwInvolved === "installed") && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {hwItems.map((hw, idx) => (
                      <div key={idx} style={{ background: "rgba(0,0,0,0.2)", borderRadius: 8, padding: "10px 12px", border: "1px solid rgba(255,255,255,0.07)" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em", color: "#6b7280" }}>
                            Item {idx + 1}
                          </div>
                          {hwItems.length > 1 && (
                            <button type="button" onClick={() => setHwItems(prev => prev.filter((_, i) => i !== idx))}
                              style={{ background: "none", border: "none", color: "#6b7280", cursor: "pointer", fontSize: 16, lineHeight: 1, padding: "0 2px" }}>×</button>
                          )}
                        </div>
                        <div style={{ marginBottom: 8 }}>
                          <BarcodeInput
                            value={hw.serial}
                            onChange={val => updateHwItem(idx, { serial: val, lookupResult: null, name: "" })}
                            placeholder="Type serial or tap Scan…"
                            onEnter={() => lookupHwSerial(idx)}
                          />
                        </div>
                        {hw.lookupResult && hw.lookupResult !== false && (
                          <div style={{ background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.2)", borderRadius: 7, padding: "7px 10px", fontSize: 12, color: "#6ee7b7" }}>
                            ✓ Found: <strong>{hw.lookupResult.name}</strong> — {hw.lookupResult.status?.replace("_", " ")} · {hw.lookupResult.location}
                          </div>
                        )}
                        {hw.lookupResult === false && (
                          <div style={{ background: "rgba(251,191,36,0.06)", border: "1px solid rgba(251,191,36,0.2)", borderRadius: 7, padding: "9px 10px" }}>
                            <div style={{ fontSize: 11, color: "#fcd34d", marginBottom: 6 }}>⚠ Not in inventory</div>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                              <span style={{ fontSize: 11, color: "#9ca3af" }}>Fill details below, or</span>
                              <Link
                                to={`/inventory/new?serial=${encodeURIComponent(hw.serial.trim())}&from=/tickets/${ticketId}`}
                                style={{ fontSize: 11, color: "#818cf8", fontWeight: 600, textDecoration: "none" }}
                              >
                                Add to inventory first →
                              </Link>
                            </div>
                            <input className="input" value={hw.name} onChange={e => updateHwItem(idx, { name: e.target.value })}
                              placeholder="Item name (required)" style={{ marginBottom: 6 }} />
                            <div style={{ display: "flex", gap: 6 }}>
                              <input className="input" value={hw.manufacturer} onChange={e => updateHwItem(idx, { manufacturer: e.target.value })} placeholder="Manufacturer" style={{ flex: 1 }} />
                              <input className="input" value={hw.model} onChange={e => updateHwItem(idx, { model: e.target.value })} placeholder="Model" style={{ flex: 1 }} />
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                    <button type="button" onClick={() => setHwItems(prev => [...prev, emptyHw()])}
                      style={{ background: "rgba(129,140,248,0.08)", border: "1px dashed rgba(129,140,248,0.3)", borderRadius: 8, color: "#818cf8", fontSize: 12, fontWeight: 600, cursor: "pointer", padding: "8px", width: "100%" }}>
                      + Add Another Item
                    </button>
                  </div>
                )}
              </div>

              {resolutionError && <div className="error" style={{ marginTop: 8 }}>{resolutionError}</div>}
              <div className="btn-row" style={{ marginTop: 14 }}>
                <button className="btn small" type="button" onClick={() => { setShowCloseModal(false); setHwInvolved(null); setHwItems([emptyHw()]); setResolutionError(null); }} disabled={busy}>Cancel</button>
                <button className="btn primary small" type="button" onClick={confirmClose} disabled={busy}>
                  {busy ? <span className="spinner" /> : "Confirm close"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
