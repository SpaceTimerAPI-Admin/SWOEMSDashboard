import React, { useEffect, useState } from "react";
import { adminSkills } from "../../lib/api";

/**
 * Admin-only skills section of the account panel: the hidden skill levels used to deal
 * shift work orders. Levels save as soon as they're picked. Employees never see them.
 * Never render this outside the admin portal.
 */
export default function AccountSkills({ employee }: { employee: any }) {
  const [areas, setAreas] = useState<string[]>([]);
  const [levels, setLevels] = useState<Record<string, string>>({});
  const [def, setDef] = useState(1);
  const [skills, setSkills] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const id = employee?.id;
  const usesSkills = employee?.role === "ems" || employee?.role === "admin";

  useEffect(() => {
    if (!id || !usesSkills) return;
    let live = true;
    setError(null);
    void adminSkills({ action: "get_person", employee_id: id }).then(res => {
      if (!live) return;
      if (!res.ok) { setError(res.error); return; }
      setAreas(res.data.areas); setLevels(res.data.levels); setDef(res.data.default_level); setSkills(res.data.skills || {});
    });
    return () => { live = false; };
  }, [id, usesSkills]);

  async function pick(area: string, level: number | null) {
    setSaving(area); setError(null);
    const res = await adminSkills({ action: "set_skill", employee_id: id, area, level });
    setSaving(null);
    if (!res.ok) { setError(res.error); return; }
    setSkills(prev => {
      const next = { ...prev };
      if (level === null) delete next[area]; else next[area] = level;
      return next;
    });
  }

  return (
    <div className="adm-sec">
      <h2>Skills · admins only</h2>
      {!usesSkills ? (
        <div className="adm-reserved">Show Techs work Christmas tickets, which aren't matched by skill.</div>
      ) : (
        <>
          <div className="adm-field"><span className="hint">
            Used to deal shift work orders. Blank counts as {def} · {levels[def] || "Learning"}. Employees never see these.
          </span></div>
          {areas.map(a => (
            <div key={a} className="adm-row">
              <span className="k">{a}</span>
              <div className="adm-seg" role="group" aria-label={`${a} level`}>
                {[1, 2, 3].map(n => (
                  <button key={n} type="button" className={skills[a] === n ? "on" : ""} disabled={saving === a}
                    title={levels[n]} onClick={() => void pick(a, skills[a] === n ? null : n)}>
                    {n} · {levels[n]}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {error && <div className="adm-msg err" style={{ margin: 0 }} role="alert">{error}</div>}
        </>
      )}
    </div>
  );
}
