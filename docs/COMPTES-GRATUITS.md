# Créer les comptes gratuits Groq et Hunter (guide pas à pas)

Ces étapes demandent **votre intervention** : je ne crée aucun compte et je ne vois jamais vos clés.
**Règles** : n'ajoutez **aucun moyen de paiement**. Si un écran demande une carte bancaire, **arrêtez-vous** et dites-le-moi : le service restera désactivé.
**Canal sécurisé** : la clé se saisit uniquement dans le tableau de bord Vercel (champ « Sensitive »), jamais dans la conversation, un fichier ou GitHub. Quand une clé est posée, dites-moi seulement « clé Groq posée » : je vérifie que la variable existe, sans pouvoir la lire.

## A. Groq (modèle de langage gratuit)
1. Ouvrez `https://console.groq.com` et créez un compte avec votre adresse professionnelle (e-mail, Google ou GitHub). Confirmez l'adresse.
2. Restez sur l'offre **gratuite** (« Free »). Ne passez à aucune offre « Developer » payante.
3. **API Keys** → *Create API Key* → nom `webai-preview`. Copiez la clé **une seule fois** (elle ne s'affiche plus ensuite).
4. **Settings → Limits** : notez les limites de VOS modèles (requêtes/jour, jetons/jour). La table officielle est là.
5. **Settings → Data controls** : activez « Zero Data Retention » si l'option est proposée.
6. **Models** : choisissez un modèle qui gère les appels d'outils (tool use). Notez son identifiant exact.
7. Vercel → projet **webai** → *Settings* → *Environment Variables* → *Add* (environnement **Preview** seulement, branche `deployment/vercel-production`, type **Sensitive** pour la clé) :
   - `ASSISTANT_LLM_PROVIDER` = `groq`
   - `ASSISTANT_LLM_API_KEY` = la clé (Sensitive)
   - `ASSISTANT_LLM_MODEL` = l'identifiant du modèle
   - `ASSISTANT_LLM_ENABLED` = `true` (en dernier)
8. Redéploiement Preview (je m'en charge quand vous dites « clé Groq posée »).

## B. Hunter (recherche d'e-mails, 50 crédits gratuits par mois)
1. Ouvrez `https://hunter.io` → *Sign up* (offre **Free**). Aucune carte requise sur l'offre gratuite selon Hunter ; sinon, arrêtez-vous.
2. Confirmez l'adresse e-mail.
3. Tableau de bord → **API** (ou *Settings → API*) → copiez la clé.
4. Notez la date de remise à zéro des crédits (affichée sur le compte).
5. Vercel → *Environment Variables* → Preview, branche `deployment/vercel-production` :
   - `HUNTER_API_KEY` = la clé (Sensitive)
   - `HUNTER_ENABLED` = `true` (en dernier)
   - facultatif : `HUNTER_MONTHLY_CREDITS_CAP` = `40` (maximum accepté : 50)
6. Sur une fiche prospect (`/outreach/<id>`), le bloc « Trouver l'e-mail » devient actif. **Un clic = une recherche** ; chaque recherche affiche les crédits consommés.

## C. Après la pose des clés
- Dites-moi « clé Groq posée » et/ou « clé Hunter posée » : je vérifie la présence des variables, je redéploie le Preview et je lance les tests de bon fonctionnement qui ne consomment presque rien (une demande libre pour Groq ; aucune recherche Hunter sans votre clic).
- Si vous voyez une demande de carte bancaire, un essai payant ou un « upgrade » obligatoire : arrêtez, capturez le message et envoyez-le-moi.
- Pour tout retirer : mettre `ASSISTANT_LLM_ENABLED=false` / `HUNTER_ENABLED=false`, ou supprimer les variables.

## D. Clé compromise : remplacement et révocation (à faire pour l'ancienne clé Groq exposée)
Une clé écrite dans une conversation est **compromise**, quel que soit le délai : elle doit être révoquée puis remplacée. WebAI n'utilisera jamais une clé listée comme révoquée.
1. **Révoquer** l'ancienne clé dans la console Groq (API Keys → supprimer / révoquer).
2. **Créer** une nouvelle clé (nom `webai-preview-2`), la copier une seule fois.
3. **Poser** la nouvelle clé dans Vercel (Preview, branche `deployment/vercel-production`, type **Sensitive**) : remplacer la valeur de `ASSISTANT_LLM_API_KEY`. Jamais dans une conversation.
4. **Empreintes** (facultatif mais recommandé), sur votre poste, sans afficher la clé :
   ```bash
   read -rs KEY; printf '%s' "$KEY" | npx tsx scripts/key-fingerprint.ts; unset KEY
   ```
   - pour la **nouvelle** clé : notez l'empreinte courte (8 caractères) ; la page `/configuration` affiche l'empreinte de la clé **active** : si elles sont égales, c'est bien la nouvelle ;
   - pour l'**ancienne** clé : copiez le « SHA-256 complet » dans la variable Vercel `REVOKED_API_KEY_SHA256` (non secrète, plusieurs hachages séparés par des virgules). Si l'ancienne clé est un jour reposée par erreur, WebAI la **refuse** (« CLÉ RÉVOQUÉE ») et ne l'utilise pas.
5. **Vérifier** : bouton « Tester la connexion Groq » (liste des modèles, 1 requête comptée), puis `ASSISTANT_LLM_ENABLED=true` en dernier.
6. **Évaluer** (facultatif, consomme le quota gratuit, jamais plus de la moitié du plafond du jour) : `npx tsx scripts/eval-llm.ts --confirm-network --max 25` avec les variables du modèle dans votre shell ; rapporte la réussite sur 18 cas français (7 nécessitent le modèle) et signale tout cas où le modèle devine une action qu'il ne devrait pas.

