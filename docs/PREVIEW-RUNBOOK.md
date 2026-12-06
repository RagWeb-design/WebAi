# Preview : vérifications, tests contrôlés et activations (aucune variable Vercel modifiée sans accord)

> **Mise à jour 2026-12-06.** (1) Les tentatives sur `overpass-api.de` sont **arrêtées** : `PROSPECTOR_PROVIDER` est revenu à `fixture` sur le Preview ; la voie réelle est l'**import CSV** (`docs/IMPORT-CSV.md`) ; les autres instances sont à qualifier (`docs/SOURCES-ALTERNATIVES.md`). (2) La **route d'auto-test `/api/selftest/osm` est supprimée** (code, signature, scripts, tests, exemption du proxy) et ses trois variables sont neutralisées : **à supprimer dans le tableau de bord Vercel** (`SELFTEST_ENABLED`, `SELFTEST_EXPIRES_AT`, `SELFTEST_PUBLIC_KEY`, Preview). Les §§ 2 et 2 bis ci-dessous sont conservés comme **historique**, ne plus les exécuter.

## 1. Déploiement vérifié : commit `95f9156`
- Statut : **READY** (cible Preview, jamais Production). Build compilé, vérification TypeScript réussie, aucune erreur ; seuls des avertissements d'outillage (version de Node imposée par `engines >=22`, scripts d'installation d'`esbuild`).
- URL du déploiement : `https://webai-llyjzbemm-ai-web9.vercel.app` ; alias de branche : `https://webai-git-deployment-vercel-production-ai-web9.vercel.app`. L'accès demande le mot de passe de la porte d'accès.

### Pages à tester sur ce déploiement
| Page | À vérifier |
|---|---|
| `/configuration` | sections « Consommation » (0 / plafond pour chaque service), « WhatsApp », « Prospector », « Assistant », « Recherche d'e-mails », « E-mail » ; tout « Désactivé » ou « À renseigner » ; aucune clé affichée ; source « Données de test (fictives) » |
| `/assistant` | « Trouve 3 restaurants à Conakry » : prospects créés, avis « DONNÉES DE TEST FICTIVES » ; une demande libre (« j'aimerais des clients ») : « non compris », sans erreur |
| `/prospector` | badge « source : données de test fictives » ; prospects de test libellés « Données de test (fictives) » |
| `/outreach/whatsapp` | aucune entreprise de test dans la liste |
| `/outreach`, fiche d'un prospect | non-régression (messages, validations) |

## 2. Test contrôlé OpenStreetMap (à très faible volume)
**État : CONFIGURÉ sur Preview (2026-12-05), avec votre autorisation.** Variables posées dans Vercel, environnement **Preview**, branche `deployment/vercel-production` (aucun secret ; `OSM_CONTACT_URL` volontairement non renseignée : aucune adresse inventée) :

| Variable | Valeur du test |
|---|---|
| `PROSPECTOR_PROVIDER` | `openstreetmap` |
| `OVERPASS_DAILY_REQUEST_CAP` | `5` (au plus 5 requêtes par jour, très en dessous de la politique) |
| `OVERPASS_CACHE_DAYS` | `7` |
| `OSM_CONTACT_URL` | adresse web du site de l'agence (facultatif ; **jamais une adresse e-mail personnelle**) |
| `OVERPASS_ENDPOINTS` | laisser vide (instance publique principale) |

Protocole (3 recherches distinctes, puis une répétition, puis le dépassement) :
1. `/assistant` : « Trouve 5 restaurants à Conakry ». Attendu : avis « Source : OpenStreetMap (gratuit) … ODbL », prospects `openstreetmap`, **aucune confirmation demandée** (source gratuite), attribution visible dans Prospector.
2. Même demande à nouveau : attendu « cette recherche a déjà été faite récemment : aucune nouvelle requête (cache) ».
3. Une autre ville / un autre secteur : 1 requête consommée ; `/configuration` affiche `n / 5`.
4. Au-delà de 5 requêtes distinctes dans la journée : étape « Impossible actuellement » avec « Quota gratuit atteint … Reprise le … ».
5. Vérifier que la **première** requête réelle aboutit : la requête Overpass n'a pas pu être validée contre un serveur réel depuis l'environnement de développement. En cas d'erreur 4xx/5xx ou de 0 résultat inattendu, **ne pas insister** (le cache et le plafond protègent l'instance) et me transmettre le message affiché.
Retour arrière : supprimer `PROSPECTOR_PROVIDER` (retour automatique à la source de test).

Rappels de politique : instance publique, une requête à la fois, User-Agent identifié, aucune nouvelle tentative immédiate, usage commercial intensif déconseillé par l'instance (volume volontairement minimal).

## 2 bis. Tester sur le Preview sans communiquer le mot de passe

**Pourquoi une authentification humaine est indispensable (constat vérifié).** Toute l'application est fermée par une porte d'accès propre à WebAI (`src/proxy.ts`, identifiants Basic). Les identifiants sont des variables Vercel de type *Sensitive* : l'API Vercel ne renvoie jamais leur valeur, **même à moi**, et seul vous la connaissez. Le lien de partage Vercel que j'utilise pour joindre un déploiement ne franchit que la protection *Vercel Authentication* : sur le Preview, il s'arrête sur la réponse 401 « Authentification requise » de la porte de WebAI (constaté sur `703a995`). Il n'existe donc aucun moyen légitime pour moi de naviguer sur le Preview sans ces identifiants, sauf à **ouvrir une deuxième entrée** dans l'application (point suivant), ce que je ne fais pas sans décision de votre part : ce serait un affaiblissement de la protection.

