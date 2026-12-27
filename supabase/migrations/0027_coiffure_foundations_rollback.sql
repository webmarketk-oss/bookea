-- Retour arrière des fondations coiffure.
-- Éteindre d’abord hair_module_enabled. Ne pas restaurer centers.settings.

drop policy if exists hair_resources_manager_write on public.hair_resources;
drop policy if exists hair_resources_member_read on public.hair_resources;
drop policy if exists hair_service_phases_manager_write on public.hair_service_phases;
drop policy if exists hair_service_phases_member_read on public.hair_service_phases;
drop policy if exists hair_services_manager_write on public.hair_services;
drop policy if exists hair_services_member_read on public.hair_services;
drop policy if exists hair_settings_manager_write on public.hair_settings;
drop policy if exists hair_settings_member_read on public.hair_settings;

drop trigger if exists set_hair_resources_updated_at on public.hair_resources;
drop trigger if exists set_hair_service_phases_updated_at on public.hair_service_phases;
drop trigger if exists set_hair_services_updated_at on public.hair_services;
drop trigger if exists set_hair_settings_updated_at on public.hair_settings;

drop table if exists public.hair_service_phases;
drop table if exists public.hair_resources;
drop table if exists public.hair_services;
drop table if exists public.hair_settings;

drop function if exists public.center_hair_module_enabled(uuid);
drop function if exists public.center_aesthetic_module_enabled(uuid);

alter table public.centers
  drop constraint if exists centers_at_least_one_module_check;
alter table public.centers
  drop constraint if exists centers_activity_profile_check;

alter table public.centers
  drop column if exists hair_module_enabled,
  drop column if exists aesthetic_module_enabled,
  drop column if exists activity_profile;

delete from public.bookea_features
where key in ('module_esthetique', 'module_coiffure');
