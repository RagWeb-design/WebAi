# Website Builder

Consomme les tâches `build_demo` (créées par Business Research pour les dossiers COMPLETS), transforme le dossier et le rapport de l'Auditor en un
**vrai site statique**, le vérifie dans un navigateur, et enregistre une version immuable. **La démonstration reste locale** : aucune URL
publique, aucun déploiement, aucun domaine, aucun projet Vercel ou Supabase. Un humain valide ; le partage externe est un acte humain ultérieur.

## Flux

```
Research ──build_demo {businessId, dossierId}──▶ WebsiteBuilderAgent ──(aucune suite automatique)
   1 plan      choix du modèle (secteur, nature de l'offre), pages selon les données confirmées
   2 config    SiteConfig v1.0.0 validée (zod) + provenance de chaque texte
   3 render    deux sites : « review » (interne) et « share » (partageable)
   4 static    validation statique des deux versions
   5 browser   Chromium : 390 / 768 / 1280 px, menu, navigation, clavier, formulaire, console, performance, captures
   6 store     fichiers (écriture atomique) puis UNE transaction : site_configs (démo, expirante) + site_builds (version immuable)
```

## Types de sites (modèles)

| Modèle | Secteurs | Particularités |
|---|---|---|
| `restaurant-warm` | restaurant | carte avec prix, horaires, héros bandeau, titres à empattement |
| `hotel-elegant` | hôtel | héros centré, aéré, chambres et services, demande de disponibilité |
| `professional-clean` | cabinet, santé | sobre, expertises, prise de rendez-vous |
| `shop-catalog` / `product-showcase` | commerce | catalogue ; ou quelques produits phares en grandes cartes |
| `services-solid` | auto, BTP, services | prestations, demande de devis |
| `beauty-soft` | beauté | arrondis doux, prestations et tarifs |
| `corporate-showcase` | immobilier, éducation, autre | présentation institutionnelle |
| `generic-vitrine` | secteur incertain | vitrine minimale |

Pages possibles : Accueil, À propos, Services, Produits/Carte, Galerie (seulement avec images du client), FAQ, Contact, Mentions légales (si le nom officiel
ET une immatriculation ou une adresse sont confirmés). Une page sans données n'est pas créée. L'ordre des sections de l'accueil dépend du modèle.

## Fiabilité des informations (D-029, D-030)

- Affiché comme fait : uniquement CONFIRMED. Les affirmations de l'entreprise (promesse, avantages, FAQ) sont reprises mais marquées « déclaré » en version interne.
- INFERRED : sert à choisir le modèle et le style ; jamais écrit.
- UNKNOWN : section omise (partageable) ou « À confirmer » (interne). Jamais de prix, témoignage, certification, année, adresse ou coordonnée inventés.
- Contradictions : aucune des deux valeurs n'est publiée ; la version interne les montre.
- Aucun logo, image ni avis repris d'un tiers. Images du client : PNG/JPEG/WebP vérifiés, texte alternatif obligatoire.
- Prospect Google Places : aucune donnée Places (D-013) ; le dossier de recherche en est déjà exempt.

## Sécurité

- Le HTML est généré par échappement strict ; les URL (tel:, mailto:, wa.me, https) sont reconstruites à partir de cibles validées ; les couleurs sont validées en hexadécimal.
- Aucun script d'un prospect : le site n'embarque que `site.js` (menu, animation, formulaire de démonstration ; aucune requête). Aucun `style` en ligne ; CSP : `default-src 'none'`.
- Le navigateur de validation n'a aucun accès réseau (tout hors du serveur local éphémère est refusé) ; Service Workers bloqués.
- Prévisualisation : l'URL ne contient qu'un identifiant et un chemin validé par liste fermée (traversée refusée) ; isolée dans un `iframe sandbox="allow-scripts"` ; `noindex` ; version partageable servie seulement après validation humaine.
- Base : `site_builds` immuable ; avis humain = `agency.is_admin()` + identité vérifiée ; « prête » réservé aux humains ; aucun accès pour la production.
- Aucun achat, aucune clé, aucun appel externe, aucune migration distante.

## Validation et rapport

Chaque version enregistre : verdict (`passed`, `passed_with_warnings`, `partial`, `failed`), contrôles par catégorie pour les deux versions, erreurs, avertissements,
performance mesurée, contrastes, comparaison avec le rapport de l'Auditor (indicative), notes (omissions, contradictions), inventaire des fichiers (SHA-256), captures.
Seul un verdict `passed` ou `passed_with_warnings` peut être validé par un humain.

## Utilisation

```bash
npm run demo:builder    # démonstration hors ligne (sites fictifs + Chromium), serveur Next arrêté
npm run dev             # puis http://localhost:3000/builder
```

Variables : `BUILDER_DEMO_TTL_DAYS` (30), `BUILDER_BROWSER_ENABLED` (true), `BUILDER_BROWSER_TIMEOUT_SECONDS` (120). Fichiers : `.data/demos`, captures : `.data/builder-shots` (ignorés par git).
Chromium : `npx playwright-core install chromium` (voir docs/AUDITOR.md).

## Limites connues

- Jamais testé sur le dossier d'une vraie entreprise : les contrôles sont validés sur des dossiers produits à partir de sites fictifs.
- Pas de téléversement d'images dans l'interface (le moteur les accepte) : la galerie n'apparaît pas tant que le client n'en fournit pas.
- Le formulaire est démonstratif (aucun envoi) ; pas de carte, pas d'avis, pas de logo.
- Les liens externes (WhatsApp) ne s'ouvrent pas dans l'aperçu isolé (cadre sans fenêtres) : « Ouvrir seul » les rend utilisables.
- L'état « en cours » n'est pas détaillé étape par étape en temps réel (génération synchrone en local) ; les six étapes sont listées à l'issue.
- Le secteur ou le style jugé d'après des hypothèses peut ne pas plaire : l'avis humain tranche.
- Les performances sont mesurées sur un serveur local ; elles ne préjugent pas d'un hébergement réel.
- Publication partageable (agent 5), message au prospect (agent 7) et production (agent 8) ne sont pas construits.
