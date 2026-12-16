-- Verrous de cron et file d'entrée WhatsApp.
--
-- NE PAS APPLIQUER pendant la surveillance Supabase en cours.
-- Quand ce sera validé : pooler de session, port 5432, jamais le port 6543.
-- Cette migration n'efface aucune conversation et ne modifie aucun réglage.
--
-- Retour arrière :
--   drop table if exists public.seya_inbound_queue;
--   drop table if exists public.seya_runtime_locks;
-- Sans ces tables, le code reprend le parcours actuel.

create table if not exists public.seya_runtime_locks (
  name text primary key,
  owner text not null,
  claimed_until timestamptz not null
);

alter table public.seya_runtime_locks enable row level security;
revoke all on table public.seya_runtime_locks from public, anon, authenticated;
grant select, insert, update on table public.seya_runtime_locks to service_role;

create table if not exists public.seya_inbound_queue (
  id bigint generated always as identity primary key,
  message_id text not null unique,
  lane text not null,
  position timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  attempts integer not null default 0,
  claimed_until timestamptz,
  available_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists seya_inbound_queue_status_idx
  on public.seya_inbound_queue (status, position);

alter table public.seya_inbound_queue enable row level security;
revoke all on table public.seya_inbound_queue from public, anon, authenticated;
grant select, insert, update on table public.seya_inbound_queue to service_role;
