"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handler = void 0;
const _auth_1 = require("./_auth");
const _supabase_1 = require("./_supabase");
const _shared_1 = require("./_shared");
const _eod_day_1 = require("./_eod-day");
const _groupme_1 = require("./_groupme");
const _fountain_photos_1 = require("./_fountain-photos");
function fmtTimeET(iso) {
    return new Date(iso).toLocaleString("en-US", {
        timeZone: "America/New_York",
        weekday: "short", month: "short", day: "numeric",
        hour: "numeric", minute: "2-digit", hour12: true,
    });
}
function buildGroupMeMessage(ack, photoCounts = { bay_side: 0, lakeside: 0 }) {
    const hasIssues = ack.bay_side_status === "issue" || ack.lakeside_status === "issue";
    const headerEmoji = hasIssues ? (ack.bay_side_status === "issue" && ack.lakeside_status === "issue" ? "🚨" : "⚠️") : "✅";
    const dateStr = fmtTimeET(ack.acked_at);
    const bayLine = ack.bay_side_status === "on"
        ? "🌊 Bay Side Fountains: On & Functioning"
        : `⚠️ Bay Side Fountains: Issue — ${ack.bay_side_note || "No details provided"}`;
    const lakeLine = ack.lakeside_status === "on"
        ? "🌊 Lakeside Fountains: On & Functioning"
        : `⚠️ Lakeside Fountains: Issue — ${ack.lakeside_note || "No details provided"}`;
    const photoTotal = photoCounts.bay_side + photoCounts.lakeside;
    const photoParts = Object.keys(photoCounts)
        .filter(f => photoCounts[f] > 0)
        .map(f => `${photoCounts[f]} ${_fountain_photos_1.FOUNTAIN_LABEL[f]}`);
    const photoLine = photoTotal > 0
        ? `📷 ${photoTotal} photo${photoTotal === 1 ? "" : "s"} attached (${photoParts.join(", ")}). See Daily Sign Offs on the site.`
        : null;
    return [
        `${headerEmoji} Lake Fountain Check-off Complete — ${dateStr}`,
        "",
        bayLine,
        lakeLine,
        ...(photoLine ? ["", photoLine] : []),
        "",
        `Signed by: ${ack.employee_name}`,
    ].join("\n");
}
const handler = async (event) => {
    try {
        if (event.httpMethod !== "POST")
            return (0, _shared_1.json)({ ok: false, error: "Method not allowed" }, 405);
        const session = await (0, _auth_1.requireSession)(event);
        if (!session)
            return (0, _shared_1.unauthorized)();
        const emp = session.employee;
        const body = event.body ? JSON.parse(event.body) : {};
        // GPS
        const lat = typeof body.lat === "number" ? body.lat : null;
        const lon = typeof body.lon === "number" ? body.lon : null;
        // Fountain statuses — default "on" if not provided (shouldn't happen from UI)
        const bay_side_status = body.bay_side_status === "issue" ? "issue" : "on";
        const bay_side_note = bay_side_status === "issue" && typeof body.bay_side_note === "string" ? body.bay_side_note.trim() || null : null;
        const lakeside_status = body.lakeside_status === "issue" ? "issue" : "on";
        const lakeside_note = lakeside_status === "issue" && typeof body.lakeside_note === "string" ? body.lakeside_note.trim() || null : null;
        const { photos } = (0, _fountain_photos_1.cleanPhotoInputs)(body.photos, emp.id);
        const supabase = (0, _supabase_1.supabaseAdmin)();
        const day = (0, _eod_day_1.todayBusinessDay)();
        const { start, end } = (0, _eod_day_1.businessDayRange)(day);
        // Idempotent — if already acked today, just return it
        const { data: existing } = await supabase
            .from("fountain_acknowledgments")
            .select("id, employee_id_text, employee_name, acked_at, business_day, lat, lon, bay_side_status, bay_side_note, lakeside_status, lakeside_note")
            .gte("acked_at", start)
            .lte("acked_at", end)
            .order("acked_at", { ascending: false })
            .limit(1)
            .maybeSingle();
        if (existing) {
            // Someone already signed today. Keep their sign-off, but don't lose this person's photos.
            const res = await (0, _fountain_photos_1.attachPhotos)(supabase, existing.id, emp, photos);
            const map = await (0, _fountain_photos_1.photosForAcks)(supabase, [existing.id]);
            return (0, _shared_1.json)({
                ok: true, already_signed: true, ack: { ...existing, photos: map[existing.id] || [] },
                photos_added: res.added, photos_skipped: res.skipped,
            });
        }
        // Insert new acknowledgment
        const { data, error } = await supabase
            .from("fountain_acknowledgments")
            .insert({
            employee_id: emp.id,
            employee_id_text: emp.employee_id,
            employee_name: emp.name,
            business_day: day,
            acked_at: new Date().toISOString(),
            lat,
            lon,
            bay_side_status,
            bay_side_note,
            lakeside_status,
            lakeside_note,
        })
            .select("id, employee_id_text, employee_name, acked_at, business_day, lat, lon, bay_side_status, bay_side_note, lakeside_status, lakeside_note")
            .single();
        if (error)
            return (0, _shared_1.json)({ ok: false, error: error.message }, 500);
        const photoRes = await (0, _fountain_photos_1.attachPhotos)(supabase, data.id, emp, photos);
        if (photoRes.error)
            console.error("[fountain-ack-submit] photos not saved:", photoRes.error);
        const photoMap = await (0, _fountain_photos_1.photosForAcks)(supabase, [data.id]);
        const saved = photoMap[data.id] || [];
        const photoCounts = {
            bay_side: saved.filter(p => p.fountain === "bay_side").length,
            lakeside: saved.filter(p => p.fountain === "lakeside").length,
        };
        // Post GroupMe announcement. MUST be awaited: Netlify freezes the function the
        // moment it returns, so an un-awaited post never actually gets sent.
        try {
            await (0, _groupme_1.postGroupMe)(buildGroupMeMessage(data, photoCounts));
        }
        catch (e) {
            // GroupMe failure shouldn't break the sign-off, but log it so it's visible.
            console.error("[fountain-ack-submit] GroupMe post failed:", e?.message);
        }
        return (0, _shared_1.json)({
            ok: true, ack: { ...data, photos: saved },
            photos_added: photoRes.added, photos_skipped: photoRes.skipped,
            ...(photoRes.error || (photos.length > 0 && photoRes.added < photos.length)
                ? { photo_warning: "Signed off, but some photos didn't save. You can add them again on today's check." } : {}),
        });
    }
    catch (e) {
        return (0, _shared_1.json)({ ok: false, error: e?.message || "Server error" }, 500);
    }
};
exports.handler = handler;
