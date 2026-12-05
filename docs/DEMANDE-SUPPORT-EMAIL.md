# Demandes aux supports des fournisseurs d'e-mails (à envoyer par vous)

Objectif : obtenir **par écrit** si une première approche B2B à faible volume est permise, avant tout choix. **Rien n'est envoyé par WebAI ni par moi.** Aucun compte n'est créé, aucun abonnement souscrit, aucun domaine acheté.

Fournisseurs visés : **Amazon SES** (support AWS ; la demande d'accès « production » pose déjà ces questions) et **Brevo** (second fournisseur, offre gratuite à 300 e-mails/jour avec pied de page Brevo). Mailgun peut remplacer Brevo avec le même texte.

## Ce qui est déjà rempli, et les 4 champs qui restent à vous
Déjà intégrés dans les deux messages (d'après le fonctionnement réel de WebAI) : cas d'usage B2B, volumes (40/jour, 2 par domaine et par jour), origine des adresses (génériques, sources publiques ou outil de recherche, aucune liste achetée), pied de page (identité, adresse postale, désinscription), traitement des oppositions, validation humaine, absence de relance automatique, questions précises à poser.

| Champ | À remplir | Pourquoi je ne le connais pas |
|---|---|---|
| `[AGENCY NAME]` / `[NOM DE L'AGENCE]` | nom de votre agence | `OUTREACH_AGENCY_NAME` est volontairement vide jusqu'à votre confirmation |
| `[SUBDOMAIN]` | sous-domaine d'envoi prévu (par exemple `mail.votredomaine.com`) | aucun domaine n'est configuré ni acheté |
| `[YOUR NAME]` | votre nom de signataire | `OUTREACH_SENDER_NAME` est vide |
| `[CONTACT EMAIL]` | adresse où recevoir la réponse | information personnelle : je ne la connais pas et ne l'utilise jamais |

Où l'envoyer : par le **canal de support de chaque fournisseur** (formulaire d'assistance AWS ou demande d'accès production SES ; centre d'aide Brevo). Il peut exiger un compte existant : si c'est le cas, ne créez pas de compte payant ; le compte gratuit suffit pour poser la question.

Avant d'envoyer : remplacez les champs entre `[crochets]` par vos informations réelles. Restez exact : ne décrivez pas autre chose que ce que WebAI fait réellement (voir « Ce que WebAI fait »). Une description inexacte pourrait faire suspendre le compte plus tard.

## Ce que WebAI fait, ou fera avant le premier envoi (à reprendre fidèlement)
À ce jour, aucun envoi, lien public de désinscription ni webhook de rebonds n'est construit : ces éléments sont **prévus et conditionnent le premier envoi**. Ne les présentez au fournisseur que comme tels si on vous demande où en est la mise en place.
- Agence web **[NOM DE L'AGENCE]** qui contacte des **entreprises** (B2B) dont le site web est déjà en ligne, avec un premier message **individualisé** qui s'appuie sur des constats vérifiés de leur site.
- Volume très faible : **40 e-mails par jour au plus**, 2 par domaine destinataire et par jour.
- Destinataires : adresses **professionnelles génériques** publiées par l'entreprise (info@, contact@…), trouvées sur des sources publiques ou avec un outil de recherche d'adresses professionnelles. **Aucune liste achetée.** Les adresses nominatives sont écartées par défaut.
- Chaque message contient : identité de l'expéditeur, **adresse postale**, **lien de désinscription** et en-tête `List-Unsubscribe`. Une opposition ou un refus est enregistré immédiatement et empêche tout nouveau message (liste de suppression). Les rebonds et plaintes seront traités automatiquement (webhooks).
- Envoi depuis un **sous-domaine dédié** `[SOUS-DOMAINE]` avec SPF, DKIM et DMARC.
- Chaque message est **relu et validé par un humain** avant envoi. Aucune relance automatique.

## Message n° 1 : Amazon SES (anglais)

> **Subject:** Question before requesting SES production access: low-volume B2B first-contact emails
>
> Hello,
>
> We are a small web agency, **[AGENCY NAME]**, preparing to use Amazon SES from the dedicated sending subdomain **[SUBDOMAIN]** (SPF, DKIM and DMARC configured). Before we request production access, we would like to confirm that our use case complies with the AWS Acceptable Use Policy and the SES sending requirements.
>
> **Use case.** We send a first, individually written email to businesses (B2B) whose websites we have reviewed, offering a website improvement. Volume is very low: at most 40 emails per day, at most 2 per recipient domain per day. Recipients are generic professional addresses published by the businesses themselves (for example info@ or contact@), obtained from public sources or from a professional-address lookup tool. We do not use purchased lists. Every message includes our identity, our postal address, a one-click unsubscribe link and a List-Unsubscribe header. Opt-outs and refusals are recorded immediately and block any further email to that address or domain. Every message is reviewed and approved by a human before sending. We do not send automated follow-ups.
>
> **Questions.**
> 1. Is a first B2B outreach email of this kind permitted under your Acceptable Use Policy and SES terms? If conditions apply, which ones?
> 2. Are there restrictions on recipient addresses obtained from public sources or from third-party address-lookup tools?
> 3. What should we state in the production access request about how recipient addresses were obtained, so that the request is accurate?
> 4. Are there recommended warm-up volumes, or bounce and complaint thresholds beyond the published 5 % / 10 % bounce and 0.1 % / 0.5 % complaint figures?
> 5. Do you require anything specific for recipients in the European Union or in Africa?
>
> Thank you. We will not send any email until we have your answer.
>
> **[YOUR NAME]**, **[AGENCY NAME]**, **[CONTACT EMAIL]**

## Message n° 2 : Brevo (anglais)

> **Subject:** Is low-volume B2B first-contact outreach allowed on the free plan?
>
> Hello,
>
> We are a small web agency, **[AGENCY NAME]**, considering Brevo's transactional/SMTP service from the sending subdomain **[SUBDOMAIN]** (SPF, DKIM, DMARC configured). We would like written confirmation before opening an account.
>
> **Use case.** [reprendre le paragraphe « Use case » du message n° 1, sans modification de fond]
>
> **Questions.**
> 1. Does your Terms of Use / Anti-Spam policy allow a first, individually written B2B email to a generic professional address published by the recipient business, when we have no prior relationship with them? Under which conditions (opt-out, postal address, volume)?
> 2. Is a consent record (opt-in proof) required for such recipients?
> 3. On the free plan, is the "Sent with Brevo" footer mandatory, and can it be removed without a paid plan? We do not want to subscribe to a paid plan at this stage.
> 4. Can the free plan be used through the SMTP/API for individually composed messages (not newsletters), and what are the daily limits?
> 5. Are there restrictions on addresses obtained from public sources or address-lookup tools?
>
> Thank you. We will not send any email until we have your answer.
>
> **[YOUR NAME]**, **[AGENCY NAME]**, **[CONTACT EMAIL]**

## Résumé français (pour vous)
Vous demandez : (1) la première approche B2B à très faible volume est-elle permise, à quelles conditions ; (2) restrictions sur les adresses issues de sources publiques ou d'outils de recherche ; (3) exigences de preuve de consentement ; (4) limites et obligations de l'offre gratuite (pied de page, plafonds) ; (5) règles particulières UE/Afrique. Vous n'envoyez aucun e-mail avant la réponse écrite.

## Après les réponses
- Conservez la réponse **écrite** (elle protège le compte en cas de litige).
- Réponse favorable : un connecteur pour ce fournisseur peut être préparé (même modèle que Resend, mêmes plafonds, même blocage par politique). Réponse défavorable : la prospection e-mail reste en brouillons, et Resend reste réservé aux messages avec consentement.
- Dans tous les cas, validation juridique par zone ciblée (UE, Amérique du Nord, etc.) avant la première campagne.
