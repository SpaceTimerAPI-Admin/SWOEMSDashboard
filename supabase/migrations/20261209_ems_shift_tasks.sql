-- EMS "Start shift" + Today's Tasks. Run once in Supabase (SQL Editor).
-- EMS shifts reuse the existing showtech_shifts table (one row per person per day);
-- this adds the table for the 5 work orders each EMS tech is given at shift start.

CREATE TABLE IF NOT EXISTS public.ems_task_assignments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_day  date NOT NULL,
  ticket_id     uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  employee_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  employee_name text NOT NULL,
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_day, ticket_id)   -- two people never get the same work order on the same day
);

CREATE INDEX IF NOT EXISTS ems_task_assignments_day_emp_idx
  ON public.ems_task_assignments (business_day, employee_id);

ALTER TABLE public.ems_task_assignments ENABLE ROW LEVEL SECURITY;
