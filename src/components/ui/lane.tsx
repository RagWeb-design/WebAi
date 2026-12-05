import { Check } from "lucide-react";

export interface LaneStep {
  key: string;
  label: string;
  count: number;
}

/**
 * Le couloir du prospect : Détecté → Analysé → Démo → Proposition → Accord → Livraison.
 * `count` = nombre de prospects actuellement à cette étape (donnée réelle). Une étape qui compte des prospects est marquée « active ».
 */
export function ProspectLane({ steps }: { steps: LaneStep[] }) {
  return (
    <ol className="grid grid-cols-6 gap-0" aria-label="Couloir du prospect">
      {steps.map((s, i) => {
        const on = s.count > 0;
        return (
          <li key={s.key} className="relative flex min-w-0 flex-col items-center gap-1.5 text-center">
            {i > 0 && <span aria-hidden className={`absolute right-1/2 top-[0.8rem] h-0.5 w-full ${on || steps[i - 1]!.count > 0 ? "bg-[var(--primary-2)]" : "bg-[var(--line-strong)]"}`} />}
            <span className={`relative z-10 inline-flex size-[1.65rem] items-center justify-center rounded-full border-2 ${on ? "border-[var(--primary-2)] bg-[var(--primary)] text-white" : "border-[var(--line-strong)] bg-[var(--surface)] text-transparent"}`}>
              <Check size={14} aria-hidden strokeWidth={3} />
            </span>
            <span className="max-w-full truncate px-0.5 text-[0.7rem] font-semibold leading-tight sm:text-xs">{s.label}</span>
            <span className="text-[0.7rem] tabular-nums text-[var(--muted)] sm:text-xs">({s.count})</span>
          </li>
        );
      })}
    </ol>
  );
}
