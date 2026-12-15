-- À lancer seulement après le retour arrière des interrupteurs,
-- et seulement si le contrôle ci-dessous renvoie zéro.
-- Un accusé « sent » ou « calling » protège d'un second WhatsApp
-- quand la conversation n'a pas encore été réécrite.
-- Ce script ne supprime aucune conversation.

-- select status, count(*)
-- from public.seya_outbound_receipts
-- where status in ('calling', 'retry', 'sent')
--   and sent_at > now() - interval '2 days'
-- group by 1;

-- drop table if exists public.seya_outbound_receipts;
