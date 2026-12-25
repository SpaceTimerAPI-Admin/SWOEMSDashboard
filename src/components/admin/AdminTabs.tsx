import React from "react";
import { Link, useLocation } from "react-router-dom";

/** Section tabs shared by the admin pages. */
const TABS: { to: string; label: string }[] = [
  { to: "/admin", label: "Accounts" },
  { to: "/admin/schedule", label: "Schedule" },
  { to: "/admin/skills", label: "Skills" },
  { to: "/admin/report", label: "Work order report" },
  { to: "/admin/places", label: "Map spots" },
  { to: "/admin/elijah", label: "Elijah logs" },
  { to: "/admin/qr", label: "Enrollment" },
];

export default function AdminTabs() {
  const { pathname } = useLocation();
  return (
    <nav className="adm-tabs" aria-label="Admin sections">
      {TABS.map(t => (
        <Link key={t.to} to={t.to} className={pathname === t.to ? "active" : ""} aria-current={pathname === t.to ? "page" : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
