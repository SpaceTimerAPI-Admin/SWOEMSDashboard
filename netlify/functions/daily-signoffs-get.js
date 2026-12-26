"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handler = void 0;
const _auth_1 = require("./_auth");
const _supabase_1 = require("./_supabase");
const _shared_1 = require("./_shared");
const _eod_day_1 = require("./_eod-day");
const _fountain_photos_1 = require("./_fountain-photos");
const FOUNTAIN_COLS = "id, employee_id_text, employee_name, acked_at, business_day, lat, lon, bay_side_status, bay_side_note, lakeside_status, lakeside_note";
const SNOW_COLS = "id, employee_id_text, employee_name, acked_at, business_day, lat, lon, status, note";
const HISTORY_ROWS = 14;
const handler = async (event) => {
    try {
        const session = await (0, _auth_1.requireSession)(event);
        if (!session)
            return (0, _shared_1.unauthorized)();
        const supabase = (0, _supabase_1.supabaseAdmin)();
        const day = (0, _eod_day_1.todayBusinessDay)();
        const { start, end } = (0, _eod_day_1.businessDayRange)(day);
        const [fountainRes, snowRes] = await Promise.all([
            supabase.from("fountain_acknowledgments").select(FOUNTAIN_COLS)
                .order("acked_at", { ascending: false }).limit(HISTORY_ROWS),
            supabase.from("snow_acknowledgments").select(SNOW_COLS)
                .order("acked_at", { ascending: false }).limit(HISTORY_ROWS),
        ]);
        if (fountainRes.error)
            return (0, _shared_1.json)({ ok: false, error: fountainRes.error.message }, 500);
        const inRange = (r) => {
            const t = new Date(r.acked_at).getTime();
            return t >= new Date(start).getTime() && t <= new Date(end).getTime();
        };
        const snowRows = snowRes.data || [];
        const photoMap = await (0, _fountain_photos_1.photosForAcks)(supabase, (fountainRes.data || []).map((r) => r.id));
        const fountainRows = (fountainRes.data || []).map((r) => ({
            ...r,
            photo_count: (photoMap[r.id] || []).length,
        }));
        const fountainToday = fountainRows.find(inRange) || null;
        return (0, _shared_1.json)({
            ok: true,
            business_day: day,
            fountain: fountainToday ? { ...fountainToday, photos: photoMap[fountainToday.id] || [] } : null,
            snow: snowRows.find(inRange) || null,
            // If the snow table hasn't been created yet, say so instead of failing the whole page.
            snow_error: snowRes.error ? snowRes.error.message : null,
            history: {
                fountain: fountainRows,
                snow: snowRows,
            },
        });
    }
    catch (e) {
        return (0, _shared_1.json)({ ok: false, error: e?.message || "Server error" }, 500);
    }
};
exports.handler = handler;
