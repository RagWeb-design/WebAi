import Link from "next/link";
import { notFound } from "next/navigation";
import { balanceRemaining, deliveryFinancialProblems, launchProblems } from "@/agents/client-onboarding/deployment";
import { parseHandoff } from "@/agents/client-onboarding/handoff";
import { OnboardingRepository } from "@/agents/client-onboarding/repository";
import { nextStatus, progressOf } from "@/agents/client-onboarding/rules";
import {
  ACCESS_MODES, ACCESS_MODE_LABEL, AGENCY_ROLES, CHANNELS, CHANNEL_LABEL, CR_STATUS_LABEL, DOC_KINDS, DOC_KIND_LABEL, INFO_SOURCES, INFO_SOURCE_LABEL, LIFECYCLE, OWNERSHIP, OWNERSHIP_LABEL,
  PHASES, PHASE_LABEL, PRIORITIES, PRIORITY_LABEL, PROJECT_STATUS_LABEL, TASK_STATUSES, TASK_STATUS_LABEL, TECH_KIND_LABEL, TECH_STATUS_LABEL, TEST_RESULTS, TEST_RESULT_LABEL, VALIDATION_KINDS,
  VALIDATION_LABEL, DECISIONS, DECISION_LABEL,
} from "@/agents/client-onboarding/types";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import * as A from "../actions";
import { Confirm, DecisionChip, InfoChip, ResultChip, Section, SpecChip, StatusChip, TaskChip, border, btn, btnStrong, field, frDate, money, muted } from "../ui";

