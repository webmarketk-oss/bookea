-- Performance commerciale Seya : une seule requête, deux périodes.
-- Ce fichier ne modifie aucune ligne de centre, de prospect, de devis ou de paiement.
-- La production actuelle n'appelle pas encore cette fonction : tant que l'application
-- qui l'utilise n'est pas publiée, elle reste inactive.
-- Ne pas l'installer avant le 19 décembre 2026 à 10:00, heure de Paris.
-- Le retour arrière est 0018_seya_commercial_stats_rollback.sql.

create or replace function public.bookea_seya_commercial_stats(
  p_center_id uuid,
  p_now timestamptz default now(),
  p_timezone text default 'Europe/Paris'
) returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
select case
  when current_user in ('postgres', 'supabase_admin', 'service_role')
    or public.is_center_member(p_center_id)
  then (
with clock as (
  select
    (p_now at time zone p_timezone)::date as today,
    date_trunc('month', p_now at time zone p_timezone)::date as month_start
),
span as (
  select
    today,
    month_start,
    (month_start - interval '1 month')::date as previous_start,
    (month_start - interval '1 day')::date as previous_end_cap
  from clock
),
windows as (
  select 'current'::text as period, month_start as start_on, today as end_on from span
  union all
  select
    'previous',
    previous_start,
    least(
      (previous_start + (extract(day from today)::int - 1) * interval '1 day')::date,
      previous_end_cap
    )
  from span
),
threads as (
  select
    c.lead_id::uuid as lead_id,
    case
      when coalesce(c.data->>'relanceCount', '') ~ '^[0-9]+$' then (c.data->>'relanceCount')::int
      else 0
    end as relance_count,
    case
      when coalesce(c.data->>'lastRelanceAt', '') ~ '^[0-9]{4}-'
        then (c.data->>'lastRelanceAt')::timestamptz
      else null
    end as last_relance_at,
    c.last_activity_at,
    c.data
  from public.seya_conversations c
  where c.center_id = p_center_id
    and c.message_count > 0
    and c.lead_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
),
seya_leads as (
  select
    l.id as lead_id,
    l.client_id,
    l.status,
    bool_or(t.relance_count > 0) as relanced,
    bool_or(
      coalesce(t.data #>> '{quote,date}', t.data #>> '{memory,quote,date}', '') <> ''
      or (
        jsonb_typeof(t.data #> '{quote,followups}') = 'array'
        and jsonb_array_length(t.data #> '{quote,followups}') > 0
      )
      or (
        jsonb_typeof(t.data #> '{memory,quote,followups}') = 'array'
        and jsonb_array_length(t.data #> '{memory,quote,followups}') > 0
      )
      or exists (
        select 1
        from jsonb_array_elements(
          case
            when jsonb_typeof(t.data #> '{quote,advantages}') = 'array' then t.data #> '{quote,advantages}'
            when jsonb_typeof(t.data #> '{memory,quote,advantages}') = 'array' then t.data #> '{memory,quote,advantages}'
            else '[]'::jsonb
          end
        ) advantage
        where advantage ->> 'origin' = 'seya'
      )
    ) as closed_by_seya,
    max(t.last_relance_at) as last_relance_at,
    max(t.last_activity_at) as last_activity_at
  from threads t
  join public.leads l on l.id = t.lead_id and l.center_id = p_center_id
  group by l.id, l.client_id, l.status
),
seya_clients as (
  select client_id, bool_or(closed_by_seya) as closed_by_seya
  from seya_leads
  where client_id is not null
  group by client_id
),
receipts as (
  select
    p.id as payment_id,
    i.client_id,
    i.appointment_id,
    i.type,
    p.amount,
    case when i.type = 'avoir' then -abs(p.amount) else p.amount end as effect,
    (p.paid_at at time zone p_timezone)::date as paid_on,
    row_number() over (
      partition by coalesce(nullif(p.external_reference, ''), p.id::text)
    ) as ref_rank
  from public.payments p
  join public.invoices i on i.id = p.invoice_id and i.center_id = p.center_id
  where p.center_id = p_center_id
    and p.paid_at is not null
    and i.status not in ('draft', 'cancelled')
    and i.type in ('acompte', 'finale', 'avoir')
),
receipts_unique as (
  select * from receipts where ref_rank = 1
),
receipts_ranked as (
  select
    r.*,
    row_number() over (
      partition by r.client_id, r.paid_on, r.amount, r.type
      order by r.payment_id
    ) as twin
  from receipts_unique r
  where r.type in ('acompte', 'finale')
    and r.effect > 0
  union all
  select r.*, null::bigint as twin
  from receipts_unique r
  where not (r.type in ('acompte', 'finale') and r.effect > 0)
),
cash as (
  select client_id, appointment_id, paid_on, effect
  from receipts_ranked p
  where p.type <> 'finale'
    or p.effect <= 0
    or not exists (
      select 1 from receipts_ranked a
      where a.type = 'acompte'
        and a.client_id = p.client_id
        and a.paid_on = p.paid_on
        and a.amount = p.amount
        and a.twin = p.twin
    )
  union all
  select i.client_id, i.appointment_id, i.issued_on, -abs(i.total_ttc)
  from public.invoices i
  where i.center_id = p_center_id
    and i.type = 'avoir'
    and i.status not in ('draft', 'cancelled')
    and not exists (
      select 1 from public.payments p
      where p.invoice_id = i.id and p.paid_at is not null
    )
),
metrics as (
  select
    w.period,
    (
      select count(*)
      from seya_leads s
      where s.relanced
        and (s.last_relance_at at time zone p_timezone)::date between w.start_on and w.end_on
        and (
          s.status = 'Devis'
          or exists (
            select 1 from public.invoices i
            where i.center_id = p_center_id
              and i.client_id = s.client_id
              and i.type = 'devis'
              and i.status <> 'cancelled'
          )
        )
    ) as quotes_followed,
    (
      select count(*)
      from seya_leads s
      where exists (
          select 1 from public.invoices d
          where d.center_id = p_center_id
            and d.client_id = s.client_id
            and d.type = 'devis'
            and d.status <> 'cancelled'
        )
        and exists (
          select 1 from public.invoices f
          where f.center_id = p_center_id
            and f.client_id = s.client_id
            and f.type = 'finale'
            and f.status <> 'cancelled'
            and f.issued_on between w.start_on and w.end_on
        )
    ) as quotes_converted,
    coalesce((
      select sum(case when i.type = 'avoir' then -i.total_ttc else i.total_ttc end)
      from public.invoices i
      join seya_clients s on s.client_id = i.client_id
      where i.center_id = p_center_id
        and i.type in ('finale', 'avoir')
        and i.status not in ('draft', 'cancelled')
        and i.issued_on between w.start_on and w.end_on
        and (
          s.closed_by_seya
          or exists (
            select 1 from public.appointments a
            where a.id = i.appointment_id
              and a.center_id = p_center_id
              and a.origin = 'seya'
          )
        )
    ), 0) as signed_attributable,
    coalesce((
      select sum(case when i.type = 'avoir' then -i.total_ttc else i.total_ttc end)
      from public.invoices i
      join seya_clients s on s.client_id = i.client_id
      where i.center_id = p_center_id
        and i.type in ('finale', 'avoir')
        and i.status not in ('draft', 'cancelled')
        and i.issued_on between w.start_on and w.end_on
        and not (
          s.closed_by_seya
          or exists (
            select 1 from public.appointments a
            where a.id = i.appointment_id
              and a.center_id = p_center_id
              and a.origin = 'seya'
          )
        )
    ), 0) as signed_accompanied,
    coalesce((
      select sum(c.effect)
      from cash c
      join seya_clients s on s.client_id = c.client_id
      where c.paid_on between w.start_on and w.end_on
        and (
          s.closed_by_seya
          or exists (
            select 1 from public.appointments a
            where a.id = c.appointment_id
              and a.center_id = p_center_id
              and a.origin = 'seya'
          )
        )
    ), 0) as collected_attributable,
    coalesce((
      select sum(c.effect)
      from cash c
      join seya_clients s on s.client_id = c.client_id
      where c.paid_on between w.start_on and w.end_on
        and not (
          s.closed_by_seya
          or exists (
            select 1 from public.appointments a
            where a.id = c.appointment_id
              and a.center_id = p_center_id
              and a.origin = 'seya'
          )
        )
    ), 0) as collected_accompanied,
    coalesce((
      select sum(greatest(i.discount_amount, line_discount.amount))
      from public.invoices i
      join seya_clients s on s.client_id = i.client_id
      left join lateral (
        select coalesce(sum(l.discount_amount), 0) as amount
        from public.invoice_lines l
        where l.invoice_id = i.id
      ) line_discount on true
      where i.center_id = p_center_id
        and i.status <> 'cancelled'
        and i.issued_on between w.start_on and w.end_on
    ), 0) as discounts,
    coalesce((
      select sum(l.quantity)
      from public.invoice_lines l
      join public.invoices i on i.id = l.invoice_id
      join seya_clients s on s.client_id = i.client_id
      where i.center_id = p_center_id
        and i.status <> 'cancelled'
        and i.issued_on between w.start_on and w.end_on
        and l.quantity > 0
        and (
          (l.line_total_ttc = 0 and l.unit_price_ttc = 0 and l.description ~* 's[ée]ance')
          or (l.discount_amount >= l.unit_price_ttc * l.quantity and l.unit_price_ttc > 0 and l.description ~* 's[ée]ance|offert')
        )
    ), 0) as free_sessions,
    (
      select count(*)
      from public.appointments recovered
      join seya_leads s on s.lead_id = recovered.lead_id
      where recovered.center_id = p_center_id
        and recovered.appointment_date between w.start_on and w.end_on
        and recovered.status in ('confirmed', 'to_confirm', 'present', 'done', 'sold')
        and exists (
          select 1
          from public.appointments missed
          where missed.center_id = p_center_id
            and missed.lead_id = recovered.lead_id
            and missed.status in ('cancelled', 'no_show')
            and missed.appointment_date < recovered.appointment_date
        )
    ) as recovered_appointments,
    (
      select count(*)
      from public.appointments missed
      join seya_leads s on s.lead_id = missed.lead_id
      where missed.center_id = p_center_id
        and missed.status = 'cancelled'
        and missed.appointment_date between w.start_on and w.end_on
        and s.relanced
        and s.last_relance_at is not null
        and (s.last_relance_at at time zone p_timezone)::date >= missed.appointment_date
    ) as cancellations_followed,
    (
      select count(*)
      from public.appointments missed
      join seya_leads s on s.lead_id = missed.lead_id
      where missed.center_id = p_center_id
        and missed.status = 'no_show'
        and missed.appointment_date between w.start_on and w.end_on
        and s.relanced
        and s.last_relance_at is not null
        and (s.last_relance_at at time zone p_timezone)::date >= missed.appointment_date
    ) as no_shows_followed,
    (
      select count(*)
      from public.appointments recovered
      join seya_leads s on s.lead_id = recovered.lead_id
      where recovered.center_id = p_center_id
        and recovered.appointment_date between w.start_on and w.end_on
        and recovered.status in ('confirmed', 'to_confirm', 'present', 'done', 'sold')
        and exists (
          select 1 from public.appointments missed
          where missed.center_id = p_center_id
            and missed.lead_id = recovered.lead_id
            and missed.status = 'cancelled'
            and missed.appointment_date < recovered.appointment_date
        )
    ) as recovered_after_cancel,
    (
      select count(*)
      from public.appointments recovered
      join seya_leads s on s.lead_id = recovered.lead_id
      where recovered.center_id = p_center_id
        and recovered.appointment_date between w.start_on and w.end_on
        and recovered.status in ('confirmed', 'to_confirm', 'present', 'done', 'sold')
        and exists (
          select 1 from public.appointments missed
          where missed.center_id = p_center_id
            and missed.lead_id = recovered.lead_id
            and missed.status = 'no_show'
            and missed.appointment_date < recovered.appointment_date
        )
    ) as recovered_after_no_show,
    coalesce((
      select sum(c.effect)
      from cash c
      join public.appointments recovered on recovered.id = c.appointment_id
      join seya_leads s on s.lead_id = recovered.lead_id
      where recovered.center_id = p_center_id
        and recovered.appointment_date between w.start_on and w.end_on
        and exists (
          select 1 from public.appointments missed
          where missed.center_id = p_center_id
            and missed.lead_id = recovered.lead_id
            and missed.status in ('cancelled', 'no_show')
            and missed.appointment_date < recovered.appointment_date
        )
    ), 0) as recovered_revenue
  from windows w
)
select jsonb_build_object(
  'ready', true,
  'current', (
    select jsonb_build_object(
      'quotesFollowed', quotes_followed,
      'quotesConverted', quotes_converted,
      'conversionRate', case when quotes_followed = 0 then 0 else round(100.0 * quotes_converted / quotes_followed) end,
      'signedAttributable', signed_attributable,
      'signedAccompanied', signed_accompanied,
      'collectedAttributable', collected_attributable,
      'collectedAccompanied', collected_accompanied,
      'discounts', discounts,
      'freeSessions', free_sessions,
      'recoveredAppointments', recovered_appointments,
      'cancellationsFollowed', cancellations_followed,
      'noShowsFollowed', no_shows_followed,
      'recoveredAfterCancel', recovered_after_cancel,
      'recoveredAfterNoShow', recovered_after_no_show,
      'recoveryRate', case when cancellations_followed + no_shows_followed = 0 then 0 else round(100.0 * (recovered_after_cancel + recovered_after_no_show) / (cancellations_followed + no_shows_followed)) end,
      'recoveredRevenue', recovered_revenue
    )
    from metrics where period = 'current'
  ),
  'previous', (
    select jsonb_build_object(
      'quotesFollowed', quotes_followed,
      'quotesConverted', quotes_converted,
      'conversionRate', case when quotes_followed = 0 then 0 else round(100.0 * quotes_converted / quotes_followed) end,
      'signedAttributable', signed_attributable,
      'signedAccompanied', signed_accompanied,
      'collectedAttributable', collected_attributable,
      'collectedAccompanied', collected_accompanied,
      'discounts', discounts,
      'freeSessions', free_sessions,
      'recoveredAppointments', recovered_appointments,
      'cancellationsFollowed', cancellations_followed,
      'noShowsFollowed', no_shows_followed,
      'recoveredAfterCancel', recovered_after_cancel,
      'recoveredAfterNoShow', recovered_after_no_show,
      'recoveryRate', case when cancellations_followed + no_shows_followed = 0 then 0 else round(100.0 * (recovered_after_cancel + recovered_after_no_show) / (cancellations_followed + no_shows_followed)) end,
      'recoveredRevenue', recovered_revenue
    )
    from metrics where period = 'previous'
  )
)
from span
  )
  else jsonb_build_object('ready', false)
end;
$$;

revoke all on function public.bookea_seya_commercial_stats(uuid, timestamptz, text) from public;
grant execute on function public.bookea_seya_commercial_stats(uuid, timestamptz, text) to authenticated, service_role;
