import { SECTORS, SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { findCountryInText, findZoneInText, type ZoneSelection } from "./zones";

/**
 * Interprétation des demandes en français : DÉTERMINISTE, à base de règles (aucun modèle de langage, aucun service externe).
 * Ce qui n'est pas compris est déclaré « non compris » : l'assistant ne devine jamais une action. L'interface `Interpreter` permet de
 * brancher plus tard un autre interprète (modèle de langage, commande vocale transcrite) sans toucher à l'orchestrateur.
 */

export const INTENT_KINDS = [
  "find_prospects", "analyze_prospects", "prepare_whatsapp", "prepare_email_campaign", "prepare_campaign", "send_email_campaign",
  "show_campaign_results", "create_site", "show_sales", "show_prospects", "show_tasks", "show_agents", "help",
] as const;
export type IntentKind = (typeof INTENT_KINDS)[number];

/** Portée d'une étape : les entreprises de l'étape précédente, les nouveaux prospects, les mieux classés, ou le prospect en contexte. */
export type Scope = "previous" | "new" | "best" | "context" | "all";

export interface IntentParams {
  count?: number;
  /** Secteur reconnu (code Prospector) ou « any ». */
  sector?: Sector | "any";
  /** Nom d'activité cité mais non pris en charge par Prospector (ex. « agences de voyage »). */
  unsupportedSector?: string;
  city?: string;
  country?: { code: string; name: string };
  zone?: ZoneSelection;
  scope?: Scope;
  period?: "today" | "week" | "month";
  businessName?: string;
}
export interface Intent { kind: IntentKind; params: IntentParams; text: string }
export interface Interpretation {
  raw: string; intents: Intent[]; understood: boolean;
  /** D'où vient l'interprétation : règles (défaut) ou modèle de langage. */
  source?: "rules" | "llm";
  /** Explication honnête à afficher (quota atteint, modèle indisponible, question de précision). */
  note?: string;
}
export interface InterpretContext { zone?: ZoneSelection; country?: { code: string; name: string } | null }
export interface Interpreter { interpret(text: string, ctx?: InterpretContext): Interpretation }

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[’]/g, "'");

const SECTOR_WORDS: [RegExp, Sector][] = [
  [/\b(restaurants?|restos?|cafes?|bars?|maquis|traiteurs?|boulangeries?)\b/, "restaurant"],
  [/\b(hotels?|hebergements?|auberges?|residences? hoteliere)\b/, "hotel"],
  [/\b(pharmacies|pharmacie|cliniques?|medecins?|dentistes?|hopitaux|hopital|laboratoires?|sante)\b/, "health"],
  [/\b(garages?|mecaniciens?|concessionnaires?|auto|automobiles?|lavages? auto)\b/, "auto"],
  [/\b(boutiques?|magasins?|commerces?|supermarches?|vetements?)\b/, "retail"],
  [/\b(salons? de coiffure|coiffeurs?|coiffures?|salons?|beaute|spas?|barbiers?)\b/, "beauty"],
  [/\b(btp|construction|artisans?|macons?|entrepreneurs? en batiment)\b/, "construction"],
  [/\b(ecoles?|etablissements? scolaires?|formations?|centres? de formation|universites?)\b/, "education"],
  [/\b(agences? immobilieres?|immobilier|promoteurs?)\b/, "real_estate"],
  [/\b(avocats?|comptables?|cabinets?|consultants?|notaires?)\b/, "professional_services"],
];
const GENERIC = /\b(entreprises?|societes?|commerces?|prospects?|professionnels?)\b/;

/** Verbes d'action : une conjonction n'ouvre une nouvelle étape que si elle est suivie d'un de ces verbes (« hôtels et restaurants » reste une seule étape). */
const VERBS = "prepare|redige|genere|ecris|compose|constitue|monte|cree|construis|fabrique|fais|realise|analyse|audite|trouve|cherche|recherche|prospecte|identifie|lance|envoie|montre|affiche|donne|liste|consulte";
const CLAUSE_SPLIT = new RegExp(`\\s*(?:,\\s*puis\\s+|,\\s*et\\s+|\\s+puis\\s+|\\s+ensuite\\s+|\\s+et\\s+(?=(?:${VERBS})\\b)|;\\s*|,\\s+(?=(?:${VERBS})\\b))`, "gi");

