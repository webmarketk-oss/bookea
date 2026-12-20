-- KPI CRM : mêmes totaux que l'écran, calculés en SQL.
-- Aucune fiche, date ou source historique n'est réécrite.
-- Les prospects ne sont pas renvoyés au navigateur.

create or replace function public.bookea_kpi_identity(value text)
returns text
language sql
immutable
as $$
  select trim(regexp_replace(
    translate(
      lower(btrim(coalesce(value, ''))),
      'àáâäãåéèêëíìîïóòôöõúùûüýÿçñ',
      'aaaaaaeeeeiiiiooooouuuuyycn'
    ),
    '\s+',
    ' ',
    'g'
  ));
$$;

create or replace function public.bookea_kpi_norm_status(value text)
returns text
language sql
immutable
as $$
  select case btrim(coalesce(value, ''))
    when '' then 'Nouveau'
    when 'Client' then 'Client converti'
    when 'Perdu' then 'Prospect perdu'
    when 'Acompte validé' then 'Acompte reçu'
    when 'RDV fixé' then 'RDV pris'
    when 'RDV programmé' then 'RDV pris'
    when 'RDV PRIS' then 'RDV pris'
    when 'À rappeler' then 'À relancer'
    when 'A rappeler' then 'À relancer'
    else btrim(value)
  end;
$$;

create or replace function public.bookea_kpi_axis_one(value text)
returns text
language sql
immutable
as $$
  select case
    when folded = '' or folded ~ 'a preciser|non precise|inconnu' then ''
    when folded ~ 'diet|diete|dietetique|nutrition|reequilibr' then 'diet'
    when folded ~ 'laser|epil|depil|pilaire|definitive' then 'epilation'
    when folded ~ 'visage|hydrafacial|acne' then 'visage'
    when folded ~ 'minceur|cryo|cellulite|aminc' then 'minceur'
    else ''
  end
  from (
    select translate(
      lower(btrim(coalesce(value, ''))),
      'àáâäãåéèêëíìîïóòôöõúùûüýÿçñ',
      'aaaaaaeeeeiiiiooooouuuuyycn'
    ) as folded
  ) normalized;
$$;

create or replace function public.bookea_kpi_axis(treatment text, campaign text)
returns text
language sql
immutable
as $$
  select coalesce(
    nullif(public.bookea_kpi_axis_one(treatment), ''),
    nullif(public.bookea_kpi_axis_one(campaign), ''),
    'autre'
  );
$$;

create or replace function public.bookea_kpi_activity_text(
  event_type text,
  from_value text,
  to_value text,
  note text
)
returns text
language sql
immutable
as $$
  select case
    when coalesce(note, '') ~ '→' then note
    when event_type = 'status' then
      'Statut changé : ' || coalesce(nullif(btrim(from_value), ''), 'Nouveau')
      || ' → ' || coalesce(to_value, '') || '.'
    else btrim(coalesce(note, to_value, ''))
  end;
$$;

create or replace function public.bookea_kpi_arrow_target(activity text)
returns text
language sql
immutable
as $$
  select public.bookea_kpi_norm_status((regexp_match(btrim(coalesce(activity, '')), '→\s*([^.\n]+)'))[1]);
$$;

revoke all on function public.bookea_kpi_identity(text) from public, anon;
revoke all on function public.bookea_kpi_norm_status(text) from public, anon;
revoke all on function public.bookea_kpi_axis_one(text) from public, anon;
revoke all on function public.bookea_kpi_axis(text, text) from public, anon;
revoke all on function public.bookea_kpi_activity_text(text, text, text, text) from public, anon;
revoke all on function public.bookea_kpi_arrow_target(text) from public, anon;
grant execute on function public.bookea_kpi_identity(text) to authenticated, service_role;
grant execute on function public.bookea_kpi_norm_status(text) to authenticated, service_role;
grant execute on function public.bookea_kpi_axis_one(text) to authenticated, service_role;
grant execute on function public.bookea_kpi_axis(text, text) to authenticated, service_role;
grant execute on function public.bookea_kpi_activity_text(text, text, text, text) to authenticated, service_role;
grant execute on function public.bookea_kpi_arrow_target(text) to authenticated, service_role;

