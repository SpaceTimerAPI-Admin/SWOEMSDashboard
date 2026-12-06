import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";

/**
 * Public status page for an email request: /request/<token>.
 * No login — the long random token in the link is what keeps it private.
 * Shows only the request, its status and non-internal updates.
 */
type Update = { by: string; at: string; kind: string; text: string };
type Req = {
  title: string; details: string; status: "open" | "closed";
  submitted_at: string; closed_at: string | null; requester_name: string | null;
};

function fmt(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true,
  });
}

const C = {
  bg: "#0d0f1a", card: "#161827", border: "#2d3147", text: "#e5e7eb", muted: "#9ca3af", faint: "#6b7280",
  green: "#7EEFC4", amber: "#FFB627",
};

export default function RequestStatus() {
  const { token = "" } = useParams();
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [req, setReq] = useState<Req | null>(null);
  const [updates, setUpdates] = useState<Update[]>([]);

  useEffect(() => {
    // Keep this page out of search engines.
    const meta = document.createElement("meta");
    meta.name = "robots"; meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    document.title = "Request status — SeaWorld Entertainment Maintenance";

    (async () => {
      try {
        const res = await fetch(`/api/request-status?token=${encodeURIComponent(token)}`);
        if (res.status === 404) { setState("missing"); return; }
        const data = await res.json();
        if (!data?.ok) { setState("error"); return; }
        setReq(data.request);
        setUpdates(data.updates || []);
        setState("ready");
      } catch { setState("error"); }
    })();
    return () => { meta.remove(); };
  }, [token]);

  const closed = req?.status === "closed";

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif" }}>
      <div style={{ maxWidth: 560, margin: "0 auto", padding: "28px 16px 48px" }}>
        <div style={{ textAlign: "center", marginBottom: 22 }}>
          <div style={{ fontSize: 11, color: C.faint, textTransform: "uppercase", letterSpacing: ".08em", marginBottom: 4 }}>
            SeaWorld Entertainment Maintenance
          </div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Request Status</h1>
        </div>

        {state === "loading" && <Card><div style={{ textAlign: "center", color: C.muted }}>Loading…</div></Card>}

        {state === "missing" && (
          <Card>
            <div style={{ textAlign: "center", lineHeight: 1.6 }}>
              <div style={{ fontSize: 30, marginBottom: 6 }}>🔍</div>
              We couldn't find that request. Check that you opened the full link from your email.
            </div>
          </Card>
        )}

        {state === "error" && (
          <Card><div style={{ textAlign: "center", color: C.muted }}>Something went wrong loading this request. Please try again later.</div></Card>
        )}

        {state === "ready" && req && (
          <>
            <Card>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 17, fontWeight: 700, overflowWrap: "anywhere" }}>{req.title}</div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                    Submitted {fmt(req.submitted_at)}{req.requester_name ? ` · ${req.requester_name}` : ""}
                  </div>
                </div>
                <span style={{
                  flexShrink: 0, fontSize: 12, fontWeight: 700, padding: "5px 12px", borderRadius: 20,
                  background: closed ? "rgba(126,239,196,0.15)" : "rgba(255,182,39,0.14)",
                  color: closed ? C.green : C.amber,
                }}>
                  {closed ? "✓ Completed" : "In progress"}
                </span>
              </div>
              {closed && req.closed_at && (
                <div style={{ fontSize: 13, color: C.green, marginTop: 12 }}>Completed {fmt(req.closed_at)}</div>
              )}
            </Card>

            <Label>Updates</Label>
            <Card>
              {updates.length === 0 ? (
                <div style={{ fontSize: 14, color: C.muted, lineHeight: 1.6 }}>
                  No updates yet. The team has your request, and you'll get an email when there's news.
                </div>
              ) : updates.map((u, i) => (
                <div key={i} style={{ padding: "10px 0", borderTop: i ? `1px solid ${C.border}` : "none" }}>
                  {u.kind === "closed" && <div style={{ fontSize: 11, fontWeight: 700, color: C.green, marginBottom: 3 }}>RESOLUTION</div>}
                  {u.kind === "reply" && <div style={{ fontSize: 11, fontWeight: 700, color: C.muted, marginBottom: 3 }}>EMAIL REPLY</div>}
                  <div style={{ fontSize: 14, lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{u.text}</div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>{u.by} · {fmt(u.at)}</div>
                </div>
              ))}
            </Card>

            <Label>Your original request</Label>
            <Card>
              <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 320, overflowY: "auto" }}>
                {req.details}
              </div>
            </Card>

            <div style={{ fontSize: 11, color: C.faint, textAlign: "center", marginTop: 18, lineHeight: 1.6 }}>
              This link is private to your request. Anyone with it can see this page, so please don't share it.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 18px", marginBottom: 14 }}>{children}</div>;
}
function Label({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 11, color: C.faint, textTransform: "uppercase", letterSpacing: ".06em", margin: "18px 0 8px" }}>{children}</div>;
}
