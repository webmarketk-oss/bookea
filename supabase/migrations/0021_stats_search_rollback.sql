-- Retour arrière de 0021. Ne supprime que les fonctions de ce fichier.
-- bookea_safe_zone et bookea_rdv_taken restent en place.
-- bookea_center_stats retrouve les libellés d'avant 0021.
-- Aucune ligne n'est réécrite. À n'exécuter que si 0021 a vraiment été installé
-- et qu'une annulation est explicitement demandée.

drop function if exists public.bookea_lead_search(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text, text, text[], text[], text[], date, date);
drop function if exists public.bookea_practitioner_stats(uuid, text);
drop function if exists public.bookea_center_head(uuid);
drop function if exists public.bookea_person_hit(text, text, text);
drop function if exists public.bookea_phone_hit(text, text);
drop function if exists public.bookea_fold(text);
drop function if exists public.bookea_care_label(text, text);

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

drop function if exists public.bookea_join_labels(text[]);
drop function if exists public.bookea_crm_source(text);
drop function if exists public.bookea_label_key(text);

notify pgrst, 'reload schema';
