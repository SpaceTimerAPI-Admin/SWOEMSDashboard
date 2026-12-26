import React, { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getToken, getProfile } from "../lib/auth";
import ParkHours from "../components/ParkHours";

// ─── GPS helpers ────────────────────────────────────────────────────────────

function getPositionOnce(opts: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, opts);
  });
}

async function getCoordsSafe(): Promise<{ lat: number; lon: number } | null> {
  if (!navigator.geolocation) return null;
  const attempts: PositionOptions[] = [
    { enableHighAccuracy: true,  timeout: 12000, maximumAge: 0 },
    { enableHighAccuracy: false, timeout: 8000,  maximumAge: 0 },
  ];
  for (const opts of attempts) {
    try {
      const pos = await getPositionOnce(opts);
      return { lat: pos.coords.latitude, lon: pos.coords.longitude };
    } catch { /* try next */ }
  }
  return null;
}

// ─── API ─────────────────────────────────────────────────────────────────────

async function apiFetch(path: string, opts: RequestInit = {}) {
  const token = getToken();
  const res = await fetch(path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
  });
  return res.json();
}

// ─── Fountain photos ─────────────────────────────────────────────────────────

type FountainKey = "bay_side" | "lakeside";
type PendingPhoto = { key: string; fountain: FountainKey; file: File; preview: string };
type SavedPhoto = { id: string; fountain: FountainKey; url: string | null; uploaded_by: string | null; uploaded_by_name: string | null; created_at: string };

const MAX_PHOTOS = 5;            // per fountain, same limit as the server
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

// Shrink to about 1600 px JPEG (~0.3-0.6 MB) so uploads are quick on park Wi-Fi/LTE.
async function shrinkPhoto(file: File): Promise<{ blob: Blob; type: string }> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), "image/jpeg", 0.8));
    if (blob && blob.size > 0) return { blob, type: "image/jpeg" };
  } catch { /* browser can't read this format (e.g. HEIC outside Safari): send the original */ }
  const type = PHOTO_TYPES.includes((file.type || "").toLowerCase()) ? file.type.toLowerCase() : "";
  if (!type) throw new Error("That file isn't a photo the site can take (JPEG, PNG, WebP or HEIC).");
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("That photo is over 10 MB. Please pick a smaller one.");
  return { blob: file, type };
}

/** Uploads one photo to private storage and returns its storage path (not yet on any sign-off). */
async function uploadFountainPhoto(fountain: FountainKey, file: File): Promise<string> {
  const { blob, type } = await shrinkPhoto(file);
  const u = await apiFetch("/api/fountain-photos", {
    method: "POST", body: JSON.stringify({ action: "upload_url", fountain, content_type: type }),
  });
  if (!u?.ok || !u.upload_url) throw new Error(u?.error || "Could not get an upload link.");
  const put = await fetch(u.upload_url, { method: "PUT", headers: { "Content-Type": type }, body: blob });
  if (!put.ok) throw new Error("Photo upload failed. Please try again.");
  return u.storage_path as string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtDateTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

type Choice = "ok" | "issue" | null;

function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric",
  });
}
function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: true,
  });
}

// ─── Page ────────────────────────────────────────────────────────────────────
// One page for every daily sign-off. Each sign-off is signed separately and
// records who signed it and when.

