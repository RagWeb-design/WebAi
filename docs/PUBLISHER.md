# Demo Publisher

Rend consultables, **sous contrôle humain**, les démonstrations générées par le Website Builder. Première version : **export ZIP local**. L'hébergement
distant est préparé (interface, schéma) mais **désactivé** et sans fournisseur. Aucun domaine, aucun projet Vercel ou Supabase, aucun service payant.

## Flux

```
Builder ─ version générée ─▶ validation HUMAINE (Builder) ─▶ autorisation de partage HUMAINE (Publisher) ─▶ publish_demo ─▶ export ZIP ─▶ téléchargement
                              décision n°1                       décision n°2 (distincte, datée, signée)      agent        (revérifié à chaque fois)
```

La **validation** (la version est bonne) et l'**autorisation de partage** (on peut la montrer à l'extérieur, pour N jours) sont deux actes distincts : deux tables,
deux dates, deux auteurs possibles. Aucun des deux ne remplace l'autre. L'agent ne peut accomplir ni l'un ni l'autre.

## Conditions de publication (toutes obligatoires)

| Condition | Code de refus |
|---|---|
| Le Website Builder a terminé (aucune génération en file ou en cours) | `builder_running` |
| Les vérifications automatiques ont réussi (`passed`, `passed_with_warnings`) | `build_not_verified` |
| Aucune erreur bloquante (rapport de validation) | `blocking_errors` |
| Version validée par un humain | `not_validated` |
| Dernière version (une version plus récente rend l'ancienne obsolète) | `superseded` |
| Version partageable disponible (fichiers `share`, dont l'accueil) | `share_unavailable` |
| Démonstration non expirée ni purgée | `demo_expired` |
| Prospect actif (ni opposition, ni refus) | `prospect_stopped` |
| Autorisation de partage explicite, active (non révoquée, non expirée), du bon périmètre | `no_share_authorization` |
| (canal hébergé) interrupteur activé + fournisseur autorisé | `hosting_disabled` |

Ces règles sont dans `rules.ts` (fonctions pures) **et** imposées par la base (migration 11, déclencheurs `demo_shares_guard` et `demo_publications_guard`). Tout refus est
consigné dans l'historique (`publication_refused`, avec les codes et les raisons) et la tâche passe à « humain requis ».

## Export ZIP (`package.ts`, `zip.ts`)

Contenu, sous un dossier racine unique `demo-<nom>-v<version>/` : toutes les pages HTML, `assets/*.css|js|svg|png|jpg|webp`, `robots.txt`, `README.md` (comment prévisualiser :
ouvrir `index.html`, ou `python3 -m http.server`), `SHA256SUMS.txt`, `site-metadata.json` (modèle, version, empreinte, dates ; aucun identifiant interne ni avis).
Uniquement la **version partageable** : jamais la version interne (« À confirmer », provenance). Déterministe : mêmes entrées, mêmes octets (empreinte stable).

Sécurité :
- chaque fichier est relu depuis le stockage et comparé à l'inventaire SHA-256 du Builder (altération = refus) ;
- chemins en liste fermée ; noms interdits (`.env*`, bases `.sqlite/.db/.sql`, clés `.pem/.key`, `.git`, `node_modules`, `id_rsa`…) ; secrets détectés par motif (clés privées, clés de paiement,
  `service_role`, variables d'infrastructure, JWT, URL de base de données, clés AWS, jetons GitHub) ; base SQLite déguisée détectée par sa signature ;
- ZIP : écriture et lecture sans dépendance ; **Zip Slip** refusé (absolu, `..`, `\`, lecteur Windows, `~`, doublons à la casse près, liens symboliques, entrées chiffrées, méthodes inconnues, bombes de
  décompression, CRC) ; l'extraction valide TOUTE l'archive avant d'écrire un seul fichier, ne sort jamais du dossier cible et n'écrase rien.

## Téléchargement, expiration, désactivation

- `decideDownload` revérifie **à chaque téléchargement** : publication active, non expirée, version à jour, autorisation toujours en vigueur et du même périmètre, validation humaine toujours positive,
  paquet reconstruit = empreinte enregistrée. Chaque téléchargement est consigné (humain, empreinte, taille).
- Expiration : `expires_at` = le plus proche de (autorisation, démonstration, `PUBLISHER_EXPORT_TTL_DAYS`). Tâche `purge_demo` : marque « expiré » (la base refuse d'expirer avant l'heure). Un export échu est refusé même avant cette tâche.
- Désactivation : par export (l'autorisation reste) ou de toute la démonstration (exports désactivés **et** autorisations révoquées : un nouveau partage exige une nouvelle autorisation). Définitive : une publication désactivée ne se réactive pas.

## Hébergement mutualisé (préparé, désactivé)

`hosting.ts` : contrat `HostingProvider` (`publish`, `unpublish`), registre **vide et figé**, `PUBLISHER_HOSTING_ENABLED=false` par défaut. Même activé avec un nom de fournisseur, rien n'est résolu tant
qu'un fournisseur n'a pas été ajouté au registre par une décision humaine (conditions commerciales vérifiées, autorisation explicite). Une page hébergée exige en plus une autorisation de périmètre
`hosted_preview` (distincte de `zip_export`), une URL HTTPS sans identifiants, et une expiration. Le schéma (`channel = 'hosted'`, `url`) est prêt.

## Données (migration 11, locale)

`demo_shares` (autorisations : humain, version validée et dernière, une active par version et périmètre, immuable sauf révocation), `demo_publications` (exports : idempotents par
autorisation + canal + empreinte, immuables sauf état), `demo_publication_events` (historique en ajout seul : autorisation, révocation, export, téléchargement, refus, désactivation, expiration).
Rôles : l'agent (`app_prospecting`) lit et enregistre une publication sous garde ; les actes humains passent par `app_admin` avec l'identité d'un humain déclaré ; la production n'a aucun accès.

## Interface

`/publisher` : métriques, filtre, liste (entreprise, version, vérifications, validation, partage, export, dates). `/publisher/[id]` : conditions (✓/✕ avec raison), autorisation
(formulaire explicite, révocation), export (préparer, télécharger, désactiver), hébergement (désactivé), historique. Téléchargement : `/publisher/[id]/export/[publicationId]`.

## Utilisation

```bash
npm run demo:publisher   # démonstration hors ligne (entreprises fictives), serveur Next arrêté
npm run dev              # puis http://localhost:3000/publisher
```
Variables : `PUBLISHER_EXPORT_TTL_DAYS` (14), `PUBLISHER_SHARE_DAYS` (14, durée proposée), `PUBLISHER_HOSTING_ENABLED` (false), `PUBLISHER_HOSTING_PROVIDER` (aucun).

## Limites connues

- Hébergement distant non construit (par choix) ; aucun lien public n'existe : le partage passe par le fichier ZIP remis par un humain.
- `purge_demo` fait expirer les exports mais ne supprime pas les fichiers de démonstration du Builder (conservation de l'historique) ; la purge physique reste à décider.
- Pas d'authentification du tableau de bord : l'identité « humaine » est celle déclarée dans la base locale (comme pour l'avis du Builder).
- Le message au prospect (agent 6) n'est pas construit : le Publisher ne met aucune suite en file.
- La détection de secrets repose sur des motifs : elle complète, sans remplacer, la génération par composants contrôlés du Builder (aucun secret n'y entre).
- Testé sur des entreprises fictives seulement ; l'ouverture après extraction est vérifiée dans Chromium (file:// et serveur local), pas sur tous les navigateurs.
