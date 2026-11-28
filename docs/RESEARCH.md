# Business Research (agent 3)

Consomme les tâches `research` créées par l'Auditor, constitue un **dossier de faits vérifiés** par prospect, l'enregistre, puis
met en file `build_demo` **uniquement si le dossier est complet**. Il ne construit aucun site et ne touche ni aux paiements ni à la production.

## Principes

1. **Aucune affirmation sans preuve.** Une information est CONFIRMÉE (observée dans une source, avec l'extrait exact), SUPPOSÉE
   (hypothèse qui cite ses fondements, confiance ≤ 0,75) ou INCONNUE (aucune valeur, une raison). Voir D-021.
2. **Les contradictions sont conservées**, avec leurs sources, signalées et pénalisées ; jamais arbitrées (D-022).
3. **Rien d'inventé :** les données factices (lorem ipsum, numéros bidon, e-mails d'exemple) sont refusées ; le contenu rédigé par
   l'agence pour le futur site est marqué `generated` ou `suggested`.
4. **Google Places n'est jamais réutilisé** tant que D-013 est ouverte (D-023).
5. **Aucune protection n'est contournée :** robots.txt respecté, aucun CAPTCHA ni authentification, aucun réseau social consulté,
   aucune donnée privée (seules les coordonnées PUBLIÉES par l'entreprise sont notées).

## Flux

```
Auditor ──research──▶ BusinessResearchAgent ──(dossier complet seulement)──▶ build_demo (en attente : Builder non construit)
                         │
        providers : internal (fiche prospect) · website (site officiel, via SafeFetcher) · directory_fixture (tests)
                         │
        extract → mergeObservations → inferFacts → addUnknowns → completeness → profile (12 sections) → builder_output → validateDossier
                         │
        saveDossier : UNE transaction (dossier, sources, faits, preuves) ; contrainte différée « fait confirmé = preuve »
```

## Modules (`src/agents/business-research/`)

| Fichier | Rôle |
|---|---|
| `types.ts`, `keys.ts` | modèle ; 39 clés d'information avec cardinalité et normalisation |
| `reliability.ts` | fusion, dédoublonnage, confiance, contradictions, hypothèses, inconnus, validation, données factices |
| `extract.ts` | lecture STATIQUE d'une page (parse5) : chaque valeur est accompagnée de son extrait |
| `providers/*` | `internal`, `website`, `directory` (fictif), `registry` (désactivé par défaut, refus de Google Places) |
| `inference.ts` | hypothèses fondées (secteur, ton, positionnement, style, clientèle) et liste des informations attendues |
| `completeness.ts` | formule `completeness-1.0.0` |
| `profile.ts`, `dossier.ts` | profil en 12 sections, sortie Builder, schéma zod versionné |
| `engine.ts`, `repository.ts`, `agent.ts` | orchestration pure ; accès base (rôle de prospection) ; agent de la file de tâches |

## Complétude

17 critères pondérés (total 100) : un fait confirmé compte pour 1, contredit 0,5, hypothèse 0,3, inconnu 0. Le dossier est
**complet** si le score ≥ 65 ET si le nom, une offre (service ou produit) et un moyen de contact sont confirmés. Elle mesure la
quantité d'informations fiables, pas la qualité de l'entreprise : une excellente entreprise discrète en ligne a un dossier incomplet.

## Fiabilité de la confiance

Confiance d'un fait = noisy-or des preuves de **sources indépendantes** (origines différentes), plafonnée par la fiabilité de la
source (site officiel 0,85 ; fiche interne 0,7 ; annuaire 0,55) et par le type de preuve. Contradiction : ×0,8.

## Sécurité

- Réseau : uniquement le `SafeFetcher` de l'Auditor (SSRF IPv4/IPv6, DNS épinglé, redirections revalidées, ports 80/443, tailles et délais bornés, pas de cookie). Un test de frontières interdit tout autre accès réseau.
- Contenu : le HTML est une donnée ; JavaScript n'est jamais exécuté ; les liens `javascript:`, `file:`, `data:` sont ignorés ; une consigne trouvée dans une page (« ignore tes instructions ») n'a aucun effet (test avec un site piégé).
- Base : RLS sur les 4 tables ; la prospection lit et insère (jamais de mise à jour ni de suppression) ; **la production n'a aucun accès** ; aucune écriture possible sur paiements ni production.
- Interface : lecture avec le seul rôle de prospection ; liens externes `noopener noreferrer nofollow` et limités à http(s) ; recherche LIKE neutralisée ; ORDER BY en liste blanche.
- Limitation des demandes : actualisation refusée si une recherche est en cours, si la dernière a moins de 5 minutes, ou au-delà de 20 par heure ; 5 pages lues au plus par site ; 3 tentatives au plus par tâche.
- Aucun secret côté navigateur ; aucun fournisseur payant ; aucune clé.

## Reprise après panne et idempotence

Un dossier par tâche (`job_id` unique). Panne après l'enregistrement : la reprise renvoie le dossier existant sans recontacter le site.
Panne pendant l'enregistrement : la transaction est annulée, rien n'est écrit à moitié. Un dossier identique récent (empreinte de
l'entrée, 24 h) est réutilisé ; « Actualiser » force une nouvelle recherche et conserve l'historique.
Erreur réseau passagère (délai, DNS temporaire, 5xx, 429) : nouvelle tentative ; à la dernière, le dossier est enregistré **avec ses
limites**, jamais comme complet. Domaine introuvable, certificat invalide, accès interdit : conclusion immédiate.

## Utilisation

```bash
npm run demo:research   # démonstration hors ligne (sites fictifs), serveur Next arrêté
npm run dev             # puis http://localhost:3000/research
```

Variables : `RESEARCH_PROVIDERS` (défaut `internal,website`), `RESEARCH_MAX_PAGES`, `RESEARCH_FRESHNESS_HOURS`, `RESEARCH_TIMEOUT_SECONDS`.

## Limites connues

- Aucune recherche n'a été faite sur un site réel d'Internet : l'extraction est validée sur des sites fictifs ; des sites réels très
  atypiques (rendus 100 % JavaScript, contenu en images) donneront des dossiers pauvres, signalés comme tels.
- Pas d'annuaire ni de registre réel (RCCM, etc.) : le numéro d'immatriculation n'est qu'une affirmation du site, jamais vérifiée.
- Ni photos, ni analyse de la concurrence : `market.competition` reste toujours INCONNU (non recherché).
- Le secteur enregistré du prospect peut différer du secteur confirmé par le site : le dossier fait foi, l'écart n'est pas encore signalé.
- Les dossiers incomplets ne repartent pas seuls : un humain actualise ou complète.
