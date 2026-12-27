-- Fondations Bookéa Coiffure.
-- Additif uniquement. Les centres existants restent esthétiques, module coiffure éteint.
-- Aucune réécriture de centers.settings, appointments, ni des fiches Seya.

alter table public.centers
  add column if not exists activity_profile text not null default 'esthetique',
  add column if not exists aesthetic_module_enabled boolean not null default true,
  add column if not exists hair_module_enabled boolean not null default false;

alter table public.centers
  drop constraint if exists centers_activity_profile_check;

alter table public.centers
  add constraint centers_activity_profile_check
  check (activity_profile in ('esthetique', 'coiffure', 'mixte'));

alter table public.centers
  drop constraint if exists centers_at_least_one_module_check;

alter table public.centers
  add constraint centers_at_least_one_module_check
  check (aesthetic_module_enabled or hair_module_enabled);

create table if not exists public.hair_settings (
  center_id uuid primary key references public.centers(id) on delete cascade,
  allow_pose_overlap boolean not null default false,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.hair_services (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers(id) on delete cascade,
  name text not null,
  category text not null default 'Coiffure',
  duration_minutes integer not null default 0,
  price_cents integer,
  deposit_cents integer,
  seya_mode text not null default 'salon'
    check (seya_mode in ('auto', 'conditional', 'salon', 'disabled')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.hair_service_phases (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers(id) on delete cascade,
  service_id uuid not null references public.hair_services(id) on delete cascade,
  position integer not null default 1,
  name text not null,
  phase_kind text not null default 'actif'
    check (phase_kind in ('actif', 'pose', 'rincage', 'finition')),
  duration_minutes integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.hair_resources (
  id uuid primary key default gen_random_uuid(),
  center_id uuid not null references public.centers(id) on delete cascade,
  name text not null,
  resource_kind text not null default 'fauteuil'
    check (resource_kind in ('fauteuil', 'bac', 'sechoir', 'autre')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_hair_services_center
  on public.hair_services(center_id, name);
create index if not exists idx_hair_service_phases_service
  on public.hair_service_phases(center_id, service_id, position);
create index if not exists idx_hair_resources_center
  on public.hair_resources(center_id, resource_kind);

create or replace function public.center_hair_module_enabled(target_center_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select hair_module_enabled
      from public.centers
      where id = target_center_id
    ),
    false
  );
$$;

create or replace function public.center_aesthetic_module_enabled(target_center_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select aesthetic_module_enabled
      from public.centers
      where id = target_center_id
    ),
    true
  );
$$;

drop trigger if exists set_hair_settings_updated_at on public.hair_settings;
create trigger set_hair_settings_updated_at
before update on public.hair_settings
for each row execute function public.touch_updated_at();

drop trigger if exists set_hair_services_updated_at on public.hair_services;
create trigger set_hair_services_updated_at
before update on public.hair_services
for each row execute function public.touch_updated_at();

drop trigger if exists set_hair_service_phases_updated_at on public.hair_service_phases;
create trigger set_hair_service_phases_updated_at
before update on public.hair_service_phases
for each row execute function public.touch_updated_at();

drop trigger if exists set_hair_resources_updated_at on public.hair_resources;
create trigger set_hair_resources_updated_at
before update on public.hair_resources
for each row execute function public.touch_updated_at();

alter table public.hair_settings enable row level security;
alter table public.hair_services enable row level security;
alter table public.hair_service_phases enable row level security;
alter table public.hair_resources enable row level security;

drop policy if exists hair_settings_member_read on public.hair_settings;
create policy hair_settings_member_read
on public.hair_settings
for select
using (
  public.is_center_member(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_settings_manager_write on public.hair_settings;
create policy hair_settings_manager_write
on public.hair_settings
for all
using (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
)
with check (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_services_member_read on public.hair_services;
create policy hair_services_member_read
on public.hair_services
for select
using (
  public.is_center_member(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_services_manager_write on public.hair_services;
create policy hair_services_manager_write
on public.hair_services
for all
using (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
)
with check (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_service_phases_member_read on public.hair_service_phases;
create policy hair_service_phases_member_read
on public.hair_service_phases
for select
using (
  public.is_center_member(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_service_phases_manager_write on public.hair_service_phases;
create policy hair_service_phases_manager_write
on public.hair_service_phases
for all
using (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
)
with check (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_resources_member_read on public.hair_resources;
create policy hair_resources_member_read
on public.hair_resources
for select
using (
  public.is_center_member(center_id)
  and public.center_hair_module_enabled(center_id)
);

drop policy if exists hair_resources_manager_write on public.hair_resources;
create policy hair_resources_manager_write
on public.hair_resources
for all
using (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
)
with check (
  public.is_center_owner_or_manager(center_id)
  and public.center_hair_module_enabled(center_id)
);

insert into public.bookea_features (key, label, area, description, default_enabled)
values
  (
    'module_esthetique',
    'Module esthétique',
    'activite',
    'Agenda, catalogue et réglages esthétiques.',
    true
  ),
  (
    'module_coiffure',
    'Module coiffure',
    'activite',
    'Catalogue, planning et réglages coiffure.',
    false
  )
on conflict (key) do update set
  label = excluded.label,
  area = excluded.area,
  description = excluded.description,
  default_enabled = excluded.default_enabled;
