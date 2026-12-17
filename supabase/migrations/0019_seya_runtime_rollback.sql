-- Retour arrière de 0019_seya_runtime.sql.
-- À lancer dans l'éditeur SQL Supabase, ou en psql sur le pooler de session
-- aws-0-eu-central-1.pooler.supabase.com, port 5432.
-- Ne pas utiliser le pooler de transaction, port 6543.
--
-- Ce script refuse de s'exécuter tant qu'un message WhatsApp n'est pas terminé.
-- Un message en attente, en cours, en échec, ou dont le contenu est encore présent,
-- bloque la suppression. Il faut d'abord l'exporter :
--   pg_dump --host=aws-0-eu-central-1.pooler.supabase.com --port=5432
--     --username=postgres.bthsolaikixpzoglnbht --dbname=postgres
--     --table=public.seya_runtime_locks --table=public.seya_inbound_queue
--     --file=seya-runtime-backup.sql
-- Les conversations, les reçus et les réglages des centres ne sont pas touchés.
-- Sans ces tables, le verrou et la file restent inactifs et le parcours actuel continue.
-- Si les tables n'existent pas encore, les deux suppressions ci-dessous ne font rien.

do $guard$
begin
  if to_regclass('public.seya_inbound_queue') is not null
     and exists (
       select 1
       from public.seya_inbound_queue
       where status is distinct from 'done'
          or payload is distinct from '{}'::jsonb
     ) then
    raise exception 'Des messages WhatsApp sont encore dans la file. Exportez seya_inbound_queue avant le retour arrière.';
  end if;
end
$guard$;

drop table if exists public.seya_inbound_queue;
drop table if exists public.seya_runtime_locks;
