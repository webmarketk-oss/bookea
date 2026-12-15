-- File d'échéance Seya, aperçu de boîte, compteurs CRM et statistiques.
--
-- AVANT DE L'APPLIQUER EN PRODUCTION :
-- 1. Sauvegarde hors du dépôt (les messages ne doivent pas être commités) :
--    pg_dump --data-only --table=public.seya_conversations --table=public.seya_conversation_backfills --table=public.centers
-- 2. Cette migration n'efface aucune conversation et ne touche pas la colonne data.
--    ADD COLUMN sans valeur par défaut ne fait qu'un verrou bref de catalogue.
--    Les index ne sont pas dans ce fichier : les construire ici
--    bloquerait les écritures le temps d'un parcours de seya_conversations.
--    Les créer ensuite, un par un, avec scripts/seya-due-queue-indexes.sql.
-- 3. Elle n'allume rien. Le code continue l'ancien chemin tant que
--    centers.settings.seya.egress n'est pas posé, et refuse plus de deux centres par axe.
-- 4. Retour immédiat, sans supprimer les colonnes :
--    update public.centers set settings = settings #- '{seya,egress}'
--    where settings #> '{seya,egress}' is not null;
--    Le cron suivant reprend l'ancien parcours.
-- 5. Retrait complet : 0011_seya_due_queue_rollback.sql
-- 6. Ne pas réduire le compute Large pendant les 7 jours de surveillance.
--
-- Comparer ensuite, sans lire les messages :
-- select path, date_trunc('day', started_at) as day,
--        sum(rows_read) as rows_read, sum(sent) as sent, sum(failed) as failed
-- from public.seya_job_metrics
-- where started_at > now() - interval '7 days'
-- group by 1, 2
-- order by 2, 1;

alter table public.seya_conversations
  add column if not exists welcome_due_at timestamptz,
  add column if not exists relance_due_at timestamptz,
  add column if not exists started_at timestamptz,
  add column if not exists claimed_until timestamptz,
  add column if not exists list_view jsonb,
  add column if not exists schedule_checked_at timestamptz;

create table if not exists public.seya_job_metrics (
  id bigint generated always as identity primary key,
  job text not null,
  path text not null default 'legacy',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  centers integer,
  rows_read integer,
  bytes_read integer,
  sent integer,
  failed integer,
  note text
);
alter table public.seya_job_metrics enable row level security;

create table if not exists public.seya_slot_claims (
  center_id uuid not null,
  room_key text not null,
  appointment_date date not null,
  starts_at text not null,
  claimed_until timestamptz not null,
  primary key (center_id, room_key, appointment_date, starts_at)
);
alter table public.seya_slot_claims enable row level security;

create table if not exists public.seya_outbound_receipts (
  center_id uuid not null,
  dedupe_key text not null,
  purpose text not null,
  status text not null,
  attempts integer not null default 1,
  provider_id text,
  started_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (center_id, dedupe_key)
);
alter table public.seya_outbound_receipts enable row level security;
revoke all on table public.seya_outbound_receipts from public, anon, authenticated;
grant select, insert, update on table public.seya_outbound_receipts to service_role;

create or replace function public.bookea_safe_zone(p_timezone text)
returns text
language sql
immutable
as $$
  select case when p_timezone = 'Indian/Reunion' then 'Indian/Reunion' else 'Europe/Paris' end;
$$;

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
        select count(distinct e.lead_id)
        from public.lead_events e
        join campaign c on c.id = e.lead_id
        where e.center_id = p_center_id
          and (e.created_at at time zone (select name from zone))::date = (select today from bounds)
          and (
            (e.event_type = 'status' and e.to_value in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente')
              and coalesce(e.from_value, '') not in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente'))
            or coalesce(e.note, '') ~* 'réservation publique confirmée|rdv posé dans l''agenda'
          )
      ),
      'rdvYesterday', (
        select count(distinct e.lead_id)
        from public.lead_events e
        join campaign c on c.id = e.lead_id
        where e.center_id = p_center_id
          and (e.created_at at time zone (select name from zone))::date = (select yesterday from bounds)
          and (
            (e.event_type = 'status' and e.to_value in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente')
              and coalesce(e.from_value, '') not in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente'))
            or coalesce(e.note, '') ~* 'réservation publique confirmée|rdv posé dans l''agenda'
          )
      ),
      'rdv7d', (
        select count(distinct e.lead_id)
        from public.lead_events e
        join campaign c on c.id = e.lead_id
        where e.center_id = p_center_id
          and (e.created_at at time zone (select name from zone))::date between (select week_start from bounds) and (select today from bounds)
          and (
            (e.event_type = 'status' and e.to_value in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente')
              and coalesce(e.from_value, '') not in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente'))
            or coalesce(e.note, '') ~* 'réservation publique confirmée|rdv posé dans l''agenda'
          )
      ),
      'rdvMonth', (
        select count(distinct e.lead_id)
        from public.lead_events e
        join campaign c on c.id = e.lead_id
        where e.center_id = p_center_id
          and (e.created_at at time zone (select name from zone))::date between (select month_start from bounds) and (select month_end from bounds)
          and (
            (e.event_type = 'status' and e.to_value in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente')
              and coalesce(e.from_value, '') not in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente'))
            or coalesce(e.note, '') ~* 'réservation publique confirmée|rdv posé dans l''agenda'
          )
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
          from public.lead_events e
          where e.lead_id = v.id
            and e.center_id = p_center_id
            and (e.created_at at time zone (select name from zone))::date between p_rdv_from and coalesce(p_rdv_to, p_rdv_from)
            and (
              (e.event_type = 'status' and e.to_value in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente')
                and coalesce(e.from_value, '') not in ('RDV pris','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte en attente'))
              or coalesce(e.note, '') ~* 'réservation publique confirmée|rdv posé dans l''agenda'
            )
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

revoke all on function public.bookea_safe_zone(text) from public;
revoke all on function public.bookea_center_stats(uuid, date, text) from public;
revoke all on function public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text) from public;
grant execute on function public.bookea_safe_zone(text) to authenticated, service_role;
grant execute on function public.bookea_center_stats(uuid, date, text) to authenticated, service_role;
grant execute on function public.bookea_lead_page(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text) to authenticated, service_role;
