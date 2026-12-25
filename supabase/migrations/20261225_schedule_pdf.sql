-- Weekly schedule from the schedule PDF ("Weekly Schedule for ENT Maintenance Support").
--   schedule_pdf_uploads  — one row per uploaded PDF (one week). Only status 'active' is shown on the site;
--                           a newer upload for the same days marks the older one 'replaced'.
--   schedule_pdf_entries  — every shift (and every Off / PTO note) read from that PDF, one row each,
--                           so a person can have several shifts on one day.
--   schedule_name_links   — which SWOEMS account a printed name belongs to, when an admin picked it,
--                           so next week's PDF links the same way.
--   storage bucket schedule-pdfs — the uploaded PDFs (PRIVATE; opened only through short-lived links).
-- The old photo-based schedule tables (schedule_entries, schedule_upload_jobs) are left as they are.
-- Locked down like the other server-only tables: RLS on with no policies and no grants to
-- anon/authenticated, so only server code (service role) can read or write it.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.schedule_pdf_uploads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  week_start    date NOT NULL,
  week_end      date NOT NULL,
  status        text NOT NULL DEFAULT 'saving' CHECK (status IN ('saving', 'active', 'replaced', 'removed')),
  file_name     text,
  file_sha256   text NOT NULL,
  file_size     integer,
  storage_path  text UNIQUE,
  title         text,
  stage         text,
  valid_as_of   text,
  page_count    integer,
  shift_count   integer NOT NULL DEFAULT 0,
  people_count  integer,
  issues        jsonb NOT NULL DEFAULT '[]'::jsonb,
  uploaded_by   uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  activated_at  timestamptz,
  replaced_by   uuid REFERENCES public.schedule_pdf_uploads(id) ON DELETE SET NULL,
  removed_at    timestamptz,
  removed_by    uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  CHECK (week_end >= week_start)
);
CREATE INDEX IF NOT EXISTS schedule_pdf_uploads_live_idx ON public.schedule_pdf_uploads (status, week_start, week_end);

CREATE TABLE IF NOT EXISTS public.schedule_pdf_entries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upload_id     uuid NOT NULL REFERENCES public.schedule_pdf_uploads(id) ON DELETE CASCADE,
  work_date     date NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('shift', 'off', 'pto', 'other')),
  person_key    text NOT NULL,           -- the name exactly as printed (age asterisks removed)
  person_raw    text NOT NULL,
  person_name   text NOT NULL,           -- name shown on the site
  is_unassigned boolean NOT NULL DEFAULT false,
  employee_id   uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  start_at      timestamptz,
  end_at        timestamptz,
  start_label   text,                    -- "6:00 AM", as printed
  end_label     text,
  role          text,                    -- "SWF TECH EMS 1 (A)"
  flags         text[] NOT NULL DEFAULT '{}',
  status_text   text,                    -- "Off", "PTO" … for non-shift rows
  page          integer,
  row_no        integer,
  sort_no       integer NOT NULL DEFAULT 0,
  CHECK (kind <> 'shift' OR (start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at))
);
CREATE INDEX IF NOT EXISTS schedule_pdf_entries_day_idx ON public.schedule_pdf_entries (upload_id, work_date);
CREATE INDEX IF NOT EXISTS schedule_pdf_entries_emp_idx ON public.schedule_pdf_entries (employee_id, work_date);

CREATE TABLE IF NOT EXISTS public.schedule_name_links (
  person_key    text PRIMARY KEY,
  employee_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  created_by    uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.schedule_pdf_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_pdf_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_name_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.schedule_pdf_uploads FROM anon, authenticated;
REVOKE ALL ON public.schedule_pdf_entries FROM anon, authenticated;
REVOKE ALL ON public.schedule_name_links FROM anon, authenticated;

-- Private bucket, PDFs only, up to 5 MB each.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('schedule-pdfs', 'schedule-pdfs', false, 5242880, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 5242880, allowed_mime_types = ARRAY['application/pdf'];
