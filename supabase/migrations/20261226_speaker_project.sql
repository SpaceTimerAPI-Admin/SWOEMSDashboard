-- Speaker Project: a private map of the park's speakers and the amps that drive them.
--   speaker_project_members — who may open the Speaker Project at all (only Anthony McHugh for now)
--   speaker_amps            — an amp (or amp rack) pinned where it is
--   speaker_pins            — one speaker, pinned by one tap at the phone's GPS spot; details filled in later
-- Locked down like the other server-only tables: RLS on with no policies and no grants
-- to anon/authenticated. Only the speakers function (service role) reads or writes these,
-- and it checks speaker_project_members on every call.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.speaker_project_members (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  added_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.speaker_amps (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number       integer NOT NULL UNIQUE,
  name         text,
  lat          double precision NOT NULL,
  lon          double precision NOT NULL,
  accuracy_m   real,
  area         text,
  location_note text,
  manufacturer text,
  model        text,
  serial_number text,
  channels     integer,
  notes        text,
  created_by   uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.speaker_pins (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number       integer NOT NULL UNIQUE,
  name         text,
  lat          double precision NOT NULL,
  lon          double precision NOT NULL,
  accuracy_m   real,
  area         text,
  location_note text,
  manufacturer text,
  model        text,
  serial_number text,
  mounting     text,
  status       text NOT NULL DEFAULT 'working' CHECK (status IN ('working', 'needs_repair', 'not_working', 'removed')),
  amp_id       uuid REFERENCES public.speaker_amps(id) ON DELETE SET NULL,
  amp_channel  text,
  notes        text,
  created_by   uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS speaker_pins_amp_idx ON public.speaker_pins (amp_id);

ALTER TABLE public.speaker_project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_amps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.speaker_pins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.speaker_project_members FROM anon, authenticated;
REVOKE ALL ON public.speaker_amps FROM anon, authenticated;
REVOKE ALL ON public.speaker_pins FROM anon, authenticated;

-- Only Anthony McHugh for now.
INSERT INTO public.speaker_project_members (employee_id)
VALUES ('ff1f3e31-3922-48e1-ae74-9c4e09e8588e')
ON CONFLICT (employee_id) DO NOTHING;