export default function DailySignOffs() {
  const navigate = useNavigate();
  const profile  = getProfile();

  const [status, setStatus]     = useState<"loading" | "ready" | "error">("loading");
  const [fountain, setFountain] = useState<any>(null);
  const [snow, setSnow]         = useState<any>(null);
  const [snowError, setSnowError] = useState<string | null>(null);
  const [history, setHistory]   = useState<{ fountain: any[]; snow: any[] }>({ fountain: [], snow: [] });

  useEffect(() => {
    if (!getToken()) { navigate("/login", { replace: true }); return; }
    void load();
  }, []);

  async function load() {
    try {
      const res = await apiFetch("/api/daily-signoffs-get");
      if (!res.ok) { setStatus("error"); return; }
      setFountain(res.fountain || null);
      setSnow(res.snow || null);
      setSnowError(res.snow_error || null);
      setHistory({ fountain: res.history?.fountain || [], snow: res.history?.snow || [] });
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }

  const today = new Date().toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "long", month: "long", day: "numeric", year: "numeric",
  });

  const doneCount = (fountain ? 1 : 0) + (snow ? 1 : 0);

  return (
    <div className="page fade-up" style={{ maxWidth: 480, margin: "0 auto" }}>
      <div style={{ marginBottom: 24 }}>
        <div className="page-title">✅ Daily Sign Offs</div>
        <div className="page-subtitle">{today}</div>
        <ParkHours />
      </div>

      <div className="card" style={{ marginBottom: 20, padding: "12px 16px", display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ fontSize: 20 }}>👤</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600, textTransform: "uppercase", letterSpacing: ".06em" }}>Signed in as</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: "var(--text)" }}>{profile?.name || "Unknown"}</div>
        </div>
        {status === "ready" && (
          <div style={{ fontSize: 12, fontWeight: 700, color: doneCount === 2 ? "#7EEFC4" : "var(--muted)" }}>
            {doneCount} of 2 done
          </div>
        )}
      </div>

      {status === "loading" && (
        <div className="card" style={{ padding: 40, textAlign: "center" }}>
          <span className="spinner" style={{ width: 24, height: 24, borderWidth: 3 }} />
        </div>
      )}

      {status === "error" && (
        <div className="card" style={{ padding: 24, textAlign: "center" }}>
          <div style={{ fontSize: 32, marginBottom: 8 }}>⚠️</div>
          <div style={{ fontSize: 14, color: "var(--muted)", marginBottom: 16 }}>Could not load today's sign-offs.</div>
          <button className="btn primary" onClick={() => { setStatus("loading"); void load(); }}>Retry</button>
        </div>
      )}

      {status === "ready" && (
        <>
          <FountainSection ack={fountain} onSigned={() => void load()} />
          <SnowSection ack={snow} tableError={snowError} onSigned={() => void load()} />
          <History fountain={history.fountain} snow={history.snow} />
        </>
      )}
    </div>
  );
}

// ─── Shared submit helper ────────────────────────────────────────────────────

type SubmitStep = "gps" | "photos" | "saving" | null;

