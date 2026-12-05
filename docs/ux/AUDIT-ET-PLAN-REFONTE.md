# Refonte du design et de l'expérience utilisateur de WebAI : audit et plan

Statut : **proposition, en attente de validation.** Aucun code n'a été modifié pour ce document.
Méthode de l'audit : lecture du code (`src/app`, 5 919 lignes d'interface, 32 pages, 9 modules) et mesures réelles dans Chromium sur
**28 écrans** avec des données de démonstration (base locale jetable, aucune donnée réelle), à trois formats : téléphone 390 px,
tablette 768 px, ordinateur 1280 px.

## 1. Ce qui fonctionne et doit être conservé

- Les couleurs passent par des variables (clair et sombre) et les pastilles de statut (classification, priorité, gravité, fiabilité) sont cohérentes entre modules.
- Accessibilité de base présente : `lang="fr"`, un seul `h1` par page, champs étiquetés, 40 messages `role="alert"`/`status`, focus visible, aucun texte sous 12 px.
- **Aucun débordement horizontal de la page** sur mobile (acquis des travaux précédents).
- Principe métier fort et propre à WebAI : « inconnu n'est pas mauvais » (barres hachurées des catégories non évaluées).
- Les 123 formulaires et leurs actions serveur, qui portent toute la logique métier : la refonte ne les touche pas.

## 2. Constats chiffrés

