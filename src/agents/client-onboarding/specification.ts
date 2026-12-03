import { hashInput } from "@/core/jobs";
import type { OnboardingHandoff } from "./handoff";
import { INFO_CATALOG } from "./intake";
import type { ChangeRequestStatus, InfoItem, SpecContent, SpecFeature, SpecPage } from "./types";

/**
 * Cahier des charges : construit à partir du devis ACCEPTÉ et des seules informations collectées. Le périmètre vendu est strict : toute fonctionnalité demandée qui n'est
 * couverte par aucune prestation du devis est marquée « hors périmètre » (`inScope: false`) ; la base refuse alors la validation. Elle doit passer par le Sales Manager.
 */
export const SPEC_GENERATOR_VERSION = "onb-spec/1.0";

const norm = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const STOP = new Set(["de", "du", "des", "la", "le", "les", "un", "une", "et", "en", "pour", "sur", "au", "aux", "d", "l"]);
const tokens = (s: string): string[] => norm(s).split(" ").filter((t) => t.length > 2 && !STOP.has(t));

/** Une fonctionnalité demandée est couverte si une prestation vendue en partage le sens (au moins deux tiers des mots significatifs, ou égalité). */
export function coveredBySoldService(feature: string, services: readonly { code: string | null; label: string }[]): { covered: boolean; serviceCode: string | null; serviceLabel: string | null } {
  const f = tokens(feature);
  if (f.length === 0) return { covered: false, serviceCode: null, serviceLabel: null };
  for (const s of services) {
    const st = new Set(tokens(`${s.label} ${s.code ?? ""}`));
    const hit = f.filter((t) => st.has(t)).length;
    if (norm(s.label) === norm(feature) || (hit > 0 && hit / f.length >= 2 / 3)) return { covered: true, serviceCode: s.code, serviceLabel: s.label };
  }
  return { covered: false, serviceCode: null, serviceLabel: null };
}

export interface SpecInput {
  dossier: OnboardingHandoff;
  info: readonly Pick<InfoItem, "key" | "label" | "status" | "value" | "required">[];
  /** Demandes déjà reconnues « dans le périmètre » par un humain : ajoutées au cahier avec leur référence. */
  inScopeRequests?: readonly { id: string; description: string; matchedRef: string }[];
}

const TYPE_LABEL: Record<string, string> = {
  showcase: "Site vitrine", ecommerce: "Site e-commerce", booking: "Site de réservation", hotel: "Site hôtelier", restaurant: "Site de restaurant", services: "Site de services",
  professional: "Site professionnel", catalog: "Site catalogue", custom: "Projet personnalisé",
};