/** Découpe en étapes sur le texte sans accents, puis rend les morceaux d'origine (la casse et les accents servent à lire les noms de villes). */
function splitClauses(raw: string): string[] {
  const f = fold(raw);
  if (f.length !== raw.length) return f.split(CLAUSE_SPLIT);
  const parts: string[] = [];
  let last = 0;
  for (const m of f.matchAll(CLAUSE_SPLIT)) { parts.push(raw.slice(last, m.index)); last = m.index! + m[0].length; }
  parts.push(raw.slice(last));
  return parts;
}

/** Nombres écrits en lettres (« une douzaine », « dix », « vingtaine »). Seuls les mots sans ambiguïté sont reconnus. */
const WORD_COUNTS: [RegExp, number][] = [
  [/\b(?:une\s+)?dizaine\b/, 10], [/\b(?:une\s+)?douzaine\b/, 12], [/\b(?:une\s+)?quinzaine\b/, 15], [/\b(?:une\s+)?vingtaine\b/, 20], [/\b(?:une\s+)?trentaine\b/, 30],
  [/\b(?:une\s+)?quarantaine\b/, 40], [/\b(?:une\s+)?cinquantaine\b/, 50], [/\b(?:une\s+)?centaine\b/, 100],
  [/\bdeux\b/, 2], [/\btrois\b/, 3], [/\bquatre\b/, 4], [/\bcinq\b/, 5], [/\bsix\b/, 6], [/\bsept\b/, 7], [/\bhuit\b/, 8], [/\bneuf\b/, 9], [/\bdix\b/, 10],
  [/\bonze\b/, 11], [/\bdouze\b/, 12], [/\btreize\b/, 13], [/\bquatorze\b/, 14], [/\bquinze\b/, 15], [/\bseize\b/, 16], [/\bvingt\b/, 20], [/\btrente\b/, 30], [/\bquarante\b/, 40], [/\bcinquante\b/, 50],
];
const CITY_RE = /(?:^|\s)(?:(?:à|a|au|aux|dans|sur|vers)\s+|(?:autour|près|pres|proche|alentours)\s+(?:de\s+la\s+|de\s+|du\s+|d['’])|(?:du\s+)?(?:côté|cote)\s+(?:de\s+la\s+|de\s+|du\s+|d['’]))((?:[A-ZÀ-Ý][\p{L}'’-]*)(?:[\s-](?:[A-ZÀ-Ý][\p{L}'’-]*))*)/u;

