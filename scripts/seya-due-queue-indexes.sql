-- Index de la file d'échéance.
-- À lancer APRÈS 0011_seya_due_queue.sql, hors transaction, une commande à la fois,
-- pendant une minute calme. Ne pas coller ce fichier dans supabase/migrations :
-- un index construit dans la transaction de migration bloquerait les écritures.
-- Ces commandes ne suppriment aucune conversation et ne modifient pas data.

create index concurrently if not exists seya_conversations_welcome_due_idx
  on public.seya_conversations (welcome_due_at)
  where welcome_due_at is not null;

create index concurrently if not exists seya_conversations_relance_due_idx
  on public.seya_conversations (relance_due_at)
  where relance_due_at is not null;

create index concurrently if not exists seya_conversations_center_unchecked_idx
  on public.seya_conversations (center_id)
  where schedule_checked_at is null;
