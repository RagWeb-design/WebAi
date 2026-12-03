"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { Orchestrator } from "@/agents/agency-orchestrator/orchestrator";
import {
  decisionSchema, dispatchSchema, incidentActionSchema, incidentAssignSchema, incidentCommentSchema, incidentCreateSchema, incidentResolveSchema,
  jobControlSchema, memberSchema, relaunchSchema,
} from "@/agents/agency-orchestrator/validation";
import { ForbiddenError, human, orchestratorRepo, reportForbidden } from "./data";

/**
 * Actions du centre de contrôle. Tout acte engageant : rôle `app_admin` + identité déclarée + droit vérifié ici ET dans la base.
 * Aucun message n'est envoyé, aucun paiement confirmé, aucun compte créé, aucun déploiement : ces actes n'existent pas ici.
 */
type Outcome = { ok: string } | { error: string };

async function act(target: string, run: () => Promise<Outcome>): Promise<never> {
  let out: Outcome;
  try { out = await run(); } catch (e) {
    if (e instanceof ForbiddenError) {
      await reportForbidden(e, (await human()).userId).catch(() => undefined);
      out = { error: `${e.message} La tentative est consignée.` };
    } else out = { error: e instanceof Error ? e.message.replace(/^error: /i, "") : "Erreur inattendue." };
  }
  return redirect(`${target}${target.includes("?") ? "&" : "?"}${new URLSearchParams(out).toString()}`);
}
const field = (f: FormData, k: string): string | undefined => { const v = f.get(k); return typeof v === "string" && v !== "" ? v : undefined; };
const raw = (f: FormData) => Object.fromEntries([...f.entries()].filter(([, v]) => typeof v === "string")) as Record<string, string>;
const bad = (target: string) => redirect(`${target}?error=${encodeURIComponent("Demande invalide : vérifiez les champs (motif d'au moins 5 caractères, case de confirmation cochée).")}`);

export async function bootstrap(f: FormData): Promise<void> {
  const name = z.string().trim().min(2).max(120).safeParse(f.get("displayName"));
  if (!name.success) return bad("/command-center");
  await act("/command-center", async () => { await (await human()).bootstrap(name.data); return { ok: "Centre initialisé : vous êtes super administrateur." }; });
}

/** Une passe de l'orchestrateur (reprise, observation, dépôt des demandes). Aucun agent n'est exécuté ici. */
export async function runTick(f: FormData): Promise<void> {
  const back = field(f, "back") ?? "/command-center";
  await act(back, async () => {
    await (await human()).require("tasks.control");
    const r = await new Orchestrator(await orchestratorRepo()).tick({ workerId: "command-center-ui" });
    if (r.skipped) return { error: "Un autre orchestrateur est déjà en cours de passage." };
    return { ok: `Passe terminée : ${r.dispatch.dispatched} tâche(s) déposée(s), ${r.dispatch.refused} refusée(s), ${r.recovered.jobs} reprise(s), ${r.monitoring.opened} incident(s) ouvert(s).` };
  });
}

export async function dispatchTask(f: FormData): Promise<void> {
  const p = dispatchSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/tasks");
  await act("/command-center/tasks", async () => {
    const r = await (await human()).requestDispatch({ step: p.data.step, businessId: p.data.businessId, priority: p.data.priority, reason: p.data.reason, afterDispatchId: p.data.afterDispatchId });
    return { ok: r.duplicate ? "Cette demande existe déjà (aucun doublon créé)." : "Demande enregistrée : elle sera déposée dans la file au prochain passage de l'orchestrateur." };
  });
}
export async function relaunchTask(f: FormData): Promise<void> {
  const p = relaunchSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/tasks");
  await act(`/command-center/tasks/${p.data.jobId}`, async () => { await (await human()).relaunch(p.data.jobId, p.data.reason); return { ok: "Relance demandée : même clé d'idempotence, déposée au prochain passage." }; });
}
const control = (kind: "hold" | "release" | "cancel") => async (f: FormData): Promise<void> => {
  const p = jobControlSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/tasks");
  await act(`/command-center/tasks/${p.data.jobId}`, async () => {
    const h = await human();
    if (kind === "hold") { await h.holdJob(p.data.jobId, p.data.reason); return { ok: "Tâche suspendue : aucun runner ne la réclamera avant sa reprise." }; }
    if (kind === "release") { await h.releaseJob(p.data.jobId); return { ok: "Tâche reprise." }; }
    await h.cancelJob(p.data.jobId, p.data.reason); return { ok: "Tâche annulée (la trace est conservée)." };
  });
};
export const holdTask = control("hold");
export const releaseTask = control("release");
export const cancelTask = control("cancel");

export async function decide(f: FormData): Promise<void> {
  const p = decisionSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/approvals");
  await act("/command-center/approvals", async () => {
    const r = await (await human()).decide({ type: p.data.type, objectId: p.data.objectId, version: p.data.version, decision: p.data.decision, reason: p.data.reason });
    return { ok: r.executed ? "Décision enregistrée et appliquée dans le module d'origine." : "Décision consignée dans le centre (sans effet dans le module d'origine)." };
  });
}

export async function openIncident(f: FormData): Promise<void> {
  const p = incidentCreateSchema.safeParse(Object.fromEntries(Object.entries(raw(f)).filter(([k, v]) => v !== "" || k === "title")));
  if (!p.success) return bad("/command-center/monitoring");
  await act("/command-center/monitoring", async () => { await (await human()).openIncident(p.data); return { ok: "Incident ouvert." }; });
}
const incidentOp = (kind: "ack" | "reopen") => async (f: FormData): Promise<void> => {
  const p = incidentActionSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/monitoring");
  await act(`/command-center/monitoring/${p.data.incidentId}`, async () => {
    const h = await human();
    if (kind === "ack") { await h.acknowledge(p.data.incidentId); return { ok: "Incident pris en compte." }; }
    await h.reopen(p.data.incidentId); return { ok: "Incident rouvert." };
  });
};
export const ackIncident = incidentOp("ack");
export const reopenIncident = incidentOp("reopen");
export async function resolveIncident(f: FormData): Promise<void> {
  const p = incidentResolveSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/monitoring");
  await act(`/command-center/monitoring/${p.data.incidentId}`, async () => { await (await human()).resolve(p.data.incidentId, p.data.note); return { ok: "Incident résolu (l'historique est conservé)." }; });
}
export async function assignIncident(f: FormData): Promise<void> {
  const p = incidentAssignSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/monitoring");
  await act(`/command-center/monitoring/${p.data.incidentId}`, async () => { await (await human()).assign(p.data.incidentId, p.data.assignee === "" ? null : p.data.assignee); return { ok: "Responsable mis à jour." }; });
}
export async function commentIncident(f: FormData): Promise<void> {
  const p = incidentCommentSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/monitoring");
  await act(`/command-center/monitoring/${p.data.incidentId}`, async () => { await (await human()).comment(p.data.incidentId, p.data.body); return { ok: "Commentaire ajouté." }; });
}

export async function saveMember(f: FormData): Promise<void> {
  const p = memberSchema.safeParse(raw(f));
  if (!p.success) return bad("/command-center/team");
  await act("/command-center/team", async () => { await (await human()).saveMember(p.data); return { ok: "Membre enregistré." }; });
}
export async function markAllRead(): Promise<void> {
  await act("/command-center/notifications", async () => { await (await human()).markRead("all"); return { ok: "Notifications marquées comme lues." }; });
}
