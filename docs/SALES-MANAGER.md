# Sales Manager (agent 7)

Du prospect « intéressé » (Outreach) au **dossier prêt pour l'onboarding**. L'agent **prépare** ; un **humain décide** de tout ce qui engage l'agence ou l'argent.
Aucun paiement n'est encaissé, confirmé ou transféré par la plateforme ; aucun devis n'est envoyé ; aucune infrastructure n'est créée.

## Architecture

| Élément | Emplacement |
|---|---|
| Agent (tâche `follow_up`, A1) | `src/agents/sales-manager/agent.ts` : `intake`, `qualify`, `prepare_proposal`, `prepare_handoff`, `scan` |
| Règles de statuts (miroir de la base) | `rules.ts` ; SQL `agency.sales_transition_allowed` ; comparé sur les 16 × 16 × 2 combinaisons |
| Montants (entiers en unités mineures) | `money.ts` : GNF 0 décimale, USD et EUR 2 ; aucun taux de change |
| Qualification (confirmé / déduit / inconnu) | `qualification.ts` |
| Calcul des prix | `pricing.ts` (catalogue configuré par un humain, jamais d'estimation) |
| Devis (contenu, empreinte, texte, PDF) | `quotes.ts`, `pdf.ts` (générateur PDF minimal, sans dépendance) |
| Paiements (comptage de ce qu'un humain a vérifié) | `payments.ts` |
| Dossier de transfert | `handoff.ts`, contrat `onboarding-handoff/1.0` |
| Contrôles de validation | `validation.ts` |
| Accès aux données | `repository.ts` : `SalesRepository` (agent, lecture et préparation) et `SalesAdminRepository` (actes humains) |
| Migration | `supabase/migrations/20261201000013_sales_manager.sql` (locale seulement) |
| Interface | `/sales`, `/sales/[id]`, `/sales/pricing`, impression et PDF d'un devis, téléchargement d'une pièce jointe |
| Démonstration fictive | `npm run demo:sales` |

Rôles : `app_prospecting` (l'agent et les pages en lecture), `app_admin` (actes humains, avec l'identité d'un humain déclaré dans `agency.admins`),
`app_production` (aucun accès aux tables commerciales ; il interroge seulement les fonctions de barrière).

## Pipeline (16 statuts)

Nouveau prospect intéressé → Qualification en cours → Besoins identifiés → Proposition à préparer → Proposition envoyée manuellement → Négociation →
Offre acceptée → Acompte attendu → Acompte partiellement payé → Acompte confirmé → Projet prêt pour onboarding → Solde attendu → Paiement complet confirmé →
Vente terminée ; sorties : Perdu (jusqu'à la négociation), Annulé (jusqu'au paiement complet).

- L'agent ne pose que les trois premiers statuts d'avancement (qualification, besoins identifiés, proposition à préparer). Tout le reste est un acte humain,
  ou une **conséquence** d'un acte humain enregistré (envoi déclaré, accord du client, paiement confirmé, transfert validé).
- Les conditions d'entrée sont vérifiées par la base, même pour un humain : « proposition envoyée » exige une version déclarée envoyée ; « offre acceptée »,
  un accord enregistré ; les statuts d'acompte, des paiements confirmés ; « prêt pour onboarding », un transfert validé ; « paiement complet », le total confirmé.
- Une opportunité naît d'un prospect dont l'approche est « intéressé », hors liste de suppression ; une seule opportunité active par prospect.
- Un paiement intégral reçu avant la validation du transfert laisse le statut à « acompte confirmé » (la barrière de livraison est ouverte, le statut suit le transfert).

## Qualification

Champs : entreprise, contact, coordonnées, secteur, type de site (vitrine, e-commerce, réservation, hôtelier, restaurant, services, professionnel, catalogue,
personnalisé), objectif, nombre de pages, fonctionnalités, besoins particuliers, langues, délai, budget indicatif, urgence.

- **Confirmé** : dit par le client, saisi par un humain, avec sa source. **Déduit** : tiré d'une donnée existante, à confirmer. **Inconnu** : non établi.
- L'agent n'écrit que « déduit » ou « inconnu » ; il ne remplace jamais une valeur confirmée (la base refuse). Historique conservé, une seule valeur courante.
- Requis pour un devis : entreprise, contact, type de site, nombre de pages, objectif. Pour le transfert : en plus, coordonnées et langues, tous **confirmés**.

## Tarification

Catalogue (`sales_price_items`, `sales_prices`, `sales_discounts`) géré par un administrateur : prestation de base, pages supplémentaires, fonctionnalités, design
personnalisé, intégrations, maintenance, hébergement, services, frais exceptionnels, remises autorisées. **Aucun prix n'est pré-rempli ni inventé.**

- Un tarif par devise (GNF, USD, EUR, autres ajoutables). Aucune conversion : une prestation sans tarif dans la devise du devis n'est pas proposée.
- L'agent reprend le prix du catalogue au centime (la base refuse tout autre prix pour une ligne d'agent). Fonctionnalité demandée mais absente du catalogue :
  point bloquant « à chiffrer » ; le devis ne peut pas être validé tant qu'il est ouvert.
- Remises : l'agent n'applique que les remises « applicables par l'agent », dans le plafond réglé (0 % par défaut). Un humain applique les autres ; une ligne
  hors catalogue ou un prix dérogatoire exige une justification, consignée.
- Toute modification de tarif ou de réglage est consignée (ancien, nouveau, auteur humain).

## Devis

Numéro unique `DV-AAAA-NNNNN`, versions successives. Statuts d'une version : brouillon → validé → envoyé manuellement → accepté / refusé ; remplacé, retiré.

- Contenu : client, projet, lignes, quantités, prix, remises, total, conditions de paiement, délai (« à convenir » si inconnu), conditions particulières, dates de création et d'expiration.
- **Valider** (humain) fige le contenu et le prix : une empreinte SHA-256 du contenu exact est enregistrée ; la base refuse toute modification (texte, lignes, prix, totaux).
  Toute modification passe par une **nouvelle version** ; la nouvelle validation remplace l'ancienne. Une altération directe de la base est détectée par l'empreinte.
- La validation est refusée si : prix différent du catalogue, date d'expiration dépassée ou trop lointaine, emplacement « {{…}} » non rempli, prestation à chiffrer, remise incohérente.
- **Envoyé manuellement** = un humain déclare avoir envoyé le devis lui-même (PDF ou impression). La plateforme n'envoie jamais rien.
- **Accepté / refusé** : enregistrement humain de la réponse du client (canal, preuve), lié à l'empreinte de la version exacte, impossible sur un devis non envoyé ou expiré. Ajout seul.

## Paiements

- Acompte minimal **50 %** (plancher inscrit en base, non réductible, arrondi à l'avantage de l'agence) ; solde avant la mise en ligne finale.
- Moyens configurables : virement bancaire, Mobile Money, Orange Money, autres (instructions de marche à suivre uniquement : aucun identifiant bancaire n'est stocké).
- Un humain **déclare** un paiement (référence, montant, devise, moyen, preuve éventuelle). Un paiement déclaré **ne compte pour rien**.
- Un humain le **confirme** après avoir vérifié le montant sur le relevé (méthode de vérification obligatoire) ou le **rejette**. Confirmé ou rejeté, il devient immuable.
  Le montant confirmé peut différer du déclaré (c'est le relevé qui fait foi) ; le cumul confirmé ne dépasse jamais le total ; devise identique à celle du devis ; référence unique par moyen.
- Une preuve du client (capture, reçu) est une pièce jointe, pas une confirmation bancaire. Réglage optionnel : confirmation par un autre humain que le déclarant.
- Le statut suit les paiements confirmés : partiel, acompte confirmé, paiement complet. Les rejetés ne comptent pas.

## Règles financières et barrières de production

Les fonctions `agency.deposit_paid`, `fully_paid` et `has_accepted_deal` (migration 6) sont **étendues**, pas contournées : elles considèrent aussi une vente du Sales Manager
(accord enregistré ; acompte confirmé ≥ seuil ; total confirmé). Sans acompte confirmé : la tâche `provision`, les projets de production et les déploiements de production restent refusés.
Sans solde confirmé : mise en ligne et livraison refusées. Une opportunité perdue ou annulée referme les barrières.

## Validation humaine : ce que l'agent ne peut jamais faire

Confirmer un paiement, accepter un devis au nom du client, valider ou envoyer un devis, accorder une remise non autorisée, modifier un paiement confirmé, fixer un tarif,
déclarer une vente gagnée, déclencher un achat ou un déploiement, créer une infrastructure, changer un compte bancaire. Garanti à trois niveaux : privilèges SQL et RLS,
gardes de déclencheurs, et tests de frontières sur le code source.

## Transfert vers Client Onboarding

Contrat `onboarding-handoff/1.0` : client, devis accepté (version exacte et empreinte), services convenus, cahier des besoins confirmé, montants (total, acompte confirmé,
solde restant), besoins techniques (statique ou dynamique : une indication à confirmer, jamais une décision d'infrastructure), statut de validation humaine.
Brouillon préparé par l'agent **seulement** si le devis est accepté, l'accord enregistré et l'acompte confirmé ; validé par un humain si aucun point bloquant n'est ouvert
et si les sept informations requises sont confirmées. Un transfert validé est immuable ; un seul par opportunité. **Rien n'est créé** (ni compte, ni projet, ni déploiement).

## Historique

`sales_events` : ajout seul, auteur (humain ou agent) horodaté par la base, pas par l'appelant. Chaque acte financier ou commercial y laisse une trace.

## Interface

`/sales` : prospects intéressés, opportunités en cours, propositions préparées, devis en attente et acceptés, ventes gagnées et perdues, montants des opportunités, acomptes attendus et
confirmés, soldes restants, chiffre d'affaires confirmé et encaissé (calculé **uniquement** depuis les paiements confirmés, une ligne par devise, jamais additionnées).
`/sales/[id]` : profil et historique Outreach, besoins et qualification, conditions, devis et versions (impression, PDF), négociation, points bloquants, paiements, transfert, documents, historique.
`/sales/pricing` : catalogue, remises, moyens de paiement, devises, réglages. Chaque acte engageant demande une case de confirmation explicite.

## Tests

`tests/sales-rules.test.ts` (unité), `tests/sales-db.test.ts` (SQL, RLS, permissions, devis, immutabilité), `tests/sales-payments.test.ts` (décisions, paiements, barrières, transfert, historique),
`tests/sales-agent.test.ts` (tâches, idempotence, reprise après panne), `tests/sales-boundaries.test.ts` (frontières du code source et de la migration). Interface parcourue dans un navigateur
(copie isolée du projet, base fictive), ordinateur et téléphone.

## Limites restantes

- Aucune authentification du tableau de bord (comme les phases précédentes) : l'identité humaine est celle de la base locale.
- Pas de remboursement ni d'annulation d'un paiement confirmé (volontairement immuable) : une erreur se corrige par une écriture humaine séparée, hors de ce module.
- Une seule chaîne de devis par opportunité ; fonctionnalités rapprochées du catalogue par correspondance exacte du libellé ou du code (sinon « à chiffrer »).
- Pas de signature électronique : l'accord du client est enregistré par un humain avec sa preuve, pas vérifié cryptographiquement.
- Le statut Outreach « converti » n'est pas posé automatiquement. PDF minimal fait main (polices standard, accents WinAnsi). Interface en français seulement.
- Pas de relances commerciales après l'envoi d'un devis (seulement des alertes d'échéance). Aucun modèle de langage : textes de devis issus de gabarits.
- Migration locale uniquement (PGlite) : non appliquée à un Supabase distant ; la recette sur Postgres réel reste à faire.
