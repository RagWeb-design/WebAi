import { containsSecret } from "./infrastructure";
import type { TestCategory, TestResult } from "./types";

/**
 * Liste de contrôles avant livraison. Les contrôles « bloquants » empêchent la livraison tant qu'ils ne sont pas conformes ; la base le fait respecter.
 * Les analyseurs ci-dessous sont PURS (ils lisent du texte fourni) : aucun réseau, aucun navigateur.
 */
export interface CheckDef { code: string; category: TestCategory; label: string; blocking: boolean; automatable: boolean; onlyIf?: "dynamic" | "integrations" }

export const CHECKLIST: readonly CheckDef[] = [
  { code: "mobile", category: "responsive", label: "Affichage mobile", blocking: true, automatable: false },
  { code: "desktop", category: "responsive", label: "Affichage ordinateur", blocking: true, automatable: false },
  { code: "navigation", category: "navigation", label: "Navigation (menu, retour, pied de page)", blocking: true, automatable: false },
  { code: "links", category: "navigation", label: "Liens (aucun lien mort)", blocking: true, automatable: true },
  { code: "forms", category: "functional", label: "Formulaires", blocking: true, automatable: false },
  { code: "images", category: "content", label: "Images (chargement, texte alternatif)", blocking: true, automatable: true },
  { code: "performance", category: "quality", label: "Performances", blocking: false, automatable: true },
  { code: "seo", category: "quality", label: "Référencement technique", blocking: false, automatable: true },
  { code: "accessibility", category: "quality", label: "Accessibilité", blocking: false, automatable: true },
  { code: "security", category: "security", label: "Sécurité (en-têtes, formulaires, dépendances)", blocking: true, automatable: false },
  { code: "https", category: "security", label: "HTTPS actif sur le domaine du client", blocking: true, automatable: true },
  { code: "dynamic_features", category: "functional", label: "Fonctionnalités dynamiques", blocking: true, automatable: false, onlyIf: "dynamic" },
  { code: "integrations", category: "integration", label: "Intégrations externes", blocking: true, automatable: false, onlyIf: "integrations" },
  { code: "no_demo_data", category: "content", label: "Aucune donnée de démonstration", blocking: true, automatable: true },
  { code: "no_secrets", category: "security", label: "Aucun secret exposé", blocking: true, automatable: true },
];

export function checklistFor(p: { needsDatabase: boolean; hasIntegrations: boolean }): CheckDef[] {
  return CHECKLIST.filter((c) => !c.onlyIf || (c.onlyIf === "dynamic" && p.needsDatabase) || (c.onlyIf === "integrations" && p.hasIntegrations));
}

export interface ResultLite { blocking: boolean; result: TestResult }
export interface ReportSummary { total: number; pass: number; fail: number; pending: number; notApplicable: number; waived: number; blocking: number; warnings: number; clean: boolean }
/** Un problème bloquant = un contrôle bloquant en échec OU non vérifié. Un rapport est propre quand il n'en reste aucun. */
export function summarize(rs: readonly ResultLite[]): ReportSummary {
  const n = (r: TestResult) => rs.filter((x) => x.result === r).length;
  const blocking = rs.filter((x) => x.blocking && (x.result === "fail" || x.result === "pending")).length;
  return { total: rs.length, pass: n("pass"), fail: n("fail"), pending: n("pending"), notApplicable: n("not_applicable"), waived: n("waived"), blocking, warnings: rs.filter((x) => !x.blocking && x.result === "fail").length, clean: rs.length > 0 && blocking === 0 };
}

// ------------------------------------------------------------ analyseurs purs

export interface Artifact { path: string; content: string }
const DEMO = [
  /lorem ipsum/i, /\bdolor sit amet\b/i, /exemple-fictif|exemple\.test|example\.(com|org|net)\b/i, /\b(john|jane) doe\b/i, /\btest@(test|example)/i, /\bTODO\b|\bTBD\b|\bFIXME\b/,
  /\[(nom|entreprise|adresse|t[ée]l[ée]phone|logo)[^\]]*\]/i, /(à|a) remplacer/i, /placeholder/i, /donn[ée]es? de d[ée]monstration|version de d[ée]monstration/i, /\+224\s?6\d{2}\s?0{2,}\s?0{2,}/,
];
export function findDemoData(files: readonly Artifact[]): { path: string; match: string }[] {
  const out: { path: string; match: string }[] = [];
  for (const f of files) for (const r of DEMO) { const m = f.content.match(r); if (m) out.push({ path: f.path, match: m[0].slice(0, 60) }); }
  return out;
}
const SECRET_LINE = [
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\b(sk|rk)_(live|test)_[A-Za-z0-9]{8,}/i, /\b(sb_secret_|ghp_|gho_|github_pat_|xox[bap]-|AKIA[0-9A-Z]{12})/,
  /postgres(ql)?:\/\/[^"\s/]+:[^"\s@]+@/i, /\b(SERVICE_ROLE_KEY|SECRET_KEY|API_SECRET|PRIVATE_KEY)\s*[=:]\s*["']?[A-Za-z0-9_\-./+=]{12,}/,
];
/** Recherche de secrets dans des fichiers livrables (jamais l'extrait complet : seulement le chemin et le type). */
export function findExposedSecrets(files: readonly Artifact[]): { path: string; kind: string }[] {
  const out: { path: string; kind: string }[] = [];
  for (const f of files) {
    if (/(^|\/)\.env(\.|$)/.test(f.path) && !/\.example$/.test(f.path) && f.content.trim() !== "") out.push({ path: f.path, kind: "fichier d'environnement livré" });
    for (const r of SECRET_LINE) if (r.test(f.content)) out.push({ path: f.path, kind: "valeur ressemblant à un secret" });
    if (f.path.endsWith(".json")) { try { if (containsSecret(JSON.parse(f.content))) out.push({ path: f.path, kind: "clé secrète dans un JSON" }); } catch { /* JSON invalide : sans objet ici */ } }
  }
  return out;
}
export function checkHttpsUrls(urls: readonly string[]): { url: string; problem: string }[] {
  const out: { url: string; problem: string }[] = [];
  for (const u of urls) {
    try { const x = new URL(u); if (x.protocol !== "https:" && !/^(localhost|127\.)/.test(x.hostname)) out.push({ url: u, problem: "Lien non sécurisé (HTTP)." }); } catch { out.push({ url: u, problem: "Adresse invalide." }); }
  }
  return out;
}
