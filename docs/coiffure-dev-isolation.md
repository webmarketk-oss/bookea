# Environnement de développement Bookéa Coiffure

Cet espace travaille uniquement avec le projet Supabase `bookea-coiffure-dev`.

- URL autorisée : `https://gbejfgbbieiapmjjvskg.supabase.co`
- Production interdite : `bthsolaikixpzoglnbht`
- Aucune liaison Vercel dans `bookea-coiffure`
- Aucune clé dans Git, ni dans le chat

## Fichier local

Créer `bookea-coiffure/.env.local` à partir de `.env.example`.
Renseigner les clés uniquement dans ce fichier local.

## Contrôles

```bash
node scripts/verify-coiffure-isolation.mjs
node scripts/apply-coiffure-dev-schema.mjs
node scripts/seed-coiffure-dev-fictional.mjs
```
