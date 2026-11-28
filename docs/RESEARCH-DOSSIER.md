# Format du dossier de recherche et sortie du Website Builder

Versions : `schema_version` = **1.0.0** (dossier), `builder_output.version` = **1.0.0**. Une évolution incompatible change la version
majeure ; une évolution compatible (champ ajouté) change la mineure. Le Builder DOIT refuser une version majeure inconnue
(`validateDossier` le fait). Définition exécutable : `src/agents/business-research/dossier.ts` (zod).

## Dossier (`agency.research_dossiers.dossier`)

| Champ | Contenu |
|---|---|
| `business` | identifiant, nom, ville, pays, origine de la fiche prospect |
| `research` | tâche, fournisseurs utilisés et écartés, `restricted_excluded` (D-013), limites, observations rejetées, hypothèses écartées, durée, dossier précédent |
| `completeness` | score 0-100, `complete`/`incomplete`, formule, éléments indispensables manquants, détail par critère |
| `sources[]` | `ref` (s1…), fournisseur, type, URL, titre, date, statut HTTP, SHA-256, état (`ok`, `blocked_robots`, `blocked_destination`, `error`, `not_html`, `skipped`), fiabilité |
| `facts[]` | clé, valeur, statut `CONFIRMED`/`INFERRED`/`UNKNOWN`, confiance, `selfDeclared`, fondements, raison d'inconnu, conflit, `evidence[]` (source, type de preuve, **extrait**, valeur observée, confiance, date) |
| `conflicts[]` | clé et toutes les valeurs en désaccord avec leurs sources |
| `signals` | statistiques de ton et de palette (aucun texte brut conservé) |
| `audit` | résumé de l'audit du site (identifiant, classification, priorité, note) |
| `profile` | 12 sections : `general_presentation`, `commercial_identity`, `sector`, `products_services`, `target_clientele`, `apparent_positioning`, `visual_identity`, `digital_presence`, `observed_strengths`, `missing_information`, `commercial_opportunities`, `site_recommendations` |
| `builder_output` | voir ci-dessous |

Invariants (code, `CHECK` SQL, contrainte différée) : un fait `CONFIRMED` a ≥ 1 preuve avec extrait ; un `INFERRED` a des fondements et une
confiance ≤ 0,75 ; un `UNKNOWN` n'a ni valeur ni preuve et une raison ; une contradiction n'existe que sur une clé à valeur unique ; toute
référence (`sourceRef`, `fact_id`) existe ; aucune source `google_places`.

## Sortie Website Builder (`builder_output`, v1.0.0)

| Champ | Contenu |
|---|---|
| `readiness` | `ready`, éléments bloquants, complétude, notes (contradictions, affirmations non vérifiées) |
| `business_profile` | nom, nom officiel, immatriculation, secteur (+ statut de fiabilité), ville, pays, année de création, taille |
| `brand_identity` | promesse, ton et positionnement (+ statut), réassurance, différenciateurs, logo |
| `target_audience` | clientèle, besoins, problèmes résolus (+ statut) |
| `products`, `services` | nom, description, prix `{amount, currency}` si publié, `fact_id`, `self_declared` |
| `business_description` | texte, `origin` (`observed` / `generated`), faits |
| `contact_information` | téléphones, e-mails, WhatsApp, adresse, horaires, site, réseaux publiés, contradictions |
| `visual_direction` | couleurs, logo, polices, style, `origin` (`observed` / `inferred` / `suggested`), notes |
| `website_content` | accroche, sous-titre, à propos (chacun avec `origin`), points forts, témoignages (avec attribution), FAQ, avertissement |
| `recommended_pages` | `slug`, titre, raison, obligatoire |
| `calls_to_action` | WhatsApp, appel, e-mail ou formulaire ; l'action principale est unique |
| `verified_facts` | faits `CONFIRMED` : clé, valeur, confiance, déclaré par l'entreprise ou non, sources |
| `inferred_facts` | hypothèses : valeur, confiance, fondements |
| `missing_information` | clé, raison, impact (`blocking` / `important` / `minor`) |
| `source_references` | `ref`, URL, type, fournisseur, date, état |

### Règles de consommation par le Builder

1. Valider avec `validateDossier` avant toute lecture ; refuser en cas d'erreur ou de version majeure inconnue.
2. Ne reprendre tel quel que ce dont `origin = "observed"`. `generated` et `suggested` sont des propositions à faire valider.
3. Ne jamais présenter une valeur `self_declared` comme vérifiée (certifications, « meilleur… », témoignages).
4. Ne rien afficher de ce qui figure dans `missing_information` ; ne pas deviner (prix, horaires, adresse).
5. Si `readiness.ready = false`, ne pas construire de démonstration.
6. Une tâche `build_demo` porte `{ businessId, dossierId }` : le Builder lit CE dossier, pas « le dernier ».
