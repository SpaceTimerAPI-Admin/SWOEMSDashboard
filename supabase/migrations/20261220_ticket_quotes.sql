-- Quotes attached to work orders, sent to leadership for PO approval.
--   ticket_quotes — one row per PDF quote attached to a work order (a ticket or a project)
--   storage bucket ticket-quotes — the PDFs (PRIVATE; opened only through short-lived signed links)
-- Approvals stay in email. The site only sends the quote, follows up every 2 weeks,
-- and stops following up once someone ticks "PO response received".
-- Closed work orders are not followed up, unless follow_up_after_close is ticked for that quote.
-- Locked down like the other server-only tables: RLS on with no policies and no
-- grants to anon/authenticated, so only server code (service role) can read or write it.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.ticket_quotes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id         uuid REFERENCES public.tickets(id) ON DELETE CASCADE,
  project_id        uuid REFERENCES public.projects(id) ON DELETE CASCADE,
  file_name         text NOT NULL,
  storage_path      text NOT NULL UNIQUE,
  file_size         integer,
  note              text,
  uploaded_by       uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  sent_to           text[] NOT NULL DEFAULT '{}',
  sent_cc           text[] NOT NULL DEFAULT '{}',
  first_sent_at     timestamptz,
  last_sent_at      timestamptz,
  next_follow_up_at timestamptz,
  follow_up_count   integer NOT NULL DEFAULT 0,
  last_error        text,
  po_received_at    timestamptz,
  po_received_by    uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  follow_up_after_close boolean NOT NULL DEFAULT false,
  CHECK ((ticket_id IS NULL) <> (project_id IS NULL))
);

CREATE INDEX IF NOT EXISTS ticket_quotes_ticket_idx ON public.ticket_quotes (ticket_id, created_at);
CREATE INDEX IF NOT EXISTS ticket_quotes_project_idx ON public.ticket_quotes (project_id, created_at);
CREATE INDEX IF NOT EXISTS ticket_quotes_follow_up_idx ON public.ticket_quotes (next_follow_up_at)
  WHERE po_received_at IS NULL;

ALTER TABLE public.ticket_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ticket_quotes FROM anon, authenticated;

-- Private bucket, PDFs only, up to 15 MB each.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('ticket-quotes', 'ticket-quotes', false, 15728640, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = 15728640, allowed_mime_types = ARRAY['application/pdf'];
