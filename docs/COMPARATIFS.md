# Comparatifs : sources de données, modèles de langage, fournisseurs d'e-mails

Aucun abonnement, aucun achat, aucune clé, aucun appel payant n'a été effectué pour produire ce document.

## Fiabilité

Les pages officielles ne sont pas lisibles depuis cet environnement. Les chiffres viennent des **extraits renvoyés par un moteur de recherche** (pages officielles de Google, Foursquare, Resend, AWS, Brevo, Postmark, Mailgun, Mistral, OpenAI, Google AI, wiki OSM) et de documentation intégrée pour Anthropic. Ils sont donc **indicatifs** : les sources se contredisent parfois, et plusieurs tarifs changent en 2026. Légende :

- **[A]** prix Anthropic issus de la documentation intégrée à l'outillage (version du 2026-11-03) ;
- **[S]** relevé dans un extrait de recherche d'une page officielle ou tierce : à confirmer sur la page officielle avant toute décision ;
- **[?]** non trouvé : à vérifier.

Les estimations de coût sont **les miennes** (hypothèses indiquées) et ne comptent pas les jetons de raisonnement.

---

## 1. Sources de données entreprises (Prospector)

Besoin : nom, ville, téléphone, site web, catégorie ; stockage en base ; zone Afrique en priorité ; aucun abonnement.

| Source | Coût | Avantages | Inconvénients et risques | Compatibilité WebAI |
|---|---|---|---|---|
| **Import CSV / saisie manuelle** (vos propres listes) | 0 | Données réelles immédiatement ; aucune licence tierce ; aucun fournisseur ; le prospect « AfricaGuinée » est déjà créé ainsi (`source = manual`) | Pas de découverte automatique ; vous êtes responsable de l'origine licite des données | `source = 'manual'` supporté ; un écran d'import = petit code, sans dépense |
| **OpenStreetMap (Overpass)** | 0 | Gratuit ; la base accepte déjà `source = 'openstreetmap'` (aucune migration) | Instance publique : environ 10 000 requêtes et 1 Go par jour **[S]**, avec une consigne de prudence bien plus basse pour un usage régulier **[S]**. Attribution obligatoire (ODbL) **[S]**. Le partage à l'identique vise les bases dérivées **rendues publiques** : une base interne ne semble pas concernée, **à faire confirmer** **[S]**. Couverture téléphone/site web en Afrique probablement faible **[?]** | Nouveau `OsmProvider` (1 fichier) ; test gratuit possible sur 2-3 villes |
| **Google Places (API New)** | Text Search Pro : 5 000 requêtes gratuites/mois puis 32 $ / 1 000 ; Enterprise (champs de contact en principe) : 1 000 gratuites puis 35 $ / 1 000 **[S]** ; nécessite un compte de facturation Google | Meilleure couverture mondiale en général ; code `GooglePlacesProvider` déjà écrit ; plafond par recherche déjà prévu | **Conditions de conservation : seul l'identifiant de lieu est librement conservable ; le reste du contenu a des règles de cache/stockage propres aux politiques Places, non lues ici** **[S]**. WebAI enregistre nom, téléphone, site : **risque de non-conformité à confirmer avant tout usage**. Règles distinctes pour un compte de facturation dans l'Espace économique européen **[S]**. Compte avec carte bancaire = « abonnement/dépense » à autoriser | Prêt côté code ; il faudrait une clé (secret) et un plafond de budget côté Google |
| **Foursquare Places API** | Crédit gratuit de 200 $/mois (documentation développeur) ; appels « Pro » à 0 $ jusqu'à 10 000 puis 15 $ / 1 000 (autre page : 18,75 $) ; tarifs modifiés au 1er juin 2026 **[S]** | Gratuit à petit volume ; paiement à l'usage | Attribution obligatoire ; interdit de redistribuer en bloc ou de laisser interroger systématiquement ; règles de rétention non lues ; couverture Afrique **[?]** ; limite 50 requêtes/s **[S]** | Nouveau fournisseur à écrire |
| **Jeux ouverts (Overture, FSQ OS Places)** | 0 | Gratuit sous licence ouverte | Fichiers de plusieurs Go : import hors plateforme, inadapté à Vercel Hobby ; licences à lire **[?]** | Import par lot hors WebAI |
| Scraping d'annuaires | 0 | — | Risque juridique et de conditions d'utilisation | **Non recommandé** |

