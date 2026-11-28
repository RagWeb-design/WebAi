# src/production : code réservé à la zone P3

Ce dossier contiendra les clients des fournisseurs d'infrastructure (API Vercel, API de gestion
Supabase, accès temporaires par client). Règles, vérifiées par `tests/boundaries.test.ts` :

- Seul `src/runners/production.ts` peut importer ce dossier.
- Aucun fichier ailleurs ne peut référencer `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN` ou un secret
  équivalent.
- Rien n'est implémenté en Phase 1.