function useSignOff(path: string, onSigned: (res: any) => void) {
  const [step, setStep] = useState<SubmitStep>(null);
  const [error, setError] = useState("");

  // prepare runs after the location is taken (used to upload photos first) and
  // returns extra fields for the sign-off. If it throws, nothing is signed.
  async function submit(payload: Record<string, unknown>, prepare?: () => Promise<Record<string, unknown>>) {
    setStep("gps");
    setError("");
    try {
      const coords = await getCoordsSafe();
      let extra: Record<string, unknown> = {};
      if (prepare) {
        setStep("photos");
        try { extra = await prepare(); }
        catch (e: any) { setError(`${e?.message || "Photo upload failed."} Nothing was signed yet.`); return; }
      }
      setStep("saving");
      const res = await apiFetch(path, {
        method: "POST",
        body: JSON.stringify({ ...payload, ...extra, ...(coords ? { lat: coords.lat, lon: coords.lon } : {}) }),
      });
      if (res.ok) onSigned(res);
      else setError(res.error || "Failed to submit. Please try again.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setStep(null);
    }
  }

  return { step, error, submit };
}

// ─── Lake Fountains ──────────────────────────────────────────────────────────

function FountainSection({ ack, onSigned }: { ack: any; onSigned: () => void }) {
  const [bay, setBay]           = useState<Choice>(null);
  const [bayNote, setBayNote]   = useState("");
  const [lake, setLake]         = useState<Choice>(null);
  const [lakeNote, setLakeNote] = useState("");
  const [pending, setPending]   = useState<PendingPhoto[]>([]);
  const [notice, setNotice]     = useState("");
  const { step, error, submit } = useSignOff("/api/fountain-ack-submit", (res) => {
    pending.forEach(p => URL.revokeObjectURL(p.preview));
    setPending([]);
    if (res?.photo_warning) setNotice(res.photo_warning);
    else if (res?.already_signed) setNotice(
      res.photos_added > 0
        ? "Someone already signed today's check, so your photos were added to their sign-off."
        : "Someone already signed today's check.");
    onSigned();
  });

  useEffect(() => () => { pending.forEach(p => URL.revokeObjectURL(p.preview)); }, []); // eslint-disable-line

  const canSubmit =
    bay !== null && lake !== null &&
    (bay  === "ok" || bayNote.trim()  !== "") &&
    (lake === "ok" || lakeNote.trim() !== "");

  function addPending(fountain: FountainKey, files: File[]) {
    setPending(cur => {
      const room = MAX_PHOTOS - cur.filter(p => p.fountain === fountain).length;
      const added = files.slice(0, Math.max(0, room)).map(file => ({
        key: `${fountain}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        fountain, file, preview: URL.createObjectURL(file),
      }));
      return [...cur, ...added];
    });
  }
  function removePending(key: string) {
    setPending(cur => {
      const gone = cur.find(p => p.key === key);
      if (gone) URL.revokeObjectURL(gone.preview);
      return cur.filter(p => p.key !== key);
    });
  }

  async function uploadPending(): Promise<Record<string, unknown>> {
    if (pending.length === 0) return {};
    const photos: { fountain: FountainKey; storage_path: string }[] = [];
    for (const p of pending) photos.push({ fountain: p.fountain, storage_path: await uploadFountainPhoto(p.fountain, p.file) });
    return { photos };
  }

  const photos: SavedPhoto[] = ack?.photos || [];

  return (
    <Section icon="💧" title="Lake Fountains" due="Morning check · 8:00 AM" done={!!ack}>
      {ack ? (
        <>
          <DoneRow label="Bay Side Fountains" ok={ack.bay_side_status !== "issue"} okText="On & Functioning" note={ack.bay_side_note} />
          <SavedPhotos fountain="bay_side" photos={photos} onChanged={onSigned} />
          <DoneRow label="Lakeside Fountains" ok={ack.lakeside_status !== "issue"} okText="On & Functioning" note={ack.lakeside_note} />
          <SavedPhotos fountain="lakeside" photos={photos} onChanged={onSigned} />
          {notice && <div style={{ fontSize: 12, color: "#FFB627", margin: "4px 0 8px", lineHeight: 1.5 }}>{notice}</div>}
          <SignedBy ack={ack} />
        </>
      ) : (
        <>
          <Hint>
            <strong>Only select "Issue" if a fountain will not be operational for the rest of the day.</strong>{" "}
            If you fixed a problem and it's now running, select "On".
          </Hint>
          <ChoiceBlock label="Bay Side Fountains" icon="🌊" okLabel="On" choice={bay} note={bayNote}
            onChoice={setBay} onNote={setBayNote} placeholder="e.g. South fountain not running, breaker tripped…">
            <PendingPhotos fountain="bay_side" pending={pending} disabled={!!step} onAdd={addPending} onRemove={removePending} />
          </ChoiceBlock>
          <ChoiceBlock label="Lakeside Fountains" icon="🏞️" okLabel="On" choice={lake} note={lakeNote}
            onChoice={setLake} onNote={setLakeNote} placeholder="e.g. Pump not priming…">
            <PendingPhotos fountain="lakeside" pending={pending} disabled={!!step} onAdd={addPending} onRemove={removePending} />
          </ChoiceBlock>
          <SubmitRow canSubmit={canSubmit} step={step} error={error}
            photoCount={pending.length}
            onClick={() => submit({
              bay_side_status: bay === "issue" ? "issue" : "on",
              bay_side_note:   bay === "issue" ? bayNote.trim() : null,
              lakeside_status: lake === "issue" ? "issue" : "on",
              lakeside_note:   lake === "issue" ? lakeNote.trim() : null,
            }, pending.length ? uploadPending : undefined)} />
        </>
      )}
    </Section>
  );
}

// Photos picked before signing. Nothing is uploaded until Confirm & Sign Off.
function PendingPhotos({ fountain, pending, disabled, onAdd, onRemove }: {
  fountain: FountainKey; pending: PendingPhoto[]; disabled: boolean;
  onAdd: (f: FountainKey, files: File[]) => void; onRemove: (key: string) => void;
}) {
  const mine = pending.filter(p => p.fountain === fountain);
  return (
    <div style={{ padding: "0 14px 12px" }}>
      <PhotoGrid>
        {mine.map(p => (
          <Thumb key={p.key} src={p.preview} onRemove={disabled ? undefined : () => onRemove(p.key)} />
        ))}
      </PhotoGrid>
      {mine.length < MAX_PHOTOS && (
        <AttachButton disabled={disabled} label={mine.length ? "📷 Add another photo" : "📷 Attach photo"}
          onFiles={files => onAdd(fountain, files)} />
      )}
    </div>
  );
}

// Photos already on today's sign-off, plus adding/removing more.
function SavedPhotos({ fountain, photos, onChanged }: { fountain: FountainKey; photos: SavedPhoto[]; onChanged: () => void }) {
  const profile = getProfile();
  const mine = photos.filter(p => p.fountain === fountain);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function add(files: File[]) {
    setBusy(true); setErr("");
    try {
      const room = MAX_PHOTOS - mine.length;
      const list: { fountain: FountainKey; storage_path: string }[] = [];
      for (const f of files.slice(0, Math.max(0, room))) list.push({ fountain, storage_path: await uploadFountainPhoto(fountain, f) });
      if (list.length) {
        const res = await apiFetch("/api/fountain-photos", { method: "POST", body: JSON.stringify({ action: "add", photos: list }) });
        if (!res?.ok || res.error) throw new Error(res?.error || "Could not add the photo.");
      }
      onChanged();
    } catch (e: any) {
      setErr(e?.message || "Could not add the photo.");
    } finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (!window.confirm("Remove this photo from today's fountain check?")) return;
    setBusy(true); setErr("");
    try {
      const res = await apiFetch("/api/fountain-photos", { method: "POST", body: JSON.stringify({ action: "remove", photo_id: id }) });
      if (!res?.ok) throw new Error(res?.error || "Could not remove the photo.");
      onChanged();
    } catch (e: any) {
      setErr(e?.message || "Could not remove the photo.");
    } finally { setBusy(false); }
  }

  return (
    <div style={{ margin: "-2px 0 10px" }}>
      <PhotoGrid>
        {mine.map(p => (
          <Thumb key={p.id} src={p.url} href={p.url || undefined}
            title={p.uploaded_by_name ? `Added by ${p.uploaded_by_name}` : undefined}
            onRemove={!busy && (p.uploaded_by === profile?.id || profile?.role === "admin") ? () => void remove(p.id) : undefined} />
        ))}
      </PhotoGrid>
      {err && <div style={{ fontSize: 12, color: "#f87171", margin: "2px 0 6px" }}>{err}</div>}
      {mine.length < MAX_PHOTOS && (
        <AttachButton disabled={busy} small label={busy ? "Uploading…" : "📷 Add photo"} onFiles={files => void add(files)} />
      )}
    </div>
  );
}

function PhotoGrid({ children }: { children: React.ReactNode }) {
  const items = React.Children.toArray(children);
  if (items.length === 0) return null;
  return <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>{items}</div>;
}

function Thumb({ src, href, title, onRemove }: { src: string | null; href?: string; title?: string; onRemove?: () => void }) {
  const img = src
    ? <img src={src} alt="Fountain photo" title={title} style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 8, display: "block" }} />
    : <div title={title} style={{ width: 64, height: 64, borderRadius: 8, background: "rgba(255,255,255,0.06)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "var(--muted)" }}>Photo</div>;
  return (
    <div style={{ position: "relative", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 9 }}>
      {href ? <a href={href} target="_blank" rel="noopener noreferrer">{img}</a> : img}
      {onRemove && (
        <button type="button" aria-label="Remove photo" onClick={onRemove} style={{
          position: "absolute", top: -7, right: -7, width: 22, height: 22, borderRadius: 11,
          border: "1px solid rgba(255,255,255,0.25)", background: "#1f2433", color: "var(--text)",
          fontSize: 12, lineHeight: "20px", padding: 0, cursor: "pointer", fontFamily: "inherit",
        }}>✕</button>
      )}
    </div>
  );
}

function AttachButton({ label, disabled, small, onFiles }: { label: string; disabled?: boolean; small?: boolean; onFiles: (files: File[]) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept="image/*" multiple style={{ display: "none" }}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => { const files: File[] = Array.from(e.target.files || []); e.target.value = ""; if (files.length) onFiles(files); }} />
      <button type="button" disabled={disabled} onClick={() => ref.current?.click()} style={{
        padding: small ? "5px 12px" : "7px 14px", borderRadius: 20, fontSize: 12, fontWeight: 700,
        border: "1px dashed rgba(255,255,255,0.22)", background: "transparent", color: "var(--muted)",
        cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.6 : 1, fontFamily: "inherit",
      }}>{label}</button>
    </>
  );
}

// ─── Snow Moments ────────────────────────────────────────────────────────────

function SnowSection({ ack, tableError, onSigned }: { ack: any; tableError: string | null; onSigned: () => void }) {
  const [choice, setChoice] = useState<Choice>(null);
  const [note, setNote]     = useState("");
  const { step, error, submit } = useSignOff("/api/snow-ack-submit", () => onSigned());

  const canSubmit = choice !== null && (choice === "ok" || note.trim() !== "");

  return (
    <Section icon="❄️" title="Snow Moments" due="Afternoon check · 4:00 PM" done={!!ack}>
      {ack ? (
        <>
          <DoneRow label="Snow Moments" ok={ack.status !== "issue"} okText="Set on the UCI for park time" note={ack.note} />
          <SignedBy ack={ack} />
        </>
      ) : (
        <>
          <Hint>
            Set <strong>Snow Moments</strong> on the UCI corresponding to the appropriate park time, then sign off.
            Only select "Issue" if it could not be set.
          </Hint>
          {tableError && (
            <div style={{ fontSize: 12, color: "#f87171", marginBottom: 12 }}>
              Snow Moments sign-off isn't set up in the database yet. An admin needs to run the setup SQL.
            </div>
          )}
          <ChoiceBlock label="Snow Moments on UCI" icon="❄️" okLabel="Set" choice={choice} note={note}
            onChoice={setChoice} onNote={setNote} placeholder="e.g. UCI not responding, schedule would not save…" />
          <SubmitRow canSubmit={canSubmit} step={step} error={error} onClick={() => submit({
            status: choice === "issue" ? "issue" : "set",
            note:   choice === "issue" ? note.trim() : null,
          })} />
        </>
      )}
    </Section>
  );
}

// ─── History ─────────────────────────────────────────────────────────────────

function History({ fountain, snow }: { fountain: any[]; snow: any[] }) {
  const rows = [
    ...fountain.map(r => ({ key: `f${r.id}`, at: r.acked_at, what: "💧 Lake Fountains", who: r.employee_name,
      issue: r.bay_side_status === "issue" || r.lakeside_status === "issue", photos: Number(r.photo_count) || 0 })),
    ...snow.map(r => ({ key: `s${r.id}`, at: r.acked_at, what: "❄️ Snow Moments", who: r.employee_name,
      issue: r.status === "issue", photos: 0 })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 20);

  if (rows.length === 0) return null;

  return (
    <div style={{ marginTop: 28 }}>
      <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 10 }}>
        Recent sign-offs
      </div>
      <div className="card" style={{ padding: "4px 16px" }}>
        {rows.map((r, i) => (
          <div key={r.key} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0", borderTop: i ? "1px solid rgba(255,255,255,0.07)" : undefined }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
                {r.what}{r.issue && <span style={{ color: "#f87171", fontWeight: 700 }}> · Issue</span>}
                {r.photos > 0 && <span style={{ color: "var(--muted)", fontWeight: 600 }}> · 📷 {r.photos}</span>}
              </div>
              <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>{r.who}</div>
            </div>
            <div style={{ textAlign: "right", fontSize: 12, color: "var(--muted)", whiteSpace: "nowrap" }}>
              <div>{fmtDay(r.at)}</div>
              <div>{fmtTime(r.at)}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Building blocks ─────────────────────────────────────────────────────────

function Section({ icon, title, due, done, children }: {
  icon: string; title: string; due: string; done: boolean; children: React.ReactNode;
}) {
  return (
    <div className="card" style={{ marginBottom: 16, padding: "16px 16px 18px", borderColor: done ? "rgba(46,232,160,0.4)" : undefined }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
        <span style={{ fontSize: 24 }}>{icon}</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: "var(--text)" }}>{title}</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>{due}</div>
        </div>
        <span style={{
          fontSize: 11, fontWeight: 700, padding: "4px 10px", borderRadius: 20,
          background: done ? "rgba(126,239,196,0.15)" : "rgba(255,182,39,0.12)",
          color: done ? "#7EEFC4" : "#FFB627",
        }}>
          {done ? "✓ Signed" : "Not signed"}
        </span>
      </div>
      {children}
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      background: "rgba(248,113,113,0.07)", border: "1px solid rgba(248,113,113,0.2)",
      borderRadius: 10, padding: "10px 13px", marginBottom: 12,
      fontSize: 12, color: "#fca5a5", lineHeight: 1.6,
    }}>
      {children}
    </div>
  );
}

function pill(active: boolean, good: boolean): React.CSSProperties {
  const c = good ? "126,239,196" : "248,113,113";
  return {
    padding: "5px 14px", borderRadius: 20, fontSize: 12, fontWeight: 700,
    border: active ? `1px solid rgba(${c},0.4)` : "1px solid rgba(255,255,255,0.1)",
    background: active ? `rgba(${c},0.14)` : "transparent",
    color: active ? (good ? "#7EEFC4" : "#f87171") : "var(--muted)",
    cursor: "pointer", fontFamily: "inherit",
  };
}

function ChoiceBlock({ label, icon, okLabel, choice, note, onChoice, onNote, placeholder, children }: {
  label: string; icon: string; okLabel: string; choice: Choice; note: string;
  onChoice: (c: Choice) => void; onNote: (n: string) => void; placeholder: string;
  children?: React.ReactNode;
}) {
  const isIssue = choice === "issue";
  return (
    <div style={{ border: "1px solid rgba(255,255,255,0.08)", borderRadius: 10, marginBottom: 10, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 14px" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text)" }}>{icon} {label}</div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <button type="button" onClick={() => onChoice("ok")} style={pill(choice === "ok", true)}>✓ {okLabel}</button>
          <button type="button" onClick={() => onChoice("issue")} style={pill(isIssue, false)}>✗ Issue</button>
        </div>
      </div>
      {isIssue && (
        <div style={{ padding: "0 14px 12px" }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: "#f87171", textTransform: "uppercase", letterSpacing: ".06em", marginBottom: 6 }}>
            ⚠️ Describe the issue (required)
          </div>
          <textarea
            value={note}
            onChange={e => onNote(e.target.value)}
            rows={3}
            placeholder={placeholder}
            style={{
              width: "100%", background: "rgba(248,113,113,0.07)", border: "1px solid rgba(248,113,113,0.3)",
              borderRadius: 8, color: "var(--text)", fontFamily: "inherit", fontSize: 13,
              padding: "9px 12px", resize: "none", outline: "none", boxSizing: "border-box",
            }}
          />
        </div>
      )}
      {children}
    </div>
  );
}

function SubmitRow({ canSubmit, step, error, onClick, photoCount = 0 }: {
  canSubmit: boolean; step: SubmitStep; error: string; onClick: () => void; photoCount?: number;
}) {
  const enabled = canSubmit && !step;
  return (
    <>
      {error && <div style={{ fontSize: 13, color: "#f87171", margin: "4px 0 10px" }}>{error}</div>}
      <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.6, margin: "6px 0 12px" }}>
        Your name, employee ID, time, and location are recorded when you sign off.
      </div>
      <button
        className="btn primary"
        style={{ width: "100%", padding: "13px 0", fontSize: 15, fontWeight: 700, opacity: enabled ? 1 : 0.5, cursor: enabled ? "pointer" : "not-allowed" }}
        onClick={onClick}
        disabled={!enabled}
      >
        {step === "gps" ? "📍 Getting location…"
          : step === "photos" ? `📷 Uploading ${photoCount} photo${photoCount === 1 ? "" : "s"}…`
          : step === "saving" ? "Saving…" : "✅ Confirm & Sign Off"}
      </button>
    </>
  );
}

function DoneRow({ label, ok, okText, note }: { label: string; ok: boolean; okText: string; note?: string | null }) {
  return (
    <div style={{
      background: ok ? "rgba(126,239,196,0.07)" : "rgba(248,113,113,0.07)",
      border: `1px solid ${ok ? "rgba(126,239,196,0.25)" : "rgba(248,113,113,0.25)"}`,
      borderRadius: 8, padding: "10px 14px", marginBottom: 8,
    }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: ok ? "#7EEFC4" : "#f87171" }}>
        {ok ? "✅" : "⚠️"} {label} — {ok ? okText : "Issue Reported"}
      </div>
      {!ok && note && (
        <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4, lineHeight: 1.5 }}>{note}</div>
      )}
    </div>
  );
}

function SignedBy({ ack }: { ack: any }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
      <Row label="Signed by"   value={ack.employee_name} />
      <Row label="Employee ID" value={ack.employee_id_text} />
      <Row label="Date & Time" value={fmtDateTime(ack.acked_at)} />
      <Row label="Location"    value={ack.lat != null && ack.lon != null ? `${ack.lat.toFixed(5)}, ${ack.lon.toFixed(5)}` : "GPS not captured"} />
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 13 }}>
      <span style={{ color: "var(--muted)", fontWeight: 600 }}>{label}</span>
      <span style={{ color: "var(--text)", fontWeight: 500, textAlign: "right" }}>{value}</span>
    </div>
  );
}
