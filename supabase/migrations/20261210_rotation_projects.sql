-- "In Rotation": EMS shift tasks can be work orders OR projects.
-- Self-contained — safe to run whether or not 20261209_ems_shift_tasks.sql was run.

CREATE TABLE IF NOT EXISTS public.ems_task_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_day  date NOT NULL,
  ticket_id     uuid REFERENCES public.tickets(id) ON DELETE CASCADE,
  employee_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name text NOT NULL,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_day, ticket_id)
);

-- Projects can be dealt too; a row has either a ticket_id or a project_id.
ALTER TABLE public.ems_task_assignments ALTER COLUMN ticket_id DROP NOT NULL;
ALTER TABLE public.ems_task_assignments
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES public.projects(id) ON DELETE CASCADE;

-- Two people never get the same project on the same day.
CREATE UNIQUE INDEX IF NOT EXISTS ems_task_assignments_day_project_key
  ON public.ems_task_assignments (business_day, project_id);

CREATE INDEX IF NOT EXISTS ems_task_assignments_day_emp_idx
  ON public.ems_task_assignments (business_day, employee_id);

ALTER TABLE public.ems_task_assignments ENABLE ROW LEVEL SECURITY;
