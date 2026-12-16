-- Retour arrière de 0019_seya_runtime.sql.
-- À lancer dans l'éditeur SQL Supabase, ou en psql sur le pooler de session
-- aws-0-eu-central-1.pooler.supabase.com, port 5432.
-- Ne pas utiliser le pooler de transaction, port 6543.
--
-- Avant la première installation, les deux tables n'existent pas.
-- Vérifier :
--   select to_regclass('public.seya_runtime_locks') as locks,
--          to_regclass('public.seya_inbound_queue') as queue;
-- Si le résultat est null, null, il n'y a aucune ligne à sauvegarder.
-- Si des lignes existent déjà, exporter seulement ces deux tables avant ce script :
--   pg_dump --host=aws-0-eu-central-1.pooler.supabase.com --port=5432
--     --username=postgres.bthsolaikixpzoglnbht --dbname=postgres
--     --table=public.seya_runtime_locks --table=public.seya_inbound_queue
--     --file=seya-runtime-backup.sql
--
-- Ce script n'efface aucune conversation, aucun reçu et aucun réglage de centre.
-- Sans ces tables, le verrou et la file restent inactifs et le parcours actuel continue.

drop table if exists public.seya_inbound_queue;
drop table if exists public.seya_runtime_locks;