| Domaine | Mesure |
|---|---|
| Composants partagés | **Aucun** dossier de composants. 8 petits `ui.tsx` qui se dupliquent : `frDate` ×3, `StatusChip` ×3, `Section` ×2, `money` ×2, `SeverityChip` ×2 |
| Style | **427** styles en ligne, dont **266** `color: var(--muted)`. 14 variantes de classes pour les champs et boutons ; le message d'erreur est recopié 18 fois, le message de succès 17 fois ; ~190 couleurs Tailwind en dur (rose, emerald, amber) hors variables |
| Identité | Pas de logo, pas de typographie choisie (police système), pas d'échelle typographique, pas de tokens d'espacement, de rayons, d'ombres. 10 couleurs seulement |
| En-tête mobile | **101 px sur chaque page** (3 lignes de liens, soit 12 % de l'écran). 10 liens à plat, aucune page active marquée, aucun regroupement |
| Centre de contrôle | Deux navigations empilées : **environ 800 px (presque un écran entier) avant le premier contenu** sur téléphone |
| Tableaux | **27 tableaux sur 27 exigent un défilement horizontal** sur téléphone (hors la liste Auditor, déjà en cartes) |
| Cibles tactiles | **1 110 éléments sur 1 190 (93 %) font moins de 44 px** de haut. Les liens du menu font 20 px |
| Pages très longues | Onboarding 11 144 px (78 champs), Outreach 8 973 px, Ventes 8 733 px, Research 7 687 px, Auditor 7 616 px, Builder 5 313 px, sans sommaire ni sections repliables |
| Retours d'état | **0** `loading.tsx`, **0** `error.tsx`, **0** `not-found.tsx`. Aucun état « en cours » sur les boutons : une analyse peut durer plusieurs minutes sans signal. Le double clic qui a produit deux versions du Builder en est la conséquence |
| Interactions | 0 modale (les confirmations sont des formulaires directs), 3 composants client seulement |
| Accueil | La page d'accueil est la liste des « huit agents » avec du vocabulaire technique (zones, autonomie) : ce n'est pas un tableau de bord d'actions |
| Défaut à corriger | `/auditor` en format tablette : débordement de page (1017 px dans 768 px). Cause : le texte masqué `sr-only` de la dernière colonne n'est pas contenu par le conteneur défilant. Introduit par mon travail précédent, correctif d'une ligne |

## 3. Cible

Faire de WebAI un outil de travail **pensé pour le téléphone d'abord**, dont chaque écran répond à trois questions : où suis-je, que dois-je faire,
qu'est-ce qui attend ma décision. Un seul langage visuel pour les 9 modules.

### 3.1 Identité (proposition, à valider sur une maquette avant tout déploiement)

- **Sobriété premium, ADN vert conservé** : le vert profond actuel (`#0b6b57`) reste la couleur de marque ; fonds neutres légèrement verts, pas de crème ni de dégradés décoratifs.
- **Élément mémorable : le « couloir du prospect »**. Chaque prospect traverse le même parcours (détecté, analysé, démo, proposition, accord, livraison). Une frise d'étapes compacte, défilable au doigt, devient le fil conducteur visuel : fiche prospect, listes, accueil. Le reste de l'interface reste calme.
- **Typographie** : une seule famille sans empattement à chiffres tabulaires (candidates : Manrope, Figtree, Instrument Sans), choisie sur maquette ; échelle fixe (12, 14, 16, 20, 24, 32). Texte de saisie à 16 px minimum (évite le zoom automatique sur iPhone).
- **Formes** : rayons 10 et 16 px, deux niveaux d'ombre très doux, espacements sur une base de 4 px.
- **Signaux** : vert (réussi), ambre (à surveiller), rouge (bloquant), violet (aucun site), gris (inconnu) : les teintes actuelles, rangées en tokens sémantiques.

### 3.2 Architecture technique (en couches, sans dépendance lourde)

1. **Tokens** : `@theme` de Tailwind v4 dans `globals.css` (couleurs sémantiques, typographie, espacements, rayons, ombres, durées), clair et sombre.
2. **Composants** dans `src/components/ui/` : `Button` (primaire, secondaire, discret, danger, état « en cours »), `SubmitButton`, `Field` (champ, liste, zone de texte, case, avec aide et erreur), `Card`, `StatCard`, `Badge`/`StatusChip` (unifie les 8 variantes), `Notice`/`Toast`, `EmptyState`, `Skeleton`, `PageHeader`, `Section`, `SectionNav` (sommaire d'ancres), `DataList` (**cartes sur mobile, tableau dès 768 px**, ligne cliquable), `KeyValue`, `Dialog` (élément natif `<dialog>`), `Disclosure`, `ProgressSteps` (le couloir du prospect).
3. **Coque d'application** : téléphone = barre compacte (logo, titre de la page, bouton menu) + tiroir de navigation **groupé** (Prospection : Prospector, Auditor, Research ; Création : Builder, Publisher ; Commercial : Outreach, Ventes, Onboarding ; Pilotage : Centre de contrôle) avec page active marquée ; tablette = rail ; ordinateur = barre latérale. Le Centre de contrôle perd sa seconde navigation empilée.
4. **Modèles de page** : liste (filtres repliables, résultats en cartes), fiche (sommaire d'ancres, sections repliables, actions collées en bas de l'écran sur mobile), formulaire (sections guidées), tableau de bord.
5. **Retours d'état** : `loading.tsx` avec squelettes, `error.tsx` et `not-found.tsx` par module, `SubmitButton` qui se désactive et affiche « En cours… » (fin des doubles clics), message d'état unique réutilisé (les redirections `?ok=` et `?error=` actuelles sont conservées).
6. **Accessibilité** : cibles tactiles de 44 px minimum, contraste AA, focus visible, `prefers-reduced-motion`, zones sûres des téléphones.

### 3.3 Garde-fous pour ne rien casser

- **Aucune logique métier modifiée** : seuls `src/app/**` (présentation) et `src/components/**` changent. Actions serveur, requêtes, agents et base de données restent intacts.
- **Inventaire des fonctions avant/après** : un script liste, pour chaque page, ses formulaires (action, champs, boutons) et ses liens ; la comparaison avant/après prouve qu'aucune fonction n'a disparu.
- **Mesure automatique sur 3 formats** (390, 768, 1280 px) : débordement de page, tableaux qui défilent, cibles sous 44 px, texte sous 12 px, hauteur d'en-tête. L'outil utilisé pour cet audit devient un script du dépôt, avec des seuils qui font échouer le contrôle.
- Tests de rendu des pages (comme ceux déjà écrits pour l'Auditor), captures avant/après dans chaque livraison.
- Déploiement **Preview uniquement**, sur `deployment/vercel-production`.

## 4. Approches envisagées

| | Description | Pour | Contre |
|---|---|---|---|
| A. Tout refaire d'un coup | Nouveau design pour les 9 modules, déployé en une fois | Résultat uniforme immédiat | Très risqué : 32 pages et 123 formulaires touchés ensemble, impossible à valider sur téléphone module par module |
| **B. Socle, pilote, vagues (recommandée)** | Tokens et coque d'abord (toutes les pages en profitent tout de suite), puis un module pilote, puis les autres par vagues | Gain mobile visible dès la première livraison, validation sur votre téléphone à chaque étape, retour arrière facile | Cohabitation temporaire d'anciens et de nouveaux écrans, bornée à quelques livraisons |
| C. Habillage global seulement | Nouvelle navigation et nouvelles couleurs, sans refaire les composants | Rapide | Les tableaux, formulaires et pages longues restent à l'identique : c'est la « retouche cosmétique » que vous refusez |

## 5. Plan recommandé (approche B)

| Phase | Contenu | Livrable Preview |
|---|---|---|
| **0. Correctifs** | Défaut tablette `/auditor` ; script de mesure et d'inventaire ajouté au dépôt | Captures « avant » de référence |
| **1. Socle** | Tokens, polices, composants de base, **coque d'application** (tiroir mobile, navigation groupée, page active), `SubmitButton`, `loading`/`error`/`not-found`. **Maquette consultable sur téléphone** de l'identité avant de généraliser | Toutes les pages gagnent la nouvelle navigation, l'en-tête de 101 px disparaît, aucun écran métier n'est refait |
| **2. Pilote** | Accueil (tableau de bord d'actions), Prospector, Auditor (liste, rapport) avec `DataList`, `SectionNav`, `StatCard`, couloir du prospect | Revue sur votre téléphone avant d'aller plus loin |
| **3a. Création** | Research, Builder, Publisher | |
| **3b. Commercial** | Outreach, Ventes (formulaires lourds : sections guidées, barre d'actions collante) | |
| **3c. Onboarding** | Fiche projet de 11 000 px : sections repliables, étapes, formulaires guidés | |
| **3d. Pilotage** | Centre de contrôle : une seule navigation, tableaux en cartes, validations | |
| **4. Finitions** | Mode sombre complet, états vides et erreurs, performance, passe d'accessibilité, documentation du design system | Rapport final avant/après |

Chaque phase : tests verts, mesure des 3 formats, inventaire des fonctions identique, déploiement Preview, bilan présenté avant la suivante.

## 6. Hors périmètre

Logique métier, base de données, migrations, agents, Production, `main`, abonnements ou services payants (polices auto-hébergées au build, aucune
bibliothèque d'interface payante).
