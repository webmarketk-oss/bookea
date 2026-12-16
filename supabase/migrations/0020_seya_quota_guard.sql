-- Garde un plafond déjà enregistré lorsqu'un enregistrement l'efface
-- ou le remplace par zéro sans autorisation explicite.
--
-- Ce script ne contient aucun UPDATE. Il ne relit pas les centres.
-- Il ne change pas WhatsApp, les relances, ni les drapeaux de surveillance.
-- Les plafonds déjà en base restent tels quels jusqu'au prochain
-- enregistrement des réglages d'un centre.
--
-- Une autorisation explicite est respectée :
--   seyaQuota.explicitUnlimited = true autorise un plafond vide ;
--   seyaQuota.explicitBlock = true autorise le passage à zéro.
-- Un nombre positif enregistré volontairement est également conservé.
--
-- Ne pas l'installer avant le 19 décembre 2026 à 10:00, heure de Paris.
-- Le retour arrière est 0020_seya_quota_guard_rollback.sql.

create or replace function public.protect_seya_block()
returns trigger
language plpgsql
set search_path = public
as $protect$
declare
  old_value jsonb;
  new_value jsonb;
  old_text text;
  new_text text;
  explicit_unlimited text;
  explicit_block text;
begin
  if tg_op <> 'UPDATE'
     or new.settings is null
     or jsonb_typeof(new.settings) <> 'object' then
    return new;
  end if;

  if old.settings is not null and jsonb_typeof(old.settings) = 'object' then
    old_value := old.settings #> '{seyaQuota,conversationLimit}';
  end if;
  new_value := new.settings #> '{seyaQuota,conversationLimit}';
  old_text := old_value #>> '{}';
  new_text := new_value #>> '{}';
  explicit_unlimited := lower(coalesce(new.settings #>> '{seyaQuota,explicitUnlimited}', ''));
  explicit_block := lower(coalesce(new.settings #>> '{seyaQuota,explicitBlock}', ''));

  if old_value is not null
     and jsonb_typeof(old_value) <> 'null'
     and coalesce(old_text, '') <> ''
     and (
       new_value is null
       or jsonb_typeof(new_value) = 'null'
       or coalesce(new_text, '') = ''
     )
     and explicit_unlimited is distinct from 'true' then
    if jsonb_typeof(new.settings->'seyaQuota') is distinct from 'object' then
      new.settings := jsonb_set(new.settings, '{seyaQuota}', '{}'::jsonb, true);
    end if;
    new.settings := jsonb_set(
      new.settings,
      '{seyaQuota,conversationLimit}',
      old_value,
      true
    );
    new_value := old_value;
    new_text := old_text;
  end if;

  if new_text = '0'
     and coalesce(old_text, '') is distinct from '0'
     and explicit_block is distinct from 'true' then
    if old_value is null
       or jsonb_typeof(old_value) = 'null'
       or coalesce(old_text, '') = '' then
      new.settings := new.settings #- '{seyaQuota,conversationLimit}';
    else
      if jsonb_typeof(new.settings->'seyaQuota') is distinct from 'object' then
        new.settings := jsonb_set(new.settings, '{seyaQuota}', '{}'::jsonb, true);
      end if;
      new.settings := jsonb_set(
        new.settings,
        '{seyaQuota,conversationLimit}',
        old_value,
        true
      );
    end if;
  end if;

  return new;
end;
$protect$;

drop trigger if exists protect_seya_block on public.centers;
create trigger protect_seya_block
before update of settings on public.centers
for each row
execute function public.protect_seya_block();
