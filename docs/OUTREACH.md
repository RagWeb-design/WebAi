# Outreach (agent 6)

Prépare des communications commerciales **personnalisées** à partir de ce que les agents précédents ont établi (fiche, audit, recherche, démonstration), les soumet à la **validation d'un humain**
et suit les relances. **Aucun message n'est envoyé par la plateforme, aucun compte WhatsApp, e-mail ou SMS n'est connecté, rien n'est dépensé.** L'humain envoie lui-même le message validé, ailleurs,
puis le déclare « envoyé manuellement ».

## Architecture

```
src/agents/outreach/
  types.ts        canaux, objets, variantes, statuts, entrées (audit, dossier, démonstration, coordonnées), sorties (brouillon, ancrage, rapport)
  rules.ts        règles pures : transitions de statut, éligibilité (par objet), coordonnées, constats/faits utilisables, échéances de relance
  templates/      modèles propres à chaque canal (whatsapp, email, sms, custom), fragments communs, affirmations commerciales autorisées (claims)
  generator.ts    compose les brouillons (canal × variante), les vérifie, écarte ceux qui enfreignent une règle, calcule l'empreinte des entrées
  validation.ts   règles de validation de TOUT texte (généré, modifié par un humain, ou futur modèle de langage)
  prompts.ts      consignes éditoriales + prompt pour un rédacteur futur (AUCUN modèle n'est appelé aujourd'hui)
  repository.ts   OutreachRepository (agent, rôle app_prospecting) et OutreachAdminRepository (actes humains, rôle app_admin)
  agent.ts        OutreachAgent : tâche `draft_outreach`
supabase/migrations/20261201000012_outreach.sql   migration LOCALE (jamais appliquée à distance)
src/app/outreach/   /outreach (tableau de bord), /outreach/[id] (prospect), actions
```

## Contrat de tâche `draft_outreach`

| Charge utile | Effet |
|---|---|
| `{ businessId, intent, channels?, force?, followupId? }` | Prépare les brouillons de l'objet `intent` (`first_approach`, `demo_presentation`, `follow_up`, `info_reply`, `refusal_reply`) pour chaque canal (ou ceux demandés). |
| `{ scan: true, limit? }` | Détecte les relances échues, les propose, prépare leurs brouillons (à valider). |

Sortie : `done` (brouillons enregistrés, `next: []` — aucune suite automatique), `needs_human` (prospect non contactable, prérequis absent, aucun brouillon valide : le motif est consigné), `permanent`
(charge utile invalide, prospect inconnu). **Idempotent** : chaque brouillon porte l'empreinte de ses entrées (`source_hash`, unique par prospect/canal/objet/variante) : rejouer une tâche ou répéter une
demande ne crée aucun doublon ; `force` (nouvelle version demandée par un humain) change l'empreinte et remplace les brouillons en attente. Reprise après panne : rejouer la tâche est sans effet.

## Fonctionnement

1. **Contexte** : fiche prospect, coordonnées publiques (jamais une coordonnée désinscrite ou privée), dernier audit, dernier dossier validé, démonstration (validée par un humain ? export actif ?), messages précédents.
2. **Éligibilité** (base + règles) : liste de suppression, exclusion, opposition, refus, conversion, relance sans premier envoi réel, maximum de relances, démonstration non validée, etc. Un blocage = aucun brouillon, motif consigné.
3. **Génération** : variantes par canal (WhatsApp court/professionnel, e-mail professionnel/détaillé, SMS court, message personnalisé détaillé). Structure : présentation honnête de l'expéditeur, observation précise
   issue des constats vérifiés, solution proposée, invitation à découvrir la démonstration **si elle existe et est validée**, appel à l'action simple, moyen de refuser d'être recontacté.
4. **Vérification** (validation.ts) : un brouillon qui enfreint une règle bloquante n'est jamais enregistré.
5. **Soumission** : brouillons « en attente de validation » ; le prospect passe « en attente de validation ». Un humain relit, modifie, valide ou rejette, envoie lui-même, déclare l'envoi.

### Ce qui est affirmé, et d'où cela vient
- **Constats** : uniquement ceux de l'Auditor de gravité ≥ mineure et de confiance ≥ moyenne, hors états techniques ; audit « analyse impossible » = aucun constat ; mode instantané = performance et HTTPS écartés. Formulation fidèle (jamais plus forte).
- **Faits** : uniquement CONFIRMÉS, sans contradiction ; les hypothèses (INFERRED) servent à rien dans le texte ; l'inconnu reste inconnu ; les offres contenant un prix ne sont pas reprises.
- **Agence** : liste fermée d'affirmations de politique commerciale (`templates/claims.ts`) : démonstration sans engagement, rien avant accord, le client reste propriétaire de son domaine et de ses comptes.
- **Identité de l'expéditeur** : `OUTREACH_AGENCY_NAME` et `OUTREACH_SENDER_NAME`. Absentes, elles deviennent des emplacements `{{…}}` qui **bloquent la validation** jusqu'à ce qu'un humain les renseigne. Aucun nom de personne n'est inventé.
- Chaque brouillon enregistre son **ancrage** (constats et preuves, faits, affirmations autorisées, démonstration, audit, dossier) ; l'interface l'affiche.

## Modèles de messages

| Objet | WhatsApp | E-mail | SMS | Personnalisé |
|---|---|---|---|---|
| Première approche | court, professionnel | professionnel, détaillé | court (≤ 320 car., STOP) | détaillé |
| Présentation de la démonstration (si validée) | court, professionnel | professionnel | court | détaillé |
| Relance (cite la date du message réellement envoyé) | court, professionnel | court, professionnel | court | professionnel |
| Réponse à une demande d'information | professionnel | professionnel, détaillé | court | détaillé |
| Réponse à un refus (courtoisie, sans offre) | court | court | court | court |

