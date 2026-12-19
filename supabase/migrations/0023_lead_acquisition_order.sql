-- Classe la page Prospects du plus récent au plus ancien selon created_at.
-- Une relance, un commentaire ou un changement de statut ne déplace plus la fiche.
-- Aucune date ni aucune fiche prospect n'est réécrite.

create or replace function public.bookea_lead_page(
  p_center_id uuid,
  p_offset integer,
  p_limit integer,
  p_statuses text[],
  p_imported boolean,
  p_created_from date,
  p_created_to date,
  p_rdv_from date,
  p_rdv_to date,
  p_today date,
  p_timezone text,
  p_sort text
)
returns table(id uuid, total bigint)
language sql
stable
security invoker
set search_path = public
as $$
  with zone as (
    select public.bookea_safe_zone(p_timezone) as name
  ),
  rdv_taken as (
    select t.lead_id, t.taken_on
    from public.bookea_rdv_taken(p_center_id, (select name from zone)) t
  ),
  visible as (
    select
      l.id,
      l.status,
      l.created_at,
      l.last_activity_at,
      l.recall_date,
      (l.created_at at time zone (select name from zone))::date as created_day,
      coalesce((
        select e.to_value
        from public.lead_events e
        where e.lead_id = l.id
          and e.center_id = l.center_id
          and e.event_type = 'import_origin'
        order by e.created_at desc
        limit 1
      ), '') = 'import' as imported
    from public.leads l
    where l.center_id = p_center_id
  ),
  filtered as (
    select *
    from visible v
    where (p_statuses is null or v.status = any(p_statuses))
      and (p_imported is null or v.imported = p_imported)
      and (p_created_from is null or v.created_day >= p_created_from)
      and (p_created_to is null or v.created_day <= p_created_to)
      and (
        p_rdv_from is null or exists (
          select 1
          from rdv_taken t
          where t.lead_id = v.id
            and t.taken_on between p_rdv_from and coalesce(p_rdv_to, p_rdv_from)
        )
      )
  )
  select f.id, count(*) over() as total
  from filtered f
  order by
    case when p_sort = 'updated' then f.last_activity_at else f.created_at end desc nulls last,
    f.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

revoke all on function public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text) from public;
grant execute on function public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
