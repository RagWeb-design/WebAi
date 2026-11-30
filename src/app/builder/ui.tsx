import type { GenState } from "./data";
import { GEN_LABEL } from "./data";

export function frDate(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const GEN_CLS: Record<GenState, string> = {
  not_started: "chip-unknown", queued: "chip-needs_improvement", running: "chip-needs_improvement", built: "chip-excellent", failed: "chip-poor", needs_human: "chip-no_website",
};
export function GenChip({ state }: { state: GenState }) {
  return <span className={`chip ${GEN_CLS[state]}`}>{GEN_LABEL[state]}</span>;
}

const VERDICT: Record<string, { cls: string; label: string }> = {
  passed: { cls: "chip-excellent", label: "Vérifications réussies" },
  passed_with_warnings: { cls: "chip-good", label: "Réussi avec avertissements" },
  partial: { cls: "chip-needs_improvement", label: "Vérification partielle" },
  failed: { cls: "chip-poor", label: "Vérifications en échec" },
};
export function VerdictChip({ verdict }: { verdict: string }) {
  const v = VERDICT[verdict] ?? { cls: "chip-unknown", label: verdict };
  return <span className={`chip ${v.cls}`}>{v.label}</span>;
}

const REVIEW: Record<string, { cls: string; label: string }> = {
  pending: { cls: "chip-unknown", label: "En attente d'avis" },
  validated: { cls: "chip-excellent", label: "Validée par un humain" },
  needs_fix: { cls: "chip-needs_improvement", label: "À corriger" },
};
export function ReviewChip({ review }: { review: string }) {
  const v = REVIEW[review] ?? { cls: "chip-unknown", label: review };
  return <span className={`chip ${v.cls}`}>{v.label}</span>;
}

export const STATUS_ICON = { pass: "✓", warn: "!", fail: "✕", skipped: "–" } as const;
export const STATUS_FR = { pass: "Réussi", warn: "Avertissement", fail: "Échec", skipped: "Non vérifié" } as const;
const HEX = /^#[0-9a-f]{6}$/i;
export function Swatch({ color, label }: { color: string; label: string }) {
  if (!HEX.test(color)) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span aria-hidden className="inline-block h-4 w-4 shrink-0 rounded-sm border" style={{ background: color, borderColor: "var(--line)" }} />
      {label} <code>{color}</code>
    </span>
  );
}
