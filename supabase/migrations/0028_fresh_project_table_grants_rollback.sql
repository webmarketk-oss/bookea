-- Retour arrière des droits de projet neuf. Ne pas exécuter en production.

alter default privileges in schema public
  revoke select on tables from anon;
alter default privileges in schema public
  revoke select, insert, update, delete on tables from authenticated, service_role;
alter default privileges in schema public
  revoke usage, select on sequences from anon, authenticated, service_role;
alter default privileges in schema public
  revoke execute on functions from authenticated, service_role;