**Recommandation** : (1) **import CSV** maintenant (0 €, données réelles) ; (2) **OSM** en test gratuit sur vos villes cibles pour mesurer la couverture réelle (téléphones, sites) ; (3) Google ou Foursquare **seulement après** lecture des conditions de stockage et sur autorisation expresse. Pour du volume modeste (quelques centaines de recherches), le coût Google resterait faible (par exemple 200 recherches de 2 pages ≈ 400 requêtes ≈ 14 $ en Enterprise, **estimation**), le vrai blocage est juridique, pas financier.

---

## 2. Modèle de langage de l'assistant

Rôle demandé : transformer un texte libre en **intentions typées** (appels d'outils), l'orchestrateur et les agents restant inchangés, avec repli sur les règles actuelles. Hypothèse de coût : 2 000 jetons d'entrée et 300 de sortie par demande.

| Modèle | Prix / M jetons (entrée / sortie) | ≈ coût pour 1 000 demandes | Orchestration (appels d'outils) | Avantages | Inconvénients |
|---|---|---|---|---|---|
| **Claude Haiku 5.5** **[A]** | 0,10 $ / 0,50 $ (jusqu'à 100 000 jetons de prompt) | **≈ 0,35 $** | Appels d'outils avec schémas stricts ; l'appel d'outil forcé n'existe pas sur la famille 5.x : on utilise `auto` + schéma strict | Le moins cher des modèles comparés ; suffisant pour classer des intentions ; prix vérifiés | Moins robuste sur les demandes ambiguës ; pas de repli serveur automatique en cas de refus **[A]** |
| Claude Sonnet 5.5 **[A]** | 2 $ / 10 $ | ≈ 7 $ | Idem, plus robuste | Meilleure compréhension des demandes complexes et enchaînées | 20 fois plus cher que Haiku |
| Claude Opus 5.5 **[A]** | 4 $ / 20 $ | ≈ 14 $ | Idem | Capacité maximale | Inutile pour ce besoin |
| Mistral Small | 0,15–0,20 $ / 0,60 $ **[S]** (sources divergentes) | ≈ 0,5–0,6 $ | Appels de fonctions **[?]** | Fournisseur européen ; prix proche de Haiku | Prix non confirmés ; à tester sur le français métier |
| Mistral Medium 3.5 | 1,50 $ / 7,50 $ **[S]** | ≈ 5 $ | **[?]** | Européen | Plus cher, sans avantage démontré |
| OpenAI mini / nano (famille 5.4) | nano 0,20 $ / 1,25 $ ; mini 0,75 $ / 4,50 $ **[S]** (extraits contradictoires ; anciennes versions annoncées retirées fin 2026 **[S]**) | nano ≈ 0,8 $ ; mini ≈ 2,9 $ | Appels de fonctions **[?]** | Écosystème large | Catalogue instable, prix à confirmer |
| Gemini Flash-Lite / Flash | Flash-Lite 0,30 $ / 2,50 $ (ou 0,15 $ / 1,25 $ côté Vertex) ; Flash 0,75 $ / 3,75 $ tarif d'introduction jusqu'au 31/12/2026 puis environ double **[S]** | Flash-Lite ≈ 1,4 $ ; Flash ≈ 2,6 $ | **[?]** | Palier gratuit à débit limité | Le palier gratuit a un traitement des données différent **[S]** : à éviter avec des données de prospects (WebAI n'en enverrait pas) ; tarifs en mouvement |

**Recommandation** : **Claude Haiku 5.5** : le moins cher, prix vérifiés, et suffisant pour classer des intentions et extraire des paramètres, avec repli sur les règles actuelles. Prévoir de pouvoir passer à Sonnet 5.5 (une ligne de configuration) si Haiku se trompe trop. **Coût réaliste : moins d'un dollar par mois** pour un usage d'agence (quelques centaines de demandes). Dans tous les cas : plafond de requêtes par jour, plafond de dépense côté fournisseur, aucune donnée personnelle de prospect envoyée.

**Prérequis** : un compte API Anthropic (Console), distinct de l'abonnement Claude, avec crédit prépayé ou carte : **dépense à autoriser expressément**. Rien n'est créé tant que vous ne l'avez pas dit.

---

## 3. Fournisseur d'envoi d'e-mails

Volume de WebAI : plafond actuel 40 e-mails/jour, soit au plus environ 1 200/mois. Tous les fournisseurs ci-dessous s'appellent depuis le serveur par API HTTPS ou SMTP. Particularité de l'architecture : la porte d'accès (`src/proxy.ts`) ne laisse passer sans mot de passe que la route de tâche signée ; **un webhook de rebonds/plaintes demandera une exemption équivalente, avec vérification de signature**.

| Fournisseur | Coût pour ≤ 1 200 e-mails/mois | Avantages | Inconvénients et risques | Prospection à froid B2B |
|---|---|---|---|---|
| **Amazon SES** | 0,10 $ / 1 000 envois, soit ≈ 0,12 $/mois ; nouveaux plans de tarification depuis juillet 2026 **[S]** | Le moins cher ; aucun abonnement mensuel fixe **[S]** | Compte AWS (carte) ; démarrage en « sandbox » (200 messages/24 h, destinataires vérifiés) puis demande d'accès production où l'on déclare **comment la liste de destinataires a été obtenue** **[S]** ; mise en pause si rebonds > 10 % ou plaintes > 0,5 % (seuils d'alerte 5 % et 0,1 %) **[S]** | Politique non trouvée **[?]** : lire l'AUP AWS avant ; risque de refus d'accès production |
| **Resend** | Gratuit : 3 000/mois, 100/jour **[S]** | Simple, API moderne | **La politique d'utilisation interdit la prospection à froid, les listes achetées et les contacts collectés, et exige un consentement explicite** **[S]** | **Incompatible** (selon l'extrait lu : à confirmer) |
| **Brevo** | Gratuit : 300/jour, 100 000 contacts ; pied de page « Sent with Brevo » sur le palier gratuit **[S]** | Palier gratuit généreux ; outils marketing | Marque Brevo dans chaque e-mail (mauvais pour de la prospection) ; l'accent est mis sur l'opt-in et le RGPD ; plans payants pour retirer le pied de page | Politique non trouvée **[?]** |
| **Postmark** | Basic 15 $/mois pour 10 000 e-mails, **même sans envoi** **[S]** | Excellente délivrabilité transactionnelle | Abonnement mensuel (donc **autorisation requise**) ; orienté transactionnel | Politique non trouvée **[?]** |
| **Mailgun** | Gratuit : 100/jour, 1 domaine, journaux 1 jour ; Foundation 35 $/mois **[S]** | Palier gratuit utilisable en test | Palier gratuit décrit comme bac à sable ; marketing non son cœur de métier **[S]** | Politique non trouvée **[?]** |

**Recommandation** : **aucun achat ni abonnement maintenant**. La question qui décide du fournisseur est la **politique de chaque fournisseur sur la prospection à froid**, et je n'ai pu la lire que pour Resend (qui l'interdit). Pistes :
1. écrire à 2 fournisseurs (SES et Brevo ou Mailgun) pour demander explicitement si la prospection B2B de première approche est permise sous conditions (désinscription, adresse postale, opposition immédiate) ;
2. **SES** est le plus économique et le plus adapté à notre volume si la réponse est favorable ;
3. utiliser un **sous-domaine dédié** d'un domaine que vous possédez déjà, pour protéger la réputation du domaine principal. **Aucun domaine ne sera acheté sans votre autorisation.**

Prérequis techniques (rien n'est construit tant que le fournisseur n'est pas choisi) : SPF, DKIM, DMARC ; lien de désinscription public ; webhook signé pour rebonds/plaintes ; table des campagnes (migration à autoriser plus tard) ; validation juridique par zone.
