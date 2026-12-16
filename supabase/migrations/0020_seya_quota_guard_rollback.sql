-- Retour arrière : retrouve la fonction actuellement en production.
-- Aucune ligne de centre n'est réécrite. Seule la fonction du trigger change.
-- Après ce script, un plafond vide plus récent que l'ancien peut à nouveau
-- devenir illimité, et un plafond à zéro peut à nouveau couper WhatsApp.

create or replace function public.protect_seya_block()
returns trigger
language plpgsql
set search_path = public
as $protect$
declare
  old_limit text;
  new_limit text;
  old_updated text;
  new_updated text;
begin
  if tg_op <> 'UPDATE'
     or new.settings is null
     or jsonb_typeof(new.settings) <> 'object' then
    return new;
  end if;

  if old.settings is not null and jsonb_typeof(old.settings) = 'object' then
    old_limit := old.settings #>> '{seyaQuota,conversationLimit}';
    old_updated := coalesce(old.settings #>> '{seyaQuota,updatedAt}', '');
  end if;
  new_limit := new.settings #>> '{seyaQuota,conversationLimit}';
  new_updated := coalesce(new.settings #>> '{seyaQuota,updatedAt}', '');

  if old_limit is not null
     and old_limit <> ''
     and (new_limit is null or new_limit = '')
     and new_updated <= old_updated
     and old.settings ? 'seyaQuota' then
    new.settings := jsonb_set(
      new.settings,
      '{seyaQuota}',
      old.settings->'seyaQuota',
      true
    );
  end if;

  if coalesce(new.settings #>> '{seyaQuota,conversationLimit}', '') = '0'
     and coalesce(new.settings #>> '{seya,whatsappAgentEnabled}', '')
         is distinct from 'false' then
    new.settings := jsonb_set(
      new.settings,
      '{seya,whatsappAgentEnabled}',
      'false'::jsonb,
      true
    );
  end if;

  return new;
end;
$protect$;

drop trigger if exists protect_seya_block on public.centers;
create trigger protect_seya_block
before update of settings on public.centers
for each row
execute function public.protect_seya_block();
