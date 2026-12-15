-- Surveillance 7 jours, sans texte de message, sans nom, sans téléphone.
-- Egress facturé : graphique Supabase et durée des fonctions Vercel.
-- Ici : volume lu par le cron, erreurs, et poids des tables.

-- path = alert : un envoi a échoué ou un pilote a été refusé. Les autres lignes sont le volume lu.
select path,
       date_trunc('day', started_at) as day,
       sum(rows_read) as rows_read,
       sum(sent) as sent,
       sum(failed) as failed
from public.seya_job_metrics
where started_at > now() - interval '7 days'
group by 1, 2
order by 2, 1;

-- Cette requête attend la migration. Avant elle, la table n'existe pas.
select status, count(*) as receipts
from public.seya_outbound_receipts
group by 1
order by 1;

select relname,
       pg_total_relation_size(relid) as bytes,
       n_live_tup
from pg_stat_user_tables
where relname in (
  'seya_conversations',
  'seya_conversation_backfills',
  'seya_outbound_receipts',
  'centers',
  'leads'
)
order by bytes desc;
