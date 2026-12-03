import { deliveryFinancialProblems, type MoneySnapshot } from "./deployment";
import type { DeliveryCode, DeliveryItem } from "./types";

/**
 * Livraison finale. Elle exige : solde complet CONFIRMÉ par un humain, validation finale du client, aucun problème bloquant, documents prêts, procès-verbal signé
 * par un humain. Rien n'est envoyé au client par ce module.
 */
export interface DeliveryDef { code: DeliveryCode; label: string; needsDocument: boolean; mandatory: boolean; onlyIfDatabase?: boolean }
export const DELIVERY_CATALOG: readonly DeliveryDef[] = [
  { code: "final_site", label: "Site final en production", needsDocument: false, mandatory: true },
  { code: "domain_configured", label: "Domaine configuré (HTTPS actif)", needsDocument: false, mandatory: false },
  { code: "access_transfer", label: "Accès transférés ou invitations officielles", needsDocument: false, mandatory: false },
  { code: "documentation", label: "Documentation", needsDocument: true, mandatory: false },
  { code: "maintenance_info", label: "Informations de maintenance", needsDocument: true, mandatory: false },
  { code: "backup_procedure", label: "Procédure de sauvegarde", needsDocument: true, mandatory: false, onlyIfDatabase: true },
  { code: "test_report", label: "Rapport de tests", needsDocument: true, mandatory: true },
  { code: "support_procedure", label: "Procédure de support", needsDocument: true, mandatory: true },
];
/** Éléments à préparer ; la procédure de sauvegarde est « sans objet » (avec motif) tant qu'aucune base n'existe — mais c'est un humain qui l'écarte. */
export const deliveryItemsFor = (): DeliveryDef[] => [...DELIVERY_CATALOG];

export function itemsProblems(items: readonly Pick<DeliveryItem, "code" | "status">[]): string[] {
  return items.filter((i) => i.status === "pending").map((i) => `Élément de livraison non prêt : ${DELIVERY_CATALOG.find((d) => d.code === i.code)?.label ?? i.code}.`);
}

export interface DeliveryContext {
  money: MoneySnapshot; finalValidated: boolean; reportClean: boolean; blockedTasks: number; blocked: string | null; items: readonly Pick<DeliveryItem, "code" | "status">[]; hasDelivery: boolean;
}
/** Miroir de agency.onb_delivery_problems. */
export function deliveryProblems(c: DeliveryContext): string[] {
  const p: string[] = [];
  if (c.blocked) p.push("Le projet est bloqué.");
  p.push(...deliveryFinancialProblems(c.money));
  if (!c.finalValidated) p.push("La validation finale du client est absente.");
  if (!c.reportClean) p.push("Aucun rapport de tests définitif sans problème bloquant.");
  if (c.blockedTasks > 0) p.push(`${c.blockedTasks} tâche(s) bloquée(s).`);
  if (!c.hasDelivery) p.push("Aucun dossier de livraison."); else p.push(...itemsProblems(c.items));
  return p;
}

export interface PvInput {
  reference: string; companyName: string; projectType: string; quoteNumber: string; currency: string; total: number; confirmedPaid: number; specVersion: number | null;
  reportNumber: number | null; items: readonly { code: string; label: string; status: string; note: string | null }[]; deliveredOn: string; clientSignatory: string; signedByRef: string;
}
/** Contenu du procès-verbal (figé et hashé à la signature). Aucune donnée secrète. */
export function buildProcesVerbal(i: PvInput): Record<string, unknown> {
  return {
    title: "Procès-verbal de livraison", project: i.reference, client: i.companyName, projectType: i.projectType, quote: i.quoteNumber,
    money: { currency: i.currency, total: i.total, confirmedPaid: i.confirmedPaid, fullyPaid: i.confirmedPaid >= i.total },
    specVersion: i.specVersion, testReport: i.reportNumber, items: i.items, deliveredOn: i.deliveredOn, clientSignatory: i.clientSignatory, signedBy: i.signedByRef,
  };
}
