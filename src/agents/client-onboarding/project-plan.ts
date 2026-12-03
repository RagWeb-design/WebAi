import type { Milestone, Phase, Priority, SpecContent, TaskRow } from "./types";
import { PHASES, PHASE_LABEL } from "./types";

/**
 * Plan de réalisation par étapes. Chaque tâche : description, priorité, responsable, échéance prévue, dépendances, critères d'acceptation.
 * Le plan découle du cahier des charges : une tâche par page et par fonctionnalité EN périmètre, jamais une prestation absente du devis.
 */

export interface PlannedTask {
  key: string; title: string; description: string; phase: Phase; priority: Priority; dependsOn: string[]; acceptance: string[]; specRef: string | null;
}

export function buildPlan(spec: SpecContent, needsDatabase: boolean): PlannedTask[] {
  const t: PlannedTask[] = [];
  const add = (x: PlannedTask) => { t.push(x); return x.key; };
  const prep = add({ key: "prep", title: "Préparer le dossier technique du projet", description: "Rassembler le cahier des charges validé, les contenus vérifiés et les contrats d'infrastructure (comptes du client).", phase: "preparation", priority: "high", dependsOn: [], acceptance: ["Dossier technique relu par le responsable du projet."], specRef: null });
  const arch = add({ key: "arch", title: "Définir l'architecture du site", description: `Arborescence, composants et pile technique (${spec.technologies.stack.join(", ")}).`, phase: "architecture", priority: "high", dependsOn: [prep], acceptance: ["Arborescence conforme au cahier des charges.", "Pile technique confirmée."], specRef: "siteTree" });
  const design = add({ key: "design", title: "Concevoir la maquette", description: "Maquette à partir de l'identité visuelle confirmée (logo, couleurs).", phase: "design", priority: "high", dependsOn: [arch], acceptance: ["Maquette soumise à la validation du client."], specRef: "design" });
  const pages = spec.pages.map((p) => add({ key: `page-${p.id}`, title: `Réaliser la page « ${p.title} »`, description: "Intégration responsive de la page.", phase: "frontend", priority: "normal", dependsOn: [design], acceptance: ["La page s'affiche correctement sur mobile et ordinateur.", "Contenu conforme à celui vérifié avec le client."], specRef: p.id }));
  const featureKeys: string[] = [];
  for (const f of spec.features.filter((x) => x.inScope && x.origin !== "base")) {
    featureKeys.push(add({ key: `feat-${f.id}`, title: `Réaliser la fonctionnalité « ${f.label} »`, description: f.note ?? "Fonctionnalité vendue.", phase: needsDatabase && /(r[ée]servation|compte|commande|panier)/i.test(f.label) ? "backend" : "frontend", priority: "normal", dependsOn: [arch], acceptance: [`« ${f.label} » fonctionne comme décrit dans le devis.`], specRef: f.id }));
  }
  let backend: string[] = [];
  if (needsDatabase) {
    backend = [add({ key: "db", title: "Concevoir le schéma de données propre au client", description: "Schéma et migrations spécifiques au projet, isolation complète des données ; migrations d'abord testées en local.", phase: "backend", priority: "high", dependsOn: [arch], acceptance: ["Schéma relu.", "Règles d'accès (RLS) testées.", "Aucune donnée partagée avec un autre client."], specRef: "technologies" })];
    for (const k of featureKeys) { const f = t.find((x) => x.key === k)!; if (f.phase === "backend") f.dependsOn.push("db"); }
  }
  const integ = spec.integrations.map((g, n) => add({ key: `int-${n}`, title: `Intégrer : ${g.label}`, description: "Intégration à confirmer avec le client (comptes du client).", phase: "integrations", priority: "normal", dependsOn: [arch, ...backend], acceptance: [`L'intégration « ${g.label} » est testée.`], specRef: "integrations" }));
  const content = add({ key: "content", title: "Intégrer les contenus vérifiés", description: "Textes, images et mentions légales fournis et vérifiés avec le client.", phase: "content", priority: "high", dependsOn: [...pages], acceptance: ["Aucune donnée de démonstration.", "Mentions légales présentes."], specRef: "contents" });
  const tests = add({ key: "tests", title: "Exécuter la liste de contrôles avant livraison", description: "Mobile, ordinateur, navigation, liens, formulaires, images, performances, SEO, accessibilité, sécurité, HTTPS, fonctions dynamiques, intégrations, absence de données de démonstration et de secrets.", phase: "tests", priority: "urgent", dependsOn: [content, ...featureKeys, ...integ, ...backend], acceptance: ["Rapport de tests définitif sans problème bloquant."], specRef: "acceptanceCriteria" });
  const cv = add({ key: "cv", title: "Faire valider la version de prévisualisation par le client", description: "Décision explicite du client enregistrée avec sa preuve : le silence n'est pas une validation.", phase: "client_validation", priority: "high", dependsOn: [tests], acceptance: ["Validation « prévisualisation » et « contenus » approuvées."], specRef: null });
  const fix = add({ key: "fix", title: "Appliquer les corrections demandées", description: "Uniquement ce qui entre dans le périmètre vendu ; le reste passe par le Sales Manager.", phase: "corrections", priority: "normal", dependsOn: [cv], acceptance: ["Toutes les corrections acceptées sont appliquées."], specRef: null });
  add({ key: "deliv", title: "Préparer le dossier de livraison", description: "Documentation, informations de maintenance, procédure de support" + (needsDatabase ? ", procédure de sauvegarde" : "") + ", rapport de tests.", phase: "delivery_prep", priority: "high", dependsOn: [fix], acceptance: ["Tous les éléments du dossier de livraison sont prêts."], specRef: "deliverables" });
  return t;
}

