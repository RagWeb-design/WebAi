# Import CSV d'entreprises réelles

Page **Prospector → Importer une liste d'entreprises (CSV)**. Gratuit, aucun service externe. Source enregistrée : « manual » (affichée « Import / saisie (réel) »).

## Fichier
- 256 Kio et **200 lignes** au plus par import ; première ligne = en-têtes ; séparateur virgule, point-virgule ou tabulation (détecté) ; BOM, guillemets doublés et retours à la ligne dans un champ gérés.
- **Colonne obligatoire : `nom`.** Colonnes reconnues (accents, casse et synonymes indifférents) :

| Colonne | Synonymes | Règles |
|---|---|---|
| `nom` | name, entreprise, société, raison sociale | obligatoire, 120 caractères au plus |
| `ville` | city, localité, commune | absente : avertissement (les doublons se détectent moins bien) |
| `pays` | country, code pays | code ISO à 2 lettres ou nom du pays ; vide : « pays par défaut » du formulaire ; inconnu : ligne refusée |
| `téléphone` | tel, phone, mobile, whatsapp | format international (`+224…`) ; numéro guinéen local à 9 chiffres accepté ; sinon ignoré avec avertissement |
| `site` | site web, website, url | adresse invalide ignorée avec avertissement ; une page Facebook est reconnue comme telle |
| `adresse` | address | 200 caractères au plus |
| `secteur` | category, activité | restaurant, hôtel, santé, auto, commerce, beauté, construction, éducation, immobilier, services ; sinon déduit du nom |
| `e-mail` | courriel, mail | format valide, jamais ajouté s'il figure sur la liste d'exclusion |

Exemple :
```
nom;ville;pays;téléphone;site;secteur;e-mail
Maquis du Port;Conakry;Guinée;+224 622 11 22 33;maquis-du-port.example;Restaurant;contact@maquis-du-port.example
```

## Fonctionnement
- **Aperçu** : lit le fichier, applique les mêmes contrôles que l'import réel (doublons en base, exclusions) et annonce ce qui serait importé. **N'écrit rien** (ni prospect, ni tâche, ni exécution).
- **Importer** : mêmes règles que la découverte automatique (normalisation, liste d'exclusion, doublons par nom/ville/téléphone/domaine, faits sourcés). Un prospect existant n'est **jamais** modifié ni supprimé. Ré-importer le même fichier ne crée rien de plus.
- **Analyse** : case « Mettre l'analyse du site en file d'attente » (cochée par défaut, comme après une recherche). Décochée : les entreprises sont enregistrées sans tâche d'audit.
- **Journal** : un événement avec des compteurs seulement (aucun nom, téléphone ni e-mail).
- Les données douteuses sont ignorées avec un **avertissement**, jamais corrigées.
- Responsabilité : l'agence garantit que les coordonnées sont professionnelles et qu'elle a le droit de les utiliser (mention affichée dans le formulaire).

## Ensuite
Fiche d'une entreprise : lien **« Fiche contact »** dans la liste Prospector (coordonnées, bouton « Trouver l'e-mail » si Hunter est activé, messages).