function clauseIntent(original: string, ctx: InterpretContext): Intent | null {
  const t = fold(original);
  const params: IntentParams = {};
  const num = /\b(\d{1,4})\b/.exec(t);
  if (num) params.count = Number(num[1]);
  else for (const [re, n] of WORD_COUNTS) if (re.test(t)) { params.count = n; break; }

  // lieu : pays / zone d'abord, puis ville (« à Conakry »)
  const country = findCountryInText(original);
  if (country) params.country = country;
  const zone = findZoneInText(original);
  if (zone) params.zone = zone;
  const city = CITY_RE.exec(original)?.[1];
  if (city && !findZoneInText(city) && !findCountryInText(` ${city} `)) params.city = city.trim();
  // sélection de l'interface : appliquée seulement si la demande ne cite elle-même ni pays ni zone (la demande prime)
  if (!params.zone && !params.country && ctx.country) params.country = ctx.country;
  if (!params.zone && ctx.zone) params.zone = ctx.zone;

  for (const [re, code] of SECTOR_WORDS) if (re.test(t)) { params.sector = code; break; }
  if (!params.sector && GENERIC.test(t)) params.sector = "any";

  if (/\b(meilleurs?|premiers?|prioritaires?|top)\b/.test(t)) params.scope = "best";
  else if (/\b(nouveaux|nouvelles|recents?|derniers?)\b/.test(t)) params.scope = "new";
  else if (/\b(ce prospect|cette entreprise|celui-ci|celle-ci|ce site)\b/.test(t)) params.scope = "context";
  else if (/\b(leurs|ces|les memes|ceux-ci)\b/.test(t)) params.scope = "previous";
  const nameMatch = /\bpour\s+((?:[A-ZÀ-Ý][\p{L}'’.-]*)(?:\s+[A-ZÀ-Ý][\p{L}'’.-]*)*)/u.exec(original);
  if (nameMatch && !/^(Ce|Cette)\b/.test(nameMatch[1]!)) params.businessName = nameMatch[1]!.trim();

  const done = (kind: IntentKind): Intent => ({ kind, params, text: original.trim() });
  const has = (re: RegExp) => re.test(t);

  if (has(/\b(aide|exemples?|que sais-tu|que peux-tu|comment (?:ca )?marche)\b/)) return done("help");
  if (has(/\b(lance|envoie|expedie)\b.*\b(campagne|e-?mails?|mails?)\b/)) return done("send_email_campaign");
  if (has(/\b(prepare|redige|genere|ecris|compose)\b.*\bwhatsapp\b/)) return done("prepare_whatsapp");
  if (has(/\b(prepare|redige|genere|compose|constitue|monte|cree)\b.*\b(campagne|e-?mails?|mails?)\b/)) {
    const kind: IntentKind = has(/\bcampagne\s+(?:de\s+)?prospection\b/) && !has(/\b(e-?mails?|mails?)\b/) ? "prepare_campaign" : "prepare_email_campaign";
    return done(kind);
  }
  if (has(/\bcampagne\b/) && has(/\b(prepare|redige|cree|monte)\b/)) return done("prepare_campaign");
  if (has(/\b(montre|affiche|donne|voir|consulte|quels? (?:sont)?)\b.*\b(resultats?|bilan|statistiques?)\b.*\bcampagnes?\b|\bcampagnes?\b.*\b(resultats?|bilan)\b/)) return done("show_campaign_results");
  if (has(/\b(cree|creer|genere|generer|construis|fabrique|fais|realise)\b.*\bsite\b/)) return done("create_site");
  if (has(/\b(ventes?|chiffre d'affaires|devis|opportunites|encaisse)\b/)) {
    params.period = has(/\b(semaine)\b/) ? "week" : has(/\b(aujourd'hui|jour)\b/) ? "today" : "month";
    return done("show_sales");
  }
  if (has(/\b(analyse|analyser|audite|auditer|audit)\b/)) return done("analyze_prospects");
  if (has(/\b(trouve|trouver|cherche|chercher|recherche|rechercher|prospecte|prospecter|identifie|identifier|detecte)\b/)) {
    if (!params.sector) {
      const noun = /\b\d+\s+((?:[a-zàâçéèêëîïôûùüÿ'-]+\s+){0,3}?[a-zàâçéèêëîïôûùüÿ'-]+?)(?=\s+(?:a|à|au|aux|en|dans|sur)\s|\s*$)/u.exec(original.toLowerCase())?.[1]?.trim();
      if (noun) params.unsupportedSector = noun;
    }
    return done("find_prospects");
  }
  if (has(/\b(taches?|operations?|en cours|file d'attente|progression)\b/)) return done("show_tasks");
  if (has(/\b(statut|etat)\b.*\bagents?\b|\bagents?\b.*\b(statut|etat)\b/)) return done("show_agents");
  if (has(/\b(montre|affiche|liste|voir|donne|combien)\b.*\b(prospects?|entreprises?|contacts?)\b|\b(mes|les)\s+prospects\b/)) return done("show_prospects");
  return null;
}

/** Les étapes sans lieu ni nombre propre héritent de l'étape précédente (« analyse leurs sites » → les entreprises trouvées). */
export function interpret(text: string, ctx: InterpretContext = {}): Interpretation {
  const raw = text.trim();
  const clauses = splitClauses(raw).map((c) => c.replace(/[.!?]+$/, "").trim()).filter(Boolean);
  const intents: Intent[] = [];
  for (const c of clauses) {
    const i = clauseIntent(c, ctx);
    if (!i) return { raw, intents: [], understood: false };
    const prev = intents[intents.length - 1];
    if (prev && i.kind !== "find_prospects" && !i.params.scope && !i.params.count && /^(analyze_prospects|prepare_whatsapp|prepare_email_campaign|prepare_campaign)$/.test(i.kind)) i.params.scope = "previous";
    if (prev) {
      if (!i.params.zone && prev.params.zone) i.params.zone = prev.params.zone;
      if (!i.params.country && prev.params.country) i.params.country = prev.params.country;
      if (!i.params.city && prev.params.city) i.params.city = prev.params.city;
    }
    intents.push(i);
  }
  return { raw, intents, understood: intents.length > 0 };
}

export const defaultInterpreter: Interpreter = { interpret };

export const SECTOR_HELP = SECTORS.filter((s) => s !== "unknown").map((s) => SECTOR_LABEL_FR[s]).join(", ");
