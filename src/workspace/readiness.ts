/**
 * État de préparation de la plateforme : ce qui est réellement configuré, ce qui manque, ce qui est un choix humain.
 * Fonction PURE sur un objet de variables d'environnement. Règles :
 *  - aucune valeur n'est inventée ni supposée ;
 *  - une clé secrète n'est JAMAIS renvoyée (seulement « présente » ou « absente ») ;
 *  - seules les valeurs non secrètes (noms d'expéditeur, adresse d'expédition) peuvent être affichées.
 */
export type ReadinessStatus = "ok" | "todo" | "manual" | "test" | "off";

export interface ReadinessItem {
  id: string;
  label: string;
  status: ReadinessStatus;
  /** Valeur non secrète configurée (jamais une clé). */
  value?: string;
  detail: string;
  /** Variable(s) d'environnement à renseigner, le cas échéant. */
  env?: string[];
}
export interface ReadinessSection { id: string; title: string; summary: string; items: ReadinessItem[] }

import { loadIntegrationsConfig } from "@/integrations/config";

type Env = Record<string, string | undefined>;
const flagOff = (env: Record<string, string | undefined>, k: string): boolean => (env[k] ?? "").trim().toLowerCase() !== "true";
const has = (env: Env, k: string): boolean => (env[k] ?? "").trim() !== "";
const val = (env: Env, k: string): string | undefined => (has(env, k) ? env[k]!.trim() : undefined);

/** Fournisseurs d'envoi connus (liste volontairement courte : aucun n'est branché tant qu'un humain n'a pas choisi). */
export const EMAIL_PROVIDERS = ["resend", "brevo", "ses", "postmark", "mailgun"] as const;
export type EmailProviderName = (typeof EMAIL_PROVIDERS)[number];

export const looksLikeEmail = (v: string): boolean => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(v);

