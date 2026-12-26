"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handler = void 0;
const _auth_1 = require("./_auth");
const _supabase_1 = require("./_supabase");
const _shared_1 = require("./_shared");
const _eod_day_1 = require("./_eod-day");
const _fountain_photos_1 = require("./_fountain-photos");
async function todaysAck(supabase) {
    const { start, end } = (0, _eod_day_1.businessDayRange)((0, _eod_day_1.todayBusinessDay)());
    const { data } = await supabase
        .from("fountain_acknowledgments").select("id")
        .gte("acked_at", start).lte("acked_at", end)
        .order("acked_at", { ascending: false }).limit(1).maybeSingle();
    return data || null;
}
const handler = async (event) => {
    try {
        if (event.httpMethod !== "POST")
            return (0, _shared_1.json)({ ok: false, error: "Method not allowed" }, 405);
        const session = await (0, _auth_1.requireSession)(event);
        if (!session)
            return (0, _shared_1.unauthorized)();
        const emp = session.employee;
        let body = {};
        try {
            body = event.body ? JSON.parse(event.body) : {};
        }
        catch {
            return (0, _shared_1.badRequest)("Bad request");
        }
        const supabase = (0, _supabase_1.supabaseAdmin)();
        if (body.action === "upload_url") {
            if (!(0, _fountain_photos_1.isFountain)(body.fountain))
                return (0, _shared_1.badRequest)("Pick Bay Side or Lakeside");
            const ext = (0, _fountain_photos_1.extForType)(body.content_type);
            if (!ext)
                return (0, _shared_1.badRequest)("Only photos (JPEG, PNG, WebP or HEIC) can be attached");
            const path = (0, _fountain_photos_1.newPhotoPath)(emp.id, (0, _eod_day_1.todayBusinessDay)(), ext);
            const { data, error } = await supabase.storage.from(_fountain_photos_1.PHOTO_BUCKET).createSignedUploadUrl(path);
            if (error || !data)
                return (0, _shared_1.json)({ ok: false, error: "Could not get an upload link. Please try again." }, 500);
            return (0, _shared_1.json)({ ok: true, upload_url: data.signedUrl, storage_path: path });
        }
        if (body.action === "add") {
            const ack = await todaysAck(supabase);
            if (!ack)
                return (0, _shared_1.badRequest)("Today's fountain check hasn't been signed yet");
            const { photos } = (0, _fountain_photos_1.cleanPhotoInputs)(body.photos, emp.id);
            if (photos.length === 0)
                return (0, _shared_1.badRequest)("No photos to add");
            const res = await (0, _fountain_photos_1.attachPhotos)(supabase, ack.id, emp, photos);
            if (res.error)
                return (0, _shared_1.json)({ ok: false, error: "Could not save the photo. Please try again." }, 500);
            const map = await (0, _fountain_photos_1.photosForAcks)(supabase, [ack.id]);
            return (0, _shared_1.json)({
                ok: true, added: res.added, skipped: res.skipped, photos: map[ack.id] || [],
                ...(res.added === 0 ? { error: "That photo couldn't be added (5 per fountain at most)." } : {}),
            });
        }
        if (body.action === "remove") {
            const photoId = String(body.photo_id || "");
            if (!/^[0-9a-f-]{36}$/i.test(photoId))
                return (0, _shared_1.badRequest)("photo_id required");
            const ack = await todaysAck(supabase);
            if (!ack)
                return (0, _shared_1.badRequest)("Only photos on today's check can be removed");
            const { data: photo } = await supabase
                .from("fountain_ack_photos").select("id, ack_id, storage_path, uploaded_by")
                .eq("id", photoId).maybeSingle();
            if (!photo || photo.ack_id !== ack.id)
                return (0, _shared_1.badRequest)("Only photos on today's check can be removed");
            if (photo.uploaded_by !== emp.id && emp.role !== "admin") {
                return (0, _shared_1.json)({ ok: false, error: "Only the person who added a photo, or an admin, can remove it" }, 403);
            }
            const { error } = await supabase.from("fountain_ack_photos").delete().eq("id", photo.id);
            if (error)
                return (0, _shared_1.json)({ ok: false, error: "Could not remove the photo. Please try again." }, 500);
            await supabase.storage.from(_fountain_photos_1.PHOTO_BUCKET).remove([photo.storage_path]).catch(() => null);
            const map = await (0, _fountain_photos_1.photosForAcks)(supabase, [ack.id]);
            return (0, _shared_1.json)({ ok: true, photos: map[ack.id] || [] });
        }
        return (0, _shared_1.badRequest)("Unknown action");
    }
    catch (e) {
        return (0, _shared_1.json)({ ok: false, error: e?.message || "Server error" }, 500);
    }
};
exports.handler = handler;
