# Installation

## 1. Windows 11

1. Installez Node.js 22 LTS ou plus récent : https://nodejs.org (vérifiez avec `node -v` et `npm -v`).
2. Installez Git pour Windows : https://git-scm.com/download/win (vérifiez avec `git --version`).
3. Clonez le dépôt et installez :

```powershell
git clone https://github.com/RagWeb-design/WebAi.git
cd WebAi
npm install
npm run check
npm run dev
```

Docker n'est pas nécessaire : la base de développement est PGlite, dans le dossier `.data/` (ignoré par git).

## 1 bis. Essayer le Prospector en local

```powershell
npm run dev                 # puis ouvrez http://localhost:3000/prospector
npm run agent:prospect -- --sector restaurant --city Conakry --limit 20   # serveur Next arrêté
npm run db:local:reset      # repartir d'une base locale vide
```

Par défaut, les données sont **fictives** (« Exemple »). Aucun appel payant n'est possible sans
`PROSPECTOR_PROVIDER=google_places`, une clé, et une confirmation explicite.

## 2. Variables d'environnement

```powershell
copy .env.example .env.local
```

`.env.local` n'est jamais publié (voir `.gitignore`). Pour développer sans aucune clé, laissez les
valeurs vides.

## 3. Créer le projet Supabase dédié (à faire par vous)

Le projet doit être **exclusivement** réservé à AI Web Agency. N'utilisez ni le projet Health Platform ni
un autre projet existant.

1. Ouvrez https://supabase.com/dashboard et choisissez votre organisation.
2. **New project**. Nom : `ai-web-agency-dev`. Choisissez la région la plus proche de vous.
3. Générez un mot de passe de base de données fort et conservez-le dans un gestionnaire de mots de passe.
4. Gardez les options de sécurité par défaut (RLS activé).
5. Une fois le projet prêt : **Project Settings → Database → Connection string** (mode *Session pooler*,
   compatible IPv4) et copiez l'URL dans `DATABASE_URL` de `.env.local`. Le mot de passe de la
   base ne doit apparaître que là.
6. Dites-moi quand le projet existe. Je vous présenterai alors les migrations prévues
   (`supabase/migrations/`) **avant** de les appliquer. Aucune migration distante n'est lancée sans votre
   approbation explicite.

Vérification de l'isolement : dans le tableau de bord, le projet `ai-web-agency-dev` ne doit contenir que
les tables de ce dépôt. Les clés `service_role` et le mot de passe de la base ne vont jamais dans git.

## 4. Clé Google Places (optionnel, payant à la consommation)

Sans clé, le Prospector travaille sur des données de test clairement fictives. Pour une vraie recherche :
activez Places API (New) dans Google Cloud, créez une clé restreinte à cette API, fixez un plafond de
budget, puis placez-la dans `GOOGLE_PLACES_API_KEY`. Cela engage une dépense : confirmez-la d'abord avec
l'agence.
