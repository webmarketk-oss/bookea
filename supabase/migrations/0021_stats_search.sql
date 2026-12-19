-- Résumé praticien, recherche CRM et fiche centre sans le bloc des conversations.
-- Les libellés de source, d'offre et de campagne suivent l'écran CRM actuel.
-- Aucune fiche prospect n'est réécrite : SaveMyLeads reste stocké tel quel et s'affiche Facebook.
-- Installer ce fichier ne doit pas allumer la lecture allégée de la fiche :
-- l'application garde cet appel éteint.
-- Les rappels du jour sont déjà dans bookea_center_stats.
-- Les options de filtre lisent les mêmes libellés de source et de campagne que le CRM.
-- Comparer le détail praticien et la recherche à la page avant d'allumer l'interrupteur.

create or replace function public.bookea_fold(value text)
returns text
language sql
immutable
as $$
  select trim(regexp_replace(
    translate(
      lower(coalesce(value, '')),
      'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ',
      'aaaaaaceeeeiiiinooooouuuuyy'
    ),
    '[^a-z0-9]+',
    ' ',
    'g'
  ));
$$;

create or replace function public.bookea_person_hit(person text, reverse_name text, query text)
returns boolean
language sql
immutable
as $$
  select public.bookea_fold(query) <> ''
    and (
      person like '%' || public.bookea_fold(query) || '%'
      or reverse_name like '%' || public.bookea_fold(query) || '%'
      or not exists (
        select 1
        from regexp_split_to_table(public.bookea_fold(query), ' ') as token
        where token <> ''
          and person not like '%' || token || '%'
      )
    );
$$;

create or replace function public.bookea_phone_hit(phone_digits text, query text)
returns boolean
language plpgsql
immutable
as $$
declare
  raw text := lower(trim(coalesce(query, '')));
  digits text := regexp_replace(raw, '\D', '', 'g');
  phone text := regexp_replace(coalesce(phone_digits, ''), '\D', '', 'g');
  alt text;
begin
  if raw = '' or phone = '' then
    return false;
  end if;
  if position(raw in lower(phone)) > 0 then
    return true;
  end if;
  if raw !~ '^[0-9[:space:]+()./-]+$' or length(digits) < 2 then
    return false;
  end if;
  if position(digits in phone) > 0 then
    return true;
  end if;
  if digits like '0033%' and length(digits) > 4 then
    alt := '0' || substr(digits, 5);
    if position(alt in phone) > 0 or position(substr(digits, 3) in phone) > 0 then
      return true;
    end if;
  elsif digits like '33%' and length(digits) > 2 then
    alt := '0' || substr(digits, 3);
    if position(alt in phone) > 0 then
      return true;
    end if;
  elsif digits like '0%' and length(digits) > 1 then
    alt := '33' || substr(digits, 2);
    if position(alt in phone) > 0 then
      return true;
    end if;
  end if;
  if phone like '33%' and digits like '0%' and position(substr(digits, 2) in substr(phone, 3)) > 0 then
    return true;
  end if;
  if phone like '0%' and digits like '33%' and position(substr(digits, 3) in substr(phone, 2)) > 0 then
    return true;
  end if;
  return false;
end;
$$;

revoke all on function public.bookea_fold(text) from public;
revoke all on function public.bookea_person_hit(text, text, text) from public;
revoke all on function public.bookea_phone_hit(text, text) from public;
grant execute on function public.bookea_fold(text) to authenticated, service_role;
grant execute on function public.bookea_person_hit(text, text, text) to authenticated, service_role;
grant execute on function public.bookea_phone_hit(text, text) to authenticated, service_role;

