"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FOUNTAIN_LABEL = exports.MAX_PHOTOS_PER_FOUNTAIN = exports.FOUNTAINS = exports.PHOTO_BUCKET = void 0;
exports.isFountain = isFountain;
exports.extForType = extForType;
exports.newPhotoPath = newPhotoPath;
exports.pathBelongsTo = pathBelongsTo;
exports.cleanPhotoInputs = cleanPhotoInputs;
exports.attachPhotos = attachPhotos;
exports.photosForAcks = photosForAcks;
/**
 * Photos on the daily Lake Fountains sign-off.
 *
 * Flow: the page asks for a signed upload link (fountain-photos, action upload_url),
 * PUTs the shrunk photo straight to the private signoff-photos bucket, then hands the
 * storage path to fountain-ack-submit (when signing) or fountain-photos action add
 * (adding to today's sign-off afterwards). Only then is a fountain_ack_photos row made.
 *
 * Photos are viewed through short-lived signed links. Every reader tolerates the table
 * not existing yet, so this code is safe to deploy before the migration runs.
 */
const crypto_1 = __importDefault(require("crypto"));
exports.PHOTO_BUCKET = "signoff-photos";
exports.FOUNTAINS = ["bay_side", "lakeside"];
exports.MAX_PHOTOS_PER_FOUNTAIN = 5;
exports.FOUNTAIN_LABEL = { bay_side: "Bay Side", lakeside: "Lakeside" };
const EXT_BY_TYPE = {
    "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp",
    "image/heic": "heic", "image/heif": "heic",
};
const TYPE_BY_EXT = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic" };
function isFountain(v) {
    return typeof v === "string" && exports.FOUNTAINS.includes(v);
}
function extForType(contentType) {
    const t = String(contentType || "").toLowerCase().split(";")[0].trim();
    return EXT_BY_TYPE[t] || null;
}
/** Where a new photo goes: fountain/<employee uuid>/<business day>/<time>-<random>.<ext> */
function newPhotoPath(employeeId, day, ext, now = Date.now()) {
    return `fountain/${employeeId}/${day}/${now}-${crypto_1.default.randomBytes(6).toString("hex")}.${ext}`;
}
/** A path is only accepted from the person it was issued to, in the shape newPhotoPath makes. */
function pathBelongsTo(path, employeeId) {
    if (typeof path !== "string")
        return false;
    const m = /^fountain\/([0-9a-f-]{36})\/\d{4}-\d{2}-\d{2}\/\d{10,16}-[0-9a-f]{12}\.(jpg|png|webp|heic)$/.exec(path);
    return !!m && m[1] === String(employeeId).toLowerCase();
}
async function objectExists(supabase, path) {
    const slash = path.lastIndexOf("/");
    const dir = path.slice(0, slash);
    const name = path.slice(slash + 1);
    const { data, error } = await supabase.storage.from(exports.PHOTO_BUCKET).list(dir, { search: name, limit: 5 });
    if (error || !Array.isArray(data))
        return false;
    return data.some((o) => o?.name === name);
}
/** Cleans what the page sent: right shape, right owner, no repeats, at most 2 x MAX. */
function cleanPhotoInputs(raw, employeeId) {
    const list = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const photos = [];
    let rejected = 0;
    for (const p of list.slice(0, exports.FOUNTAINS.length * exports.MAX_PHOTOS_PER_FOUNTAIN * 2)) {
        const fountain = p?.fountain;
        const path = p?.storage_path;
        if (!isFountain(fountain) || !pathBelongsTo(path, employeeId) || seen.has(path)) {
            rejected++;
            continue;
        }
        seen.add(path);
        photos.push({ fountain, storage_path: path });
    }
    return { photos, rejected };
}
/**
 * Records uploaded photos on a sign-off. Skips paths that were never uploaded and
 * anything past MAX_PHOTOS_PER_FOUNTAIN for that fountain. Never throws.
 */
async function attachPhotos(supabase, ackId, employee, photos) {
    if (photos.length === 0)
        return { added: 0, skipped: 0, error: null };
    try {
        const { data: existing, error: exErr } = await supabase
            .from("fountain_ack_photos").select("fountain").eq("ack_id", ackId);
        if (exErr)
            return { added: 0, skipped: photos.length, error: exErr.message };
        const count = { bay_side: 0, lakeside: 0 };
        for (const r of existing || [])
            count[r.fountain] = (count[r.fountain] || 0) + 1;
        const rows = [];
        let skipped = 0;
        for (const p of photos) {
            if (count[p.fountain] >= exports.MAX_PHOTOS_PER_FOUNTAIN) {
                skipped++;
                continue;
            }
            if (!(await objectExists(supabase, p.storage_path))) {
                skipped++;
                continue;
            }
            count[p.fountain]++;
            const ext = p.storage_path.split(".").pop() || "jpg";
            rows.push({
                ack_id: ackId,
                fountain: p.fountain,
                storage_path: p.storage_path,
                content_type: TYPE_BY_EXT[ext] || null,
                uploaded_by: employee.id,
                uploaded_by_name: employee.name || null,
            });
        }
        if (rows.length === 0)
            return { added: 0, skipped, error: null };
        const { error } = await supabase.from("fountain_ack_photos").insert(rows);
        if (error)
            return { added: 0, skipped: skipped + rows.length, error: error.message };
        return { added: rows.length, skipped, error: null };
    }
    catch (e) {
        return { added: 0, skipped: photos.length, error: e?.message || "Could not save photos" };
    }
}
/** Photos per sign-off id, each with a signed link valid for expiresIn seconds. Empty on any error. */
async function photosForAcks(supabase, ackIds, expiresIn = 3600) {
    const out = {};
    const ids = Array.from(new Set(ackIds.filter(Boolean)));
    if (ids.length === 0)
        return out;
    try {
        const { data, error } = await supabase
            .from("fountain_ack_photos")
            .select("id, ack_id, fountain, storage_path, uploaded_by, uploaded_by_name, created_at")
            .in("ack_id", ids)
            .order("created_at", { ascending: true });
        if (error || !Array.isArray(data) || data.length === 0)
            return out;
        const urls = {};
        const { data: signed } = await supabase.storage
            .from(exports.PHOTO_BUCKET)
            .createSignedUrls(data.map((r) => r.storage_path), expiresIn);
        for (const s of signed || [])
            if (s?.path)
                urls[s.path] = s.signedUrl || null;
        for (const r of data) {
            (out[r.ack_id] ||= []).push({
                id: r.id,
                fountain: r.fountain,
                url: urls[r.storage_path] ?? null,
                uploaded_by: r.uploaded_by ?? null,
                uploaded_by_name: r.uploaded_by_name ?? null,
                created_at: r.created_at,
            });
        }
    }
    catch { /* table missing or storage down: show no photos rather than fail the page */ }
    return out;
}