**Trois voies, de la plus sûre à la plus intrusive :**
| Voie | Principe | Statut |
|---|---|---|
| **C. Test réel depuis l'environnement d'exécution** | le même code (assistant → Prospector → Overpass), la même configuration (plafond 5, cache 7 jours), contre le **vrai** Overpass, avec une base locale ; ne touche ni le Preview ni Supabase | préparé : `REAL_OSM=1 npx vitest run tests/real-osm.test.ts` ; en attente de l'ouverture réseau (voir `docs/BILAN-TESTS.md`) |
| **A. Test humain sur le Preview** (recommandée pour la dernière vérification) | **vous** ouvrez le Preview dans **votre** navigateur (vous saisissez vous-même vos identifiants ; rien n'est communiqué), puis suivez le protocole du § 2 ; ensuite `/configuration` affiche les compteurs et l'historique réels | 👤 à faire, 5 minutes |
| **B. Auto-test signé temporaire** | une route unique, active seulement en Preview, si `SELFTEST_ENABLED=true`, authentifiée par signature **Ed25519** : Vercel ne détient que la **clé publique** (`SELFTEST_PUBLIC_KEY`, Sensitive), la clé privée reste chez l'opérateur du test (aucun secret partagé ne transite par une conversation : un secret HMAC avait été envisagé puis écarté pour cette raison) ; expiration automatique (`SELFTEST_EXPIRES_AT`, moins de 12 h) ; usage unique des signatures ; plafond 5 ; rapport sans donnée d'entreprise ; supprimée après validation | **construite et déployée (autorisée)** ; premier résultat réel : voir `docs/BILAN-TESTS.md` § 0 (échec de connexion à `overpass-api.de`, `ECONNREFUSED`) |

**Ce que vous lisez à la fin du test humain (voie A)** : sur `/configuration`, « Consommation » doit afficher `5 / 5` pour les requêtes OpenStreetMap après les 5 recherches distinctes, « Historique » une ligne `overpass` par jour, et la 6e recherche une étape « Impossible actuellement ». Envoyez-moi ces chiffres (ou une capture) : aucun mot de passe n'est nécessaire.

## 3. Activation de Groq (quand vous aurez créé le compte et la clé)
**Vous créez le compte et la clé ; la clé ne se saisit que dans Vercel (Preview, type Sensitive), jamais dans une conversation ni dans git.** Aucun moyen de paiement : si un écran en demande un, arrêtez-vous.
| Variable | Valeur |
|---|---|
| `ASSISTANT_LLM_PROVIDER` | `groq` |
| `ASSISTANT_LLM_API_KEY` | votre clé (secret) |
| `ASSISTANT_LLM_MODEL` | un modèle listé dans **votre** console Groq (aucun modèle n'est codé en dur) |
| `ASSISTANT_LLM_ENABLED` | `true` (dernière variable à poser) |
| `ASSISTANT_LLM_DAILY_REQUESTS` / `ASSISTANT_LLM_DAILY_TOKENS` | facultatifs ; défauts 150 / 60 000, bornés par le code |
**Vérifier la clé sans la montrer** : sur `/configuration`, le bouton « Tester la connexion Groq » (visible dès que la clé est posée, même avant `ASSISTANT_LLM_ENABLED`) liste les modèles disponibles pour votre clé (aide au choix de `ASSISTANT_LLM_MODEL`) ; aucune génération, 1 requête comptée.

Dans la console Groq : activer « zero data retention » (paramètres de données). Tests : une commande simple (« Trouve 5 restaurants à Conakry ») **ne consomme aucun quota** ; une demande libre consomme 1 requête ; au-delà du plafond ou en cas de panne : retour aux règles avec explication. Retour arrière : `ASSISTANT_LLM_ENABLED=false`.

## 4. Activation de Hunter (quand vous aurez créé le compte gratuit et la clé)
**Vérifier la clé sans la montrer** : bouton « Tester la connexion Hunter » sur `/configuration` (visible dès que la clé est posée) : lit le compteur de crédits (gratuit, aucun crédit consommé). Variables Preview : `HUNTER_API_KEY` (secret), `HUNTER_ENABLED=true`, facultatif `HUNTER_MONTHLY_CREDITS_CAP` (défaut 40, maximum 50). Ensuite, sur la fiche d'un prospect (`/outreach/<id>`), le bloc « Trouver l'e-mail » affiche les crédits du mois et un bouton ; **chaque recherche exige votre clic**, une par prospect et par 24 h, et se bloque d'elle-même si le plafond est atteint. Retour arrière : `HUNTER_ENABLED=false`.

## 5. Assistant, tâches longues et file de travaux
Aucun second moteur n'a été créé. L'interpréteur à **règles** reste synchrone pour les actions rapides ; l'appel au modèle, s'il est activé, est un seul appel court (8 s maximum, 20 s au plus) dans la requête, avec repli sur les règles. Toute tâche longue (recherche, audit, génération, préparation de messages) passe **uniquement** par la file existante `agency.jobs` (`agency.enqueue_job` puis le runner existant) : c'est déjà le cas de toutes les actions de l'assistant. Le bouton Hunter est un appel externe unique et court, pas une tâche longue.
