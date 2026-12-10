-- Hidden skill traits for ticket assignment (admin-only).
--   employee_skills    — each person's level (1 Learning, 2 Solid, 3 Expert) per skill area
--   work_skill_ratings — the skill area and level a work order or project needs (rated by AI, or set by an admin)
-- Christmas tickets are not rated.
-- Both tables are locked down: RLS on with no policies, and no grants to anon/authenticated,
-- so only server code (service role) can read them, and only admin-checked endpoints return them.
-- Kept apart from tickets/projects on purpose, so no existing screen, email, export or Elijah ever sees them.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.employee_skills (
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  area        text NOT NULL CHECK (area IN ('Lighting','Sound','Video','Rides','General')),
  level       smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  updated_by  uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employee_id, area)
);

CREATE TABLE IF NOT EXISTS public.work_skill_ratings (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id  uuid UNIQUE REFERENCES public.tickets(id) ON DELETE CASCADE,
  project_id uuid UNIQUE REFERENCES public.projects(id) ON DELETE CASCADE,
  area       text NOT NULL CHECK (area IN ('Lighting','Sound','Video','Rides','General')),
  level      smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  reason     text,
  source     text NOT NULL DEFAULT 'ai' CHECK (source IN ('ai','fallback','admin')),
  model      text,
  rated_by   uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  rated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((ticket_id IS NULL) <> (project_id IS NULL))
);

ALTER TABLE public.employee_skills    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_skill_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_skills    FROM anon, authenticated;
REVOKE ALL ON public.work_skill_ratings FROM anon, authenticated;
