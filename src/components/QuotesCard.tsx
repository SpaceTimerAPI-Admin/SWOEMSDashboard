import React, { useEffect, useRef, useState } from "react";
import { getQuoteUploadUrl, listTicketQuotes, sendTicketQuote, setQuoteFollowUpAfterClose, setQuotePoReceived, TicketQuote, WorkRef } from "../lib/api";

const MAX_BYTES = 15 * 1024 * 1024;

function fmtDate(iso?: string | null) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" });
}
function fmtSize(n?: number | null) {
  if (!n) return "";
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}
function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Work order card (tickets and projects): attach a PDF quote, which is emailed to leadership for PO approval with all EMS CC'd.
 * Approval stays in email. Follow-ups go out every 2 weeks until "PO response received" is ticked here.
 * Closed work orders aren't followed up unless "keep following up after it's closed" is ticked on the quote.
 * EMS + Admin only (the page doesn't render it for Show Techs, and the API refuses them).
 */
export default function QuotesCard({ work, isClosed, onChanged }: { work: WorkRef; isClosed: boolean; onChanged?: () => void }) {
  const [available, setAvailable] = useState(false);
  const [quotes, setQuotes] = useState<TicketQuote[]>([]);
  const [approvers, setApprovers] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function load() {
    const r = await listTicketQuotes(work);
    if (!r.ok) return;
    setAvailable(r.data.available);
    setQuotes(r.data.quotes || []);
    setApprovers((r.data.approvers || []).map(a => a.name));
  }
  useEffect(() => { void load(); }, [work.kind, work.id, isClosed]);

  if (!available) return null;

  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0] || null;
    e.target.value = "";
    setError(null); setDone(null);
    if (!f) return;
    const isPdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
    if (!isPdf) { setError("Quotes must be PDF files."); return; }
    if (f.size > MAX_BYTES) { setError("That PDF is over 15 MB. Please attach a smaller file."); return; }
    setFile(f); setNote("");
  }

  async function send() {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const u = await getQuoteUploadUrl(work, file.name, file.size);
      if (!u.ok) throw new Error(u.error);
      const put = await fetch(u.data.upload_url, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file });
      if (!put.ok) throw new Error("Upload failed. Please try again.");
      const s = await sendTicketQuote(work, { storage_path: u.data.storage_path, file_name: file.name, note: note.trim() || undefined });
      if (!s.ok) throw new Error(s.error);
      setFile(null); setNote("");
      setDone(`Sent to ${joinNames(approvers) || "leadership"} for PO approval.`);
      await load();
      onChanged?.();
    } catch (e: any) {
      setError(e?.message || "Quote not sent");
    } finally { setBusy(false); }
  }

  async function toggle(q: TicketQuote, received: boolean) {
    await update(q, () => setQuotePoReceived(q.id, received));
  }
  async function toggleAfterClose(q: TicketQuote, enabled: boolean) {
    await update(q, () => setQuoteFollowUpAfterClose(q.id, enabled));
  }
  async function update(q: TicketQuote, call: () => ReturnType<typeof setQuotePoReceived>) {
    setToggling(q.id); setError(null); setDone(null);
    const r = await call();
    setToggling(null);
    if (!r.ok) { setError(r.error); return; }
    setQuotes(prev => prev.map(x => x.id === q.id ? r.data.quote : x));
    onChanged?.();
  }

  const waiting = quotes.filter(q => !q.po_received_at).length;

  return (
    <div className="card" style={{ padding: "14px 15px", marginBottom: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: quotes.length || file ? 10 : 0 }}>
        <div>
          <div className="detail-label" style={{ margin: 0 }}>📄 Quotes · PO approval</div>
          {quotes.length === 0 && !file && (
            <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>
              Attach a PDF quote to email it to {joinNames(approvers) || "leadership"} for PO approval.
            </div>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {waiting > 0 && (
            <span style={{ fontSize: 11, background: "rgba(251,191,36,0.12)", color: "#fcd34d", borderRadius: 99, padding: "2px 8px", fontWeight: 600 }}>
              {waiting} waiting on PO
            </span>
          )}
          {!isClosed && !file && (
            <button className="btn small" type="button" onClick={() => inputRef.current?.click()} disabled={busy}>📎 Attach quote</button>
          )}
          <input ref={inputRef} type="file" accept="application/pdf,.pdf" style={{ display: "none" }} onChange={pick} />
        </div>
      </div>

      {file && (
        <div style={{ background: "rgba(129,140,248,0.08)", border: "1px solid rgba(129,140,248,0.2)", borderRadius: 10, padding: "12px 14px", marginBottom: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", overflowWrap: "anywhere" }}>📄 {file.name} <span style={{ fontWeight: 400, color: "var(--muted)" }}>· {fmtSize(file.size)}</span></div>
          <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 6, lineHeight: 1.5 }}>
            This emails the PDF to <strong style={{ color: "#c7d2fe" }}>{joinNames(approvers) || "leadership"}</strong> for PO approval, with all EMS copied.
            They approve by replying to the email. A reminder goes out every 2 weeks until you tick "PO response received" here or close the work order.
          </div>
          <textarea
            className="textarea" value={note} onChange={e => setNote(e.target.value)} rows={2}
            placeholder="Optional note for leadership (vendor, what it's for, urgency…)"
            style={{ minHeight: 56, marginTop: 10 }}
          />
          <div className="btn-row" style={{ marginTop: 10 }}>
            <button className="btn small" type="button" onClick={() => { setFile(null); setNote(""); setError(null); }} disabled={busy}>Cancel</button>
            <button className="btn primary small" type="button" onClick={send} disabled={busy || approvers.length === 0}>
              {busy ? <span className="spinner" /> : "Send for PO approval"}
            </button>
          </div>
        </div>
      )}

      {quotes.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {quotes.map(q => {
            const received = !!q.po_received_at;
            return (
              <div key={q.id} style={{ padding: "10px 12px", borderRadius: 8,
                background: received ? "rgba(52,211,153,0.06)" : "rgba(251,191,36,0.05)",
                border: `1px solid ${received ? "rgba(52,211,153,0.18)" : "rgba(251,191,36,0.18)"}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    {q.view_url
                      ? <a href={q.view_url} target="_blank" rel="noreferrer" style={{ fontSize: 13, fontWeight: 600, color: "#a5b4fc", textDecoration: "none", overflowWrap: "anywhere" }}>📄 {q.file_name}</a>
                      : <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)", overflowWrap: "anywhere" }}>📄 {q.file_name}</span>}
                    <div style={{ fontSize: 11, color: "var(--muted2, #9ca3af)", marginTop: 3 }}>
                      Sent {fmtDate(q.first_sent_at)}{q.uploaded_by_name ? ` by ${q.uploaded_by_name}` : ""}
                      {q.follow_up_count > 0 ? ` · ${q.follow_up_count} follow-up${q.follow_up_count === 1 ? "" : "s"}, last ${fmtDate(q.last_sent_at)}` : ""}
                    </div>
                  </div>
                </div>
                {q.note && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, fontStyle: "italic", whiteSpace: "pre-wrap" }}>"{q.note}"</div>}
                <div style={{ fontSize: 12, marginTop: 6, color: received ? "#6ee7b7" : "#fcd34d" }}>
                  {received
                    ? `✅ PO response received ${fmtDate(q.po_received_at)}${q.po_received_by_name ? ` (ticked by ${q.po_received_by_name})` : ""}. No more follow-ups.`
                    : q.paused_closed ? "⏸ Waiting on PO response. No follow-ups while the work order is closed."
                    : q.next_follow_up_at ? `⏰ Next follow-up ${fmtDate(q.next_follow_up_at)}` : "⏰ Waiting on PO response"}
                </div>
                {!received && q.last_error && (
                  <div style={{ fontSize: 11, color: "#f87171", marginTop: 3 }}>Last follow-up didn't send ({q.last_error}). It retries tomorrow morning.</div>
                )}
                <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 13, color: "var(--text)", cursor: "pointer" }}>
                  <input type="checkbox" checked={received} disabled={toggling === q.id} onChange={e => toggle(q, e.target.checked)} />
                  PO response received {toggling === q.id && <span className="spinner" />}
                </label>
                {!received && (
                  <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, fontSize: 12, color: "var(--muted)", cursor: "pointer" }}>
                    <input type="checkbox" checked={q.follow_up_after_close} disabled={toggling === q.id} onChange={e => toggleAfterClose(q, e.target.checked)} />
                    Keep following up after this work order is closed
                  </label>
                )}
              </div>
            );
          })}
        </div>
      )}

      {done && <div style={{ fontSize: 12, color: "#6ee7b7", marginTop: 8, fontWeight: 600 }}>✓ {done}</div>}
      {error && <div className="error" style={{ marginTop: 8, fontSize: 12 }}>{error}</div>}
    </div>
  );
}
