/**
 * Ordonnancement PUR des demandes en attente : priorité (1 = urgent), puis ancienneté, puis identifiant (stabilité). Une demande dont la dépendance
 * n'est pas terminée n'est jamais prête. Ceci ne remplace PAS la file `agency.jobs` : c'est l'ordre dans lequel les demandes y sont déposées.
 */
export interface Pending { id: string; priority: number; createdAt: string; afterId: string | null; notBefore: string | null; expiresAt: string | null }
export type DependencyState = "none" | "dispatched_done" | "dispatched_open" | "not_dispatched" | "failed";

export function readiness(p: Pending, dependency: DependencyState, now: Date): { ready: boolean; reason: string | null } {
  if (p.expiresAt && new Date(p.expiresAt) <= now) return { ready: false, reason: "expirée" };
  if (p.notBefore && new Date(p.notBefore) > now) return { ready: false, reason: "pas avant l'heure prévue" };
  if (p.afterId === null) return { ready: true, reason: null };
  if (dependency === "dispatched_done") return { ready: true, reason: null };
  if (dependency === "failed") return { ready: false, reason: "la dépendance a échoué" };
  return { ready: false, reason: "la dépendance n'est pas terminée" };
}
export function order<T extends Pending>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
export function detectCycle(edges: readonly { id: string; afterId: string | null }[]): string[] | null {
  const next = new Map(edges.map((e) => [e.id, e.afterId]));
  for (const start of next.keys()) {
    const seen: string[] = [];
    let cur: string | null | undefined = start;
    while (cur) { if (seen.includes(cur)) return [...seen, cur]; seen.push(cur); cur = next.get(cur) ?? null; }
  }
  return null;
}
