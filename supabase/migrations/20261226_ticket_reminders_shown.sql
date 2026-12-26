-- Dashboard "Did you forget to close these?" reminder: one reminder per person per ticket.
--   ticket_reminders_shown — a row means that person has already been reminded about
--                            that ticket, so the pop-up never shows it to them again
--                            (on any device).
-- Locked down like the other server-only tables: RLS on with no policies and no
-- grants to anon/authenticated, so only server code (service role) can read or write it.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.ticket_reminders_shown (
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  ticket_id   uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  shown_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, ticket_id)
);

ALTER TABLE public.ticket_reminders_shown ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ticket_reminders_shown FROM anon, authenticated;

-- One-time backfill when this went live (Dec 26, 2026): tickets that were already
-- more than 48 hours old had their reminder under the old pop-up, which showed every
-- open ticket from its first 48 hours. Mark them as reminded so the new pop-up
-- doesn't bring back a pile of old tickets. The cutoff is fixed, so re-running
-- this file adds nothing new.
INSERT INTO public.ticket_reminders_shown (employee_id, ticket_id, shown_at)
SELECT t.created_by, t.id, now()
FROM public.tickets t
WHERE t.created_by IS NOT NULL
  AND t.status = 'open'
  AND t.created_at < '2026-12-24T16:00:00Z'
ON CONFLICT DO NOTHING;
