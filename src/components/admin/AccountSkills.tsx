import React from "react";

/**
 * Admin-only skills section of the account panel.
 * Reserved for the hidden skill levels used to match people to work orders.
 * Never render this outside the admin portal.
 */
export default function AccountSkills(_props: { employee: any }) {
  return (
    <div className="adm-sec">
      <h2>Skills · admins only</h2>
      <div className="adm-reserved">
        Skill levels for matching work orders will live here. Employees never see them.
      </div>
    </div>
  );
}
