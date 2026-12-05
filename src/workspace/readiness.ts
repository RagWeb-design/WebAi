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

type Env = Record<string, string | undefined>;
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
  const prospectorItems: ReadinessItem[] = [
    provider === "google_places"
      ? { id: "prospector_source", label: "Source de données entreprises", status: placesKey ? "ok" : "todo", value: "Google Places (payant)", env: ["PROSPECTOR_PROVIDER", "GOOGLE_PLACES_API_KEY"], detail: placesKey ? "Source réelle activée. Chaque recherche est facturée par le fournisseur." : "Source réelle demandée mais la clé est absente : les recherches échoueront." }
      : { id: "prospector_source", label: "Source de données entreprises", status: "test", value: "Données de test (fictives)", env: ["PROSPECTOR_PROVIDER", "GOOGLE_PLACES_API_KEY"], detail: "Aucune source réelle n'est connectée. Les entreprises trouvées sont fictives : elles sont exclues des listes de contact. Choix de la source à décider." },
  ];

  const llm = val(env, "ASSISTANT_LLM_PROVIDER");
  const assistantItems: ReadinessItem[] = [
    { id: "assistant_llm", label: "Modèle de langage de l'assistant", status: llm ? "manual" : "off", value: llm ?? "Interprétation par règles (français)", env: ["ASSISTANT_LLM_PROVIDER", "ASSISTANT_LLM_API_KEY"], detail: llm ? "Variable présente mais aucun connecteur n'est encore implémenté : l'assistant continue d'utiliser les règles." : "Aucun modèle branché : les demandes non reconnues sont déclarées non comprises. Fournisseur et budget à décider." },
  ];

  const emailProvider = val(env, "EMAIL_PROVIDER")?.toLowerCase();
  const providerKnown = !!emailProvider && (EMAIL_PROVIDERS as readonly string[]).includes(emailProvider);
  const from = val(env, "EMAIL_FROM_ADDRESS");
  const replyTo = val(env, "EMAIL_REPLY_TO");
  const postal = val(env, "OUTREACH_POSTAL_ADDRESS");
  const emailItems: ReadinessItem[] = [
    { id: "email_provider", label: "Fournisseur d'envoi", status: providerKnown ? "manual" : "todo", value: providerKnown ? emailProvider : undefined, env: ["EMAIL_PROVIDER"], detail: providerKnown ? "Choisi, mais aucun connecteur d'envoi n'est actif : WebAI n'envoie aucun e-mail." : emailProvider ? `Fournisseur « ${emailProvider} » non reconnu.` : "Aucun fournisseur choisi (décision à prendre)." },
    { id: "email_key", label: "Clé API du fournisseur", status: has(env, "EMAIL_API_KEY") ? "manual" : "todo", env: ["EMAIL_API_KEY"], detail: has(env, "EMAIL_API_KEY") ? "Clé présente (jamais affichée). Elle n'est utilisée par aucun envoi tant que l'envoi est désactivé." : "Absente. Elle ne doit être saisie que dans les variables d'environnement du serveur, jamais dans le code ni dans GitHub." },
    { id: "email_from", label: "Adresse d'expédition", status: from && looksLikeEmail(from) ? "ok" : "todo", value: from, env: ["EMAIL_FROM_ADDRESS"], detail: from && !looksLikeEmail(from) ? "Format invalide." : from ? "Doit appartenir au domaine d'envoi authentifié." : "Absente : à fournir par vous (domaine d'envoi à choisir)." },
    { id: "email_reply", label: "Adresse de réponse", status: replyTo && looksLikeEmail(replyTo) ? "ok" : "todo", value: replyTo, env: ["EMAIL_REPLY_TO"], detail: replyTo && !looksLikeEmail(replyTo) ? "Format invalide." : replyTo ? "Les réponses des prospects arriveront ici." : "Absente : une boîte surveillée est nécessaire pour recevoir les réponses." },
    { id: "email_postal", label: "Adresse postale de l'agence", status: postal ? "ok" : "todo", value: postal, env: ["OUTREACH_POSTAL_ADDRESS"], detail: postal ? "Ajoutée au pied des e-mails de prospection." : "Absente : exigée dans le pied de page des e-mails de prospection de nombreux pays (à confirmer avec votre conseil juridique)." },
    { id: "email_dns", label: "Domaine d'envoi authentifié (SPF, DKIM, DMARC)", status: "manual", detail: "Ne peut pas être vérifié depuis WebAI : à configurer chez le registrar puis à valider dans le tableau de bord du fournisseur." },
    { id: "email_unsub", label: "Désinscription et oppositions", status: "manual", detail: "La liste de suppression de WebAI existe déjà ; le lien de désinscription public et la réception des désabonnements/rebonds (webhooks) ne sont pas encore construits." },
    { id: "email_legal", label: "Base légale et information des destinataires", status: "manual", detail: "À valider avec votre conseil juridique pour chaque zone ciblée (règles différentes selon les pays)." },
    { id: "email_sending", label: "Envoi d'e-mails", status: "off", value: "Désactivé", detail: "Aucun envoi n'est possible : l'envoi est un connecteur désactivé et non branché. Tests : double de test uniquement, aucun message réel." },
  ];

  return [
    { id: "whatsapp", title: "WhatsApp (mode Afrique)", summary: "Identité de l'expéditeur des messages.", items: waItems },
    { id: "prospector", title: "Prospector : source de données", summary: "D'où viennent les entreprises.", items: prospectorItems },
    { id: "assistant", title: "Assistant WebAI", summary: "Compréhension des demandes.", items: assistantItems },
    { id: "email", title: "E-mail (autres zones)", summary: "Prérequis avant tout envoi.", items: emailItems },
  ];
}

/** Nombre d'éléments à renseigner (statut « todo »). */
export const countTodo = (sections: readonly ReadinessSection[]): number => sections.reduce((n, s) => n + s.items.filter((i) => i.status === "todo").length, 0);
