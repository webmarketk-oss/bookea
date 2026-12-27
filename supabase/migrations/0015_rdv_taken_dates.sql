-- Cartes « RDV pris » : même ensemble de dates que l'écran CRM d'avant l'optimisation.
-- 1. Passage vers RDV pris, RDV confirmé ou un acompte, depuis un autre statut.
-- 2. Date de création du rendez-vous rattaché à la fiche.
-- 3. S'il n'y a ni l'un ni l'autre : premier devis, vendu, annulation ou no-show.
-- Aucun centre n'est allumé ici. Aucune conversation n'est modifiée.
-- Pour revenir aux cartes précédentes : réappliquer les deux fonctions de 0011.

create or replace function public.bookea_rdv_taken(p_center_id uuid, p_zone text)
returns table(lead_id uuid, taken_on date)
language sql
stable
security invoker
set search_path = public
as $$
  with zone as (
    select public.bookea_safe_zone(p_zone) as name
  ),
  campaign as (
    select
      l.id,
      l.status,
      l.created_at,
      l.updated_at,
      l.last_activity_at
    from public.leads l
    where l.center_id = p_center_id
      and coalesce((
        select e.to_value
        from public.lead_events e
        where e.lead_id = l.id
          and e.center_id = l.center_id
          and e.event_type = 'import_origin'
        order by e.created_at desc
        limit 1
      ), '') <> 'import'
  ),
  client_owners as (
    select l.client_id, (array_agg(l.id))[1] as lead_id
    from public.leads l
    where l.center_id = p_center_id
      and l.client_id is not null
    group by l.client_id
    having count(*) = 1
  ),
  events as (
    select
      e.lead_id,
      (e.created_at at time zone (select name from zone))::date as taken_on
    from public.lead_events e
    join campaign c on c.id = e.lead_id
    where e.center_id = p_center_id
      and e.event_type not in (
        'comment', 'commentaire', 'note', 'notes',
        'acompte_relance', 'acompte_suivi', 'rdv_date'
      )
      and (
        (
          e.event_type = 'status'
          and e.to_value in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
          and coalesce(e.from_value, '') not in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
        )
        or coalesce(e.note, '') ~* 'réservation publique confirmée|rdv posé dans l''agenda'
      )
  ),
  appointments_owned as (
    select
      coalesce(a.lead_id, o.lead_id) as lead_id,
      (a.created_at at time zone (select name from zone))::date as taken_on
    from public.appointments a
    left join client_owners o
      on a.lead_id is null
     and o.client_id = a.client_id
    where a.center_id = p_center_id
      and a.created_at is not null
      and coalesce(a.notes, '') !~ '\[kind:(Pause|Formation|Indisponible)\]'
  ),
  signals as (
    select e.lead_id, e.taken_on
    from events e
    where e.taken_on is not null
    union
    select a.lead_id, a.taken_on
    from appointments_owned a
    join campaign c on c.id = a.lead_id
    where a.taken_on is not null
  ),
  fallback as (
    select
      c.id as lead_id,
      coalesce(
        (
          select min((e.created_at at time zone (select name from zone))::date)
          from public.lead_events e
          where e.lead_id = c.id
            and e.center_id = p_center_id
            and e.event_type = 'status'
            and e.to_value in ('Devis', 'Vendu', 'Client converti', 'No show', 'Annulation')
        ),
        case
          when c.status in ('Devis', 'Vendu', 'Client converti', 'No show', 'Annulation') then coalesce(
            (c.last_activity_at at time zone (select name from zone))::date,
            (c.updated_at at time zone (select name from zone))::date,
            (c.created_at at time zone (select name from zone))::date
          )
          when c.status in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
            then (c.created_at at time zone (select name from zone))::date
        end
      ) as taken_on
    from campaign c
    where not exists (select 1 from signals s where s.lead_id = c.id)
  )
  select s.lead_id, s.taken_on from signals s
  union
  select f.lead_id, f.taken_on from fallback f where f.taken_on is not null;
$$;

revoke all on function public.bookea_rdv_taken(uuid, text) from public;
grant execute on function public.bookea_rdv_taken(uuid, text) to authenticated, service_role;

