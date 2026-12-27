-- Un projet Supabase neuf n'accorde plus automatiquement SELECT/INSERT/UPDATE/DELETE.
-- Les droits ci-dessous reproduisent le socle déjà présent en production.
-- RLS continue de filtrer chaque ligne. Aucune donnée de centre n'est écrite.

grant usage on schema public to anon, authenticated, service_role;

grant select on all tables in schema public to anon;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;

grant usage, select on all sequences in schema public to anon, authenticated, service_role;

grant execute on all functions in schema public to authenticated, service_role;

alter default privileges in schema public
  grant select on tables to anon;
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated, service_role;
alter default privileges in schema public
  grant usage, select on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant execute on functions to authenticated, service_role;
