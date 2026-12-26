/**
 * POST /api/fountain-photos  — photos on the daily Lake Fountains sign-off. Auth required.
 *
 *   { action: "upload_url", fountain, content_type }
 *       -> { upload_url, storage_path }   signed link to PUT one photo into signoff-photos
 *   { action: "add", photos: [{ fountain, storage_path }] }
 *       -> { photos }   adds uploaded photos to TODAY's fountain sign-off
 *   { action: "remove", photo_id }
 *       -> { photos }   removes a photo from TODAY's sign-off (the person who added it, or an admin)
 *
 * Photos for signing in the first place go through fountain-ack-submit (same photos list).
 */
import type { Handler } from "@netlify/functions";
import { requireSession } from "./_auth";
import { supabaseAdmin } from "./_supabase";
import { badRequest, json, unauthorized } from "./_shared";
import { todayBusinessDay, businessDayRange } from "./_eod-day";
import {
  PHOTO_BUCKET, attachPhotos, cleanPhotoInputs, extForType, isFountain, newPhotoPath, photosForAcks,
} from "./_fountain-photos";

async function todaysAck(supabase: any): Promise<{ id: string } | null> {
  const { start, end } = businessDayRange(todayBusinessDay());
  const { data } = await supabase
    .from("fountain_acknowledgments").select("id")
    .gte("acked_at", start).lte("acked_at", end)
    .order("acked_at", { ascending: false }).limit(1).maybeSingle();
  return data || null;
}

export const handler: Handler = async (event) => {
  try {
    if (event.httpMethod !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

    const session = await requireSession(event);
    if (!session) return unauthorized();
    const emp = session.employee as any;

    let body: any = {};
    try { body = event.body ? JSON.parse(event.body) : {}; } catch { return badRequest("Bad request"); }
    const supabase = supabaseAdmin();

    if (body.action === "upload_url") {
      if (!isFountain(body.fountain)) return badRequest("Pick Bay Side or Lakeside");
      const ext = extForType(body.content_type);
      if (!ext) return badRequest("Only photos (JPEG, PNG, WebP or HEIC) can be attached");
      const path = newPhotoPath(emp.id, todayBusinessDay(), ext);
      const { data, error } = await supabase.storage.from(PHOTO_BUCKET).createSignedUploadUrl(path);
      if (error || !data) return json({ ok: false, error: "Could not get an upload link. Please try again." }, 500);
      return json({ ok: true, upload_url: data.signedUrl, storage_path: path });
    }

    if (body.action === "add") {
      const ack = await todaysAck(supabase);
      if (!ack) return badRequest("Today's fountain check hasn't been signed yet");
      const { photos } = cleanPhotoInputs(body.photos, emp.id);
      if (photos.length === 0) return badRequest("No photos to add");
      const res = await attachPhotos(supabase, ack.id, emp, photos);
      if (res.error) return json({ ok: false, error: "Could not save the photo. Please try again." }, 500);
      const map = await photosForAcks(supabase, [ack.id]);
      return json({
        ok: true, added: res.added, skipped: res.skipped, photos: map[ack.id] || [],
        ...(res.added === 0 ? { error: "That photo couldn't be added (5 per fountain at most)." } : {}),
      });
    }

    if (body.action === "remove") {
      const photoId = String(body.photo_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(photoId)) return badRequest("photo_id required");
      const ack = await todaysAck(supabase);
      if (!ack) return badRequest("Only photos on today's check can be removed");
      const { data: photo } = await supabase
        .from("fountain_ack_photos").select("id, ack_id, storage_path, uploaded_by")
        .eq("id", photoId).maybeSingle();
      if (!photo || photo.ack_id !== ack.id) return badRequest("Only photos on today's check can be removed");
      if (photo.uploaded_by !== emp.id && emp.role !== "admin") {
        return json({ ok: false, error: "Only the person who added a photo, or an admin, can remove it" }, 403);
      }
      const { error } = await supabase.from("fountain_ack_photos").delete().eq("id", photo.id);
      if (error) return json({ ok: false, error: "Could not remove the photo. Please try again." }, 500);
      await supabase.storage.from(PHOTO_BUCKET).remove([photo.storage_path]).catch(() => null);
      const map = await photosForAcks(supabase, [ack.id]);
      return json({ ok: true, photos: map[ack.id] || [] });
    }

    return badRequest("Unknown action");
  } catch (e: any) {
    return json({ ok: false, error: e?.message || "Server error" }, 500);
  }
};
