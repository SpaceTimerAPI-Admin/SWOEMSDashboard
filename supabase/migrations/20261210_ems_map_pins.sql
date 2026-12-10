-- EMS work orders on the park map, without GPS.
-- A list of named park places, and on each ticket the place the AI (or an admin) picked.
-- Additive only: one new table and new nullable columns on tickets. Christmas tickets are not touched.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS public.park_places (
  id          text PRIMARY KEY,               -- short slug, e.g. 'orca-stadium'
  name        text NOT NULL,
  aliases     text[] NOT NULL DEFAULT '{}',   -- nicknames the team types, lower case
  lat         double precision,
  lon         double precision,
  off_map     boolean NOT NULL DEFAULT false, -- another park (Aquatica, Discovery Cove): recognised, but no pin
  checked     boolean NOT NULL DEFAULT false, -- false = point is a first guess, an admin should confirm it
  active      boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.park_places ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_place_id   text REFERENCES public.park_places(id) ON DELETE SET NULL;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_lat        double precision;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_lon        double precision;
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_confidence text;        -- 'high' | 'low' | 'none'
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_source     text;        -- 'match' | 'ai' | 'admin'
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_input      text;        -- the location text that was read
ALTER TABLE public.tickets ADD COLUMN IF NOT EXISTS map_placed_at  timestamptz;

CREATE INDEX IF NOT EXISTS tickets_open_unplaced_idx
  ON public.tickets (created_at) WHERE status = 'open' AND map_input IS NULL;

-- Starting places. checked = true: point taken from phone GPS on past Christmas tickets at that spot
-- (read once, Christmas tickets themselves are unchanged). checked = false: a first guess to confirm on /admin/places.
INSERT INTO public.park_places (id, name, aliases, lat, lon, off_map, checked) VALUES
  ('sesame-street',         'Sesame Street Land',               '{sesame,sesame street,sesame giftshop,sesame big bird,sesame smile}', 28.40755, -81.46275, false, true),
  ('slimeys-slider',        'Slimey''s Slider',                 '{slimey sliders,slimeys sliders,slimy sliders,slimey slider}',         28.40736, -81.46289, false, true),
  ('sunny-day-carousel',    'Sunny Day Carousel',               '{sunny day carousel,carousel}',                                        28.40784, -81.46165, false, true),
  ('orca-stadium',          'Orca Stadium',                     '{orca,orca stadium,shamu stadium,dine with orca}',                     28.40832, -81.46225, false, true),
  ('wild-arctic',           'Wild Arctic / Expedition Odyssey', '{wild arctic,wild artic,expedition odyssey,odyssey,odessey,expedition odyessy,odyssey bay 1,odyssey bay 2,bay 1 odyssey,expedition odyssey bay 1,odyssey courtyard,arctic plaza}', 28.40842, -81.46320, false, true),
  ('bayside-stadium',       'Bayside Stadium',                  '{bayside,bayside stadium}',                                            28.40890, -81.46372, false, true),
  ('pipeline',              'Pipeline: The Surf Coaster',       '{pipeline}',                                                           28.41092, -81.46370, false, true),
  ('seafire-grill',         'SeaFire Grill & Flamecraft',       '{seafire,seafire grill,flamecraft}',                                   28.41097, -81.46205, false, true),
  ('dolphin-nursery',       'Dolphin Nursery',                  '{dolphin nursery}',                                                    28.41158, -81.46238, false, true),
  ('front-gate',            'Front Gate & Guest Services',      '{front gate,guest services,park entrance,main entrance,ticket booth 1}', 28.41195, -81.46285, false, true),
  ('seaport',               'Seaport & Seaport Theater',        '{seaport,sea port,seaport theater,seaport theatre}',                   28.41091, -81.46132, false, true),
  ('sea-lion-otter',        'Sea Lion & Otter Stadium',         '{sea lion,sea lion and otter,sea lion and otter stadium,sea lion & otter stadium,sealion booth}', 28.41067, -81.46087, false, true),
  ('lakeside',              'Lakeside Grill',                   '{lakeside,lakeside grill}',                                            28.41050, -81.46088, false, true),
  ('antarctica',            'Antarctica: Empire of the Penguin','{penguin trek,antarctica,expedition cafe}',                            28.41160, -81.46015, false, true),
  ('journey-to-atlantis',   'Journey to Atlantis',              '{jta,journey to atlantis,jta plaza,jta load gate}',                    28.41247, -81.45972, false, true),
  ('shark-encounter',       'Shark Encounter & Sharks Grill',   '{sharks,shark encounter,sharks underwater grill,sharks restaurant,sharks plaza}', 28.40972, -81.46018, false, true),
  ('nautilus-theater',      'Nautilus Theater',                 '{nautilus,nautilus theater,naultilus theater}',                        28.40885, -81.46008, false, true),
  ('infinity-falls',        'Infinity Falls',                   '{infinity falls,infinity falls tower}',                                28.40802, -81.46043, false, true),
  ('waterway-grill',        'Waterway Grill',                   '{waterway grill}',                                                     28.40770, -81.46001, false, true),
  ('rudolph',               'Rudolph''s Christmas Town',        '{rudolph}',                                                            28.41064, -81.46400, false, true),
  -- First guesses: please confirm on /admin/places
  ('tassies-twister',       'Tassie''s Twister',                '{tassies,tassie''s,tassies underwater twist}',                         28.40765, -81.46205, false, false),
  ('grovers-derby',         'Grover''s Box Car Derby',          '{grover''s,grovers,grover''s box car derby}',                          28.40725, -81.46250, false, false),
  ('mako',                  'Mako',                             '{mako}',                                                               28.40800, -81.45900, false, false),
  ('kraken',                'Kraken',                           '{kraken}',                                                             28.41180, -81.45920, false, false),
  ('manta',                 'Manta',                            '{manta}',                                                              28.41250, -81.46330, false, false),
  ('ice-breaker',           'Ice Breaker',                      '{ice breaker,ice breaker area}',                                       28.40880, -81.46420, false, false),
  ('turtle-trek',           'TurtleTrek',                       '{turtle trek}',                                                        28.41190, -81.46190, false, false),
  ('dolphin-theater',       'Dolphin Theater',                  '{dolphin stadium,dolphin theater,dolphins stadium}',                   28.41230, -81.46160, false, false),
  ('pacific-point',         'Pacific Point Preserve',           '{pacific point}',                                                      28.41120, -81.46100, false, false),
  ('stingray-lagoon',       'Stingray Lagoon',                  '{stingray,stingray lagoon}',                                           28.41150, -81.46200, false, false),
  ('rescue-center',         'Rescue Center',                    '{rescue center}',                                                      28.41100, -81.46000, false, false),
  ('port-of-call',          'Port of Call & Sea Harbor',        '{poc,port of call,poc audio room,sea harbor 2,sea harbor 4}',          28.41020, -81.46160, false, false),
  ('lake',                  'The Lake',                         '{lake,lake fountain}',                                                 28.40990, -81.46140, false, false),
  -- Other parks: recognised so they are not guessed onto SeaWorld, but get no pin
  ('aquatica',              'Aquatica (other park)',            '{aquatica,aquatica office,front of park aquatica}',                    NULL, NULL, true, true),
  ('discovery-cove',        'Discovery Cove (other park)',      '{discovery cove,dco,discovery cove: laguna bar,hibiscus hideaway (discovery cove)}', NULL, NULL, true, true)
ON CONFLICT (id) DO NOTHING;
