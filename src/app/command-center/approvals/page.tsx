import Link from "next/link";
import { AGENTS } from "@/agents";
import { approvalHistory, approvalQueue, type ApprovalItem } from "@/agents/agency-orchestrator/approvals";
import { can, decideRight } from "@/agents/agency-orchestrator/policies";
import { APPROVAL_DECISION_LABEL, APPROVAL_TYPE_LABEL, type ApprovalType } from "@/agents/agency-orchestrator/types";
import { decide } from "../actions";
import { allowed, session } from "../data";
import { Card, Confirm, Denied, Empty, Notice, PageHeader, Section, border, btn, field, frDate, money, muted } from "../ui";

const TYPES = Object.keys(APPROVAL_TYPE_LABEL) as (keyof typeof APPROVAL_TYPE_LABEL)[];

export default async function ApprovalsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "approvals.view")) return <Denied permission="approvals.view" role={s.me.role} />;
  const showAmounts = allowed(s, "finance.view");
  const type = (TYPES as string[]).includes(sp.type ?? "") ? sp.type : undefined;
  const [queue, history] = await Promise.all([approvalQueue(s.read.sql, { includeAmounts: showAmounts }), approvalHistory(s.read.sql, 60)]);
  const items = queue.filter((q) => !type || q.type === type);
  const actionable = items.filter((q) => q.actionable), other = items.filter((q) => !q.actionable);
  const agentName = (id: string) => AGENTS.find((a) => a.id === id)?.name ?? id;
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Validations humaines">
        File centrale, dérivée des modules (aucune copie) : un objet sort de la file quand son module l&apos;a traité. Chaque décision porte sur la <strong>version exacte</strong> affichée ; si l&apos;objet change entre-temps, elle est refusée. Rien n&apos;est envoyé ni payé d&apos;ici.
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      <form method="get" className="flex flex-wrap items-end gap-2" aria-label="Filtrer par type">
        <label className="grid gap-1 text-sm"><span style={muted}>Type</span>
          <select name="type" defaultValue={type ?? ""} className={field} style={border}><option value="">Tous</option>{TYPES.map((t) => <option key={t} value={t}>{APPROVAL_TYPE_LABEL[t]}</option>)}</select></label>
        <button type="submit" className={btn} style={border}>Filtrer</button>
      </form>

      <Section id="todo" title={`À décider (${actionable.filter((i) => !i.decision || i.decision.decision === "suspended").length})`} hint="Décision possible ici, avec le droit correspondant.">
        {actionable.length === 0 ? <Empty>Aucune validation en attente.</Empty> : <ul className="grid gap-3">{actionable.map((i) => <li key={i.key}><Item item={i} canDecide={can(s.me.role, decideRight(i.type as ApprovalType))} agent={agentName(i.agentId)} /></li>)}</ul>}
      </Section>
      <Section id="links" title={`À traiter dans le module d'origine (${other.length})`} hint="Actes financiers, livraisons et partages : le centre n'agit pas à la place du module.">
        {other.length === 0 ? <Empty>Rien à signaler.</Empty> : (
          <ul className="grid gap-2">{other.map((i) => (
            <li key={i.key}><Card className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0"><p className="text-sm font-medium"><span className="chip chip-unknown mr-2">{APPROVAL_TYPE_LABEL[i.type]}</span>{i.title}{i.amount ? ` · ${money(i.amount.value, i.amount.currency)}` : ""}</p>
                <p className="text-xs" style={muted}>{agentName(i.agentId)} · {i.businessName ?? "—"} · {frDate(i.createdAt)} — {i.description}</p></div>
              <Link href={i.link} className={btn} style={border}>Ouvrir le module</Link>
            </Card></li>
          ))}</ul>
        )}
      </Section>
      <Section id="history" title="Historique des décisions" hint="Ajout seul. « Valide » = l'objet est toujours validé et n'a pas changé depuis.">
        {history.length === 0 ? <Empty>Aucune décision consignée.</Empty> : (
          <div className="relative overflow-x-auto rounded-lg border" style={border}><table className="w-full min-w-[44rem] text-left text-sm"><thead><tr className="border-b text-xs uppercase" style={{ ...border, ...muted }}><th className="p-3">Date</th><th className="p-3">Objet</th><th className="p-3">Décision</th><th className="p-3">Par</th><th className="p-3">Appliquée</th><th className="p-3">Validité</th><th className="p-3">Motif</th></tr></thead><tbody>
            {history.map((h) => (
              <tr key={h.id} className="border-b align-top last:border-0" style={border}>
                <td className="p-3">{frDate(h.at)}</td><td className="p-3">{APPROVAL_TYPE_LABEL[h.type]}<div className="font-mono text-xs" style={muted}>{h.version.slice(0, 10)}…</div></td>
                <td className="p-3">{APPROVAL_DECISION_LABEL[h.decision]}</td><td className="p-3">{h.decidedByName ?? "—"}<div className="text-xs" style={muted}>{h.role}</div></td>
                <td className="p-3">{h.executed ? "Oui" : "Non (consignée)"}</td>
                <td className="p-3">{h.stillValid === null ? "—" : h.stillValid ? <span className="chip chip-excellent">Valide</span> : <span className="chip chip-poor" title={h.invalidReason ?? ""}>Invalidée</span>}{h.stillValid === false && <div className="text-xs" style={muted}>{h.invalidReason}</div>}</td>
                <td className="p-3">{h.reason ?? "—"}</td>
              </tr>
            ))}
          </tbody></table></div>
        )}
      </Section>
    </div>
  );
}