create or replace function public.bookea_practitioner_stats(
  p_center_id uuid,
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
  commercial as (
    select distinct on (e.lead_id)
      e.lead_id,
      nullif(trim(e.to_value), '') as name
    from public.lead_events e
    where e.center_id = p_center_id
      and e.event_type = 'commercial'
    order by e.lead_id, e.created_at desc
  ),
  people as (
    select
      l.id,
      l.client_id,
      l.status,
      coalesce(l.amount_cure_ttc, 0) as amount,
      coalesce(c.name, nullif(trim(p.full_name), ''), 'Non attribué') as name
    from public.leads l
    left join commercial c on c.lead_id = l.id
    left join public.profiles p on p.id = l.assigned_to_profile_id
    where l.center_id = p_center_id
  ),
  lead_rows as (
    select
      name,
      count(*) as leads,
      count(*) filter (where status in (
        'RDV programmé','RDV pris','RDV fixé','RDV confirmé','Acompte envoyé','Acompte reçu','Acompte validé','Acompte en attente','Vendu','Client','Client converti'
      )) as rdv_leads,
      count(*) filter (where status in ('Vendu','Client','Client converti')) as sold,
      count(*) filter (where status = 'Devis' and amount > 100) as devis,
      coalesce(sum(amount) filter (where status in ('Vendu','Client','Client converti')), 0) as revenue
    from people
    group by name
  ),
  visits as (
    select
      coalesce(
        nullif(trim(concat_ws(' ', pr.first_name, pr.last_name)), ''),
        'Non attribué'
      ) as name,
      count(*) as appointments,
      count(*) filter (
        where ((a.appointment_date + a.starts_at) at time zone (select name from zone))
          + make_interval(mins => a.duration_minutes) <= now()
      ) as past_appointments,
      count(*) filter (
        where a.status in ('confirmed', 'present', 'done', 'sold', 'in_progress')
          and ((a.appointment_date + a.starts_at) at time zone (select name from zone))
            + make_interval(mins => a.duration_minutes) <= now()
      ) as honored
    from public.appointments a
    left join public.practitioners pr on pr.id = a.practitioner_id
    left join public.clients cl on cl.id = a.client_id
    left join public.services sv on sv.id = a.service_id
    where a.center_id = p_center_id
      and a.status <> 'cancelled'
      and coalesce(a.notes, '') !~* '\[kind:(Pause|Formation|Indisponible)\]'
      and split_part(coalesce(cl.first_name, ''), ' ', 1) not in ('Pause', 'Formation', 'Indisponible')
      and coalesce(sv.name, '') not in ('Pause', 'Formation', 'Indisponible')
    group by 1
  ),
  bills as (
    select
      coalesce(pe.name, 'Non attribué') as name,
      count(*) filter (
        where i.type = 'finale' and i.status <> 'cancelled' and i.total_ttc > 100
      ) as invoices,
      count(*) filter (
        where i.type = 'devis'
          and i.status <> 'cancelled'
          and i.total_ttc > 100
          and coalesce(pe.status, '') <> 'Devis'
      ) as extra_devis
    from public.invoices i
    left join lateral (
      select p.name, p.status
      from people p
      where p.client_id = i.client_id
      limit 1
    ) pe on true
    where i.center_id = p_center_id
    group by 1
  ),
  names as (
    select name from lead_rows
    union
    select name from visits
    union
    select name from bills
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', n.name,
    'leads', coalesce(l.leads, 0),
    'rdvLeads', coalesce(l.rdv_leads, 0),
    'sold', coalesce(l.sold, 0),
    'devis', coalesce(l.devis, 0) + coalesce(b.extra_devis, 0),
    'revenue', coalesce(l.revenue, 0),
    'appointments', coalesce(v.appointments, 0),
    'pastAppointments', coalesce(v.past_appointments, 0),
    'honored', coalesce(v.honored, 0),
    'invoices', coalesce(b.invoices, 0)
  ) order by coalesce(v.appointments, 0) desc, coalesce(l.leads, 0) desc), '[]'::jsonb)
  from names n
  left join lead_rows l on l.name = n.name
  left join visits v on v.name = n.name
  left join bills b on b.name = n.name;
$$;

revoke all on function public.bookea_practitioner_stats(uuid, text) from public;
grant execute on function public.bookea_practitioner_stats(uuid, text) to authenticated, service_role;

-- Clé d'un libellé CRM : minuscules, accents retirés, sans réécrire la valeur affichée.
create or replace function public.bookea_label_key(value text)
returns text
language sql
immutable
as $$
  select regexp_replace(
    normalize(lower(btrim(coalesce(value, ''))), NFD),
    U&'[\0300-\036F]',
    '',
    'g'
  );
$$;

revoke all on function public.bookea_label_key(text) from public;
grant execute on function public.bookea_label_key(text) to authenticated, service_role;

-- Même assemblage que joinOfferLabels : ordre conservé, doublons et mentions vides écartés.
create or replace function public.bookea_join_labels(labels text[])
returns text
language plpgsql
immutable
as $$
declare
  item text;
  raw text;
  key text;
  seen text[] := array[]::text[];
  kept text[] := array[]::text[];
