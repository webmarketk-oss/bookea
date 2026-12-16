-- Seya V2. Ne pas appliquer pendant la surveillance du 16 au 19 décembre 2026.
-- Ces tables ne sont lues par aucun cron actuel. Le simulateur fonctionne sans elles.

create table if not exists public.seya_v2_memory (
  center_id uuid not null,
  prospect_key text not null,
  memory jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (center_id, prospect_key)
);

create table if not exists public.seya_v2_inbox (
  id text primary key,
  center_id uuid not null,
  received_at timestamptz not null default now(),
  status text not null default 'queued',
  payload jsonb not null default '{}'::jsonb
);

alter table public.seya_v2_memory enable row level security;
alter table public.seya_v2_inbox enable row level security;
