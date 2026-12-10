import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { adminListUsers, adminCreateUser, adminUpdateUser, adminSignOutUser } from "../lib/api";
import { getProfile } from "../lib/auth";
import AdminTabs from "../components/admin/AdminTabs";
import AccountSkills from "../components/admin/AccountSkills";
import "./admin.css";

type Role = "ems" | "show_tech" | "admin";
const ROLES: Role[] = ["ems", "show_tech", "admin"];
const ROLE_LABELS: Record<string, string> = { ems: "EMS", show_tech: "Show Tech", admin: "Admin" };
const ROLE_BG: Record<string, string> = { admin: "rgba(255,182,39,0.15)", ems: "rgba(92,107,255,0.16)", show_tech: "rgba(46,232,160,0.13)" };
const ROLE_TEXT: Record<string, string> = { admin: "#FFD07A", ems: "#B9C0FF", show_tech: "#7EEFC4" };
const ROLE_BORDER: Record<string, string> = { admin: "rgba(255,208,122,0.6)", ems: "rgba(140,150,255,0.7)", show_tech: "rgba(126,239,196,0.55)" };

const PREF_GROUPS: { group: string; prefs: { key: string; label: string; desc: string }[] }[] = [
  {
    group: "Work orders",
    prefs: [
      { key: "email_assignment_notify", label: "Assignment notice", desc: "Right away when a work order is assigned to them" },
      { key: "email_assigned_recap", label: "Daily assigned recap", desc: "A daily list of work orders assigned to them" },
      { key: "email_overdue_alert", label: "Overdue alert", desc: "When a work order goes overdue" },
    ],
  },
  {
    group: "Summaries",
    prefs: [
      { key: "email_weekly_summary", label: "Weekly summary", desc: "A weekly summary of all activity" },
      { key: "email_sound_recap", label: "Sound recap", desc: "Sound department recap" },
      { key: "email_lighting_recap", label: "Lighting recap", desc: "Lighting department recap" },
    ],
  },
];
const PREF_KEYS = PREF_GROUPS.flatMap(g => g.prefs.map(p => p.key));

type StatusView = "active" | "stale" | "inactive" | "all";
const DAY = 24 * 60 * 60 * 1000;

function initials(name: string) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "?";
}

function isStale(emp: any) {
  if (!emp.is_active) return false;
  if (!emp.last_login_at) return true;
  return Date.now() - new Date(emp.last_login_at).getTime() > 30 * DAY;
}

function fmtWhen(iso?: string | null) {
  if (!iso) return "Never";
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= startOfToday) return `Today, ${time}`;
  if (d.getTime() >= startOfToday - DAY) return `Yesterday, ${time}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }) + `, ${time}`;
}

function blankForm() {
  const f: any = { employee_id: "", name: "", email: "", pin: "", role: "ems" };
  PREF_KEYS.forEach(k => { f[k] = false; });
  return f;
}

function formFrom(emp: any) {
  const f: any = { name: emp.name || "", email: emp.email || "", role: emp.role || "ems" };
  PREF_KEYS.forEach(k => { f[k] = !!emp[k]; });
  return f;
}

function Avatar({ name, role, large }: { name: string; role: string; large?: boolean }) {
  return (
    <span className={`adm-avatar${large ? " lg" : ""}`} aria-hidden="true"
      style={{ background: ROLE_BG[role] || ROLE_BG.ems, color: ROLE_TEXT[role] || ROLE_TEXT.ems }}>
      {initials(name)}
    </span>
  );
}

function RoleChip({ role }: { role: string }) {
  return (
    <span className="adm-chip" style={{ background: ROLE_BG[role] || ROLE_BG.ems, color: ROLE_TEXT[role] || ROLE_TEXT.ems }}>
      {ROLE_LABELS[role] || role}
    </span>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      className={`adm-toggle${checked ? " on" : ""}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

type Confirm = { title: string; body: string; action: string; danger?: boolean; run: () => void };