export function milestonesFor(phases: readonly Phase[]): { code: Phase; label: string; position: number }[] {
  return PHASES.filter((p) => phases.includes(p)).map((code, position) => ({ code, label: PHASE_LABEL[code], position }));
}

/** Détection de cycle (graphe `tâche → dépendances`). Retourne un cycle ou null. */
export function findCycle(edges: readonly (readonly [string, string])[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const [a, b] of edges) { adj.set(a, [...(adj.get(a) ?? []), b]); if (!adj.has(b)) adj.set(b, []); }
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (n: string): string[] | null => {
    state.set(n, 1); stack.push(n);
    for (const m of adj.get(n) ?? []) {
      if (state.get(m) === 1) return [...stack.slice(stack.indexOf(m)), m];
      if (!state.get(m)) { const c = visit(m); if (c) return c; }
    }
    stack.pop(); state.set(n, 2);
    return null;
  };
  for (const n of adj.keys()) if (!state.get(n)) { const c = visit(n); if (c) return c; }
  return null;
}

/** Une tâche peut démarrer si toutes ses dépendances sont terminées. */
export function unmetDependencies(task: Pick<TaskRow, "id" | "dependsOn">, all: readonly Pick<TaskRow, "id" | "status">[]): string[] {
  const done = new Set(all.filter((t) => t.status === "done" || t.status === "cancelled").map((t) => t.id));
  return task.dependsOn.filter((d) => !done.has(d));
}

export interface Progress { total: number; done: number; inProgress: number; blocked: number; todo: number; percent: number; overdue: number }
export function progressOfTasks(tasks: readonly Pick<TaskRow, "status" | "dueOn">[], today: string): Progress {
  const live = tasks.filter((t) => t.status !== "cancelled");
  const done = live.filter((t) => t.status === "done").length;
  return {
    total: live.length, done, inProgress: live.filter((t) => t.status === "in_progress" || t.status === "in_review").length, blocked: live.filter((t) => t.status === "blocked").length,
    todo: live.filter((t) => t.status === "todo").length, percent: live.length === 0 ? 0 : Math.round((done / live.length) * 100),
    overdue: live.filter((t) => t.status !== "done" && t.dueOn !== null && t.dueOn < today).length,
  };
}
export const milestoneProgress = (m: Pick<Milestone, "code">, tasks: readonly Pick<TaskRow, "phase" | "status">[]): { done: number; total: number } => {
  const mine = tasks.filter((t) => t.phase === m.code && t.status !== "cancelled");
  return { done: mine.filter((t) => t.status === "done").length, total: mine.length };
};