create or replace function public.bookea_center_stats(
  p_center_id uuid,
  p_today date,
  p_timezone text
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with zone as (
    select public.bookea_safe_zone(p_timezone) as name
  ),
  bounds as (
    select
      p_today as today,
      (p_today - 1) as yesterday,
      (p_today - 6) as week_start,
      date_trunc('month', p_today::timestamp)::date as month_start,
      (date_trunc('month', p_today::timestamp) + interval '1 month' - interval '1 day')::date as month_end,
      (date_trunc('month', p_today::timestamp) - interval '2 months')::date as three_month_start
  ),
  lead_rows as (
    select
      l.id,
      l.status,
      coalesce(l.amount_cure_ttc, 0) as amount,
      l.recall_date,
      (l.created_at at time zone (select name from zone))::date as created_day,
      coalesce(nullif(trim(ls.name), ''), 'Organique') as raw_source,
      coalesce(nullif(trim(ca.name), ''), '') as campaign,
      coalesce(nullif(trim(sv.name), ''), 'Soin à préciser') as service,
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
    left join public.lead_sources ls on ls.id = l.source_id
    left join public.campaigns ca on ca.id = l.campaign_id
    left join public.services sv on sv.id = l.service_id
    where l.center_id = p_center_id
  ),
  campaign as (
    select * from lead_rows where not imported
  ),
  rdv_taken as (
    select t.lead_id, t.taken_on
    from public.bookea_rdv_taken(p_center_id, (select name from zone)) t
  ),
  source_label as (
    select
      c.*,
      case
        when c.raw_source ilike '%facebook%' then 'Facebook'
        when c.raw_source ilike '%instagram%' then 'Instagram'
        when c.raw_source ilike '%google%' then 'Google'
        when c.raw_source ilike '%site%' then 'Site Web'
        when c.raw_source ilike '%organique%' then 'Organique'
        else c.raw_source
      end as source
    from campaign c
  )
  select jsonb_build_object(
    'leadCount', (select count(*) from campaign),
    'booked', (select count(*) from campaign where status in (
      'RDV programmé','RDV pris','RDV fixé','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte validé','Acompte en attente','Vendu','Client','Client converti'
    )),
    'sold', (select count(*) from campaign where status in ('Vendu','Client','Client converti')),
    'red', (select count(*) from campaign where status in (
      'Perdu','Prospect perdu','Numéro invalide','Doublon','Hors zone','No show','Annulation'
    )),
    'revenue', (select coalesce(sum(amount), 0) from campaign),
    'importedCount', (select count(*) from lead_rows where imported),
    'importedBooked', (select count(*) from lead_rows where imported and status in (
      'RDV programmé','RDV pris','RDV fixé','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte validé','Acompte en attente','Vendu','Client','Client converti'
    )),
    'reminderCount', (select count(*) from campaign where recall_date = (select today from bounds)),
    'depositCount', (select count(*) from lead_rows where status in ('Acompte envoyé','Acompte en attente','Acompte reçu')),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object(
        'label', source, 'count', n, 'sold', sold, 'devis', devis, 'revenue', revenue
      ) order by n desc)
      from (
        select source, count(*) as n,
          count(*) filter (where status in ('Vendu','Client','Client converti')) as sold,
          count(*) filter (where status = 'Devis') as devis,
          coalesce(sum(amount), 0) as revenue
        from source_label
        group by source
      ) grouped
    ), '[]'::jsonb),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_object(
        'label', campaign, 'count', n, 'sold', sold, 'devis', devis, 'revenue', revenue
      ) order by n desc)
      from (
        select campaign, count(*) as n,
          count(*) filter (where status in ('Vendu','Client','Client converti')) as sold,
          count(*) filter (where status = 'Devis') as devis,
          coalesce(sum(amount), 0) as revenue
        from campaign
        group by campaign
      ) grouped
    ), '[]'::jsonb),
    'services', coalesce((
      select jsonb_agg(jsonb_build_object('name', service, 'revenue', revenue) order by revenue desc)
      from (
        select service, coalesce(sum(amount), 0) as revenue
        from campaign
        group by service
      ) grouped
    ), '[]'::jsonb),
    'cards', jsonb_build_object(
      'acquiredToday', (select count(*) from campaign where created_day = (select today from bounds)),
      'acquiredYesterday', (select count(*) from campaign where created_day = (select yesterday from bounds)),
      'acquired7d', (select count(*) from campaign where created_day between (select week_start from bounds) and (select today from bounds)),
      'acquiredMonth', (select count(*) from campaign where created_day >= (select month_start from bounds)),
      'rdvToday', (
        select count(distinct t.lead_id)
        from rdv_taken t
        where t.taken_on = (select today from bounds)
      ),
      'rdvYesterday', (
        select count(distinct t.lead_id)
        from rdv_taken t
        where t.taken_on = (select yesterday from bounds)
      ),
      'rdv7d', (
        select count(distinct t.lead_id)
        from rdv_taken t
        where t.taken_on between (select week_start from bounds) and (select today from bounds)
      ),
      'rdvMonth', (
        select count(distinct t.lead_id)
        from rdv_taken t
        where t.taken_on between (select month_start from bounds) and (select month_end from bounds)
      ),
      'acomptePending', (select count(*) from campaign where status in ('Acompte envoyé','Acompte en attente')),
      'statusNouveau', (select count(*) from campaign where status = 'Nouveau'),
      'followUp3m', (select count(*) from campaign where created_day >= (select three_month_start from bounds) and status in (
        'Nouveau','Apl en abs','Appel 1','Appel 2','Appel 3','Appel 4','Appel 5','Appel 6','Appel 7','Appel 8','Appel 9','Appel 10','Appel 11','Appel 12','Appel 12+','Appel fixe','SMS envoyé','Mail envoyé','Message vocal envoyé','Message vocal','Msg vocal laissé + SMS envoyé','À relancer'
      )),
      'willReturn3m', (select count(*) from campaign where status = 'Reviendra vers nous' and created_day >= (select three_month_start from bounds)),
      'acompteReceivedToday', (
        select count(distinct c.id)
        from campaign c
        left join public.lead_events e
          on e.lead_id = c.id
         and e.center_id = p_center_id
         and e.event_type = 'status'
         and e.to_value = 'Acompte reçu'
         and (e.created_at at time zone (select name from zone))::date = (select today from bounds)
        where e.id is not null
           or (c.status = 'Acompte reçu' and c.created_day = (select today from bounds))
      ),
      'lost3m', (select count(*) from campaign where created_day >= (select three_month_start from bounds) and status in (
        'Pas intéressé','Prospect perdu','Intraitable','Numéro invalide','Doublon','Hors zone','Contre-indications','No show','Annulation'
      ))
    )
  );
$$;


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
       and f.status not in (
         'Pas intéressé','Prospect perdu','Intraitable','Numéro invalide','Doublon','Hors zone','Contre-indications','No show'
       )
      then 0 else 1
    end,
    case
      when f.recall_date is not null and f.recall_date = p_today then 0 else 1
    end,
    f.recall_date desc nulls last,
    case when p_sort = 'updated' then f.last_activity_at else f.created_at end desc nulls last,
    f.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