export default function Admin() {
  const me = getProfile();
  const [employees, setEmployees] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | Role>("all");
  const [view, setView] = useState<StatusView>("active");

  const [selectedId, setSelectedId] = useState<string | null>(null); // employee id, or "new"
  const [form, setForm] = useState<any>(blankForm());
  const [original, setOriginal] = useState<any>(null);
  const [newPin, setNewPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  async function loadUsers() {
    setLoading(true);
    setLoadError(null);
    const res: any = await adminListUsers();
    if (res?.ok) setEmployees((res.data ?? res).employees || []);
    else setLoadError(res?.error || "Couldn't load accounts");
    setLoading(false);
  }

  useEffect(() => { void loadUsers(); }, []);

  const counts = useMemo(() => ({
    active: employees.filter(e => e.is_active).length,
    inactive: employees.filter(e => !e.is_active).length,
    admins: employees.filter(e => e.is_active && e.role === "admin").length,
    stale: employees.filter(isStale).length,
  }), [employees]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return employees.filter(e => {
      if (view === "active" && !e.is_active) return false;
      if (view === "inactive" && e.is_active) return false;
      if (view === "stale" && !isStale(e)) return false;
      if (roleFilter !== "all" && e.role !== roleFilter) return false;
      if (!q) return true;
      return [e.name, e.email, e.employee_id].some(v => String(v || "").toLowerCase().includes(q));
    });
  }, [employees, query, roleFilter, view]);

  const selected = selectedId && selectedId !== "new" ? employees.find(e => e.id === selectedId) || null : null;
  const isNew = selectedId === "new";
  const isSelf = !!selected && !!me && selected.id === me.id;
  const dirty = isNew
    ? !!(form.name || form.employee_id || form.email || form.pin)
    : !!original && Object.keys(original).some(k => original[k] !== form[k]);

  function guardUnsaved(next: () => void) {
    if (dirty) {
      setConfirm({ title: "Discard changes?", body: "You have changes on this account that haven't been saved.", action: "Discard", danger: true, run: next });
    } else next();
  }

  function openEmployee(emp: any) {
    if (emp.id === selectedId) return;
    guardUnsaved(() => {
      const f = formFrom(emp);
      setSelectedId(emp.id);
      setForm(f);
      setOriginal(f);
      setNewPin("");
      setShowPin(false);
      setPanelError(null);
    });
  }

  function openNew() {
    guardUnsaved(() => {
      setSelectedId("new");
      setForm(blankForm());
      setOriginal(null);
      setPanelError(null);
    });
  }

  function closePanel() {
    guardUnsaved(() => { setSelectedId(null); setOriginal(null); setPanelError(null); });
  }

  function flash(ok: boolean, text: string) {
    setMsg({ ok, text });
    if (ok) setTimeout(() => setMsg(m => (m && m.text === text ? null : m)), 4000);
  }

  async function handleCreate() {
    setPanelError(null);
    if (!form.name.trim()) return setPanelError("Enter a full name.");
    if (!form.employee_id.trim()) return setPanelError("Enter an employee ID.");
    if (!form.email.includes("@")) return setPanelError("Enter a valid email.");
    if (!/^\d{4}$/.test(form.pin)) return setPanelError("The PIN must be exactly 4 digits.");
    setBusy(true);
    try {
      const res: any = await adminCreateUser({ employee_id: form.employee_id.trim(), name: form.name.trim(), email: form.email.trim(), pin: form.pin, role: form.role });
      if (!res?.ok) throw new Error(res?.error || "Couldn't create the account");
      const created = (res.data ?? res).employee;
      const prefs: any = {};
      PREF_KEYS.forEach(k => { if (form[k]) prefs[k] = true; });
      if (created?.id && Object.keys(prefs).length) await adminUpdateUser({ id: created.id, ...prefs } as any);
      await loadUsers();
      flash(true, `Account created for ${form.name.trim()}.`);
      setSelectedId(null);
    } catch (e: any) {
      setPanelError(e?.message || "Couldn't create the account");
    } finally { setBusy(false); }
  }

  async function handleSave() {
    if (!selected) return;
    setPanelError(null);
    if (!form.name.trim()) return setPanelError("Name can't be empty.");
    if (!form.email.includes("@")) return setPanelError("Enter a valid email.");
    const changes: any = { id: selected.id, name: form.name.trim(), email: form.email.trim(), role: form.role };
    PREF_KEYS.forEach(k => { changes[k] = !!form[k]; });
    setBusy(true);
    try {
      const res: any = await adminUpdateUser(changes);
      if (!res?.ok) throw new Error(res?.error || "Couldn't save");
      await loadUsers();
      const f = { ...form, name: form.name.trim(), email: form.email.trim().toLowerCase() };
      setForm(f);
      setOriginal(f);
      flash(true, `Saved changes for ${f.name}.`);
    } catch (e: any) {
      setPanelError(e?.message || "Couldn't save");
    } finally { setBusy(false); }
  }

  function askSetPin() {
    if (!selected) return;
    if (!/^\d{4}$/.test(newPin)) { setPanelError("The new PIN must be exactly 4 digits."); return; }
    const target = selected;
    const pin = newPin;
    setConfirm({
      title: `Set a new PIN for ${target.name}?`,
      body: "Their old PIN stops working right away. Devices they're already signed in on stay signed in.",
      action: "Set PIN",
      run: async () => {
        setBusy(true); setPanelError(null);
        const res: any = await adminUpdateUser({ id: target.id, pin });
        setBusy(false);
        if (!res?.ok) return setPanelError(res?.error || "Couldn't set the PIN");
        setNewPin(""); setShowPin(false);
        flash(true, `New PIN set for ${target.name}.`);
      },
    });
  }

  function askSignOut() {
    if (!selected) return;
    const target = selected;
    setConfirm({
      title: `Sign ${target.name} out everywhere?`,
      body: "They'll need their employee ID and PIN to sign back in on every device.",
      action: "Sign out",
      run: async () => {
        setBusy(true); setPanelError(null);
        const res: any = await adminSignOutUser(target.id);
        setBusy(false);
        if (!res?.ok) return setPanelError(res?.error || "Couldn't sign them out");
        flash(true, `${target.name} was signed out of all devices.`);
      },
    });
  }

  function askToggleActive() {
    if (!selected) return;
    const target = selected;
    const deactivate = !!target.is_active;
    setConfirm({
      title: deactivate ? `Deactivate ${target.name}?` : `Reactivate ${target.name}?`,
      body: deactivate
        ? "They'll be signed out and won't be able to sign in. Their work orders and history stay as they are, and you can reactivate them later."
        : "They'll be able to sign in again with their employee ID and PIN.",
      action: deactivate ? "Deactivate" : "Reactivate",
      danger: deactivate,
      run: async () => {
        setBusy(true); setPanelError(null);
        const res: any = await adminUpdateUser({ id: target.id, is_active: !deactivate });
        setBusy(false);
        if (!res?.ok) return setPanelError(res?.error || "Couldn't update the account");
        await loadUsers();
        flash(true, deactivate ? `${target.name} was deactivated.` : `${target.name} was reactivated.`);
      },
    });
  }

  const viewLabel = view === "active" ? "active" : view === "inactive" ? "deactivated" : view === "stale" ? "not seen in 30 days" : "total";

  return (
    <div className="page adm-page fade-up">
      <div className="adm-crumbs">
        <Link to="/">Home</Link>
        <span aria-hidden="true">/</span>
        <strong>Administration</strong>
      </div>

      <div className="adm-head">
        <div>
          <h1>Accounts</h1>
          <p>Manage who can sign in, their role, and which reports they get.</p>
        </div>
        <div className="adm-actions">
          <Link to="/admin/qr" className="adm-btn">Enrollment QR</Link>
          <button type="button" className="adm-btn primary" onClick={openNew}>New account</button>
        </div>
      </div>

      <AdminTabs />

      {msg && <div className={`adm-msg ${msg.ok ? "ok" : "err"}`} role="status">{msg.text}</div>}

      <div className="adm-stats">
        <button type="button" className="adm-stat" onClick={() => { setView("active"); setRoleFilter("all"); }}>
          <div className="label">Active accounts</div><div className="value">{loading ? "–" : counts.active}</div>
        </button>
        <button type="button" className="adm-stat" onClick={() => { setView("inactive"); setRoleFilter("all"); }}>
          <div className="label">Deactivated</div><div className="value">{loading ? "–" : counts.inactive}</div>
        </button>
        <button type="button" className="adm-stat" onClick={() => { setView("active"); setRoleFilter("admin"); }}>
          <div className="label">Admins</div><div className="value">{loading ? "–" : counts.admins}</div>
        </button>
        <button type="button" className={`adm-stat${counts.stale ? " warn" : ""}`} onClick={() => { setView("stale"); setRoleFilter("all"); }}>
          <div className="label">Not seen in 30 days</div><div className="value">{loading ? "–" : counts.stale}</div>
        </button>
      </div>

      <div className="adm-layout">
        <section className="adm-list" aria-label="Accounts">
          <div className="adm-toolbar">
            <label className="adm-search">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ color: "var(--muted)" }}>
                <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
              </svg>
              <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search name, employee ID or email" aria-label="Search accounts" />
            </label>
            <div className="adm-seg" role="group" aria-label="Filter by role">
              {(["all", ...ROLES] as const).map(r => (
                <button key={r} type="button" className={roleFilter === r ? "on" : ""} aria-pressed={roleFilter === r} onClick={() => setRoleFilter(r)}>
                  {r === "all" ? "All roles" : ROLE_LABELS[r]}
                </button>
              ))}
            </div>
            <div className="adm-seg" role="group" aria-label="Filter by status">
              {([["active", "Active"], ["stale", "Not seen 30d"], ["inactive", "Deactivated"], ["all", "All"]] as [StatusView, string][]).map(([v, l]) => (
                <button key={v} type="button" className={view === v ? "on" : ""} aria-pressed={view === v} onClick={() => setView(v)}>{l}</button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="adm-empty"><span className="spinner" style={{ display: "inline-block" }} /></div>
          ) : loadError ? (
            <div className="adm-empty">
              {loadError}
              <div style={{ marginTop: 10 }}><button type="button" className="adm-btn sm" onClick={() => void loadUsers()}>Try again</button></div>
            </div>
          ) : visible.length === 0 ? (
            <div className="adm-empty">No accounts match{query ? ` "${query}"` : " these filters"}.</div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col" style={{ width: "38%" }}>Name</th>
                    <th scope="col" className="adm-col-hide" style={{ width: "13%" }}>Employee ID</th>
                    <th scope="col" style={{ width: "15%" }}>Role</th>
                    <th scope="col" className="adm-col-hide" style={{ width: "14%" }}>Status</th>
                    <th scope="col" className="adm-col-hide" style={{ width: "20%" }}>Last active</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(emp => {
                    const stale = isStale(emp);
                    return (
                      <tr key={emp.id} className={`${emp.id === selectedId ? "sel" : ""} ${emp.is_active ? "" : "inactive"}`}
                        onClick={() => openEmployee(emp)}>
                        <td>
                          <div className="adm-person">
                            <Avatar name={emp.name} role={emp.role} />
                            <div style={{ minWidth: 0 }}>
                              <button type="button" onClick={e => { e.stopPropagation(); openEmployee(emp); }}
                                style={{ all: "unset", cursor: "pointer", display: "block", maxWidth: "100%" }}>
                                <div className="nm">{emp.name}{me && emp.id === me.id ? " (you)" : ""}</div>
                              </button>
                              <div className="em">{emp.email}</div>
                              <div className={`meta${stale ? " adm-stale" : ""}`}>
                                ID {emp.employee_id} · {emp.is_active ? fmtWhen(emp.last_login_at) : "Deactivated"}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="adm-col-hide adm-mono">{emp.employee_id}</td>
                        <td><RoleChip role={emp.role} /></td>
                        <td className="adm-col-hide">
                          <span className="adm-status">
                            <i style={{ background: emp.is_active ? "var(--success)" : "var(--muted2)" }} />
                            {emp.is_active ? "Active" : "Deactivated"}
                          </span>
                        </td>
                        <td className={`adm-col-hide${stale ? " adm-stale" : ""}`} style={stale ? undefined : { color: "var(--muted)" }}>
                          {fmtWhen(emp.last_login_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!loading && !loadError && (
            <div className="adm-foot">
              <span>{visible.length} {viewLabel} account{visible.length === 1 ? "" : "s"}{roleFilter !== "all" ? ` · ${ROLE_LABELS[roleFilter]}` : ""}</span>
              <span>Sorted by name</span>
            </div>
          )}
        </section>

        {(selected || isNew) && (
          <aside className="adm-panel" aria-label={isNew ? "New account" : `Account for ${selected?.name}`}>
            <div className="adm-panel-head">
              {isNew ? (
                <div style={{ flex: 1 }}>
                  <div className="nm">New account</div>
                  <div className="sub">They sign in with their employee ID and PIN.</div>
                </div>
              ) : selected && (
                <>
                  <Avatar name={selected.name} role={selected.role} large />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="nm">{selected.name}{isSelf ? " (you)" : ""}</div>
                    <div className="sub">{ROLE_LABELS[selected.role] || selected.role} · {selected.is_active ? "Active" : "Deactivated"} · ID {selected.employee_id}</div>
                  </div>
                </>
              )}
              <button type="button" className="adm-x" aria-label="Close" onClick={closePanel}>×</button>
            </div>

            <div className="adm-panel-body">
              <div className="adm-sec">
                <h2>Profile</h2>
                <label className="adm-field">Full name
                  <input value={form.name} onChange={e => setForm((f: any) => ({ ...f, name: e.target.value }))} placeholder="Alex Johnson" autoComplete="off" />
                </label>
                {isNew ? (
                  <label className="adm-field">Employee ID
                    <input value={form.employee_id} onChange={e => setForm((f: any) => ({ ...f, employee_id: e.target.value }))} placeholder="12345" inputMode="numeric" autoComplete="off" />
                  </label>
                ) : (
                  <label className="adm-field">Employee ID
                    <input value={selected?.employee_id || ""} readOnly />
                  </label>
                )}
                <label className="adm-field">Email
                  <input type="email" value={form.email} onChange={e => setForm((f: any) => ({ ...f, email: e.target.value }))} placeholder="name@seaworld.com" autoComplete="off" />
                </label>
                {isNew && (
                  <label className="adm-field">PIN
                    <input type="password" inputMode="numeric" maxLength={4} value={form.pin} onChange={e => setForm((f: any) => ({ ...f, pin: e.target.value.replace(/\D/g, "") }))} placeholder="4 digits" autoComplete="new-password" />
                    <span className="hint">Give it to them in person. They can sign in right away.</span>
                  </label>
                )}
                <div className="adm-field">Role
                  <div className="adm-roles" role="group" aria-label="Role">
                    {ROLES.map(r => {
                      const on = form.role === r;
                      const locked = isSelf && r !== "admin";
                      return (
                        <button key={r} type="button" aria-pressed={on} disabled={locked}
                          title={locked ? "You can't remove your own admin role" : undefined}
                          onClick={() => setForm((f: any) => ({ ...f, role: r }))}
                          style={on ? { borderColor: ROLE_BORDER[r], background: ROLE_BG[r], color: ROLE_TEXT[r], fontWeight: 600 } : undefined}>
                          {ROLE_LABELS[r]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {selected && (
                <div className="adm-sec">
                  <h2>Sign-in</h2>
                  <div className="adm-row"><span className="k">Last active</span><span className="v">{fmtWhen(selected.last_login_at)}</span></div>
                  <div className="adm-row"><span className="k">Account created</span><span className="v">{selected.created_at ? new Date(selected.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "Unknown"}</span></div>
                  {showPin ? (
                    <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                      <label className="adm-field" style={{ flex: "1 1 120px" }}>New PIN
                        <input type="password" inputMode="numeric" maxLength={4} value={newPin} autoFocus autoComplete="new-password"
                          onChange={e => setNewPin(e.target.value.replace(/\D/g, ""))} placeholder="4 digits" />
                      </label>
                      <button type="button" className="adm-btn" style={{ height: 42 }} disabled={busy} onClick={() => { setShowPin(false); setNewPin(""); }}>Cancel</button>
                      <button type="button" className="adm-btn primary" style={{ height: 42 }} disabled={busy || newPin.length !== 4} onClick={askSetPin}>Set PIN</button>
                    </div>
                  ) : (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button type="button" className="adm-btn sm" onClick={() => { setShowPin(true); setPanelError(null); }}>Set new PIN</button>
                      {!isSelf && <button type="button" className="adm-btn sm" disabled={busy} onClick={askSignOut}>Sign out of all devices</button>}
                    </div>
                  )}
                </div>
              )}

              <div className="adm-sec">
                <h2>Email reports</h2>
                {PREF_GROUPS.map(g => (
                  <React.Fragment key={g.group}>
                    <div className="adm-pref-group">{g.group}</div>
                    {g.prefs.map(p => (
                      <div key={p.key} className="adm-pref" onClick={() => setForm((f: any) => ({ ...f, [p.key]: !f[p.key] }))}>
                        <div style={{ minWidth: 0 }}>
                          <div className="t">{p.label}</div>
                          <div className="d">{p.desc}</div>
                        </div>
                        <span onClick={e => e.stopPropagation()}>
                          <Toggle label={p.label} checked={!!form[p.key]} onChange={v => setForm((f: any) => ({ ...f, [p.key]: v }))} />
                        </span>
                      </div>
                    ))}
                  </React.Fragment>
                ))}
              </div>

              {selected && <AccountSkills employee={selected} />}

              {panelError && <div className="adm-msg err" style={{ margin: 0 }} role="alert">{panelError}</div>}
            </div>

            <div className="adm-panel-foot">
              {selected && !isSelf && (
                <button type="button" className={`adm-btn ${selected.is_active ? "danger" : ""}`} disabled={busy} onClick={askToggleActive}>
                  {selected.is_active ? "Deactivate" : "Reactivate"}
                </button>
              )}
              <div className="right">
                {isNew ? (
                  <>
                    <button type="button" className="adm-btn" disabled={busy} onClick={closePanel}>Cancel</button>
                    <button type="button" className="adm-btn primary" disabled={busy} onClick={handleCreate}>
                      {busy ? <><span className="spinner" /> Creating…</> : "Create account"}
                    </button>
                  </>
                ) : (
                  <>
                    {dirty && <button type="button" className="adm-btn" disabled={busy} onClick={() => { setForm(original); setPanelError(null); }}>Discard</button>}
                    <button type="button" className="adm-btn primary" disabled={busy || !dirty} onClick={handleSave}>
                      {busy ? <><span className="spinner" /> Saving…</> : "Save changes"}
                    </button>
                  </>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {confirm && (
        <div className="adm-confirm" onClick={e => { if (e.target === e.currentTarget) setConfirm(null); }}>
          <div className="adm-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="adm-confirm-title">
            <h3 id="adm-confirm-title">{confirm.title}</h3>
            <p>{confirm.body}</p>
            <div className="btns">
              <button type="button" className="adm-btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button type="button" className={`adm-btn ${confirm.danger ? "solid-danger" : "primary"}`}
                onClick={() => { const run = confirm.run; setConfirm(null); run(); }}>
                {confirm.action}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
