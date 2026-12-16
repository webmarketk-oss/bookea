-- Retour arrière des statistiques commerciales.
-- Supprime uniquement la fonction de lecture. Aucune ligne de centre,
-- de prospect, de devis, de paiement ou de rendez-vous n'est modifiée.
-- Après ce script, la page Statistiques redevient vide.

drop function if exists public.bookea_seya_commercial_stats(uuid, timestamptz, text);
