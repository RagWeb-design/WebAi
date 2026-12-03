import type { AuditInput, ContactInput, DemoInput, DossierInput, FactInput, FindingInput, OutreachContext, PriorMessage } from "@/agents/outreach/types";

/** Contexte d'approche FICTIF (aucune entreprise réelle) pour les tests unitaires du générateur et des règles. */
export const finding = (over: Partial<FindingInput> & { id: string }): FindingInput => ({
  category: "seo", severity: "major", confidence: "high", title: "Titre du constat", evidence: "Preuve du constat observée sur la page.", recommendation: "Recommandation.", ...over,
});
export const fact = (over: Partial<FactInput> & { id: string; key: string }): FactInput => ({ value: "valeur", status: "CONFIRMED", selfDeclared: false, conflict: false, fromOfficialWebsite: true, ...over });

export const FINDINGS: FindingInput[] = [
  finding({ id: "trust.legal", category: "trust", severity: "minor", confidence: "medium", title: "Mentions légales introuvables", evidence: "Aucun lien vers des mentions légales ou des conditions générales." }),
  finding({ id: "mobile.viewport", category: "mobile", severity: "critical", confidence: "high", title: "Site non adapté au téléphone", evidence: "La page n'indique pas de largeur d'affichage mobile." }),
  finding({ id: "seo.meta_description", category: "seo", severity: "major", confidence: "high", title: "Description de la page absente", evidence: "Aucune description n'est déclarée pour la page d'accueil." }),
  finding({ id: "seo.lang", category: "seo", severity: "info", confidence: "high", title: "Langue non déclarée", evidence: "Pas d'attribut lang." }),
  finding({ id: "design.contrast", category: "design", severity: "minor", confidence: "low", title: "Contraste faible", evidence: "Quelques textes sont peu contrastés." }),
  finding({ id: "detection.egress_denied", category: "detection", severity: "info", confidence: "high", title: "Analyse impossible depuis cet environnement", evidence: "Le proxy n'autorise pas l'accès." }),
];

export const AUDIT: AuditInput = { auditId: "a0000000-0000-4000-8000-000000000001", classification: "NEEDS_IMPROVEMENT", overallScore: 52, transportUnverified: false, findings: FINDINGS };
export const DOSSIER: DossierInput = {
  dossierId: "d0000000-0000-4000-8000-000000000001", completeness: 80, conflictKeys: [],
  facts: [
    fact({ id: "f1", key: "offer.product", value: "Poulet braisé" }),
    fact({ id: "f2", key: "offer.product", value: "Riz sauce arachide" }),
    fact({ id: "f3", key: "offer.product", value: "Menu famille à 25 000 GNF" }), // contient un prix : jamais repris
    fact({ id: "f4", key: "identity.sector", value: "restaurant", status: "INFERRED" }),
    fact({ id: "f5", key: "contact.hours", value: null, status: "UNKNOWN" }),
  ],
};
export const DEMO_VALIDATED: DemoInput = { buildId: "b0000000-0000-4000-8000-000000000001", version: 2, validated: true, exportActive: false };
export const CONTACTS: ContactInput[] = [
  { id: "c1000000-0000-4000-8000-000000000001", channel: "whatsapp", value: "+224611001122", isPublicProfessional: true, optedOut: false },
  { id: "c2000000-0000-4000-8000-000000000002", channel: "email", value: "contact@exemple-fictif.test", isPublicProfessional: true, optedOut: false },
];

export function ctx(over: Partial<OutreachContext> = {}): OutreachContext {
  return {
    prospect: { id: "p0000000-0000-4000-8000-000000000001", name: "Chez Soleil", city: "Conakry", sector: "restaurant", status: "demo_created", websiteUrl: "https://chez-soleil.exemple-fictif.test/", websiteDomain: "chez-soleil.exemple-fictif.test", phoneE164: "+224611001122", source: "manual" },
    audit: AUDIT, dossier: DOSSIER, demo: DEMO_VALIDATED, contacts: CONTACTS, outreachStatus: "new", blockedReason: null, priorMessages: [], followupsSent: 0,
    campaign: { id: "ca000000-0000-4000-8000-000000000001", maxFollowups: 3, delaysDays: [3, 7, 14], language: "fr" },
    sender: { agencyName: "Atelier Web Test", senderName: "Awa Test" }, ...over,
  };
}
export const sentFirst = (iso = "2026-12-01T10:00:00.000Z"): PriorMessage => ({ id: "m0000000-0000-4000-8000-000000000001", kind: "first_approach", channel: "whatsapp", status: "sent_manually", sentAt: iso });
