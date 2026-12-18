-- Un enregistrement navigateur ne remplace plus tout le JSON d'un centre.
-- Seule bookea_patch_center_settings fusionne le correctif déclaré.
-- Un onglet déjà ouvert, qui envoie encore l'objet complet, est refusé.
--
-- Ne pas installer 0018, 0020 ni 0021 avec ce fichier.
-- Installer seulement une fois l'application qui appelle cette fonction publiée.
-- Avant cela, ce refus bloquerait aussi les enregistrements encore en service.

create or replace function public.bookea_json_merge(base jsonb, patch jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  result jsonb := coalesce(base, '{}'::jsonb);
  item record;
begin
  if jsonb_typeof(patch) is distinct from 'object' then
    return patch;
  end if;
  if jsonb_typeof(result) is distinct from 'object' then
    result := '{}'::jsonb;
  end if;
  for item in select key, value from jsonb_each(patch)
  loop
    if jsonb_typeof(item.value) = 'object' and jsonb_typeof(result -> item.key) = 'object' then
      result := jsonb_set(
        result,
        array[item.key],
        public.bookea_json_merge(result -> item.key, item.value),
        true
      );
    else
      result := jsonb_set(result, array[item.key], item.value, true);
    end if;
  end loop;
  return result;
end;
$$;

create or replace function public.bookea_patch_center_settings(p_center_id uuid, p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_settings jsonb;
  merged jsonb;
  old_limit text;
  new_limit text;
begin
  if p_center_id is null or p_patch is null or jsonb_typeof(p_patch) is distinct from 'object' then
    raise exception 'settings_patch_required';
  end if;
  if coalesce(auth.jwt() ->> 'role', '') is distinct from 'service_role'
     and not public.is_bookea_admin()
     and not public.is_center_owner_or_manager(p_center_id) then
    raise exception 'settings_forbidden' using errcode = '42501';
  end if;

  select settings
    into current_settings
  from public.centers
  where id = p_center_id
  for update;
  if not found then
    raise exception 'center_not_found';
  end if;
  if p_patch = '{}'::jsonb then
    return coalesce(current_settings, '{}'::jsonb);
  end if;

  merged := public.bookea_json_merge(coalesce(current_settings, '{}'::jsonb), p_patch);

  if length(btrim(coalesce(current_settings -> 'seya' ->> 'brief', ''))) > 0
     and length(btrim(coalesce(merged -> 'seya' ->> 'brief', ''))) = 0 then
    merged := jsonb_set(merged, '{seya,brief}', current_settings -> 'seya' -> 'brief', true);
  end if;
  if jsonb_typeof(current_settings -> 'seya' -> 'treatmentBriefs') = 'array'
     and jsonb_array_length(current_settings -> 'seya' -> 'treatmentBriefs') > 0
     and (
       jsonb_typeof(merged -> 'seya' -> 'treatmentBriefs') is distinct from 'array'
       or jsonb_array_length(merged -> 'seya' -> 'treatmentBriefs') = 0
     ) then
    merged := jsonb_set(
      merged,
      '{seya,treatmentBriefs}',
      current_settings -> 'seya' -> 'treatmentBriefs',
      true
    );
  end if;
  if jsonb_typeof(current_settings -> 'seya' -> 'offerMaps') = 'array'
     and jsonb_array_length(current_settings -> 'seya' -> 'offerMaps') > 0
     and (
       jsonb_typeof(merged -> 'seya' -> 'offerMaps') is distinct from 'array'
       or jsonb_array_length(merged -> 'seya' -> 'offerMaps') = 0
     ) then
    merged := jsonb_set(merged, '{seya,offerMaps}', current_settings -> 'seya' -> 'offerMaps', true);
  end if;
  if jsonb_typeof(current_settings -> 'seyaHistory') = 'array'
     and jsonb_array_length(current_settings -> 'seyaHistory') > 0
     and (
       jsonb_typeof(merged -> 'seyaHistory') is distinct from 'array'
       or jsonb_array_length(merged -> 'seyaHistory') = 0
     ) then
    merged := jsonb_set(merged, '{seyaHistory}', current_settings -> 'seyaHistory', true);
  end if;

  old_limit := current_settings -> 'seyaQuota' ->> 'conversationLimit';
  new_limit := merged -> 'seyaQuota' ->> 'conversationLimit';
  if old_limit is not null and btrim(old_limit) <> ''
     and (new_limit is null or btrim(new_limit) = '')
     and coalesce(merged -> 'seyaQuota' ->> 'explicitUnlimited', '') is distinct from 'true'
     and jsonb_typeof(current_settings -> 'seyaQuota') = 'object' then
    merged := jsonb_set(merged, '{seyaQuota}', current_settings -> 'seyaQuota', true);
  end if;
  new_limit := merged -> 'seyaQuota' ->> 'conversationLimit';
  if new_limit = '0' and old_limit is distinct from '0'
     and coalesce(merged -> 'seyaQuota' ->> 'explicitBlock', '') is distinct from 'true'
     and jsonb_typeof(current_settings -> 'seyaQuota') = 'object' then
    merged := jsonb_set(merged, '{seyaQuota}', current_settings -> 'seyaQuota', true);
  end if;
  if merged -> 'seyaQuota' ->> 'conversationLimit' = '0' then
    merged := jsonb_set(merged, '{seya,whatsappAgentEnabled}', 'false'::jsonb, true);
  end if;

  perform set_config('bookea.allow_settings_patch', '1', true);
  update public.centers
  set settings = merged,
      updated_at = now()
  where id = p_center_id;
  return merged;
end;
$$;

create or replace function public.protect_center_settings_replace()
returns trigger
language plpgsql
as $$
begin
  if new.settings is not distinct from old.settings then
    return new;
  end if;
  if current_setting('bookea.allow_settings_patch', true) = '1' then
    return new;
  end if;
  raise exception 'settings_patch_required';
end;
$$;

drop trigger if exists protect_center_settings_replace on public.centers;
create trigger protect_center_settings_replace
before update of settings on public.centers
for each row
execute function public.protect_center_settings_replace();

create or replace function public.save_center_seya_settings(p_center_id uuid, p_seya jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  next_seya jsonb;
begin
  next_seya := (coalesce(p_seya, '{}'::jsonb) - 'conversations') - 'egress';
  perform set_config('bookea.allow_settings_patch', '1', true);
  update public.centers
  set
    settings = jsonb_set(
      coalesce(settings, '{}'::jsonb) #- '{seya,conversations}',
      '{seya}',
      (coalesce(settings -> 'seya', '{}'::jsonb) - 'conversations') || next_seya,
      true
    ),
    updated_at = now()
  where id = p_center_id
  returning (settings -> 'seya') - 'conversations' into next_seya;
  if next_seya is null then
    raise exception 'center_not_found';
  end if;
  return next_seya;
end;
$$;

revoke all on function public.bookea_json_merge(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.bookea_patch_center_settings(uuid, jsonb) from public, anon;
revoke all on function public.protect_center_settings_replace() from public, anon, authenticated;
grant execute on function public.bookea_patch_center_settings(uuid, jsonb) to authenticated, service_role;
revoke all on function public.save_center_seya_settings(uuid, jsonb) from public;
grant execute on function public.save_center_seya_settings(uuid, jsonb) to service_role;
