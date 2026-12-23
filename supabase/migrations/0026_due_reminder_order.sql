-- Relances dues ou en retard en tête de la liste Prospects, avant la pagination.
-- Les statuts clos restent à leur place. Aucune fiche, date ou source historique n'est réécrite.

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
    case
      when f.recall_date is not null
        and f.recall_date <= p_today
        and coalesce(f.status, '') not in (
          'Pas intéressé',
          'Prospect perdu',
          'Intraitable',
          'Numéro invalide',
          'Doublon',
          'Hors zone',
          'Contre-indications',
          'No show'
        )
      then 0
      else 1
    end,
    case
      when f.recall_date is not null
        and f.recall_date <= p_today
        and coalesce(f.status, '') not in (
          'Pas intéressé',
          'Prospect perdu',
          'Intraitable',
          'Numéro invalide',
          'Doublon',
          'Hors zone',
          'Contre-indications',
          'No show'
        )
      then f.recall_date
    end asc nulls last,
    case when p_sort = 'updated' then f.last_activity_at else f.created_at end desc nulls last,
    f.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

revoke all on function public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text) from public;
grant execute on function public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text) to authenticated, service_role;

create or replace function public.bookea_lead_search(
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
  p_sort text,
  p_search text,
  p_sources text[],
  p_campaigns text[],
  p_commercials text[],
  p_updated_from date,
  p_updated_to date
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
  commercial as (
    select distinct on (e.lead_id)
      e.lead_id,
      nullif(trim(e.to_value), '') as name
    from public.lead_events e
    where e.center_id = p_center_id
      and e.event_type = 'commercial'
    order by e.lead_id, e.created_at desc
  ),
  offers as (
    select
      e.lead_id,
      array_agg(e.to_value order by e.created_at, e.id) as treatments,
      array_agg(e.from_value order by e.created_at, e.id) as campaigns
    from public.lead_events e
    where e.center_id = p_center_id
      and e.event_type = 'offer'
    group by e.lead_id
  ),
  visible as (
    select
      l.id,
      l.status,
      l.created_at,
      l.updated_at,
      l.last_activity_at,
      l.recall_date,
      (l.created_at at time zone (select name from zone))::date as created_day,
      (l.updated_at at time zone 'UTC')::date as updated_day,
      coalesce((
        select e.to_value
        from public.lead_events e
        where e.lead_id = l.id
          and e.center_id = l.center_id
          and e.event_type = 'import_origin'
        order by e.created_at desc
        limit 1
      ), '') = 'import' as imported,
      public.bookea_fold(coalesce(cl.first_name, '') || ' ' || coalesce(cl.last_name, '')) as person,
      public.bookea_fold(coalesce(cl.last_name, '') || ' ' || coalesce(cl.first_name, '')) as reverse_name,
      regexp_replace(coalesce(cl.phone, ''), '\D', '', 'g') as phone_digits,
      lower(coalesce(cl.email, '')) as email,
      public.bookea_crm_source(ls.name) as source,
      case
        when labels.joined_campaign <> '' then labels.joined_campaign
        else btrim(coalesce(ca.name, ''))
      end as campaign,
      public.bookea_care_label(
        public.bookea_crm_source(ls.name),
        case
          when labels.joined_treatment <> '' then labels.joined_treatment
          when btrim(coalesce(sv.name, '')) <> '' then btrim(sv.name)
          else 'Soin à préciser'
        end
      ) as treatment,
      coalesce(cm.name, nullif(trim(pr.full_name), ''), 'Équipe') as commercial
    from public.leads l
    left join public.clients cl on cl.id = l.client_id
    left join public.lead_sources ls on ls.id = l.source_id
    left join public.campaigns ca on ca.id = l.campaign_id
    left join public.services sv on sv.id = l.service_id
    left join public.profiles pr on pr.id = l.assigned_to_profile_id
    left join commercial cm on cm.lead_id = l.id
    left join offers o on o.lead_id = l.id
    cross join lateral (
      select
        public.bookea_join_labels(array[
          ca.name,
          public.bookea_join_labels(coalesce(o.campaigns, array[]::text[]))
        ]) as joined_campaign,
        public.bookea_join_labels(array[
          sv.name,
          public.bookea_join_labels(coalesce(o.treatments, array[]::text[]))
        ]) as joined_treatment
    ) labels
    where l.center_id = p_center_id
  ),
  filtered as (
    select *
    from visible v
    where (p_statuses is null or v.status = any(p_statuses))
      and (p_imported is null or v.imported = p_imported)
      and (p_created_from is null or v.created_day >= p_created_from)
      and (p_created_to is null or v.created_day <= p_created_to)
      and (p_updated_from is null or v.updated_day >= p_updated_from)
      and (p_updated_to is null or v.updated_day <= p_updated_to)
      and (p_sources is null or v.source = any(p_sources))
      and (p_campaigns is null or v.campaign = any(p_campaigns))
      and (p_commercials is null or v.commercial = any(p_commercials))
      and (
        p_rdv_from is null or exists (
          select 1 from rdv_taken t
          where t.lead_id = v.id
            and t.taken_on between p_rdv_from and coalesce(p_rdv_to, p_rdv_from)
        )
      )
      and (
        nullif(trim(coalesce(p_search, '')), '') is null
        or public.bookea_person_hit(v.person, v.reverse_name, p_search)
        or v.email like '%' || replace(replace(replace(lower(trim(p_search)), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\'
        or lower(v.treatment) like '%' || replace(replace(replace(lower(trim(p_search)), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%' escape E'\\'
        or public.bookea_phone_hit(v.phone_digits, p_search)
      )
  )
  select f.id, count(*) over() as total
  from filtered f
  order by
    case
      when f.recall_date is not null
        and f.recall_date <= p_today
        and coalesce(f.status, '') not in (
          'Pas intéressé',
          'Prospect perdu',
          'Intraitable',
          'Numéro invalide',
          'Doublon',
          'Hors zone',
          'Contre-indications',
          'No show'
        )
      then 0
      else 1
    end,
    case
      when f.recall_date is not null
        and f.recall_date <= p_today
        and coalesce(f.status, '') not in (
          'Pas intéressé',
          'Prospect perdu',
          'Intraitable',
          'Numéro invalide',
          'Doublon',
          'Hors zone',
          'Contre-indications',
          'No show'
        )
      then f.recall_date
    end asc nulls last,
    case when p_sort = 'updated' then f.last_activity_at else f.created_at end desc nulls last,
    f.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

revoke all on function public.bookea_lead_search(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text, text, text[], text[], text[], date, date) from public;
grant execute on function public.bookea_lead_search(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text, text, text[], text[], text[], date, date) to authenticated, service_role;
