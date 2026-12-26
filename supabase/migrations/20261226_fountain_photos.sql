-- Photos attached to the daily Lake Fountains sign-off.
--   fountain_ack_photos — one row per photo, tied to a fountain sign-off and to one
--                         fountain group (Bay Side or Lakeside)
--   storage bucket signoff-photos — the images (PRIVATE; shown through short-lived signed links)
-- Locked down like the other server-only tables: RLS on with no policies and no
-- grants to anon/authenticated, so only server code (service role) can read or write it.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.fountain_ack_photos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ack_id           uuid NOT NULL REFERENCES public.fountain_acknowledgments(id) ON DELETE CASCADE,
  fountain         text NOT NULL CHECK (fountain IN ('bay_side', 'lakeside')),
  storage_path     text NOT NULL UNIQUE,
  content_type     text,
  uploaded_by      uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  uploaded_by_name text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS fountain_ack_photos_ack_idx ON public.fountain_ack_photos (ack_id, created_at);

ALTER TABLE public.fountain_ack_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fountain_ack_photos FROM anon, authenticated;

-- Private bucket, images only, up to 10 MB each (the page shrinks photos to ~0.5 MB first).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('signoff-photos', 'signoff-photos', false, 10485760,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 10485760,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
