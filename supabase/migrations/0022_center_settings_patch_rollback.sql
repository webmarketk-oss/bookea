-- Retour arrière de 0022. Ne supprime aucune ligne de centres.
-- Restaure l'écriture de fiche déjà en service, sans le verrou.

drop trigger if exists protect_center_settings_replace on public.centers;
drop function if exists public.protect_center_settings_replace();
drop function if exists public.bookea_patch_center_settings(uuid, jsonb);
drop function if exists public.bookea_json_merge(jsonb, jsonb);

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

revoke all on function public.save_center_seya_settings(uuid, jsonb) from public;
grant execute on function public.save_center_seya_settings(uuid, jsonb) to service_role;