export function buildSpecification(i: SpecInput): { content: SpecContent; sourceHash: string } {
  const d = i.dossier;
  const info = (k: string) => i.info.find((x) => x.key === k);
  const sold = d.services.filter((s) => s.lineTotal >= 0).map((s) => ({ code: s.code, label: s.label, quantity: s.quantity }));

  // Fonctionnalités : prestations vendues + fonctionnalités confirmées du brief (couvertes ou non).
  const features: SpecFeature[] = [{ id: "F-BASE", label: `Réalisation d'un ${(TYPE_LABEL[d.brief.projectType] ?? "projet web").toLowerCase()} de ${d.brief.pageCount} page(s)`, origin: "base", serviceCode: null, inScope: true, note: null }];
  for (const s of sold) {
    if (/page suppl[ée]mentaire/i.test(s.label)) continue;
    if (/^(site|prestation de base)/i.test(s.label) && features.length === 1 && /page/i.test(s.label)) continue;
    features.push({ id: `F-S${features.length}`, label: s.label, origin: "sold_service", serviceCode: s.code, inScope: true, note: null });
  }
  const outOfScope: string[] = [];
  for (const f of d.brief.features) {
    if (features.some((x) => norm(x.label) === norm(f))) continue;
    const c = coveredBySoldService(f, sold);
    if (c.covered) features.push({ id: `F-R${features.length}`, label: f, origin: "client_request", serviceCode: c.serviceCode, inScope: true, note: `Couverte par : ${c.serviceLabel}` });
    else {
      features.push({ id: `F-R${features.length}`, label: f, origin: "client_request", serviceCode: null, inScope: false, note: "Hors périmètre du devis accepté : à chiffrer par le Sales Manager." });
      outOfScope.push(f);
    }
  }
  for (const r of i.inScopeRequests ?? []) features.push({ id: `F-C${features.length}`, label: r.description.slice(0, 160), origin: "client_request", serviceCode: null, inScope: true, note: `Demande reconnue dans le périmètre par un humain (${r.matchedRef}).` });

  // Pages : seuls les titres connus sont repris ; les autres restent « à définir » (jamais inventés).
  const wanted = info("wanted_pages");
  const known = Array.isArray(wanted?.value) && wanted && wanted.status !== "missing" ? (wanted.value as unknown[]).filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];
  const pages: SpecPage[] = Array.from({ length: d.brief.pageCount }, (_, n) => known[n]
    ? { id: `P${n + 1}`, title: known[n]!, status: "defined", origin: "client" } : { id: `P${n + 1}`, title: `Page ${n + 1} (titre à définir avec le client)`, status: "to_define", origin: "devis" });
  for (const extra of known.slice(d.brief.pageCount)) outOfScope.push(`Page « ${extra} » au-delà des ${d.brief.pageCount} page(s) vendue(s)`);

  const dynamic = d.technicalRequirements.packageHint === "dynamic";
  // Les intégrations ne découlent que des fonctionnalités EN périmètre : une demande hors périmètre n'ouvre aucune tâche.
  const integrations = features.filter((f) => f.inScope && f.origin !== "base").map((f) => f.label).filter((f) => /(whatsapp|google|maps|carte|paiement|mobile money|newsletter|calendrier|r[ée]servation)/i.test(f)).map((label) => ({ label, status: "to_confirm" as const, origin: "fonctionnalité confirmée au devis" }));
  const content: SpecContent = {
    presentation: { company: d.client.companyName, sector: d.client.sector, projectType: TYPE_LABEL[d.brief.projectType] ?? d.brief.projectType, siteGoal: d.brief.siteGoal, summary: `${TYPE_LABEL[d.brief.projectType] ?? "Projet web"} pour ${d.client.companyName} : ${d.brief.siteGoal}` },
    objectives: [d.brief.siteGoal],
    audience: { status: "to_confirm", value: null },
    siteTree: { title: d.client.companyName, children: pages.map((p) => p.title) },
    pages,
    features,
    design: { status: "to_confirm", identity: info("brand_identity")?.status === "missing" ? null : (info("brand_identity")?.value ?? null), notes: ["Identité visuelle (logo, couleurs) à confirmer avec le client avant la maquette."] },
    contents: i.info.filter((x) => x.status !== "not_applicable").map((x) => ({ id: x.key, label: INFO_CATALOG[x.key as keyof typeof INFO_CATALOG]?.label ?? x.label, status: x.status, required: x.required })),
    technologies: {
      hint: d.technicalRequirements.packageHint,
      stack: dynamic ? ["Next.js (hébergement Vercel du client)", "Supabase dédié au client (base isolée)"] : ["Site statique Next.js (hébergement Vercel du client)"],
      notes: [d.technicalRequirements.basis, "Proposition à confirmer : aucun compte ni projet n'est créé à ce stade."],
    },
    integrations,
    constraints: {
      languages: d.brief.languages, deadline: d.brief.deadline,
      legal: info("legal_mentions")?.status === "missing" ? ["Mentions légales à fournir par le client."] : [],
      notes: [...(d.brief.specialNeeds ? [d.brief.specialNeeds] : []), "Comptes et noms de domaine au nom du client ; accès de l'agence limité, temporaire et révocable."],
    },
    deliverables: [
      { code: "final_site", label: "Site final en production" }, { code: "domain_configured", label: "Domaine configuré (HTTPS)" }, { code: "access_transfer", label: "Accès transférés ou invitations officielles" },
      { code: "documentation", label: "Documentation" }, { code: "maintenance_info", label: "Informations de maintenance" }, { code: "test_report", label: "Rapport de tests" }, { code: "support_procedure", label: "Procédure de support" },
      ...(dynamic ? [{ code: "backup_procedure", label: "Procédure de sauvegarde" }] : []),
    ],
    acceptanceCriteria: [
      "Chaque page vendue s'affiche correctement sur mobile et sur ordinateur.",
      "Toutes les fonctionnalités vendues fonctionnent comme décrites ; aucune fonctionnalité hors devis n'est livrée.",
      "Les contenus publiés sont ceux fournis et vérifiés avec le client : aucune donnée de démonstration.",
      "Le site est servi en HTTPS sur le domaine du client ; aucun secret n'est exposé.",
      ...features.filter((f) => f.inScope && f.origin !== "base").map((f) => `Fonctionnalité « ${f.label} » validée par le client.`),
    ],
    schedule: { status: d.brief.deadline ? "forecast" : "to_confirm", deadline: d.brief.deadline, notes: d.brief.deadline ? ["Échéance souhaitée au devis : à confirmer au démarrage."] : ["Aucune échéance confirmée : à convenir avec le client."] },
    scope: { quoteVersionId: d.quote.versionId, quoteNumber: d.quote.number, quoteContentHash: d.quote.contentHash, currency: d.quote.currency, total: d.quote.total, pageCount: d.brief.pageCount, services: sold, outOfScope },
  };
  const sourceHash = hashInput({ g: SPEC_GENERATOR_VERSION, q: d.quote.contentHash, f: d.brief.features, p: d.brief.pageCount, i: i.info.map((x) => [x.key, x.status, x.value]), r: i.inScopeRequests ?? [] });
  return { content, sourceHash };
}