create or replace function public.bookea_crm_kpi(
  p_center_id uuid,
  p_today date,
  p_timezone text,
  p_from date default null,
  p_to date default null,
  p_imported boolean default false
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
  offers as (
    select
      e.lead_id,
      array_agg(e.to_value order by e.created_at, e.id) as treatments,
      array_agg(e.from_value order by e.created_at, e.id) as campaigns
    from public.lead_events e
    where e.center_id = p_center_id
      and e.event_type = 'offer'
      and (auth.uid() is null or public.is_center_member(p_center_id))
    group by e.lead_id
  ),
  lead_rows as (
    select
      l.id,
      l.client_id,
      public.bookea_kpi_norm_status(l.status) as status,
      coalesce(l.amount_cure_ttc, 0) as amount,
      l.last_activity_at,
      (l.created_at at time zone (select name from zone))::date as created_day,
      coalesce(
        (l.last_activity_at at time zone (select name from zone))::date,
        (l.updated_at at time zone (select name from zone))::date,
        (l.created_at at time zone (select name from zone))::date
      ) as fallback_day,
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
      coalesce((
        select e.to_value
        from public.lead_events e
        where e.lead_id = l.id
          and e.center_id = l.center_id
          and e.event_type = 'import_origin'
        order by e.created_at desc
        limit 1
      ), '') = 'import' as imported,
      public.bookea_kpi_identity(cl.email) as email,
      right(regexp_replace(coalesce(cl.phone, ''), '\D', '', 'g'), 9) as phone9,
      public.bookea_kpi_identity(concat_ws(' ', cl.first_name, cl.last_name)) as person
    from public.leads l
    left join public.clients cl on cl.id = l.client_id
    left join public.lead_sources ls on ls.id = l.source_id
    left join public.campaigns ca on ca.id = l.campaign_id
    left join public.services sv on sv.id = l.service_id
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
      and (auth.uid() is null or public.is_center_member(p_center_id))
  ),
  scoped as (
    select *
    from lead_rows
    where imported = coalesce(p_imported, false)
  ),
  period_leads as (
    select *
    from scoped
    where (p_from is null or created_day >= p_from)
      and (p_to is null or created_day <= p_to)
  ),
  client_owners as (
    select l.client_id, (array_agg(l.id))[1] as lead_id
    from public.leads l
    where l.center_id = p_center_id
      and l.client_id is not null
      and (auth.uid() is null or public.is_center_member(p_center_id))
    group by l.client_id
    having count(*) = 1
  ),
  appointment_rows as (
    select
      coalesce(a.lead_id, o.lead_id) as lead_id,
      a.appointment_date,
      (a.created_at at time zone (select name from zone))::date as booked_on,
      case a.status
        when 'quote' then 'Devis'
        when 'sold' then 'Vendu'
        when 'cancelled' then 'Annulation'
        when 'no_show' then 'PVPP'
      end as outcome
    from public.appointments a
    left join client_owners o
      on a.lead_id is null
     and o.client_id = a.client_id
    where a.center_id = p_center_id
      and coalesce(a.notes, '') !~ '\[kind:(Pause|Formation|Indisponible)\]'
      and (auth.uid() is null or public.is_center_member(p_center_id))
  ),
  agenda_outcomes as (
    select distinct lead_id, outcome
    from appointment_rows
    where lead_id is not null
      and outcome is not null
      and appointment_date is not null
  ),
  activity_rows as (
    select
      e.lead_id,
      e.event_type,
      e.from_value,
      e.to_value,
      e.note,
      e.created_at,
      public.bookea_kpi_activity_text(e.event_type, e.from_value, e.to_value, e.note) as activity
    from public.lead_events e
    join scoped s on s.id = e.lead_id
    where e.center_id = p_center_id
      and e.event_type not in (
        'comment', 'commentaire', 'note', 'notes',
        'acompte_relance', 'acompte_suivi', 'rdv_date'
      )
  ),
  status_outcomes as (
    select distinct
      a.lead_id,
      case public.bookea_kpi_arrow_target(a.activity)
        when 'Vendu' then 'Vendu'
        when 'Client converti' then 'Vendu'
        when 'No show' then 'PVPP'
        when 'Annulation' then 'Annulation'
        when 'Devis' then 'Devis'
      end as outcome
    from activity_rows a
    where a.activity ~ '→'
  ),
  current_outcomes as (
    select
      s.id as lead_id,
      case
        when s.status in ('Vendu', 'Client converti') then 'Vendu'
        when s.status = 'No show' then 'PVPP'
        when s.status = 'Annulation' then 'Annulation'
        when s.status = 'Devis' then 'Devis'
      end as outcome
    from scoped s
  ),
  outcomes as (
    select lead_id, outcome from agenda_outcomes
    union
    select so.lead_id, so.outcome
    from status_outcomes so
    where so.outcome is not null
      and not exists (
        select 1 from agenda_outcomes ao
        where ao.lead_id = so.lead_id and ao.outcome = so.outcome
      )
    union
    select co.lead_id, co.outcome
    from current_outcomes co
    where co.outcome is not null
      and not exists (
        select 1 from agenda_outcomes ao
        where ao.lead_id = co.lead_id and ao.outcome = co.outcome
      )
      and not exists (
        select 1 from status_outcomes so
        where so.lead_id = co.lead_id and so.outcome = co.outcome
      )
  ),
  taken_events as (
    select
      a.lead_id,
      (a.created_at at time zone (select name from zone))::date as taken_on
    from activity_rows a
    where (
        public.bookea_kpi_arrow_target(a.activity) in (
          'RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente'
        )
        and coalesce(
          public.bookea_kpi_norm_status((regexp_match(a.activity, '(?:Statut changé\s*:\s*)?([^→\n]+?)\s*→'))[1]),
          ''
        ) not in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
      )
      or public.bookea_kpi_norm_status(a.activity) in (
        'RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente'
      )
      or a.activity ~* 'réservation publique confirmée|rdv posé dans l''agenda'
  ),
  taken_appointments as (
    select a.lead_id, a.booked_on as taken_on
    from appointment_rows a
    join scoped s on s.id = a.lead_id
    where a.booked_on is not null
  ),
  taken_signals as (
    select lead_id, taken_on from taken_events where taken_on is not null
    union
    select lead_id, taken_on from taken_appointments
  ),
  taken_fallback as (
    select
      s.id as lead_id,
      coalesce(
        (
          select min((a.created_at at time zone (select name from zone))::date)
          from activity_rows a
          where a.lead_id = s.id
            and public.bookea_kpi_arrow_target(a.activity) in (
              'Devis', 'Vendu', 'Client converti', 'No show', 'Annulation'
            )
        ),
        case
          when s.status in ('Devis', 'Vendu', 'Client converti', 'No show', 'Annulation') then s.fallback_day
          when s.status in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
            then s.created_day
        end
      ) as taken_on
    from scoped s
    where not exists (select 1 from taken_signals t where t.lead_id = s.id)
  ),
  taken as (
    select lead_id, taken_on from taken_signals
    union
    select lead_id, taken_on from taken_fallback where taken_on is not null
  ),
  visit_dates as (
    select distinct e.lead_id
    from public.lead_events e
    join scoped s on s.id = e.lead_id
    where e.center_id = p_center_id
      and e.event_type = 'rdv_date'
      and btrim(coalesce(e.to_value, '')) <> ''
  ),
  ever_booked as (
    select s.id as lead_id
    from scoped s
    where s.status in (
        'RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente',
        'Devis', 'Vendu', 'Client converti', 'No show', 'Annulation'
      )
      or exists (select 1 from visit_dates v where v.lead_id = s.id)
      or exists (
        select 1 from appointment_rows a
        where a.lead_id = s.id
          and (a.appointment_date is not null or a.booked_on is not null)
      )
      or exists (
        select 1 from activity_rows a
        where a.lead_id = s.id
          and (
            public.bookea_kpi_arrow_target(a.activity) in (
              'RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente',
              'Devis', 'Vendu', 'Client converti', 'No show', 'Annulation'
            )
            or a.activity ~* 'réservation publique confirmée|rdv posé dans l''agenda|acompte\s+(envoyé|reçu|validé|posé|en attente)|posé\s+acompte'
          )
      )
      or exists (select 1 from taken t where t.lead_id = s.id)
  ),
  rdv_in_period as (
    select s.id as lead_id
    from scoped s
    where exists (
      select 1 from taken t
      where t.lead_id = s.id
        and (p_from is null or t.taken_on >= p_from)
        and (p_to is null or t.taken_on <= p_to)
    )
    or (
      exists (select 1 from ever_booked b where b.lead_id = s.id)
      and exists (select 1 from period_leads p where p.id = s.id)
    )
  ),
  invoice_rows as (
    select
      i.id,
      i.type,
      public.bookea_kpi_identity(cl.email) as email,
      right(regexp_replace(coalesce(cl.phone, ''), '\D', '', 'g'), 9) as phone9,
      public.bookea_kpi_identity(concat_ws(' ', cl.first_name, cl.last_name)) as person
    from public.invoices i
    left join public.clients cl on cl.id = i.client_id
    where i.center_id = p_center_id
      and i.status <> 'cancelled'
      and (auth.uid() is null or public.is_center_member(p_center_id))
  ),
  invoice_matches as (
    select distinct on (inv.id)
      inv.id as invoice_id,
      inv.type,
      lead.id as lead_id,
      lead.campaign,
      lead.created_day
    from invoice_rows inv
    join scoped lead on (
      (inv.email <> '' and lead.email = inv.email)
      or (length(inv.phone9) >= 9 and lead.phone9 = inv.phone9)
      or (inv.person <> '' and lead.person = inv.person)
    )
    order by
      inv.id,
      case
        when inv.email <> '' and lead.email = inv.email then 0
        when length(inv.phone9) >= 9 and lead.phone9 = inv.phone9 then 1
        when inv.person <> '' and lead.person = inv.person then 2
        else 3
      end,
      lead.last_activity_at desc nulls last,
      lead.id
  ),
  arrived_invoices as (
    select m.*
    from invoice_matches m
    join period_leads p on p.id = m.lead_id
  ),
  period_flags as (
    select
      p.id,
      p.status,
      p.amount,
      p.source,
      p.campaign,
      p.treatment,
      public.bookea_kpi_axis(p.treatment, p.campaign) as axis,
      exists (select 1 from outcomes o where o.lead_id = p.id and o.outcome = 'Devis') as has_devis,
      exists (select 1 from outcomes o where o.lead_id = p.id and o.outcome = 'Vendu') as has_sold,
      exists (select 1 from outcomes o where o.lead_id = p.id and o.outcome = 'Annulation') as has_cancelled,
      exists (select 1 from outcomes o where o.lead_id = p.id and o.outcome = 'PVPP') as has_pvpp,
      exists (select 1 from ever_booked b where b.lead_id = p.id)
        or p.status in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
        or exists (select 1 from taken t where t.lead_id = p.id)
        as has_taken_rdv
    from period_leads p
  ),
  campaign_base as (
    select
      coalesce(nullif(btrim(campaign), ''), 'Sans campagne') as name,
      count(*) as leads,
      count(*) filter (where has_taken_rdv) as rdv,
      count(*) filter (where has_devis) as devis
    from period_flags
    group by 1
  ),
  campaign_invoice as (
    select
      coalesce(nullif(btrim(m.campaign), ''), 'Sans campagne') as name,
      count(*) filter (
        where m.type = 'devis'
          and not exists (
            select 1 from period_flags f
            where f.id = m.lead_id and f.has_devis
          )
      ) as devis,
      count(*) filter (where m.type = 'finale') as invoices
    from arrived_invoices m
    group by 1
  ),
  campaign_stats as (
    select
      coalesce(b.name, i.name) as name,
      coalesce(b.leads, 0) as leads,
      coalesce(b.rdv, 0) as rdv,
      coalesce(b.devis, 0) + coalesce(i.devis, 0) as devis,
      coalesce(i.invoices, 0) as invoices
    from campaign_base b
    full join campaign_invoice i on i.name = b.name
  ),
  axis_rows as (
    select
      axis,
      count(*) as prospects,
      count(*) filter (where has_taken_rdv) as rdv,
      count(*) filter (where has_sold) as sold,
      count(*) filter (where has_cancelled) as cancelled,
      count(*) filter (where has_pvpp) as no_show,
      coalesce(sum(amount) filter (where status in ('Vendu', 'Client converti')), 0) as revenue,
      count(*) filter (where status in (
        'Nouveau','Apl en abs','Appel 1','Appel 2','Appel 3','Appel 4','Appel 5','Appel 6','Appel 7','Appel 8','Appel 9','Appel 10','Appel 11','Appel 12','Appel 12+','Appel fixe','SMS envoyé','Mail envoyé','Message WhatsApp envoyé','Message vocal envoyé','Message vocal','Msg vocal laissé + SMS envoyé','À relancer','Mail/SMS Injoignable'
      )) as remaining
    from period_flags
    group by axis
  ),
  axis_rate_rows as (
    select
      f.axis,
      count(*) as prospects,
      count(*) filter (where f.has_devis) as quoted,
      count(*) filter (where f.has_sold and (f.amount <= 0 or f.amount >= 100)) as sold_for_rate,
      count(*) filter (where f.has_devis or f.has_sold) as attended,
      count(*) filter (
        where not (f.has_devis or f.has_sold) and (f.has_cancelled or f.has_pvpp)
      ) as missed,
      count(*) filter (where f.status in (
        'Pas intéressé','Prospect perdu','Intraitable','Numéro invalide','Doublon','Hors zone','Contre-indications','No show','Annulation'
      )) as lost,
      count(*) filter (where f.status = 'Hors zone') as hors_zone,
      count(*) filter (where f.status in (
        'Nouveau','Apl en abs','Appel 1','Appel 2','Appel 3','Appel 4','Appel 5','Appel 6','Appel 7','Appel 8','Appel 9','Appel 10','Appel 11','Appel 12','Appel 12+','Appel fixe','SMS envoyé','Mail envoyé','Message WhatsApp envoyé','Message vocal envoyé','Message vocal','Msg vocal laissé + SMS envoyé','À relancer','Mail/SMS Injoignable'
      )) as remaining,
      (
        select count(*)
        from rdv_in_period r
        join scoped s on s.id = r.lead_id
        where public.bookea_kpi_axis(s.treatment, s.campaign) = f.axis
      ) as rdv,
      (
        select count(*)
        from rdv_in_period r
        join scoped s on s.id = r.lead_id
        where public.bookea_kpi_axis(s.treatment, s.campaign) = f.axis
          and s.status = 'Acompte reçu'
      ) as deposit_received,
      (
        select count(*)
        from rdv_in_period r
        join scoped s on s.id = r.lead_id
        where public.bookea_kpi_axis(s.treatment, s.campaign) = f.axis
          and s.status in ('Acompte envoyé', 'Acompte en attente', 'Acompte reçu')
      ) as deposit_funnel
    from period_flags f
    group by f.axis
  ),
  yearly_taken as (
    select t.lead_id, t.taken_on
    from taken t
    union
    select s.id, s.created_day
    from scoped s
    where s.created_day is not null
      and not exists (select 1 from taken t where t.lead_id = s.id)
      and (
        s.status in ('RDV pris', 'RDV confirmé', 'Acompte envoyé', 'Acompte reçu', 'Acompte en attente')
        or exists (select 1 from ever_booked b where b.lead_id = s.id)
      )
  ),
  years as (
    select distinct extract(year from created_day)::int as year from scoped where created_day is not null
    union
    select distinct extract(year from taken_on)::int from yearly_taken where taken_on is not null
    union
    select extract(year from p_today)::int
  ),
  months as (
    select generate_series(1, 12) as month
  ),
  yearly_leads as (
    select extract(year from created_day)::int as year, extract(month from created_day)::int as month, count(*) as n
    from scoped
    where created_day is not null
    group by 1, 2
  ),
  yearly_rdv as (
    select extract(year from taken_on)::int as year, extract(month from taken_on)::int as month, count(distinct lead_id) as n
    from yearly_taken
    where taken_on is not null
    group by 1, 2
  )
  select jsonb_build_object(
    'prospects', (select count(*) from period_flags),
    'rdv', (select count(*) from rdv_in_period),
    'devis', (select coalesce(sum(devis), 0) from campaign_stats),
    'invoices', (select coalesce(sum(invoices), 0) from campaign_stats),
    'sold', (select count(*) from period_flags where has_sold),
    'cancelled', (select count(*) from period_flags where has_cancelled),
    'pvpp', (select count(*) from period_flags where has_pvpp),
    'depositsValidated', (select count(*) from period_flags where status = 'Acompte reçu'),
    'depositsWaiting', (select count(*) from period_flags where status = 'Acompte en attente'),
    'lost', (select count(*) from period_flags where status in (
      'Pas intéressé','Prospect perdu','Intraitable','Numéro invalide','Doublon','Hors zone','Contre-indications','No show','Annulation'
    )),
    'remaining', (select count(*) from period_flags where status in (
      'Nouveau','Apl en abs','Appel 1','Appel 2','Appel 3','Appel 4','Appel 5','Appel 6','Appel 7','Appel 8','Appel 9','Appel 10','Appel 11','Appel 12','Appel 12+','Appel fixe','SMS envoyé','Mail envoyé','Message WhatsApp envoyé','Message vocal envoyé','Message vocal','Msg vocal laissé + SMS envoyé','À relancer','Mail/SMS Injoignable'
    )),
    'revenue', (select coalesce(sum(amount), 0) from period_flags where status in ('Vendu', 'Client converti')),
    'horsZone', (select count(*) from period_flags where status = 'Hors zone'),
    'quoted', (select count(*) from period_flags where has_devis),
    'soldForRate', (select count(*) from period_flags where has_sold and (amount <= 0 or amount >= 100)),
    'attended', (select count(*) from period_flags where has_devis or has_sold),
    'missed', (select count(*) from period_flags where not (has_devis or has_sold) and (has_cancelled or has_pvpp)),
    'depositReceived', (
      select count(*) from rdv_in_period r
      join scoped s on s.id = r.lead_id
      where s.status = 'Acompte reçu'
    ),
    'depositFunnel', (
      select count(*) from rdv_in_period r
      join scoped s on s.id = r.lead_id
      where s.status in ('Acompte envoyé', 'Acompte en attente', 'Acompte reçu')
    ),
    'campaignRows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', name,
        'count', leads,
        'revenue', revenue
      ) order by leads desc)
      from (
        select
          coalesce(nullif(btrim(campaign), ''), 'Sans campagne') as name,
          count(*) as leads,
          coalesce(sum(amount) filter (where status in ('Vendu', 'Client converti')), 0) as revenue
        from period_flags
        group by 1
        order by count(*) desc
        limit 5
      ) top_campaigns
    ), '[]'::jsonb),
    'sourceRows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'source', source,
        'total', total,
        'sold', sold,
        'revenue', revenue
      ) order by total desc)
      from (
        select
          coalesce(nullif(btrim(source), ''), 'Non renseignée') as source,
          count(*) as total,
          count(*) filter (where status in ('Vendu', 'Client converti')) as sold,
          coalesce(sum(amount) filter (where status in ('Vendu', 'Client converti')), 0) as revenue
        from period_flags
        group by 1
      ) grouped_sources
    ), '[]'::jsonb),
    'campaignStats', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', name,
        'leads', leads,
        'rdv', rdv,
        'devis', devis,
        'invoices', invoices
      ) order by leads desc, name)
      from campaign_stats
    ), '[]'::jsonb),
    'axes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'axis', axis,
        'prospects', prospects,
        'rdv', rdv,
        'sold', sold,
        'cancelled', cancelled,
        'noShow', no_show,
        'revenue', revenue,
        'remaining', remaining
      ) order by axis)
      from axis_rows
      where prospects > 0 or sold > 0 or cancelled > 0 or no_show > 0
    ), '[]'::jsonb),
    'axisRates', coalesce((
      select jsonb_agg(jsonb_build_object(
        'axis', axis,
        'prospects', prospects,
        'quoted', quoted,
        'soldForRate', sold_for_rate,
        'attended', attended,
        'missed', missed,
        'rdv', rdv,
        'depositReceived', deposit_received,
        'depositFunnel', deposit_funnel,
        'lost', lost,
        'horsZone', hors_zone,
        'remaining', remaining
      ) order by axis)
      from axis_rate_rows
    ), '[]'::jsonb),
    'yearly', coalesce((
      select jsonb_agg(jsonb_build_object(
        'year', y.year,
        'leads', (
          select jsonb_agg(coalesce(yl.n, 0) order by m.month)
          from months m
          left join yearly_leads yl on yl.year = y.year and yl.month = m.month
        ),
        'rdv', (
          select jsonb_agg(coalesce(yr.n, 0) order by m.month)
          from months m
          left join yearly_rdv yr on yr.year = y.year and yr.month = m.month
        )
      ) order by y.year)
      from years y
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.bookea_crm_kpi(uuid, date, text, date, date, boolean) from public, anon;
grant execute on function public.bookea_crm_kpi(uuid, date, text, date, date, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
