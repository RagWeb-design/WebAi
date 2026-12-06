# Architecture « solutions gratuites uniquement »

Décision de l'agence : aucun abonnement, aucun moyen de paiement, aucune dépense API. Ce document dit ce qui est **construit**, ce qui est **branché**, les **limites vérifiées** des offres gratuites et les **points qui demandent une décision**.

## Légende de fiabilité
Les pages officielles ne sont pas lisibles depuis l'environnement de développement : les limites viennent d'extraits de recherche. **[S]** = relevé dans un extrait (à reconfirmer sur la page officielle), **[?]** = non trouvé. Les plafonds de WebAI sont volontairement **sous** ces limites et bornés par le code.

## Vue d'ensemble

| Fonction | Service gratuit | État dans le code | Activé ? |
|---|---|---|---|
| IA de l'assistant | Groq (ou tout service « chat/completions ») | Construit et branché (règles d'abord, modèle en complément) | **Non** : interrupteur, clé et modèle à fournir |
| Recherche d'entreprises | OpenStreetMap / Overpass | Construit et branché (`PROSPECTOR_PROVIDER=openstreetmap`) | **Non** : `fixture` reste le défaut |
| Recherche d'e-mails | Hunter Free | Construit (client, plafond, service) ; **non branché** à l'interface ni à l'assistant | **Non** |
| Envoi d'e-mails | Resend Free | Construit (émetteur) ; **non branché** (aucun bouton, aucune tâche) ; **refuse la prospection à froid** | **Non** |
| WhatsApp | liens `wa.me`, envoi manuel | Inchangé (déjà livré) | Oui |
| Analyse de sites | Playwright / Chromium existants | Inchangé | Inchangé |
| Base de données | Supabase actuel | Inchangé ; **aucune migration** | Inchangé |
| Hébergement | Vercel actuel (Preview) | Inchangé | Inchangé |

## Garde-fous communs (`src/integrations/`)
- **Aucun service actif par défaut.** Une clé seule n'active rien : il faut l'interrupteur explicite (`ASSISTANT_LLM_ENABLED`, `HUNTER_ENABLED`, `EMAIL_SENDING_ENABLED`) **et** les prérequis. Aucune valeur par défaut ni fictive.
- **Plafonds bornés par le code** : un plafond configuré ne peut pas dépasser l'offre gratuite (Hunter 50 crédits/mois, Resend 100/jour et 3 000/mois, Groq 1 000 requêtes et 200 000 jetons/jour, Overpass 100 requêtes/jour).
- **Réserver avant d'appeler.** `QuotaGuard` vérifie puis enregistre AVANT l'appel externe. Quota atteint : arrêt propre, message « Quota gratuit atteint : … Reprise le … Aucune requête n'a été envoyée et rien n'a été facturé », statut « Impossible actuellement », jamais de contournement. Un service sans plafond défini est refusé (fail-closed).
- **Compteurs dans `agency.events`** (type `quota.use`, compteurs seulement, aucune donnée personnelle) : **aucune migration**. Limite connue : « vérifier puis enregistrer » n'est pas atomique ; deux appels simultanés peuvent dépasser d'une unité, d'où des plafonds par défaut sous les limites publiées.
- **Aucune dépense possible** : pas de code de paiement, d'abonnement ou d'achat de crédits (test de frontière `integrations-boundaries`), seuls 4 hôtes sont contactés (`api.groq.com`, `api.hunter.io`, `api.resend.com`, `overpass-api.de`), en https.
- **Tests sans réseau** : un faux client HTTP est injecté ; le test échoue si le vrai `fetch` est appelé. **Aucun envoi réel d'e-mail**, aucun appel réel à Groq, Hunter, Resend ou Overpass pendant les tests.
- **Données fictives jamais présentées comme réelles** : la source `fixture` est annoncée « DONNÉES DE TEST FICTIVES » partout et exclue des listes de contact.