export const specOutOfScope = (c: SpecContent): string[] => c.features.filter((f) => !f.inScope).map((f) => f.label);

// ------------------------------------------------------------ demandes de modification : périmètre

/**
 * Qualification PRUDENTE d'une demande : l'agent peut seulement conclure « hors périmètre » (un extra connu que rien dans le devis ne couvre) ; il ne conclut
 * JAMAIS « inclus » (c'est un engagement de l'agence : acte humain). Tout doute reste « à qualifier ».
 */
const EXTRAS: { re: RegExp; label: string; core?: RegExp }[] = [
  { re: /(e-?commerce|boutique en ligne|panier|paiement en ligne|vente en ligne)/i, label: "Vente en ligne / paiement", core: /(e-?commerce|boutique|panier|paiement)/i },
  { re: /(r[ée]servation en ligne|syst[eè]me de r[ée]servation|prise de rendez-vous|booking)/i, label: "Réservation en ligne", core: /(r[ée]servation|rendez-vous|booking)/i },
  { re: /(espace client|compte client|connexion|inscription|authentification|login)/i, label: "Comptes utilisateurs", core: /(compte|espace client|connexion|authentification)/i },
  { re: /\bblog\b|actualit[ée]s|articles/i, label: "Blog / actualités", core: /(\bblog\b|actualit)/i },
  { re: /(application mobile|app mobile|\bapp\b ios|android)/i, label: "Application mobile" },
  { re: /(page suppl[ée]mentaire|ajouter (une|des|\d+) pages?|nouvelle page|pages? en plus)/i, label: "Page supplémentaire" },
  { re: /(langue suppl[ée]mentaire|traduction|version (anglaise|arabe|fran[cç]aise)|multilingue)/i, label: "Langue supplémentaire", core: /(langue|traduction|multilingue)/i },
  { re: /(newsletter|infolettre|mailing)/i, label: "Newsletter", core: /(newsletter|infolettre|mailing)/i },
  { re: /(chatbot|assistant virtuel|chat en direct)/i, label: "Chatbot" },
  { re: /(r[ée]f[ée]rencement avanc[ée]|campagne seo|publicit[ée]|google ads|facebook ads)/i, label: "Référencement / publicité" },
  { re: /(logo|charte graphique|identit[ée] visuelle compl[eè]te|refonte graphique)/i, label: "Création graphique" },
  { re: /(vid[ée]o|animation|shooting|photographe)/i, label: "Production audiovisuelle" },
  { re: /(maintenance|h[ée]bergement annuel|nom de domaine suppl[ée]mentaire)/i, label: "Maintenance / hébergement" },
];
export interface ScopeVerdict { verdict: "out_of_scope" | "needs_human"; reason: string; extra: string | null }
export function classifyRequest(description: string, soldServices: readonly { code: string | null; label: string }[]): ScopeVerdict {
  for (const e of EXTRAS) {
    if (!e.re.test(description)) continue;
    const covered = coveredBySoldService(e.label, soldServices);
    const coveredText = soldServices.some((s) => e.re.test(s.label) || (e.core?.test(s.label) ?? false));
    if (covered.covered || coveredText) return { verdict: "needs_human", reason: `La demande évoque « ${e.label} », que le devis semble couvrir : un humain tranche.`, extra: e.label };
    return { verdict: "out_of_scope", reason: `« ${e.label} » ne figure dans aucune prestation du devis accepté : à chiffrer par le Sales Manager.`, extra: e.label };
  }
  return { verdict: "needs_human", reason: "Demande à qualifier par un humain au regard du devis accepté.", extra: null };
}

export const REQUEST_TO_SALES_PREFIX = "[Onboarding] Demande hors périmètre à chiffrer";
export function salesNoteBody(project: { reference: string; companyName: string }, description: string, reason: string): string {
  return `${REQUEST_TO_SALES_PREFIX} — projet ${project.reference} (${project.companyName}).\nDemande du client : ${description.trim()}\nMotif : ${reason}\nAucun prix n'est proposé par l'onboarding ; réalisation uniquement après devis accepté.`.slice(0, 4000);
}
export const isOpenForSales = (s: ChangeRequestStatus): boolean => s === "out_of_scope";
