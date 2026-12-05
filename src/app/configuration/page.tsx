import { Badge } from "@/components/ui/badge";
import { Notice } from "@/components/ui/notice";
import { PageHeader, Section } from "@/components/ui/page";
import { countTodo, evaluateReadiness, type ReadinessStatus } from "@/workspace/readiness";

export const dynamic = "force-dynamic";
export const metadata = { title: "Configuration" };

const BADGE: Record<ReadinessStatus, { label: string; tone: "ok" | "warn" | "info" | "neutral" }> = {
  ok: { label: "Configuré", tone: "ok" },
  todo: { label: "À renseigner", tone: "warn" },
  manual: { label: "À confirmer", tone: "info" },
  test: { label: "Données de test", tone: "info" },
  off: { label: "Désactivé", tone: "neutral" },
};

/** Lecture seule : état de préparation de la plateforme. Aucune valeur n'est modifiable ici et aucune clé n'est affichée. */
export default function ConfigurationPage() {
  const sections = evaluateReadiness(process.env);
  const todo = countTodo(sections);
  return (
    <div className="grid min-w-0 gap-6 [&>*]:min-w-0">
      <PageHeader
        title="Configuration"
        description="Ce qui est réellement configuré et ce qui reste à décider avant que la plateforme soit opérationnelle. Les valeurs se définissent dans les variables d'environnement du serveur ; aucune clé n'est affichée ici."
      />
      <Notice tone={todo === 0 ? "ok" : "warn"}>{todo === 0 ? "Tous les éléments à renseigner le sont." : `${todo} élément(s) à renseigner. Aucune valeur n'est inventée : tant qu'elle manque, la fonction concernée reste limitée ou désactivée.`}</Notice>
      {sections.map((s) => (
        <Section key={s.id} id={`cfg-${s.id}`} title={s.title} hint={s.summary}>
          <ul className="divide-y divide-[var(--line)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)]">
            {s.items.map((i) => (
              <li key={i.id} className="grid gap-1 px-3 py-3 sm:px-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-medium">{i.label}</span>
                  <Badge tone={BADGE[i.status].tone}>{BADGE[i.status].label}</Badge>
                </div>
                {i.value && <p className="break-words text-sm">{i.value}</p>}
                <p className="break-words text-xs text-[var(--muted)]">{i.detail}</p>
                {i.env && <p className="break-words text-xs text-[var(--muted)]">Variable(s) : {i.env.map((e) => <code key={e} className="mr-1 rounded bg-[var(--surface-2)] px-1">{e}</code>)}</p>}
              </li>
            ))}
          </ul>
        </Section>
      ))}
    </div>
  );
}
