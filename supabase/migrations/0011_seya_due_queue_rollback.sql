-- Retour arrière de 0011.
-- 1. Couper les pilotes tout de suite. L'ancien cron, l'ancienne boîte,
--    l'ancien CRM et les anciennes statistiques reprennent au prochain appel.
-- 2. Les conversations et la colonne data ne sont pas supprimées.
-- 3. Ne lancer le drop des colonnes qu'une fois les interrupteurs retirés.
-- 4. La table seya_outbound_receipts reste. La supprimer ferait renvoyer
--    un WhatsApp déjà accepté si la conversation n'avait pas encore été écrite.
--    scripts/seya-outbound-receipts-drop.sql ne s'exécute qu'après le contrôle.

update public.centers
set settings = settings #- '{seya,egress}'
where settings #> '{seya,egress}' is not null;

drop function if exists public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text);
drop function if exists public.bookea_center_stats(uuid, date, text);
drop function if exists public.bookea_safe_zone(text);

alter table public.seya_conversations
  drop column if exists welcome_due_at,
  drop column if exists relance_due_at,
  drop column if exists started_at,
  drop column if exists claimed_until,
  drop column if exists list_view,
  drop column if exists schedule_checked_at;

drop table if exists public.seya_job_metrics;
drop table if exists public.seya_slot_claims;
