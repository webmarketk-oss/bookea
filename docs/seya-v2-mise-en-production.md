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

## Passage progressif, centre par centre

Aucun centre ne change de moteur à la publication. Le champ `settings.seya.engine` absent, ou toute valeur autre que `v2`, laisse le WhatsApp sur V1.

Depuis le Super Admin, carte du centre, « Moteur WhatsApp de ce centre » :

- V1 : le moteur actuel. Le message suivant reprend V1, sans redéploiement.
- V2 : le moteur validé dans le simulateur. Le message suivant utilise V2. Si le modèle ne répond pas, ce message-là reprend V1 et le centre reste en V2 pour le suivant.

Les options s'accordent une par une sur la même carte : récupération des annulations, récupération des No show, confirmation, suivi des devis, négociation. Une option fermée ne change pas la conversation. La fidélisation reste « Prochainement » et ne s'ouvre pas.

Le suivi des devis, une fois l'option et le suivi du centre ouverts, part par le cron de relance déjà en place. La négociation, la confirmation et la récupération agissent dans la réponse V2 quand la personne écrit. Elles n'ajoutent pas de cron.

La prise de rendez-vous V2 utilise le même enregistrement que V1. Le message de confirmation part après l'écriture dans l'agenda. Un créneau déjà pris n'est pas confirmé. L'acompte configuré sur le soin est annoncé dans ce message, pas avant. Une annulation ou une présence confirmée écrit une seule fois. Deux centres qui ont les mêmes horaires et les mêmes rendez-vous reçoivent les mêmes propositions, même si les lignes de l'agenda ne sont pas rangées pareil. Un jour fermé est exclu. Si le modèle V2 ne répond pas, ce message reprend V1 sans second envoi et sans effacer la mémoire V2 déjà enregistrée.

Les optimisations de lecture de Vichy et de Clermont-Ferrand ne sont pas étendues par cette publication. Leur généralisation attend la décision prise sur le rapport du 16 décembre.

Enregistrer le moteur ou une option depuis l'aperçu écrit le centre réel. Le WhatsApp de production n'en tient compte qu'après la publication de cette branche.

## Dernières étapes avant le déploiement

1. Dire explicitement de déployer. Cette branche ne part pas toute seule.
2. Attendre le 19 décembre 2026 à 10:00, heure de Paris, avant les scripts SQL. Les statistiques et le garde-fou de quota sont prêts, mais le rapport du 16 décembre ne justifie pas de les installer plus tôt.
3. Vérifier que `OPENAI_API_KEY` est présente sur l'environnement Production de Vercel. Sans elle, un centre passé en V2 reçoit V1 à chaque message.
4. Publier depuis cet arbre avec `git push origin HEAD:main`. Ne pas pousser la branche locale `main`.
5. Ne basculer aucun centre tout de suite. Commencer par un centre dont la mission n'est pas la prise de rendez-vous. Le retour à V1 se fait sur la même carte.
6. Le garde-fou de quota est `0020_seya_quota_guard.sql`. Il s'installe à la main, séparément de Seya V2. Le cron de cette branche ne le pose plus tout seul.
7. Laisser les optimisations de Vichy et de Clermont actives. Le serveur reste Large.

## Ordre le jour de la mise en production

À lancer depuis l'arbre de travail de `seya-v2`, après validation.

1. Attendre la fin de la surveillance, le 19 décembre 2026 à 10:00, heure de Paris, avant toute requête SQL.
2. Avant tout script, enregistrer la définition actuelle de `public.protect_seya_block()` depuis l'éditeur SQL. Installer ensuite, un fichier à la fois, via le session pooler (hôte `aws-0-eu-central-1.pooler.supabase.com`, port `5432`, base `postgres`, utilisateur `postgres.bthsolaikixpzoglnbht`). Le port `6543` ne sert pas. D'abord `0018_seya_commercial_stats.sql`, puis, seulement avec un accord séparé, `0020_seya_quota_guard.sql`. Aucun des deux ne réécrit les centres. La page Statistiques reste vide tant que l'application qui appelle la fonction n'est pas publiée.
3. Publier la branche validée, depuis cet arbre, avec `git push origin HEAD:main`. La branche locale `main` ne se pousse pas : elle est en retard sur `origin/main`.
4. Vérifier www.bookeai.fr. Le cron de relance WhatsApp actuel ne change pas de cadence. Tous les centres restent en V1 tant que le Super Admin ne choisit pas V2 pour l'un d'eux. Les confirmations et récupérations répondent dans la conversation V2 lorsque l'option est accordée et que le centre l'a ouverte.
5. Le suivi des devis, une fois cette branche publiée, utilise ce même cron. À l'enregistrement d'un devis avec la case Seya cochée, la prochaine relance est posée dans la file. Le cron existant l'envoie au jour prévu, avec le message enregistré par le centre, seulement si le centre a l'option et le suivi automatique ouvert. Aucun cron n'est ajouté. Avant cette publication, un devis enregistré depuis l'aperçu reste en file et aucun WhatsApp ne part.

## Fichiers SQL

| Fichier | État |
| --- | --- |
| `0015_rdv_taken_dates.sql` | Déjà appliqué en base. Il reste hors git. On ne le réapplique pas. |
| `0015_centers_bookea_admin_update.sql` | Fichier distinct, déjà dans l'arbre. Il ne fait pas partie de cette mise en production. |
| `0017_seya_v2.sql` | Tables de mémoire et de file. Le simulateur utilise le navigateur, pas ces tables. Elles restent en attente. |
| `0017_loyalty_program.sql` | Module fidélité « Prochainement ». Il reste en attente. |
| `0018_seya_commercial_stats.sql` | Lecture seule. À installer après le 19 décembre 2026 à 10:00, indépendamment de Seya V2. Retour : `0018_seya_commercial_stats_rollback.sql`. |
| `0019_seya_runtime.sql` | Verrou de cron et file WhatsApp. Pas installée. Sans elle, les crons et WhatsApp gardent le parcours actuel. |
| Suivi des devis | Aucune migration. Le devis est un événement `seya_quote` sur la fiche déjà existante. |
| `0014_webk_pilotage.sql` | Reste en pause. |
| `0020_seya_quota_guard.sql` | Garde le plafond existant. Aucune ligne n'est réécrite à l'installation. Retour : `0020_seya_quota_guard_rollback.sql`. Le cron ne l'installe pas. |

## Après la publication

- Un centre créé ensuite depuis le Super Admin démarre fermé, en attente d'autorisation.
- Les quotas déjà en base restent tels quels. Aucune ligne existante n'est réécrite par cette publication.
- Un abonnement expiré crée l'alerte « Coupez Seya » et laisse le quota. Un impayé laisse les droits. Le passage à « fermer les nouvelles conversations » se choisit centre par centre, dans la conduite du Super Admin.
- Le serveur reste Large. Aucun cron n'est ajouté.
- Les optimisations de Vichy et de Clermont restent actives. Le retour arrière d'une optimisation consiste à retirer `settings.seya.egress` du seul centre concerné.