## 1. IA : Groq (`src/integrations/llm/`)
- **Principe** : les règles actuelles passent d'abord (aucun quota consommé, comportement inchangé). Le modèle n'est appelé que si les règles ne comprennent pas. Il appelle un outil unique `submit_plan` ; sa réponse est validée (types d'actions, bornes, secteurs, pays). **Le modèle n'agit jamais** : l'orchestrateur, la politique (confirmation des actions sensibles) et les agents existants font le reste. Testé : une action sensible proposée par le modèle n'est pas lancée sans confirmation.
- **Compatible avec d'autres fournisseurs** : une seule implémentation « chat/completions » (`OpenAiCompatibleProvider`) ; Groq = `https://api.groq.com/openai/v1`. Autre fournisseur : `ASSISTANT_LLM_PROVIDER=openai_compatible` + `ASSISTANT_LLM_BASE_URL` (https). Interface `LlmProvider` pour un connecteur différent.
- **Aucun modèle codé en dur** : Groq a annoncé en juin 2026 la dépréciation de `llama-3.1-8b-instant` et `llama-3.3-70b-versatile` **[S]**. Le modèle se choisit dans la console Groq (`ASSISTANT_LLM_MODEL`).
- **Limites gratuites [S]** : par organisation et par modèle ; un extrait tiers cite pour `openai/gpt-oss-120b` 30 requêtes/min, 1 000 requêtes/jour, 8 000 jetons/min et 200 000 jetons/jour, mais ces chiffres varient selon les sources ; **la table officielle est dans la console Groq**. Dépassement = erreur 429, pas de facturation **[S]**. Plafonds WebAI par défaut : 150 requêtes et 60 000 jetons/jour.
- **Carte bancaire** : aucune exigée pour l'offre gratuite selon la communauté Groq **[S]** (non confirmé par la documentation lue) ; un moyen de paiement n'est demandé que pour passer à l'offre payante. **N'en ajoutez aucun.**
- **Confidentialité** : e-mails et numéros masqués, aucune donnée de prospect envoyée. Groq conserve les journaux 30 jours par défaut ; l'option « zero data retention » existe dans les paramètres de données de la console **[S]** : à activer.
- **Repli** : quota, panne, délai, JSON invalide → règles seules, avec explication honnête ; jamais d'exception.

## 2. Recherche d'entreprises : OpenStreetMap / Overpass
- `OverpassProvider` implémente `PlacesProvider` : **changer de fournisseur = changer `PROSPECTOR_PROVIDER`** (Google, test, OSM, ou un futur fournisseur). `GuardedProvider` ajoute le cache et le plafond à toute source externe.
- **Politique des instances publiques [S]** : environ 10 000 requêtes et 1 Go par jour au plus, avec une consigne de diviser ces valeurs par 100 pour un usage régulier ; pas de scripts en parallèle ; mettre en cache et limiter ; une requête occupe un créneau et un dépassement renvoie HTTP 429 ; **l'usage commercial est à réserver à un serveur auto-hébergé ou payant**. WebAI : une requête à la fois, User-Agent `WebAI-Prospector/1.0` (+ adresse web optionnelle), aucune nouvelle tentative, 429/504 = arrêt propre, **20 requêtes/jour par défaut**, instances configurables.
- **Cache** : une même recherche (clé normalisée) n'appelle pas le service pendant `OVERPASS_CACHE_DAYS` (7 par défaut ; 1 jour si le résultat était vide) ; ses résultats sont déjà en base. L'assistant l'indique. Le cache ne stocke que la clé et un compteur (pas de table nouvelle, donc pas de migration).
- **Licence** : ODbL. Attribution « © les contributeurs d'OpenStreetMap » affichée dans l'assistant et dans Prospector. Le partage à l'identique vise les bases dérivées **rendues publiques** ; une base interne ne paraît pas concernée, **à faire confirmer** **[S]**.
- **Limites des données** : téléphones et sites web souvent absents, surtout hors grandes villes ; nombre demandé non garanti.
- **Point d'attention** : la requête Overpass n'a pas pu être exécutée contre un serveur réel depuis l'environnement de développement (réseau restreint). Elle est testée en construction et en lecture, **la première recherche réelle sur le Preview doit être vérifiée**.
- **Décision** : usage commercial de l'instance publique (voir « Décisions »).

## 3. Recherche d'e-mails : Hunter Free (`src/integrations/hunter.ts`)
- Offre gratuite : **50 crédits par mois**, renouvelés automatiquement, sans essai ni expiration ; 1 crédit par recherche couvrant 1 à 10 adresses d'un domaine (Domain Search) ; **aucun crédit si rien n'est trouvé** ; les demandes identiques dans le mois ne sont pas refacturées ; la lecture du compteur de compte (`/v2/account`) est gratuite **[S]**.
- **Jamais plus de 50 crédits** : (1) lecture du compteur RÉEL de Hunter avant chaque recherche (les crédits dépensés dans le tableau de bord Hunter comptent aussi) ; échec de lecture = recherche refusée (fail-closed) ; (2) refus si `crédits utilisés + coût maximal` dépasserait le plafond (≤ 50, défaut 40) ; coût maximal prudent = nombre d'adresses demandées (défaut 3) ; (3) compteur relu après l'appel : la consommation réelle est enregistrée.
- **Filtrage** : confiance ≥ 70, adresses génériques seulement par défaut (info@, contact@), domaine identique à celui du site, liste d'exclusion respectée. Stockage : `agency.contacts` (canal e-mail, coordonnée professionnelle publique). Journal : compteurs seulement.
- **État** : le service est prêt et testé mais **non branché** (aucun bouton, aucune étape d'assistant). Compte gratuit et clé à créer par vous.
- **Réserve** : la formulation « 1 crédit par adresse » ou « par 10 adresses » varie selon les extraits **[S]** ; la mesure du compteur réel rend le plafond fiable dans les deux cas.

## 4. Envoi d'e-mails : Resend Free (`src/integrations/resend.ts`)
- Offre gratuite : **100 e-mails/jour et 3 000/mois**, quotas incluant envois et réceptions ; au-delà, erreur 429 (`daily_quota_exceeded` / `monthly_quota_exceeded`), rien n'est mis en file ; limite de débit de 10 requêtes/s par équipe **[S]**. Clé d'idempotence (`Idempotency-Key`, 24 h) utilisée.
- **BLOCAGE DE POLITIQUE [S]** : l'Acceptable Use Policy de Resend **interdit la prospection à froid, les listes achetées et les contacts collectés**, et exige un consentement explicite ; un taux de plaintes ou de rebonds élevé peut mener à la suspension du compte. L'émetteur WebAI **refuse donc toute base d'envoi « prospection »** (`allowsColdOutreach = false`) et n'accepte que des messages avec consentement (réponses aux personnes qui ont écrit, accord préalable). **Resend ne convient pas à la première approche à froid, même avec des adresses trouvées par Hunter.**
- **Aucun envoi réel** : l'émetteur n'est construit que si `EMAIL_SENDING_ENABLED=true`, `EMAIL_PROVIDER=resend` et tous les prérequis sont là ; il n'est branché à rien. Les tests utilisent un faux client HTTP.
- Prérequis : domaine d'envoi vérifié (SPF, DKIM), adresse d'expédition et de réponse, adresse postale, lien de désinscription, webhooks de rebonds/plaintes signés (porte d'accès à adapter), table de campagnes (migration à autoriser plus tard). **Aucun domaine n'est acheté.**

## 5. WhatsApp, analyse de sites, Supabase, Vercel
Inchangés. WhatsApp : liens `wa.me`, envoi manuel, identité de l'expéditeur à confirmer (page Configuration). L'analyse de rendu avec Chromium n'est pas disponible dans les fonctions Vercel (limite existante : l'analyse statique reste active ; le rendu tourne sur un worker). L'usage commercial de Vercel Hobby n'est pas confirmé conforme (point permanent).

## Mise à jour 2026-12-06
- **OpenStreetMap / Overpass** : l'instance publique `overpass-api.de` refuse les connexions depuis Vercel (`ECONNREFUSED`) : **tentatives arrêtées**, Preview remis sur la source de test. Remplacement facilité par le **registre des sources** (`docs/SOURCES-ALTERNATIVES.md`). Les alternatives ne sont activées qu'après vérification de leurs conditions.
- **Import CSV** (`docs/IMPORT-CSV.md`) : voie gratuite pour de vraies entreprises.
- **Route d'auto-test supprimée.**
- **Groq** : prêt pour une NOUVELLE clé (empreintes, liste de clés révoquées, bouton de test, jeu d'évaluation) ; l'ancienne clé exposée est considérée compromise (`docs/COMPTES-GRATUITS.md` § D).
- **Hunter** : bouton testé de bout en bout contre un faux Hunter local, en attendant la validation du compte.

## Décisions confirmées (et suite)
1. **Resend** : autorisé **uniquement** pour les messages avec consentement explicite ; aucune prospection à froid. Demandes aux supports SES et Brevo : `docs/DEMANDE-SUPPORT-EMAIL.md` (à envoyer par vous).
2. **OpenStreetMap** : test contrôlé à très faible volume sur Preview (cache, attribution, limites). Configuration préparée dans `docs/PREVIEW-RUNBOOK.md` ; **aucune variable Vercel modifiée sans accord explicite**.
3. **Groq** retenu pour les tests : règles toujours prioritaires, modèle configurable, quotas stricts, repli sur les règles. Compte et clé : vous.
4. **Comptes** : aucun compte créé par moi, aucun moyen de paiement. Groq et Hunter : vous.
5. **Hunter** : bouton « Trouver l'e-mail » sur la fiche prospect (`/outreach/<id>`). Action humaine explicite, aucun enrichissement automatique, un crédit consommé seulement après vérification du quota (compteur réel lu, plafond 50). Une recherche par prospect et par 24 h, anti double clic.
6. **WhatsApp** : `OUTREACH_SENDER_NAME` et `OUTREACH_AGENCY_NAME` restent vides jusqu'à nouvel ordre.
7. **Quotas** : architecture commune étendue : portées (`global`, `client:<id>`, `user:<id>`, `subscription:<id>`), fournisseur, historique de consommation, coût estimé par unité, budget avec blocage automatique. L'application **par client/abonnement** exigera des tables (migration à autoriser) ; aujourd'hui seul le suivi existe, par chaînes de portée dans le journal d'événements.
8. **Assistant** : interpréteur à règles synchrone conservé ; tâches longues uniquement via la file `agency.jobs` (aucun second moteur).