begin
  if labels is null then
    return '';
  end if;
  foreach item in array labels loop
    raw := btrim(coalesce(item, ''));
    key := public.bookea_label_key(raw);
    if key = '' or key = any (seen) or key in ('meta lead ads', 'soin a preciser') then
      continue;
    end if;
    seen := seen || key;
    kept := kept || raw;
  end loop;
  return array_to_string(kept, ' · ');
end;
$$;

revoke all on function public.bookea_join_labels(text[]) from public;
grant execute on function public.bookea_join_labels(text[]) to authenticated, service_role;

-- Systeme.io sans soin reconnu est le tunnel minceur. Un soin déjà nommé reste tel quel.
create or replace function public.bookea_care_label(source text, treatment text)
returns text
language plpgsql
immutable
as $$
declare
  label text := btrim(coalesce(treatment, ''));
  part text;
  kept text[] := array[]::text[];
begin
  if coalesce(source, '') !~* 'systeme' then
    return label;
  end if;
  foreach part in array regexp_split_to_array(label, '·') loop
    part := btrim(part);
    if part = '' or public.bookea_label_key(part) in ('soin a preciser', 'a preciser') then
      continue;
    end if;
    kept := kept || part;
  end loop;
  if coalesce(cardinality(kept), 0) = 0 then
    return 'Soin minceur';
  end if;
  return array_to_string(kept, ' · ');
end;
$$;

revoke all on function public.bookea_care_label(text, text) from public;
grant execute on function public.bookea_care_label(text, text) to authenticated, service_role;

-- Même lecture que l'écran : SaveMyLeads est Facebook, la valeur stockée ne change pas.
create or replace function public.bookea_crm_source(name text)
returns text
language sql
immutable
as $$
  select case
    when btrim(coalesce(name, '')) = '' then 'Organique'
    when name ilike '%facebook%' then 'Facebook'
    when name ~* 'save[[:space:]]*my[[:space:]]*leads' then 'Facebook'
    when name ilike '%instagram%' then 'Instagram'
    when name ilike '%google%' then 'Google'
    when name ilike '%site%' then 'Site Web'
    when name ilike '%organique%' then 'Organique'
    else btrim(name)
  end;
$$;

revoke all on function public.bookea_crm_source(text) from public;
grant execute on function public.bookea_crm_source(text) to authenticated, service_role;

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
    case when p_sort = 'updated' then f.last_activity_at else f.created_at end desc nulls last,
    f.id
  offset greatest(coalesce(p_offset, 0), 0)
  limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

revoke all on function public.bookea_lead_search(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text, text, text[], text[], text[], date, date) from public;
grant execute on function public.bookea_lead_search(uuid, integer, integer, text[], boolean, date, date, date, date, date, text, text, text, text[], text[], text[], date, date) to authenticated, service_role;

-- Fiche centre pour une lecture individuelle : mêmes réglages, sans le bloc des conversations.
create or replace function public.bookea_center_head(p_center_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'email', c.email,
    'address_line1', c.address_line1,
    'city', c.city,
    'postal_code', c.postal_code,
    'settings', coalesce(c.settings, '{}'::jsonb) #- '{seya,conversations}'
  )
  from public.centers c
  where c.id = p_center_id;
$$;

revoke all on function public.bookea_center_head(uuid) from public;
grant execute on function public.bookea_center_head(uuid) to authenticated, service_role;

-- Mêmes cartes et rappels. Sources et campagnes suivent l'écran CRM et la recherche.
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
  offers as (
    select
      e.lead_id,
      array_agg(e.from_value order by e.created_at, e.id) as campaigns
    from public.lead_events e
    where e.center_id = p_center_id
      and e.event_type = 'offer'
    group by e.lead_id
  ),
  lead_rows as (
    select
      l.id,
      l.status,
      coalesce(l.amount_cure_ttc, 0) as amount,
      l.recall_date,
      (l.created_at at time zone (select name from zone))::date as created_day,
      public.bookea_crm_source(ls.name) as raw_source,
      case
        when labels.joined_campaign <> '' then labels.joined_campaign
        else btrim(coalesce(ca.name, ''))
      end as campaign,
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
    left join offers o on o.lead_id = l.id
    cross join lateral (
      select public.bookea_join_labels(array[
        ca.name,
        public.bookea_join_labels(coalesce(o.campaigns, array[]::text[]))
      ]) as joined_campaign
    ) labels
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
      c.raw_source as source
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