Limites par canal (miroir du catalogue SQL) : WhatsApp 1000, e-mail 4000 (objet obligatoire, 200 max), SMS 320, personnalisé 6000 caractères.

## Règles de validation (bloquantes)

Message vide ou trop long ; objet absent/non autorisé ; **prétendre à un contact ou un échange antérieur** (« comme convenu », « suite à notre échange », « nous vous avons déjà contacté »…) ; **usurpation**
(client, employé) ; **garanties** de résultats ; **pression, urgence, agressivité** ; **nombres non établis** (prix, durées, années) ; **liens et adresses e-mail** autres que le site du prospect ; observation sans constat vérifié ;
constat inconnu ; **fait contradictoire ou hypothèse présenté comme un fait** ; démonstration annoncée sans démonstration validée ; « l'envoyer » sans export actif ; **absence de moyen de refuser** ; offre dans une réponse à un refus ;
relance sans message envoyé. Avertissements : ton (exclamations, majuscules), SMS multi-segments, constat modifié, emplacements à compléter. Un texte **modifié par un humain** repasse par les mêmes règles : il reste enregistrable mais ne peut pas être validé s'il les enfreint.

## Statuts

Prospect (`outreach_prospects.status`) : Nouveau → Message préparé → En attente de validation → **Validé** → **Envoyé manuellement** → **Réponse reçue** / **Intéressé** / À relancer → **Converti** ; **Refus** ; **Ne plus contacter**
(en gras : réservés aux humains — l'agent ne peut poser que nouveau, message préparé, en attente de validation, à relancer). « Ne plus contacter » et « Converti » sont finaux. La matrice complète est en SQL **et** dans `rules.ts` ; un test compare les 242 combinaisons.
Message : en attente de validation → validé / rejeté → envoyé manuellement ; remplacé. Relance : programmée → proposée → brouillon → terminée / annulée.

## Relances

Délais configurables par campagne (`followup_delays_days`, 1 à 5 valeurs de 1 à 90 jours ; défaut 3, 7, 14) et nombre maximal (défaut 3). Programmées **par la base** quand un humain déclare un message envoyé.
Détectées à l'échéance (`{ scan: true }`), préparées en brouillons à valider ; **jamais envoyées sans validation humaine**. Une réponse, un refus, une opposition ou une conversion **annule** les relances et retire les brouillons de
relance (déclencheur SQL) ; un message validé avant un refus ne peut plus être déclaré envoyé.

## Sécurité et contrôle humain

- **Aucun envoi** : aucune dépendance, aucun client SMTP/WhatsApp/SMS, aucun accès réseau dans le module (test de frontières) ; `outreach_channels.account_connected` est contraint à `false` par SQL.
- **L'agent ne peut pas** valider, rejeter, modifier un texte, déclarer un envoi, enregistrer une réponse, décider d'un refus ou d'une opposition, écrire la liste de suppression, ni créer une relance : ni l'identifiant d'un humain, ni le droit SQL.
- **Validation liée au texte** : empreinte SHA-256 du texte exact ; toute modification la retire ; un message ne peut être envoyé que tel que validé.
- **Suppression et refus appliqués par la base** (`outreach_contact_blocked`) : brouillon, validation et envoi refusés pour tout prospect de la liste de suppression, exclu, en opposition, converti ou ayant refusé (sauf UNE réponse de courtoisie sans offre). « Ne plus contacter » ajoute les valeurs hachées à la liste de suppression, désinscrit les coordonnées et exclut le prospect.
- **Traçabilité** : révisions de texte, décisions de validation (auteur, date, empreinte), communications, journal d'audit — tous **en ajout seul** (déclencheurs) ; aucun droit de suppression.
- Production : aucun accès. Ancienne table `agency.messages`, paiements, accords, déploiements : jamais touchés.

## Interface

`/outreach` : métriques (prospects, messages préparés, en attente, validés, envoyés manuellement, réponses, intéressés, relances), filtre, liste, délais de relance. `/outreach/[id]` : prospect et coordonnées, audit, recherche,
démonstration, préparation (objet, canaux), messages (sources, révisions, modification, validation, rejet, envoi déclaré), réponses et décisions, relances, historique des communications, journal d'audit.

## Utilisation et variables

```bash
npm run demo:outreach   # démonstration hors ligne (prospects fictifs), serveur Next arrêté
npm run dev             # puis http://localhost:3000/outreach
```
`OUTREACH_AGENCY_NAME`, `OUTREACH_SENDER_NAME` (facultatives). Aucune clé.

## Limites actuelles

- Aucun modèle de langage : textes composés par des modèles déterministes (français uniquement) ; `prompts.ts` prépare un rédacteur futur soumis aux mêmes règles.
- La détection de formulations trompeuses repose sur des motifs : elle complète la validation humaine, ne la remplace pas.
- Les réponses des prospects sont saisies à la main (aucune boîte de réception connectée) ; aucune détection automatique d'une demande « STOP ».
- Pas d'authentification du tableau de bord : l'identité « humaine » est celle déclarée dans la base locale.
- `draft_outreach` est déclenché par un humain (ou le détecteur de relances) : le Demo Publisher ne met aucune suite en file (décision D-033/D-039).
- Testé sur des entreprises fictives seulement ; la suite (agent 7, Sales Manager) est décrite dans docs/SALES-MANAGER.md.
