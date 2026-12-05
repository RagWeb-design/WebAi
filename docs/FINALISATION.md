# Finalisation des fonctionnalités : études et préparations

Statut : **études + préparations hors-ligne**. Aucune dépense, aucun abonnement, aucune migration, aucun envoi réel, aucun déploiement Production.

Les tableaux comparatifs à jour (sources de données, modèles de langage, fournisseurs d'e-mails) sont dans `docs/COMPARATIFS.md`.

## Fiabilité des informations de ce document

| Marque | Sens |
|---|---|
| **[vérifié]** | lu dans le dépôt ou dans une source officielle consultée pendant cette étude |
| **[à vérifier]** | connaissance générale non confirmée : les pages officielles des fournisseurs (Google, e-mail, jeux de données ouverts) étaient **inaccessibles depuis l'environnement de travail** (réseau restreint). Ne pas décider un budget sur ces points sans les confirmer sur la page du fournisseur. |

Les prix Anthropic ont été relevés dans la documentation officielle intégrée à l'outillage (version du 2026-11-03) **[vérifié]**.

---

## 1. Prospector : une vraie source de données

### Situation **[vérifié dans le code]**
- Abstraction `PlacesProvider` ; deux fournisseurs : `FixtureProvider` (données fictives) et `GooglePlacesProvider` (payant, code déjà écrit). Sélection : `PROSPECTOR_PROVIDER` = `fixture` (défaut) ou `google_places` + `GOOGLE_PLACES_API_KEY`.
- Plafond par recherche : `PROSPECTOR_MAX_RESULTS_PER_RUN` (40 par défaut, 200 max). L'assistant exige une **confirmation** avant toute recherche sur source payante.
- La base accepte déjà `source = 'openstreetmap'` (contrainte sur `agency.businesses.source`) : un fournisseur OSM ne demande **aucune migration**.
- **Fait cette étape** : les entreprises `source = 'fixture'` sont **exclues** de la liste WhatsApp et de toute préparation de contact (WhatsApp et e-mail), signalées « Données de test (fictives) » dans Prospector, et l'assistant l'annonce. Test automatisé à l'appui.

### Options

| Option | Coût | Limites | Compatibilité |
|---|---|---|---|
| **A. Import manuel / fichier CSV** de vos propres listes réelles | Aucun | Vous fournissez les données (et êtes responsable de leur licéité). Aucune découverte automatique. | `source = 'manual'` déjà supporté. Un écran d'import serait du code simple, sans fournisseur externe. |
| **B. OpenStreetMap (Overpass / Nominatim)** | Gratuit **[à vérifier]** | Licence ODbL : attribution et partage à l'identique des bases dérivées **[à vérifier]**. Les serveurs publics ont des limites d'usage équitable **[à vérifier]**. Couverture téléphone/site web souvent faible hors grandes villes, en Afrique en particulier **[à vérifier]**. | Nouveau `OsmProvider` implémentant `PlacesProvider` (~1 fichier). Aucune migration. |
| **C. Google Places (déjà codé)** | Payant à la requête, grille par champs demandés (téléphone et site web = gamme plus chère) **[à vérifier]** ; crédit gratuit mensuel variable selon les périodes **[à vérifier]** | Conditions d'utilisation limitant la conservation/mise en cache des contenus Google, hors identifiant de lieu **[à vérifier, critique]** : WebAI enregistre les fiches en base ; il faut confirmer que c'est permis avant tout usage réel. Couverture Afrique inégale hors capitales **[à vérifier]**. | Prêt côté code ; il manque une clé (secret) et un plafond de budget côté Google. |
| **D. Foursquare Places API** | Crédits gratuits puis payant **[à vérifier]** | Conditions de stockage à vérifier ; couverture Afrique à vérifier. | Nouveau fournisseur à écrire. |
| **E. Jeux de données ouverts (Overture Maps, FSQ OS Places)** | Gratuit en licence ouverte **[à vérifier]** | Fichiers de plusieurs Go : pipeline d'import hors ligne, **inadapté à Vercel Hobby** (fonctions courtes). Licences à lire. | Import par lot hors plateforme, puis `source = 'manual'`/autre. |
| Extraction de sites/annuaires par scraping | — | Risque juridique et de conditions d'utilisation. **Non recommandé.** | — |

### Recommandation
1. **Maintenant, sans coût** : option A (import CSV) pour travailler sur de vraies entreprises dès aujourd'hui, + option B (OSM) en exploration gratuite si la couverture de vos villes cibles est suffisante (test sur 2-3 villes avant décision).
2. **Option C seulement après** : lecture des conditions Google sur la conservation des données, création d'un compte de facturation avec **plafond de dépense** côté Google, puis autorisation explicite de votre part.

**Décision requise de votre part** : choix de la source (A, B, C, D) et, si payante, budget mensuel maximal.

---

## 2. Assistant WebAI : un vrai modèle de langage

### Principe d'intégration (orchestrateur et agents **inchangés**)
- L'interface `Interpreter` (`src/workspace/intents.ts`) existe pour cela. Un `LlmInterpreter` transforme le texte libre en **intentions typées** (les mêmes que les règles) ; ensuite `policy.ts` classe, l'orchestrateur exécute avec les agents existants, `assistant.run_*` journalise. Le modèle **ne lance jamais d'action directement**.
- Définition des outils = les types d'intentions (recherche, analyse, préparation WhatsApp/e-mail, consultations…), sorties validées par schéma (strict) puis par Zod. Tout paramètre invalide ou ambigu → question de clarification, jamais d'exécution « dans le doute ».
- **Repli** : si le modèle est indisponible, trop lent, hors budget ou répond de façon invalide, l'interpréteur à règles actuel prend le relais (la plateforme ne tombe jamais en panne à cause du modèle).
- **Confidentialité** : n'envoyer au modèle que le texte de la demande et un contexte minimal (zone, compteurs). **Pas** de téléphones, e-mails ni contenus de prospects. Les résultats chiffrés affichés à l'écran restent calculés localement.
- **Clé API** : variable d'environnement serveur **de l'application web uniquement** (`ASSISTANT_LLM_API_KEY`), jamais dans le code ni sur GitHub, jamais envoyée au navigateur, jamais dans l'environnement du runner.
- **Garde-fous de coût** : `max_tokens` bas, plafond de requêtes par jour compté dans `agency.events` (aucune migration), plafond de dépense défini côté fournisseur, journalisation du nombre de jetons.
- **Adaptations** : 1 module `llm-interpreter.ts`, 1 module de budget, 1 variable de configuration, tests avec un faux modèle (aucun appel réel). Estimation : petite à moyenne.

### Fournisseurs et coûts

**Anthropic (Claude)** **[vérifié]**, prix par million de jetons, entrée / sortie :

| Modèle | Entrée | Sortie | Remarque |
|---|---|---|---|
| Claude Haiku 5.5 | 0,10 $ | 0,50 $ | le moins cher ; suffisant pour de la classification d'intentions |
| Claude Sonnet 5.5 | 2 $ | 10 $ | plus robuste sur les demandes ambiguës |
| Claude Opus 5.5 | 4 $ | 20 $ | inutile pour ce besoin |

Estimation indicative (hypothèse de ma part : ~2 000 jetons d'entrée et ~300 de sortie par demande ; le raisonnement interne ajoute de la sortie) : environ **0,35 $ pour 1 000 demandes avec Haiku 5.5**, environ **7 $ pour 1 000 demandes avec Sonnet 5.5**. Nécessite un compte API Anthropic **séparé** de l'abonnement Claude, avec carte ou crédit prépayé : **dépense à autoriser par vous**.

**Autres fournisseurs (Mistral, OpenAI, Google Gemini)** **[à vérifier]** : tous proposent des API payantes à l'usage avec appel d'outils ; je n'ai pas pu relever leurs tarifs. Un fournisseur européen (Mistral) peut être préféré pour des raisons de localisation des données ; à confirmer. Le `LlmInterpreter` serait écrit avec une petite interface de fournisseur pour permettre d'en changer.

**Contraintes de la plateforme** : Vercel Hobby limite la durée des fonctions **[à vérifier]** ; le modèle choisi doit répondre en quelques secondes (Haiku/Sonnet à faible effort conviennent).

**Décisions requises** : fournisseur, modèle, budget mensuel maximal, et accord pour la création du compte API.

---

## 3. Outreach : fournisseur d'envoi d'e-mails

### Livré (sans aucun envoi)
- `src/workspace/email-sender.ts` : port `EmailSender`, `DisabledEmailSender` (implémentation **par défaut : refuse tout**), `RecordingEmailSender` (double de test en mémoire, ne sort jamais du processus), `validateOutgoing` (adresses valides, objet/texte non vides, aucun champ `{{…}}` restant, **lien de désinscription https obligatoire**, **adresse postale obligatoire**, clé d'idempotence).
- Page **Configuration** (`/configuration`) : état de préparation, sans clé affichée, `Envoi d'e-mails : Désactivé`.
- Tests automatisés (`tests/workspace-readiness.test.ts`). Aucun appel réseau.

### Comparaison (tous compatibles techniquement : API HTTPS ou SMTP, appelables depuis le serveur)

| Fournisseur | À vérifier avant choix **[à vérifier]** |
|---|---|
| Resend | politique sur la prospection à froid (orienté transactionnel) ; tarifs ; limites du plan gratuit |
| Brevo | politique sur la prospection B2B à froid (exige souvent des preuves d'opt-in) ; plan gratuit limité par jour |
| Amazon SES | très bas coût à l'usage ; accès « production » à demander ; seuils stricts de rebonds/plaintes ; vérification de domaine |
| Postmark | orienté transactionnel, politique stricte sur le non sollicité |
| Mailgun | plans et conditions à vérifier |

Point **déterminant** : la politique d'utilisation acceptable de chaque fournisseur vis-à-vis des e-mails de **prospection à froid**. Plusieurs la limitent ou l'interdisent ; un compte suspendu après une première campagne coûterait cher en réputation. Réputation du domaine : prévoir un **sous-domaine dédié** à la prospection plutôt que le domaine principal.

### Exigences de configuration
1. Domaine d'envoi (idéalement sous-domaine) + **SPF, DKIM, DMARC** (chez le registrar), validés dans le tableau de bord du fournisseur.
2. Variables serveur : `EMAIL_PROVIDER`, `EMAIL_API_KEY` (secret), `EMAIL_FROM_ADDRESS`, `EMAIL_REPLY_TO`, `OUTREACH_POSTAL_ADDRESS`.
3. Boîte de réponse surveillée.
4. Lien de désinscription public et traitement immédiat (la liste de suppression `agency.suppression_list` existe déjà) ; réception des **rebonds / plaintes** par webhook (à construire).
5. Base légale et information des destinataires par zone : **à valider avec un conseil juridique**.
6. Emplacement de la clé : l'environnement du runner refuse seulement les clés d'infrastructure listées (`assertNoInfraSecrets`) ; une clé e-mail n'en fait pas partie. **Décision à prendre** : la clé vit dans l'application web (action humaine « envoyer ») plutôt que dans le runner automatique. Recommandation : **application web uniquement**, envoi déclenché par une action humaine confirmée, jamais en arrière-plan.
7. Sortie réseau : vérifier la compatibilité avec la politique décrite dans `docs/EGRESS-PROXY.md`.

### Non construit volontairement
Le connecteur du fournisseur, la table des campagnes (migration non autorisée), les webhooks. Rien n'est simulé.

**Décisions requises** : fournisseur, domaine/sous-domaine d'envoi, adresse d'expédition et de réponse, adresse postale, validation juridique, budget.

---

## 4. WhatsApp : identité de l'expéditeur et de l'agence

- Aucune valeur fictive n'a été renseignée. La page **Configuration** affiche pour chaque variable : *Configuré* (avec la valeur, non secrète) ou *À renseigner*.
- Variables à définir (non secrètes) dans l'environnement **Preview** de Vercel : `OUTREACH_SENDER_NAME` (nom de la personne qui signe), `OUTREACH_AGENCY_NAME` (nom de l'agence).
- Tant qu'elles manquent : les messages gardent `{{VOTRE_NOM}}`, Outreach refuse de valider un message à trous et **WebAI n'ouvre pas WhatsApp** avec un message incomplet. Comportement déjà testé.

**Décision requise** : me communiquer les deux valeurs réelles (ou les saisir vous-même dans Vercel Preview).

---

## 5. Migrations

Voir `docs/MIGRATION-ANALYSE.md`. **Aucune migration n'a été exécutée.**
