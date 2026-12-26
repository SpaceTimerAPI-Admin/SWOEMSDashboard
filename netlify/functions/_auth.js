"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireSession = requireSession;
const _supabase_1 = require("./_supabase");
const _shared_1 = require("./_shared");
async function requireSession(event) {
    const auth = event.headers?.authorization || event.headers?.Authorization;
    if (!auth || !auth.toLowerCase().startsWith("bearer "))
        return null;
    const token = auth.slice(7).trim();
    if (!token)
        return null;
    const tokenHash = (0, _shared_1.sha256Hex)(token);
    const supabase = (0, _supabase_1.supabaseAdmin)();
    const { data, error } = await supabase
        .from("sessions")
        .select("id, employee_id, expires_at")
        .eq("session_token_hash", tokenHash)
        .limit(1)
        .maybeSingle();
    if (error || !data)
        return null;
    const expiresAt = new Date(data.expires_at).getTime();
    if (Date.now() > expiresAt)
        return null;
    // Extend session by 1 year from now on every use (sliding expiry)
    // and touch last_seen_at + employee last_login_at — both best effort
    const now = new Date().toISOString();
    const newExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    await Promise.all([
        supabase.from("sessions")
            .update({ last_seen_at: now, expires_at: newExpiry })
            .eq("id", data.id),
        supabase.from("employees")
            .update({ last_login_at: now })
            .eq("id", data.employee_id),
    ]);
    // fetch employee profile
    const { data: emp } = await supabase
        .from("employees")
        .select("id, employee_id, name, email, is_active, role")
        .eq("id", data.employee_id)
        .limit(1)
        .maybeSingle();
    if (!emp || !emp.is_active)
        return null;
    return { token, employee: emp };
}