function Item({ item: i, canDecide, agent }: { item: ApprovalItem; canDecide: boolean; agent: string }) {
  const suspended = i.decision?.decision === "suspended";
  return (
    <Card className="grid gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold"><span className="chip chip-good mr-2">{APPROVAL_TYPE_LABEL[i.type]}</span>{i.title}{i.amount ? ` · ${money(i.amount.value, i.amount.currency)}` : ""}</p>
          <p className="text-xs" style={muted}>{agent} · {i.businessName ?? "—"} · créée le {frDate(i.createdAt)}</p>
        </div>
        <Link href={i.link} className="text-sm underline">Voir dans le module</Link>
      </div>
      <p className="text-sm">{i.description}</p>
      {i.risks.length > 0 && <ul className="list-disc pl-5 text-sm" style={{ color: "var(--c-needs)" }}>{i.risks.map((r) => <li key={r}>{r}</li>)}</ul>}
      {i.staleDecision && <p className="rounded-md border px-3 py-2 text-sm" style={{ borderColor: "var(--c-needs)" }}>Une décision antérieure portait sur une <strong>version précédente</strong> de cet objet : elle est invalidée, l&apos;objet est à décider de nouveau.</p>}
      {i.decision && <p className="text-sm" style={muted}>Dernière décision pour cette version : <strong>{APPROVAL_DECISION_LABEL[i.decision.decision]}</strong> le {frDate(i.decision.at)}{i.decision.reason ? ` — ${i.decision.reason}` : ""}.</p>}
      {canDecide ? (
        <form action={decide} className="grid gap-2 border-t pt-3" style={border}>
          <input type="hidden" name="type" value={i.type} /><input type="hidden" name="objectId" value={i.objectId} /><input type="hidden" name="version" value={i.version ?? ""} />
          <label className="grid gap-1 text-sm"><span style={muted}>Motif (obligatoire pour refuser, demander une correction ou suspendre)</span><textarea name="reason" rows={2} maxLength={1000} className={field} style={border} /></label>
          <Confirm text="Je confirme que ma décision porte sur la version affichée (empreinte ci-dessous)." />
          <p className="font-mono text-xs" style={muted}>version : {i.version}</p>
          <div className="flex flex-wrap gap-2">
            {suspended ? <button name="decision" value="released" className={btn} style={border}>Lever la suspension</button> : (<>
              <button name="decision" value="approved" className={btn} style={{ ...border, color: "var(--c-excellent)" }}>Approuver</button>
              <button name="decision" value="rejected" className={btn} style={{ ...border, color: "var(--c-poor)" }}>Refuser</button>
              <button name="decision" value="correction_requested" className={btn} style={border}>Demander une correction</button>
              <button name="decision" value="suspended" className={btn} style={border}>Suspendre</button>
            </>)}
          </div>
        </form>
      ) : <p className="border-t pt-2 text-xs" style={{ ...border, ...muted }}>Votre rôle ne permet pas de décider sur ce type d&apos;objet.</p>}
    </Card>
  );
}
