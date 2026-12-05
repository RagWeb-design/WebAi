import Link from "next/link";
import { ArrowUpRight, Check, CircleAlert, Info, TriangleAlert } from "lucide-react";
import { CLASS_LABEL } from "@/workspace/policy";
import type { AssistantReply, ResultCard, StepResult, StepStatus } from "@/workspace/types";
import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";

const STATUS: Record<StepStatus, { label: string; tone: "ok" | "warn" | "danger" | "info" | "neutral" }> = {
  done: { label: "Terminé", tone: "ok" }, partial: { label: "Partiel", tone: "warn" }, needs_input: { label: "Information manquante", tone: "info" },
  blocked: { label: "Impossible actuellement", tone: "danger" }, failed: { label: "Échec", tone: "danger" }, skipped: { label: "Non lancée", tone: "neutral" },
};
const NOTICE_TONE = { ok: "ok", warn: "warn", danger: "error", info: "info" } as const;
const ROW_TONE = { ok: "ok", warn: "warn", danger: "danger", neutral: "neutral" } as const;

function Card({ c }: { c: ResultCard }) {
  switch (c.type) {
    case "metrics":
      return (
        <section aria-label={c.title} className="grid gap-2">
          <h4 className="text-xs font-semibold text-[var(--muted)]">{c.title}</h4>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {c.items.map((m) => (
              <div key={m.label} className="min-w-0 rounded-[var(--radius-md)] border border-[var(--line)] bg-[var(--surface)] p-2.5">
                <dt className="text-xs leading-tight text-[var(--muted)]">{m.label}</dt>
                <dd className="mt-0.5 break-words text-lg font-bold tabular-nums">{m.value}</dd>
                {m.note && <dd className="text-[0.68rem] leading-tight text-[var(--muted)]">{m.note}</dd>}
              </div>
            ))}
          </dl>
        </section>
      );
    case "list":
      return (
        <section aria-label={c.title} className="grid gap-2">
          <h4 className="text-xs font-semibold text-[var(--muted)]">{c.title}</h4>
          <ul className="divide-y divide-[var(--line)] overflow-hidden rounded-[var(--radius-md)] border border-[var(--line)] bg-[var(--surface)]">
            {c.rows.map((r, i) => {
              const inner = (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">{r.title}</span>
                    {r.subtitle && <span className="block break-words text-xs text-[var(--muted)]">{r.subtitle}</span>}
                  </span>
                  {r.badge && <Badge tone={ROW_TONE[r.tone ?? "neutral"]}>{r.badge}</Badge>}
                  {r.href && <ArrowUpRight size={16} aria-hidden className="shrink-0 text-[var(--muted)]" />}
                </>
              );
              return (
                <li key={`${r.title}-${i}`}>
                  {r.href ? <Link href={r.href} className="flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-[var(--surface-2)]">{inner}</Link> : <div className="flex min-h-11 items-center gap-3 px-3 py-2">{inner}</div>}
                </li>
              );
            })}
          </ul>
          {c.more && <p className="text-xs text-[var(--muted)]">{c.more}</p>}
        </section>
      );
    case "links":
      return (
        <div className="flex flex-wrap gap-2">
          {c.links.map((l) => (
            <Link key={l.href} href={l.href} className="btn btn-sm">{l.label}<ArrowUpRight size={14} aria-hidden /></Link>
          ))}
        </div>
      );
    case "notice":
      return <Notice tone={NOTICE_TONE[c.tone]}>{c.text}</Notice>;
  }
}

const ICON = { done: Check, partial: TriangleAlert, needs_input: Info, blocked: CircleAlert, failed: CircleAlert, skipped: Info } as const;

export function StepView({ s }: { s: StepResult }) {
  const st = STATUS[s.status];
  const Icon = ICON[s.status];
  return (
    <article className="grid gap-3 rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface-2)]/60 p-3 sm:p-4" aria-label={s.title}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><Icon size={16} aria-hidden />{s.title}</h3>
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-[var(--muted)]">{CLASS_LABEL[s.actionClass]}</span>
          <Badge tone={st.tone}>{st.label}</Badge>
        </span>
      </header>
      <p className="break-words text-sm">{s.summary}</p>
      {s.cards.map((c, i) => <Card key={i} c={c} />)}
      {s.jobIds.length > 0 && (
        <p className="text-[0.7rem] text-[var(--muted)]">Tâche(s) suivie(s) : {s.jobIds.map((j) => <code key={j} className="mr-1 rounded bg-[var(--surface)] px-1">{j.slice(0, 8)}</code>)}</p>
      )}
    </article>
  );
}

export function ReplyView({ reply }: { reply: AssistantReply }) {
  return (
    <div className="grid gap-3">
      <p className="break-words text-sm">{reply.text}</p>
      {reply.replayed && <Notice tone="info">Cette demande avait déjà été traitée : voici son résultat, rien n&apos;a été relancé.</Notice>}
      {reply.steps.map((s, i) => <StepView key={`${s.kind}-${i}`} s={s} />)}
    </div>
  );
}
