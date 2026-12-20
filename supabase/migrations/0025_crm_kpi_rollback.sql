-- Retour arrière de 0025 : retire uniquement l'agrégation KPI.
-- Aucune fiche, date, réglage ou autre fonction n'est modifié.

drop function if exists public.bookea_crm_kpi(uuid, date, text, date, date, boolean);
drop function if exists public.bookea_kpi_arrow_target(text);
drop function if exists public.bookea_kpi_activity_text(text, text, text, text);
drop function if exists public.bookea_kpi_axis(text, text);
drop function if exists public.bookea_kpi_axis_one(text);
drop function if exists public.bookea_kpi_norm_status(text);
drop function if exists public.bookea_kpi_identity(text);

notify pgrst, 'reload schema';
