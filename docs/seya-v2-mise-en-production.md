# Mise en production de Seya V2

Cette procédure reste prête. Elle s'exécute seulement après la validation des essais, et seulement quand la mise en production est demandée explicitement.

La production actuelle reste `origin/main` au commit `993cdf0`. L'aperçu à tester est la branche `seya-v2` :

https://bookea-git-seya-v2-landing-d88f.vercel.app/dashboard/seya-v2

Cet aperçu lit et écrit la même base que www.bookeai.fr. Le simulateur lui-même est en lecture seule. Depuis cet aperçu, créer un centre, enregistrer une conduite, un quota ou une fiche Seya écrit en production. Les essais se font dans le simulateur.

## Essais dans le simulateur

1. Ouvrir l'aperçu, choisir le centre, la formule d'essai et le moteur.
2. Le modèle premium et la formule restent ceux de la conversation, y compris après un rafraîchissement. Ils se changent après « Effacer cet essai ».
3. Chaque réponse V2 affiche le modèle réellement utilisé et le temps en millisecondes. Si le premium a été demandé et que la clé est absente, la ligne indique `scripted-preview` et le motif de repli. Le sélecteur reste sur premium pour le message suivant.
4. Une conversation de 30 échanges garde le premier message dans le contexte. La mémoire et les droits de la formule restent ceux du premier tour.
5. Le serveur Large et la surveillance Supabase jusqu'au 19 décembre 2026 à 10:00, heure de Paris, restent inchangés pendant ces essais.

Le moteur premium appelle OpenAI seulement si `OPENAI_API_KEY` est présente sur l'environnement Vercel de l'aperçu. Elle n'est pas dans `.env.local`. Sans cette clé, chaque message premium affiche l'aperçu de secours.

## Ordre le jour de la mise en production

À lancer depuis l'arbre de travail de `seya-v2`, après validation.

1. Attendre la fin de la surveillance, le 19 décembre 2026 à 10:00, heure de Paris, avant toute requête SQL.
2. Installer une seule migration, `supabase/migrations/0018_seya_commercial_stats.sql`, via le session pooler (hôte `aws-0-eu-central-1.pooler.supabase.com`, port `5432`, base `postgres`, utilisateur `postgres.bthsolaikixpzoglnbht`). Le port `6543` ne sert pas pour ce fichier. La page Statistiques affiche ensuite les chiffres. Avant cette installation, elle reste vide.
3. Publier la branche validée, depuis cet arbre, avec `git push origin HEAD:main`. La branche locale `main` ne se pousse pas : elle est en retard sur `origin/main`.
4. Vérifier www.bookeai.fr. Le cron de relance WhatsApp actuel ne change pas de cadence. Les confirmations et récupérations V2 répondent dans le simulateur tant qu'elles ne sont pas activées pour un centre depuis le Super Admin, sur la production déjà publiée.
5. Le suivi des devis, une fois cette branche publiée, utilise ce même cron. À l'enregistrement d'un devis avec la case Seya cochée, la prochaine relance est posée dans la file. Le cron existant l'envoie au jour prévu, avec le message enregistré par le centre, seulement si le centre a l'option et le suivi automatique ouvert. Aucun cron n'est ajouté. Avant cette publication, un devis enregistré depuis l'aperçu reste en file et aucun WhatsApp ne part.

## Fichiers SQL

| Fichier | État |
| --- | --- |
| `0015_rdv_taken_dates.sql` | Déjà appliqué en base. Il reste hors git. On ne le réapplique pas. |
| `0015_centers_bookea_admin_update.sql` | Fichier distinct, déjà dans l'arbre. Il ne fait pas partie de cette mise en production. |
| `0017_seya_v2.sql` | Tables de mémoire et de file. Le simulateur utilise le navigateur, pas ces tables. Elles restent en attente. |
| `0017_loyalty_program.sql` | Module fidélité « Prochainement ». Il reste en attente. |
| `0018_seya_commercial_stats.sql` | Seule migration à installer, après le 19 décembre 2026 à 10:00. |
| Suivi des devis | Aucune migration. Le devis est un événement `seya_quote` sur la fiche déjà existante. |
| `0014_webk_pilotage.sql` | Reste en pause. |
| Déclencheur de quota | Préparé dans le worktree `bookea-quota-production`, installation désarmée (`QUOTA_TRIGGER_INSTALL_ENABLED = false`). Il ne part pas avec Seya V2. |

## Après la publication

- Un centre créé ensuite depuis le Super Admin démarre fermé, en attente d'autorisation.
- Les quotas déjà en base restent tels quels. Aucune ligne existante n'est réécrite par cette publication.
- Un abonnement expiré crée l'alerte « Coupez Seya » et laisse le quota. Un impayé laisse les droits. Le passage à « fermer les nouvelles conversations » se choisit centre par centre, dans la conduite du Super Admin.
- Le serveur reste Large. Aucun cron n'est ajouté.
- Les optimisations de Vichy et de Clermont restent actives. Le retour arrière d'une optimisation consiste à retirer `settings.seya.egress` du seul centre concerné.