export function evaluateReadiness(env: Env): ReadinessSection[] {
  const sender = val(env, "OUTREACH_SENDER_NAME");
  const agency = val(env, "OUTREACH_AGENCY_NAME");
  const waItems: ReadinessItem[] = [
    { id: "sender_name", label: "Nom de l'expéditeur", status: sender ? "ok" : "todo", value: sender, env: ["OUTREACH_SENDER_NAME"], detail: sender ? "Utilisé pour signer les messages WhatsApp." : "Non configuré : les messages gardent un champ à compléter ({{VOTRE_NOM}}) et WebAI refuse d'ouvrir WhatsApp avec un message à trous." },
    { id: "agency_name", label: "Nom de l'agence", status: agency ? "ok" : "todo", value: agency, env: ["OUTREACH_AGENCY_NAME"], detail: agency ? "Utilisé dans la présentation des messages." : "Non configuré : aucun nom d'agence n'est inventé." },
  ];

  const provider = val(env, "PROSPECTOR_PROVIDER") ?? "fixture";
  const placesKey = has(env, "GOOGLE_PLACES_API_KEY");
  const ovCap = Math.max(1, Math.min(100, Math.floor(Number(val(env, "OVERPASS_DAILY_REQUEST_CAP") ?? 20)) || 20));
  const ovDays = Math.max(1, Math.min(60, Math.floor(Number(val(env, "OVERPASS_CACHE_DAYS") ?? 7)) || 7));
  const prospectorItems: ReadinessItem[] = [
    provider === "google_places"
      ? { id: "prospector_source", label: "Source de données entreprises", status: placesKey ? "ok" : "todo", value: "Google Places (PAYANT : non conforme à la décision « solutions gratuites »)", env: ["PROSPECTOR_PROVIDER", "GOOGLE_PLACES_API_KEY"], detail: placesKey ? "Source payante activée : chaque recherche est facturée par le fournisseur." : "Source payante demandée mais la clé est absente : les recherches échoueront." }
      : provider === "openstreetmap"
        ? { id: "prospector_source", label: "Source de données entreprises", status: "ok", value: "OpenStreetMap / Overpass (gratuit)", env: ["PROSPECTOR_PROVIDER"], detail: `Source réelle gratuite, sans clé. Plafond : ${ovCap} requêtes par jour ; cache de ${ovDays} jour(s) : une même recherche refaite n'appelle pas le service. Les téléphones et sites web sont souvent absents.` }
        : { id: "prospector_source", label: "Source de données entreprises", status: "test", value: "Données de test (fictives)", env: ["PROSPECTOR_PROVIDER"], detail: "Aucune source réelle n'est activée. Les entreprises trouvées sont fictives et exclues des listes de contact. Pour la source gratuite OpenStreetMap : PROSPECTOR_PROVIDER=openstreetmap." },
    { id: "overpass_policy", label: "Politique de l'instance Overpass publique", status: "manual", env: ["OVERPASS_ENDPOINTS", "OVERPASS_DAILY_REQUEST_CAP", "OVERPASS_CACHE_DAYS", "OSM_CONTACT_URL"], detail: "Usage équitable : une requête à la fois, User-Agent identifié, pas de nouvelle tentative immédiate, plafond et cache appliqués. L'instance principale recommande une instance auto-hébergée ou payante pour un usage commercial ou intensif : à surveiller et à confirmer. Attribution : © les contributeurs d'OpenStreetMap (ODbL)." },
  ];

  const ic = loadIntegrationsConfig(env);
  const assistantItems: ReadinessItem[] = [
    ic.llm.enabled
      ? { id: "assistant_llm", label: "Modèle de langage de l'assistant", status: "ok", value: `${ic.llm.provider} · ${ic.llm.model} (offre gratuite)`, env: ["ASSISTANT_LLM_ENABLED"], detail: `Complète les règles seulement quand elles ne comprennent pas. Plafonds : ${ic.llm.requestsPerDay} requêtes et ${ic.llm.tokensPerDay} jetons par jour ; au-delà, retour aux règles. Aucune donnée de prospect n'est envoyée. Empreinte de la clé active : ${ic.llm.fingerprint ?? "?"} (à comparer avec celle de VOTRE nouvelle clé).` }
      : ic.llm.apiKeyPresent || has(env, "ASSISTANT_LLM_PROVIDER") || has(env, "ASSISTANT_LLM_ENABLED")
        ? { id: "assistant_llm", label: "Modèle de langage de l'assistant", status: "todo", env: ["ASSISTANT_LLM_ENABLED", "ASSISTANT_LLM_PROVIDER", "ASSISTANT_LLM_API_KEY", "ASSISTANT_LLM_MODEL"], detail: `${ic.llm.revoked ? "CLÉ RÉVOQUÉE détectée (REVOKED_API_KEY_SHA256) : elle n'est pas utilisée, remplacez-la. " : ""}${ic.llm.fingerprint ? `Empreinte de la clé : ${ic.llm.fingerprint}. ` : ""}Désactivé : ${flagOff(env, "ASSISTANT_LLM_ENABLED") ? "interrupteur ASSISTANT_LLM_ENABLED absent ou différent de « true »" : ""}${ic.llm.missing.length ? `${flagOff(env, "ASSISTANT_LLM_ENABLED") ? " ; " : ""}manque : ${ic.llm.missing.join(", ")}` : ""}.` }
        : { id: "assistant_llm", label: "Modèle de langage de l'assistant", status: "off", value: "Interprétation par règles (gratuite, locale)", env: ["ASSISTANT_LLM_ENABLED", "ASSISTANT_LLM_PROVIDER", "ASSISTANT_LLM_API_KEY", "ASSISTANT_LLM_MODEL"], detail: "Aucun modèle branché. Préparé pour Groq (offre gratuite, sans carte annoncée : à confirmer dans la console Groq) ou tout service compatible. Le modèle est à choisir dans la console Groq : aucun modèle n'est codé en dur (les catalogues changent)." },
  ];

  const hunterItems: ReadinessItem[] = [
    ic.hunter.enabled
      ? { id: "hunter", label: "Recherche d'adresses e-mail (Hunter, gratuit)", status: "ok", value: `Plafond ${ic.hunter.monthlyCap} crédits/mois (maximum de l'offre : 50)`, env: ["HUNTER_ENABLED"], detail: `Empreinte de la clé active : ${ic.hunter.fingerprint ?? "?"}. Le compteur réel de Hunter est lu avant chaque recherche ; ${ic.hunter.maxEmailsPerDomain} adresse(s) au plus par domaine ; confiance minimale ${ic.hunter.minConfidence} ; adresses nominatives ${ic.hunter.includePersonal ? "incluses" : "écartées"}.` }
      : { id: "hunter", label: "Recherche d'adresses e-mail (Hunter, gratuit)", status: ic.hunter.apiKeyPresent || has(env, "HUNTER_ENABLED") ? "todo" : "off", env: ["HUNTER_ENABLED", "HUNTER_API_KEY", "HUNTER_MONTHLY_CREDITS_CAP"], detail: ic.hunter.apiKeyPresent || has(env, "HUNTER_ENABLED") ? `${ic.hunter.revoked ? "CLÉ RÉVOQUÉE détectée : elle n'est pas utilisée, remplacez-la. " : ""}${ic.hunter.fingerprint ? `Empreinte de la clé : ${ic.hunter.fingerprint}. ` : ""}Désactivé : ${flagOff(env, "HUNTER_ENABLED") ? "HUNTER_ENABLED doit valoir « true »" : `manque : ${ic.hunter.missing.join(", ")}`}.` : "Désactivé. Offre gratuite : 50 crédits par mois (à reconfirmer chez Hunter). Jamais de dépassement : plafond configurable borné à 50, compteur réel lu avant chaque appel." },
  ];

  const emailProvider = val(env, "EMAIL_PROVIDER")?.toLowerCase();
  const providerKnown = !!emailProvider && (EMAIL_PROVIDERS as readonly string[]).includes(emailProvider);
  const from = val(env, "EMAIL_FROM_ADDRESS");
  const replyTo = val(env, "EMAIL_REPLY_TO");
  const postal = val(env, "OUTREACH_POSTAL_ADDRESS");
  const emailItems: ReadinessItem[] = [
    { id: "email_provider", label: "Fournisseur d'envoi", status: providerKnown ? "manual" : "todo", value: providerKnown ? emailProvider : undefined, env: ["EMAIL_PROVIDER"], detail: providerKnown ? "Choisi. Resend est le seul connecteur préparé ; il est désactivé par défaut." : emailProvider ? `Fournisseur « ${emailProvider} » non reconnu.` : "Aucun fournisseur choisi : Resend (offre gratuite) est préparé." },
    { id: "email_key", label: "Clé API du fournisseur (Resend)", status: ic.resend.apiKeyPresent ? "manual" : "todo", env: ["RESEND_API_KEY"], detail: ic.resend.revoked ? "CLÉ RÉVOQUÉE détectée (REVOKED_API_KEY_SHA256) : elle n'est pas utilisée, remplacez-la." : ic.resend.apiKeyPresent ? `Clé présente (jamais affichée ; empreinte ${ic.resend.fingerprint ?? "?"}). Inutilisée tant que l'envoi est désactivé.` : "Absente. À saisir uniquement dans les variables d'environnement Vercel (Preview), jamais dans le code ni dans GitHub." },
    { id: "email_from", label: "Adresse d'expédition", status: from && looksLikeEmail(from) ? "ok" : "todo", value: from, env: ["EMAIL_FROM_ADDRESS"], detail: from && !looksLikeEmail(from) ? "Format invalide." : from ? "Doit appartenir au domaine d'envoi vérifié chez Resend." : "Absente : à fournir par vous (domaine d'envoi à choisir ; aucun domaine n'est acheté sans votre accord)." },
    { id: "email_reply", label: "Adresse de réponse", status: replyTo && looksLikeEmail(replyTo) ? "ok" : "todo", value: replyTo, env: ["EMAIL_REPLY_TO"], detail: replyTo && !looksLikeEmail(replyTo) ? "Format invalide." : replyTo ? "Les réponses des prospects arriveront ici." : "Absente : une boîte surveillée est nécessaire pour recevoir les réponses." },
    { id: "email_postal", label: "Adresse postale de l'agence", status: postal ? "ok" : "todo", value: postal, env: ["OUTREACH_POSTAL_ADDRESS"], detail: postal ? "Ajoutée au pied des e-mails." : "Absente : exigée dans le pied de page des e-mails de prospection de nombreux pays (à confirmer avec votre conseil juridique)." },
    { id: "email_dns", label: "Domaine d'envoi authentifié (SPF, DKIM, DMARC)", status: "manual", detail: "Ne peut pas être vérifié depuis WebAI : à configurer chez le registrar puis à valider dans le tableau de bord de Resend." },
    { id: "email_unsub", label: "Désinscription et oppositions", status: "manual", detail: "La liste de suppression de WebAI existe déjà ; le lien de désinscription public et la réception des désabonnements/rebonds (webhooks signés) ne sont pas encore construits." },
    { id: "email_policy", label: "Politique de Resend sur la prospection à froid", status: "manual", detail: "L'Acceptable Use Policy de Resend interdit la prospection à froid, les listes achetées et les contacts collectés, et exige un consentement. L'émetteur WebAI refuse donc toute prospection à froid et n'accepte que les messages avec consentement. À confirmer auprès de Resend avant tout usage." },
    { id: "email_legal", label: "Base légale et information des destinataires", status: "manual", detail: "À valider avec votre conseil juridique pour chaque zone ciblée (règles différentes selon les pays)." },
    ic.resend.enabled
      ? { id: "email_sending", label: "Envoi d'e-mails", status: "manual", value: `Resend activé (consentement seulement) · plafonds ${ic.resend.dailyCap}/jour, ${ic.resend.monthlyCap}/mois`, env: ["EMAIL_SENDING_ENABLED"], detail: "Aucun bouton ni tâche n'utilise encore cet émetteur : aucun envoi n'est possible depuis l'interface." }
      : { id: "email_sending", label: "Envoi d'e-mails", status: "off", value: "Désactivé", env: ["EMAIL_SENDING_ENABLED"], detail: "Aucun envoi n'est possible. Offre Resend gratuite : 100 e-mails/jour et 3 000/mois (à reconfirmer) ; plafonds WebAI plus bas par défaut." },
  ];

  return [
    { id: "whatsapp", title: "WhatsApp (mode Afrique)", summary: "Identité de l'expéditeur des messages.", items: waItems },
    { id: "prospector", title: "Prospector : source de données", summary: "D'où viennent les entreprises.", items: prospectorItems },
    { id: "assistant", title: "Assistant WebAI", summary: "Compréhension des demandes.", items: assistantItems },
    { id: "hunter", title: "Recherche d'e-mails", summary: "Adresses professionnelles des entreprises.", items: hunterItems },
    { id: "email", title: "E-mail (autres zones)", summary: "Prérequis avant tout envoi.", items: emailItems },
  ];
}

/** Nombre d'éléments à renseigner (statut « todo »). */
export const countTodo = (sections: readonly ReadinessSection[]): number => sections.reduce((n, s) => n + s.items.filter((i) => i.status === "todo").length, 0);