export const dynamic = "force-dynamic";
const Hidden = ({ id }: { id: string }) => <input type="hidden" name="projectId" value={id} />;
const show = (v: unknown): string => (v === null || v === undefined ? "—" : typeof v === "string" ? v : Array.isArray(v) ? v.map(show).join(", ") : JSON.stringify(v));
const Problems = ({ title, items }: { title: string; items: string[] }) => items.length === 0 ? null : (
  <div role="note" className="rounded-md border border-amber-600/50 px-3 py-2 text-sm">
    <p className="font-medium">{title}</p>
    <ul className="mt-1 list-disc pl-5">{items.map((p) => <li key={p}>{p}</li>)}</ul>
  </div>
);
const Table = ({ head, children, min = "40rem" }: { head: string[]; children: React.ReactNode; min?: string }) => (
  <div className="relative overflow-x-auto rounded-lg border" style={border}>
    <table className="w-full text-left text-sm" style={{ minWidth: min }}>
      <thead style={{ background: "var(--surface)", ...muted }}><tr>{head.map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const repo = new OnboardingRepository(asRole(db, "app_prospecting"));
  const project = await repo.project(id);
  if (!project) notFound();
  const [handoff, moneySnap, contacts, docs, info, specs, requests, milestones, tasks, validations, techs, reports, delivery, events] = await Promise.all([
    repo.handoff(project.handoffId), repo.money(id), repo.contacts(id), repo.documents(id), repo.info(id), repo.specs(id), repo.changeRequests(id), repo.milestones(id), repo.tasks(id),
    repo.validations(id), repo.techConfigs(id), repo.reports(id), repo.delivery(id), repo.events(id, 60),
  ]);
  const parsed = handoff ? parseHandoff(handoff.dossier) : null;
  const dossier = parsed?.ok ? parsed.dossier : null;
  const next = nextStatus(project.status);
  const stepProblems = next ? await repo.stepProblems(id, next) : [];
  const deliveryProblems = project.status === "launched" ? await repo.deliveryProblems(id) : [];
  const spec = specs.filter((s) => s.status === "draft" || s.status === "validated").at(-1) ?? null;
  const report = reports.at(-1) ?? null;
  const m = moneySnap;
  const remaining = m ? balanceRemaining(m) : 0;
  const closed = project.status === "delivered" || project.status === "cancelled";
  const toc: [string, string][] = [["profile", "Profil"], ["commercial", "Dossier commercial"], ["payments", "Paiements"], ["info", "Collecte"], ["documents", "Documents"], ["spec", "Cahier"], ["requests", "Demandes"], ["plan", "Plan"], ["tasks", "Tâches"], ["tech", "Technique"], ["validations", "Validations"], ["tests", "Tests"], ["delivery", "Livraison"], ["history", "Historique"]];

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-10">
      <header className="grid gap-3">
        <Link href="/onboarding" className="text-sm underline" style={muted}>← Tous les projets</Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{project.companyName}</h1>
          <StatusChip status={project.status} />
          <span className="text-sm" style={muted}>{project.reference}</span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--surface)" }} role="progressbar" aria-valuenow={progressOf(project.status)} aria-valuemin={0} aria-valuemax={100} aria-label="Avancement du cycle de vie">
          <div className="h-full rounded-full" style={{ width: `${progressOf(project.status)}%`, background: "var(--accent, #2563eb)" }} />
        </div>
        <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs" style={muted}>{LIFECYCLE.map((s) => <li key={s} style={s === project.status ? { fontWeight: 700, color: "inherit" } : undefined}>{PROJECT_STATUS_LABEL[s]}</li>)}</ol>
        <nav aria-label="Sections" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">{toc.map(([a, l]) => <a key={a} href={`#${a}`} className="underline underline-offset-2">{l}</a>)}</nav>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}
      {project.blockedReason && (
        <div role="alert" className="grid gap-2 rounded-md border border-rose-600/50 px-3 py-3 text-sm">
          <p><strong>Projet bloqué.</strong> {project.blockedReason}</p>
          <form action={A.clearBlock} className="grid gap-2 sm:max-w-md"><Hidden id={id} /><Confirm text="J'ai corrigé la cause dans « Ventes » ; le contrat commercial sera revérifié." /><button type="submit" className={btn} style={border}>Lever le blocage</button></form>
        </div>
      )}

      <Section id="profile" title="Profil du projet">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
          {[["Type de projet", project.projectType], ["Montant du devis", money(project.total, project.currency)], ["Acompte exigé", money(project.depositRequired, project.currency)], ["Responsable", project.managerName ?? "non désigné"],
            ["Mise en production visée", project.targetLaunchOn ?? "—"], ["Livraison visée", project.targetDeliveryOn ?? "—"], ["Base de données", project.needsDatabase ? "requise" : "non requise"], ["Ouvert par", project.createdByKind === "agent" ? "l'agent (dossier validé)" : "un humain"], ["Ouvert le", frDate(project.createdAt)]].map(([k, v]) => (
            <div key={k} className="min-w-0"><dt style={muted}>{k}</dt><dd className="break-words font-medium">{v}</dd></div>
          ))}
        </dl>
        {contacts.length > 0 && <ul className="text-sm">{contacts.map((c) => <li key={c.id}>{c.name}{c.role ? ` (${c.role})` : ""} — {c.channel} : {c.value}{c.isPrimary ? " · principal" : ""}</li>)}</ul>}
        {!closed && (
          <div className="grid gap-4 lg:grid-cols-3">
            <form action={A.setManager} className="grid gap-2"><Hidden id={id} /><label className="grid gap-1 text-sm">Responsable du projet<input name="name" defaultValue={project.managerName ?? ""} className={field} style={border} required minLength={2} /></label><button type="submit" className={btn} style={border}>Enregistrer</button></form>
            <form action={A.setDates} className="grid gap-2"><Hidden id={id} />
              <label className="grid gap-1 text-sm">Mise en production visée<input type="date" name="launchOn" defaultValue={project.targetLaunchOn ?? ""} className={field} style={border} /></label>
              <label className="grid gap-1 text-sm">Livraison visée<input type="date" name="deliveryOn" defaultValue={project.targetDeliveryOn ?? ""} className={field} style={border} /></label>
              <button type="submit" className={btn} style={border}>Enregistrer les échéances</button></form>
            <form action={A.setNeedsDatabase} className="grid gap-2"><Hidden id={id} />
              <label className="grid gap-1 text-sm">Le projet vendu exige une base de données ?<select name="value" defaultValue={String(project.needsDatabase)} className={field} style={border}><option value="false">Non (site statique)</option><option value="true">Oui (d&apos;après le devis accepté)</option></select></label>
              <button type="submit" className={btn} style={border}>Enregistrer</button></form>
          </div>
        )}
        <div className="grid gap-3 rounded-lg border p-4" style={border}>
          <h3 className="font-semibold">Étape suivante {next ? `: ${PROJECT_STATUS_LABEL[next]}` : ""}</h3>
          {next ? (
            <>
              <Problems title="Conditions non réunies (contrôlées par la base)" items={stepProblems} />
              <form action={A.transition} className="flex flex-wrap items-end gap-3"><Hidden id={id} /><input type="hidden" name="to" value={next} />
                <Confirm text={`Je confirme le passage à « ${PROJECT_STATUS_LABEL[next]} ».`} />
                <button type="submit" className={btnStrong} style={border} disabled={stepProblems.length > 0}>Passer à cette étape</button></form>
            </>
          ) : <p className="text-sm" style={muted}>Cycle de vie terminé.</p>}
          <form action={A.prepare} className="flex flex-wrap gap-2"><Hidden id={id} /><input type="hidden" name="businessId" value={project.businessId} /><button type="submit" className={btn} style={border}>Relancer la préparation (agent)</button></form>
          {!closed && (
            <form action={A.cancelProject} className="grid gap-2 sm:max-w-lg"><Hidden id={id} /><label className="grid gap-1 text-sm">Annuler le projet — motif<input name="reason" className={field} style={border} required minLength={5} /></label><Confirm text="Je confirme l'annulation (irréversible)." /><button type="submit" className={btn} style={border}>Annuler le projet</button></form>
          )}
        </div>
      </Section>

      <Section id="commercial" title="Dossier commercial et devis accepté" hint="Lu, jamais modifié : toute correction se fait dans « Ventes » (nouveau transfert).">
        {dossier ? (
          <div className="grid gap-4 text-sm">
            <p>Devis <strong>{dossier.quote.number}</strong> v{dossier.quote.version} — accepté le {dossier.quote.acceptedAt ? frDate(dossier.quote.acceptedAt) : "—"} par {dossier.quote.acceptedBy ?? "—"} · empreinte <code className="break-all text-xs">{dossier.quote.contentHash.slice(0, 16)}…</code> · <Link href={`/sales/${project.opportunityId}`} className="underline">voir dans Ventes</Link></p>
            <Table head={["Service vendu", "Quantité", "Montant"]} min="28rem">{dossier.services.map((s, i) => <tr key={i} className="border-t" style={border}><td className="px-3 py-2">{s.label}</td><td className="px-3 py-2 tabular-nums">{s.quantity}</td><td className="px-3 py-2 tabular-nums">{money(s.lineTotal, dossier.quote.currency)}</td></tr>)}</Table>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[["Objectif du site", dossier.brief.siteGoal], ["Pages", String(dossier.brief.pageCount)], ["Langues", dossier.brief.languages.join(", ")], ["Fonctionnalités", dossier.brief.features.join(", ") || "—"], ["Besoins particuliers", dossier.brief.specialNeeds ?? "—"], ["Délai souhaité", dossier.brief.deadline ?? "—"]].map(([k, v]) => <div key={k} className="min-w-0"><dt style={muted}>{k}</dt><dd className="break-words">{v}</dd></div>)}
            </dl>
          </div>
        ) : <Problems title="Dossier illisible" items={parsed && !parsed.ok ? parsed.reasons : ["Dossier introuvable."]} />}
      </Section>

      <Section id="payments" title="État des paiements" hint="Un paiement déclaré n'est jamais un paiement confirmé. La confirmation se fait dans « Ventes », par un humain.">
        {m && (
          <div className="grid gap-3 text-sm">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[["Total", money(m.total, project.currency)], ["Acompte exigé (≥ 50 %)", money(m.depositRequired, project.currency)], ["Confirmé par un humain", money(m.confirmed, project.currency)], ["Déclaré, non confirmé", money(m.declaredUnconfirmed, project.currency)], ["Solde restant", money(remaining, project.currency)]].map(([k, v]) => <div key={k}><dt style={muted}>{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}
            </dl>
            <Problems title="Conditions de mise en production non réunies" items={launchProblems(m)} />
            <Problems title="Conditions financières de livraison non réunies" items={deliveryFinancialProblems(m)} />
            <Link href={`/sales/${project.opportunityId}`} className="underline">Gérer les paiements dans « Ventes »</Link>
          </div>
        )}
      </Section>

      <Section id="info" title="Collecte des informations" hint="Uniquement ce que le projet vendu exige. Rien n'est inventé : sans source, une information reste manquante.">
        <Table head={["Information", "Statut", "Valeur et source", "Actions"]} min="52rem">
          {info.map((i) => (
            <tr key={i.id} className="border-t align-top" style={border}>
              <td className="px-3 py-3 font-medium">{i.label}{i.required && <span className="text-xs" style={muted}> · obligatoire</span>}</td>
              <td className="px-3 py-3"><InfoChip status={i.status} /></td>
              <td className="px-3 py-3 text-xs">{i.status === "not_applicable" ? i.applicabilityReason : <>{show(i.value)}{i.sourceKind && <div style={muted}>{INFO_SOURCE_LABEL[i.sourceKind]} — {i.sourceRef}</div>}</>}</td>
              <td className="px-3 py-3">
                {!closed && (
                  <details><summary className="cursor-pointer text-sm underline">Modifier</summary>
                    <div className="mt-2 grid gap-3">
                      <form action={A.setInfo} className="grid gap-2"><Hidden id={id} /><input type="hidden" name="key" value={i.key} />
                        <textarea name="value" rows={2} className={field} style={border} placeholder="Valeur fournie par le client" required />
                        <select name="sourceKind" className={field} style={border}>{INFO_SOURCES.filter((s) => s !== "sales_handoff").map((s) => <option key={s} value={s}>{INFO_SOURCE_LABEL[s]}</option>)}</select>
                        <input name="sourceRef" className={field} style={border} placeholder="Source (ex. message WhatsApp du 12/12)" required minLength={3} />
                        <button type="submit" className={btn} style={border}>Consigner</button></form>
                      {i.status === "to_verify" && <form action={A.verifyInfo} className="grid gap-2"><Hidden id={id} /><input type="hidden" name="key" value={i.key} /><Confirm text="J'ai vérifié cette information auprès du client." /><button type="submit" className={btn} style={border}>Marquer vérifiée</button></form>}
                      {i.status === "missing" && <form action={A.markNotApplicable} className="grid gap-2"><Hidden id={id} /><input type="hidden" name="key" value={i.key} /><input name="reason" className={field} style={border} placeholder="Motif : pourquoi sans objet ?" required minLength={5} /><button type="submit" className={btn} style={border}>Non applicable</button></form>}
                      {i.status !== "missing" && <form action={A.reopenInfo}><Hidden id={id} /><input type="hidden" name="key" value={i.key} /><button type="submit" className={btn} style={border}>Rouvrir</button></form>}
                    </div></details>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section id="documents" title="Documents du client" hint="PDF, images ou texte, 5 Mo au plus. Immuables, empreinte SHA-256, téléchargés en pièce jointe, jamais exécutés.">
        {docs.length === 0 ? <p className="text-sm" style={muted}>Aucun document.</p> : (
          <Table head={["Fichier", "Type", "Taille", "Statut", "Actions"]} min="44rem">
            {docs.map((d) => (
              <tr key={d.id} className="border-t align-top" style={border}>
                <td className="px-3 py-2"><a href={`/onboarding/${id}/document/${d.id}`} className="underline" download>{d.filename}</a><div className="break-all text-xs" style={muted}>sha256 {d.sha256.slice(0, 16)}…</div></td>
                <td className="px-3 py-2 text-xs">{DOC_KIND_LABEL[d.kind]}</td><td className="px-3 py-2 text-xs tabular-nums">{Math.ceil(d.sizeBytes / 1024)} Ko</td>
                <td className="px-3 py-2 text-xs">{d.status === "verified" ? "Vérifié" : d.status === "rejected" ? "Rejeté" : "Reçu"}</td>
                <td className="px-3 py-2">{d.status === "received" && !closed && <form action={A.setDocumentStatus} className="flex gap-2"><Hidden id={id} /><input type="hidden" name="documentId" value={d.id} />
                  <button name="status" value="verified" className={btn} style={border}>Vérifier</button><button name="status" value="rejected" className={btn} style={border}>Rejeter</button></form>}</td>
              </tr>
            ))}
          </Table>
        )}
        {!closed && (
          <form action={A.uploadDocument} className="grid gap-2 sm:max-w-lg"><Hidden id={id} />
            <label className="grid gap-1 text-sm">Fichier<input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md" className={field} style={border} required /></label>
            <label className="grid gap-1 text-sm">Nature<select name="kind" className={field} style={border}>{DOC_KINDS.map((k) => <option key={k} value={k}>{DOC_KIND_LABEL[k]}</option>)}</select></label>
            <label className="grid gap-1 text-sm">Note<input name="note" className={field} style={border} /></label>
            <button type="submit" className={btn} style={border}>Enregistrer le document</button></form>
        )}
      </Section>

      <Section id="spec" title="Cahier des charges" hint="Généré à partir du devis accepté et des informations collectées. Validation humaine obligatoire avant tout développement ; chaque version est conservée.">
        {!spec ? <p className="text-sm" style={muted}>Aucun cahier. Lancez la préparation une fois les informations collectées.</p> : (
          <div className="grid gap-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">Version {spec.version} <SpecChip status={spec.status} /> <span style={muted}>générée par {spec.createdByKind === "agent" ? "l'agent" : "un humain"} · lié au devis {spec.content.scope.quoteNumber}</span></p>
            <p>{spec.content.presentation.summary}</p>
            <Table head={["Fonctionnalité", "Origine", "Périmètre"]} min="32rem">{spec.content.features.map((f) => <tr key={f.id} className="border-t" style={border}><td className="px-3 py-2">{f.label}</td><td className="px-3 py-2 text-xs">{f.origin === "sold_service" ? "Service vendu" : f.origin === "base" ? "Prestation de base" : "Demande du client"}</td><td className="px-3 py-2 text-xs">{f.inScope ? "Dans le périmètre vendu" : "HORS PÉRIMÈTRE : devis requis"}</td></tr>)}</Table>
            <details><summary className="cursor-pointer underline">Pages, contenus, contraintes et critères d&apos;acceptation</summary>
              <div className="mt-2 grid gap-2"><p><strong>Pages :</strong> {spec.content.pages.map((p) => `${p.title}${p.status === "to_define" ? " (à définir)" : ""}`).join(" · ")}</p>
                <p><strong>Contenus :</strong> {spec.content.contents.map((c) => `${c.label} (${c.status})`).join(" · ")}</p>
                <p><strong>Technologies :</strong> {spec.content.technologies.stack.join(", ")}</p>
                <p><strong>Critères d&apos;acceptation :</strong></p><ul className="list-disc pl-5">{spec.content.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}</ul></div></details>
            {spec.status === "draft" && !closed && (
              <div className="grid gap-3 lg:grid-cols-2">
                <form action={A.validateSpec} className="grid gap-2"><Hidden id={id} /><input type="hidden" name="versionId" value={spec.id} /><Confirm text="J'ai relu ce cahier : il respecte strictement les services vendus." /><button type="submit" className={btnStrong} style={border}>Valider ce cahier (agence)</button></form>
                <form action={A.rejectSpec} className="grid gap-2"><Hidden id={id} /><input type="hidden" name="versionId" value={spec.id} /><input name="reason" className={field} style={border} placeholder="Motif du rejet" required minLength={5} /><button type="submit" className={btn} style={border}>Rejeter</button></form>
              </div>
            )}
            {specs.length > 1 && <p className="text-xs" style={muted}>Historique : {specs.map((s) => `v${s.version} (${s.status})`).join(" · ")}</p>}
          </div>
        )}
      </Section>

      <Section id="requests" title="Demandes du client et périmètre" hint="Une demande hors du devis accepté n'est jamais réalisée : elle est transmise au Sales Manager pour être chiffrée. L'agent ne conclut jamais « inclus ».">
        {requests.length > 0 && (
          <Table head={["Demande", "Statut", "Classement", "Actions"]} min="48rem">
            {requests.map((r) => (
              <tr key={r.id} className="border-t align-top" style={border}>
                <td className="px-3 py-2">{r.description}<div className="text-xs" style={muted}>{r.requestedByName} · {CHANNEL_LABEL[r.channel as keyof typeof CHANNEL_LABEL] ?? r.channel} · {frDate(r.createdAt)}</div></td>
                <td className="px-3 py-2 text-xs">{CR_STATUS_LABEL[r.status]}</td>
                <td className="px-3 py-2 text-xs">{r.classificationReason ?? "—"}{r.matchedRef && <div>Couvert par : {r.matchedRef}</div>}</td>
                <td className="px-3 py-2">{!closed && (r.status === "open" || r.status === "out_of_scope") && (
                  <details><summary className="cursor-pointer text-sm underline">Classer</summary>
                    <form action={A.classifyRequest} className="mt-2 grid gap-2"><Hidden id={id} /><input type="hidden" name="requestId" value={r.id} />
                      <select name="scope" className={field} style={border}><option value="out">Hors périmètre (à chiffrer)</option><option value="in">Dans le périmètre vendu</option></select>
                      <input name="matchedRef" className={field} style={border} placeholder="Ligne du devis qui la couvre (si dans le périmètre)" />
                      <input name="reason" className={field} style={border} placeholder="Motif" required minLength={5} />
                      <Confirm text="Je confirme ce classement." /><button type="submit" className={btn} style={border}>Classer</button></form></details>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
        {!closed && (
          <div className="grid gap-4 lg:grid-cols-2">
            <form action={A.addChangeRequest} className="grid gap-2"><Hidden id={id} />
              <label className="grid gap-1 text-sm">Nouvelle demande du client<textarea name="description" rows={2} className={field} style={border} required minLength={3} /></label>
              <label className="grid gap-1 text-sm">Demandeur<input name="requestedByName" className={field} style={border} required minLength={2} /></label>
              <label className="grid gap-1 text-sm">Canal<select name="channel" className={field} style={border}>{CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select></label>
              <button type="submit" className={btn} style={border}>Consigner la demande</button></form>
            <form action={A.classify} className="grid content-start gap-2"><Hidden id={id} /><input type="hidden" name="businessId" value={project.businessId} /><p className="text-sm" style={muted}>L&apos;agent classe les demandes ouvertes : celles clairement hors périmètre partent chez le Sales Manager (aucun prix).</p><button type="submit" className={btn} style={border}>Classer les demandes (agent)</button></form>
          </div>
        )}
      </Section>

      <Section id="plan" title="Plan de réalisation">
        <Table head={["Jalon", "Échéance", "Atteint"]} min="28rem">
          {milestones.map((ms) => <tr key={ms.id} className="border-t" style={border}><td className="px-3 py-2">{ms.label}</td><td className="px-3 py-2 text-xs">{ms.dueOn ?? "—"}</td><td className="px-3 py-2 text-xs">{ms.reachedAt ? frDate(ms.reachedAt) : "—"}</td></tr>)}
        </Table>
      </Section>

      <Section id="tasks" title="Tâches" hint="Une tâche ne démarre qu'en phase de développement et que si ses dépendances sont terminées (contrôlé par la base).">
        <Table head={["Tâche", "Phase", "Priorité", "Statut", "Responsable / échéance", "Actions"]} min="62rem">
          {tasks.map((t) => (
            <tr key={t.id} className="border-t align-top" style={border}>
              <td className="px-3 py-2"><strong>{t.code}</strong> {t.title}{t.dependsOn.length > 0 && <div className="text-xs" style={muted}>Dépend de : {t.dependsOn.map((d) => tasks.find((x) => x.id === d)?.code ?? "?").join(", ")}</div>}{t.blockedReason && <div className="text-xs text-rose-700 dark:text-rose-300">Bloquée : {t.blockedReason}</div>}
                <details><summary className="cursor-pointer text-xs underline">Critères d&apos;acceptation</summary><ul className="list-disc pl-5 text-xs">{t.acceptanceCriteria.map((c) => <li key={c}>{c}</li>)}</ul></details></td>
              <td className="px-3 py-2 text-xs">{PHASE_LABEL[t.phase]}</td><td className="px-3 py-2 text-xs">{PRIORITY_LABEL[t.priority]}</td><td className="px-3 py-2"><TaskChip status={t.status} /></td>
              <td className="px-3 py-2 text-xs">{t.ownerName ?? "—"}<br />{t.dueOn ?? "—"}</td>
              <td className="px-3 py-2">{!closed && (
                <details><summary className="cursor-pointer text-sm underline">Modifier</summary>
                  <form action={A.setTaskStatus} className="mt-2 grid gap-2"><Hidden id={id} /><input type="hidden" name="taskId" value={t.id} />
                    <select name="status" defaultValue={t.status} className={field} style={border}>{TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_STATUS_LABEL[s]}</option>)}</select>
                    <input name="blockedReason" className={field} style={border} placeholder="Motif (si bloquée)" /><button type="submit" className={btn} style={border}>Changer le statut</button></form>
                  <form action={A.updateTask} className="mt-2 grid gap-2"><Hidden id={id} /><input type="hidden" name="taskId" value={t.id} />
                    <input name="ownerName" defaultValue={t.ownerName ?? ""} className={field} style={border} placeholder="Responsable" /><input type="date" name="dueOn" defaultValue={t.dueOn ?? ""} className={field} style={border} /><button type="submit" className={btn} style={border}>Enregistrer</button></form></details>
              )}</td>
            </tr>
          ))}
        </Table>
        {!closed && (
          <details className="rounded-lg border p-3" style={border}><summary className="cursor-pointer font-medium">Ajouter une tâche</summary>
            <form action={A.addTask} className="mt-3 grid gap-2 sm:grid-cols-2"><Hidden id={id} />
              <label className="grid gap-1 text-sm sm:col-span-2">Titre<input name="title" className={field} style={border} required minLength={3} /></label>
              <label className="grid gap-1 text-sm">Phase<select name="phase" className={field} style={border}>{PHASES.map((p) => <option key={p} value={p}>{PHASE_LABEL[p]}</option>)}</select></label>
              <label className="grid gap-1 text-sm">Priorité<select name="priority" defaultValue="normal" className={field} style={border}>{PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}</select></label>
              <label className="grid gap-1 text-sm">Responsable<input name="ownerName" className={field} style={border} /></label>
              <label className="grid gap-1 text-sm">Échéance<input type="date" name="dueOn" className={field} style={border} /></label>
              <label className="grid gap-1 text-sm sm:col-span-2">Critères d&apos;acceptation (un par ligne)<textarea name="acceptance" rows={3} className={field} style={border} required /></label>
              <label className="grid gap-1 text-sm sm:col-span-2">Dépend de<select name="dependsOn" multiple className={field} style={border}>{tasks.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.title}</option>)}</select></label>
              <label className="grid gap-1 text-sm sm:col-span-2">Demande rattachée (obligatoirement dans le périmètre)<select name="changeRequestId" className={field} style={border}><option value="">Aucune</option>{requests.filter((r) => r.status === "in_scope").map((r) => <option key={r.id} value={r.id}>{r.description.slice(0, 60)}</option>)}</select></label>
              <div className="sm:col-span-2"><button type="submit" className={btn} style={border}>Ajouter</button></div></form></details>
        )}
      </Section>

      <Section id="tech" title="Configuration technique" hint="Contrats uniquement : les comptes appartiennent au client, l'agence n'est que collaborateur limité, temporaire et révocable. Aucun mot de passe n'est demandé ; aucun compte n'est créé d'ici.">
        <div className="grid gap-4 lg:grid-cols-2">
          {techs.map((t) => (
            <div key={t.id} className="grid min-w-0 gap-2 rounded-lg border p-4 text-sm" style={border}>
              <h3 className="font-semibold">{TECH_KIND_LABEL[t.kind]} <span className="text-xs font-normal" style={muted}>· {TECH_STATUS_LABEL[t.status]}</span></h3>
              <p className="text-xs" style={muted}>Compte : client · Accès agence : {ACCESS_MODE_LABEL[t.accessMode]} · rôle {t.agencyRole}{t.accessExpiresOn ? ` · expire le ${t.accessExpiresOn}` : ""}</p>
              {t.ownershipStatus && <p className="text-xs">Propriété : {OWNERSHIP_LABEL[t.ownershipStatus]}</p>}
              <details><summary className="cursor-pointer text-xs underline">Contrat d&apos;intégration</summary><pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs">{JSON.stringify(t.config, null, 2)}</pre></details>
              {!closed && (
                <details><summary className="cursor-pointer underline">Renseigner l&apos;accès</summary>
                  <form action={A.updateTech} className="mt-2 grid gap-2"><Hidden id={id} /><input type="hidden" name="kind" value={t.kind} />
                    <select name="accessMode" defaultValue={t.accessMode} className={field} style={border}>{ACCESS_MODES.map((a) => <option key={a} value={a}>{ACCESS_MODE_LABEL[a]}</option>)}</select>
                    <select name="agencyRole" defaultValue={t.agencyRole} className={field} style={border}>{AGENCY_ROLES.map((a) => <option key={a} value={a}>{a}</option>)}</select>
                    <input type="date" name="accessExpiresOn" defaultValue={t.accessExpiresOn ?? ""} className={field} style={border} />
                    {t.kind === "domain" && <><select name="ownershipStatus" defaultValue={t.ownershipStatus ?? "unverified"} className={field} style={border}>{OWNERSHIP.map((o) => <option key={o} value={o}>{OWNERSHIP_LABEL[o]}</option>)}</select><input name="ownershipEvidence" className={field} style={border} placeholder="Preuve de propriété" /></>}
                    <input name="externalRef" className={field} style={border} placeholder="Référence du projet côté client (jamais de secret)" />
                    <select name="status" defaultValue="" className={field} style={border}><option value="">Statut inchangé</option><option value="validated">Validée</option><option value="access_pending">Invitation en attente</option><option value="ready">Prête</option><option value="revoked">Accès révoqué</option></select>
                    <button type="submit" className={btn} style={border}>Enregistrer</button></form></details>
              )}
            </div>
          ))}
        </div>
      </Section>

      <Section id="validations" title="Validations du client" hint="Chaque décision est attribuée à une personne, datée, sourcée et liée à la version exacte. Le silence du client n'est jamais une validation.">
        {validations.length === 0 ? <p className="text-sm" style={muted}>Aucune décision enregistrée : en l&apos;absence de réponse, rien n&apos;est validé.</p> : (
          <Table head={["Objet", "Version", "Décision", "Auteur", "Preuve"]} min="52rem">
            {validations.map((v) => <tr key={v.id} className="border-t align-top" style={border}><td className="px-3 py-2">{VALIDATION_LABEL[v.kind]} — {v.itemLabel}</td><td className="px-3 py-2 text-xs">{v.versionRef}</td><td className="px-3 py-2"><DecisionChip decision={v.decision} /></td>
              <td className="px-3 py-2 text-xs">{v.authorName}<br />{frDate(v.occurredAt)}</td><td className="px-3 py-2 text-xs">{CHANNEL_LABEL[v.channel as keyof typeof CHANNEL_LABEL] ?? v.channel} — {v.evidence}{v.comment && <div style={muted}>{v.comment}</div>}</td></tr>)}
          </Table>
        )}
        {!closed && (
          <details className="rounded-lg border p-3" style={border}><summary className="cursor-pointer font-medium">Enregistrer une décision du client</summary>
            <form action={A.recordValidation} className="mt-3 grid gap-2 sm:grid-cols-2"><Hidden id={id} />
              <label className="grid gap-1 text-sm">Objet<select name="kind" className={field} style={border}>{VALIDATION_KINDS.map((k) => <option key={k} value={k}>{VALIDATION_LABEL[k]}</option>)}</select></label>
              <label className="grid gap-1 text-sm">Version du cahier (si cahier)<select name="specVersionId" className={field} style={border}><option value="">—</option>{specs.map((s) => <option key={s.id} value={s.id}>v{s.version} ({s.status})</option>)}</select></label>
              <label className="grid gap-1 text-sm">Élément validé<input name="itemLabel" className={field} style={border} required /></label>
              <label className="grid gap-1 text-sm">Version exacte (réf., lien, empreinte)<input name="versionRef" className={field} style={border} required /></label>
              <label className="grid gap-1 text-sm">Décision<select name="decision" className={field} style={border}>{DECISIONS.map((d) => <option key={d} value={d}>{DECISION_LABEL[d]}</option>)}</select></label>
              <label className="grid gap-1 text-sm">Personne qui décide<input name="authorName" className={field} style={border} required minLength={2} /></label>
              <label className="grid gap-1 text-sm">Canal<select name="channel" className={field} style={border}>{CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</select></label>
              <label className="grid gap-1 text-sm">Date<input type="date" name="occurredAt" className={field} style={border} /></label>
              <label className="grid gap-1 text-sm sm:col-span-2">Preuve (message, e-mail, document)<textarea name="evidence" rows={2} className={field} style={border} required minLength={10} /></label>
              <label className="grid gap-1 text-sm sm:col-span-2">Commentaire<textarea name="comment" rows={2} className={field} style={border} /></label>
              <div className="sm:col-span-2 grid gap-2"><Confirm text="Cette décision est explicite : je ne la déduis pas d'un silence." /><button type="submit" className={btn} style={border}>Enregistrer</button></div></form></details>
        )}
      </Section>

      <Section id="tests" title="Tests avant livraison" hint="Les contrôles de protection (secrets, données de démonstration, HTTPS…) sont toujours bloquants. Un rapport figé ne change plus.">
        {!report ? <p className="text-sm" style={muted}>Aucun rapport. Il est préparé par l&apos;agent à l&apos;étape « Tests ».</p> : (
          <div className="grid gap-3">
            <p className="text-sm">Rapport n° {report.number} — {report.status === "final" ? "figé" : "brouillon"} · {report.results.filter((r) => r.blocking && (r.result === "pending" || r.result === "fail")).length} point(s) bloquant(s) ouvert(s)</p>
            <Table head={["Contrôle", "Résultat", "Preuve", "Action"]} min="52rem">
              {report.results.map((r) => (
                <tr key={r.id} className="border-t align-top" style={border}>
                  <td className="px-3 py-2">{r.label}{r.blocking && <span className="text-xs text-rose-700 dark:text-rose-300"> · bloquant</span>}</td><td className="px-3 py-2"><ResultChip result={r.result} /></td><td className="px-3 py-2 text-xs">{r.evidence ?? "—"}{r.source && <div style={muted}>{r.source === "automated" ? "automatique" : "humain"}</div>}</td>
                  <td className="px-3 py-2">{report.status === "draft" && !closed && (
                    <details><summary className="cursor-pointer text-sm underline">Consigner</summary>
                      <form action={A.recordResult} className="mt-2 grid gap-2"><Hidden id={id} /><input type="hidden" name="resultId" value={r.id} />
                        <select name="result" defaultValue={r.result} className={field} style={border}>{TEST_RESULTS.filter((x) => x !== "pending").map((x) => <option key={x} value={x}>{TEST_RESULT_LABEL[x]}</option>)}</select>
                        <input name="evidence" className={field} style={border} placeholder="Preuve (constat, capture, lien)" required minLength={5} /><button type="submit" className={btn} style={border}>Enregistrer</button></form></details>
                  )}</td>
                </tr>
              ))}
            </Table>
            {report.status === "draft" && !closed && <form action={A.finalizeReport} className="grid gap-2 sm:max-w-md"><Hidden id={id} /><input type="hidden" name="reportId" value={report.id} /><Confirm text="Je fige ce rapport (irréversible)." /><button type="submit" className={btn} style={border}>Figer le rapport</button></form>}
          </div>
        )}
      </Section>

      <Section id="delivery" title="Livraison finale" hint="Exige : validation finale du client, aucun point bloquant, solde confirmé par un humain, documents prêts, procès-verbal signé.">
        {!delivery ? <p className="text-sm" style={muted}>Le dossier de livraison est préparé une fois le projet en production.</p> : (
          <div className="grid gap-3 text-sm">
            <Problems title="Conditions de livraison non réunies (contrôlées par la base)" items={deliveryProblems} />
            <Table head={["Élément", "Statut", "Note", "Action"]} min="48rem">
              {delivery.items.map((it) => (
                <tr key={it.id} className="border-t align-top" style={border}>
                  <td className="px-3 py-2">{it.label}</td><td className="px-3 py-2 text-xs">{it.status === "ready" ? "Prêt" : it.status === "not_applicable" ? "Sans objet" : "À préparer"}</td><td className="px-3 py-2 text-xs">{it.note ?? "—"}</td>
                  <td className="px-3 py-2">{delivery.status === "draft" && !closed && (
                    <details><summary className="cursor-pointer underline">Mettre à jour</summary>
                      <form action={A.setDeliveryItem} className="mt-2 grid gap-2"><Hidden id={id} /><input type="hidden" name="itemId" value={it.id} />
                        <select name="status" defaultValue={it.status} className={field} style={border}><option value="pending">À préparer</option><option value="ready">Prêt</option><option value="not_applicable">Sans objet</option></select>
                        <select name="documentId" defaultValue={it.documentId ?? ""} className={field} style={border}><option value="">Aucun document</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.filename}</option>)}</select>
                        <input name="note" className={field} style={border} placeholder="Note / constat" /><button type="submit" className={btn} style={border}>Enregistrer</button></form></details>
                  )}</td>
                </tr>
              ))}
            </Table>
            {delivery.status === "signed" ? (
              <p className="rounded-md border border-emerald-600/40 px-3 py-2">Procès-verbal signé le {delivery.deliveredOn} — signataire client : {delivery.clientSignatory}. Empreinte <code className="break-all text-xs">{delivery.pvHash}</code></p>
            ) : project.status === "launched" && (
              <form action={A.signDelivery} className="grid gap-2 sm:max-w-lg"><Hidden id={id} />
                <label className="grid gap-1 text-sm">Signataire du client<input name="clientSignatory" className={field} style={border} required minLength={2} /></label>
                <label className="grid gap-1 text-sm">Preuve de signature<textarea name="signatureEvidence" rows={2} className={field} style={border} required minLength={10} /></label>
                <label className="grid gap-1 text-sm">Date de livraison<input type="date" name="deliveredOn" className={field} style={border} required /></label>
                <Confirm text="Le client a signé le procès-verbal et le solde est confirmé dans « Ventes »." />
                <button type="submit" className={btnStrong} style={border} disabled={deliveryProblems.length > 0}>Signer la livraison</button></form>
            )}
          </div>
        )}
      </Section>

      <Section id="history" title="Historique">
        <ol className="grid gap-1 text-sm">{events.map((e) => <li key={e.id} className="min-w-0 break-words"><span className="text-xs" style={muted}>{frDate(e.createdAt)} · {e.actorKind === "agent" ? "agent" : e.actorKind === "human" ? "humain" : "système"}</span> — {e.entity} · {e.action}</li>)}</ol>
      </Section>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
