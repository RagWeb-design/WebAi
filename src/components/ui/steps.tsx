import { Check } from "lucide-react";

/**
 * Progression d'un dossier : étapes à la suite, l'étape en cours est marquée (`aria-current="step"`), les étapes franchies portent une coche.
 * Défile au doigt sur petit écran ; le texte porte toujours l'information (la couleur ne la porte jamais seule).
 */
export function ProgressSteps({ steps, current, label }: { steps: { key: string; label: string }[]; current: string; label: string }) {
  const idx = Math.max(0, steps.findIndex((s) => s.key === current));
  return (
    <ol aria-label={label} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:overflow-visible md:px-0">
      {steps.map((s, i) => {
        const done = i < idx;
        const on = i === idx;
        return (
          <li key={s.key} aria-current={on ? "step" : undefined} className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${on ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--on-primary)]" : done ? "border-[color-mix(in_srgb,var(--primary)_35%,transparent)] bg-[var(--primary-soft)] text-[var(--primary-text)]" : "border-[var(--line-strong)] bg-[var(--surface)] text-[var(--muted)]"}`}>
            {done && <Check size={13} aria-hidden strokeWidth={3} />}
            {s.label}
          </li>
        );
      })}
    </ol>
  );
}
