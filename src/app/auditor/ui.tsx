import { CATEGORY_LABEL_FR, CLASSIFICATION_LABEL_FR, PRIORITY_LABEL_FR, type Classification, type Confidence, type PriorityLevel, type Severity } from "@/agents/website-auditor/types";
import type { CategoryScore } from "./data";

export function ClassChip({ value }: { value: Classification }) {
  return <span className={`chip chip-${value.toLowerCase()}`}>{CLASSIFICATION_LABEL_FR[value]}</span>;
}

export function PriorityChip({ value }: { value: PriorityLevel }) {
  return <span className={`chip chip-${value}`}>Priorité {PRIORITY_LABEL_FR[value].toLowerCase()}</span>;
}

const SEVERITY_FR: Record<Severity, string> = { critical: "Critique", major: "Majeur", minor: "Mineur", info: "Information" };
export function SeverityChip({ value }: { value: Severity }) {
  return <span className={`chip sev-${value}`}>{SEVERITY_FR[value]}</span>;
}

export const SEVERITY_ORDER: Severity[] = ["critical", "major", "minor", "info"];
export const SEVERITY_LABEL = SEVERITY_FR;

export const CONFIDENCE_FR: Record<Confidence, string> = { high: "confiance élevée", medium: "confiance moyenne", low: "confiance faible" };

export function frDate(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * Notes par catégorie. Une catégorie non évaluée est HACHURÉE et explicitée : « inconnue » n'est jamais présentée comme « mauvaise ».
 */
export function CategoryBars({ categories }: { categories: Record<string, CategoryScore> }) {
  const order = ["design", "mobile", "performance", "seo", "trust"] as const;
  return (
    <ul className="grid gap-4">
      {order.map((k) => {
        const c = categories[k];
        if (!c) return null;
        return (
          <li key={k}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium">{CATEGORY_LABEL_FR[k]}</span>
              {c.evaluated && c.score !== null ? (
                <span className="tabular-nums">
                  <strong>{c.score}</strong>
                  <span style={{ color: "var(--muted)" }}> / 100</span>
                </span>
              ) : (
                <span style={{ color: "var(--muted)" }}>non évaluée</span>
              )}
            </div>
            <div
              className={`bar mt-1.5 ${c.evaluated ? "" : "bar-unknown"}`}
              role="img"
              aria-label={c.evaluated ? `${CATEGORY_LABEL_FR[k]} : ${c.score} sur 100` : `${CATEGORY_LABEL_FR[k]} : non évaluée`}
            >
              {c.evaluated && c.score !== null && <span style={{ width: `${c.score}%` }} />}
            </div>
            <p className="mt-1 text-xs" style={{ color: "var(--muted)" }}>
              {c.evaluated
                ? `${Math.round(c.coverage * 100)} % des contrôles vérifiés, ${CONFIDENCE_FR[c.confidence]}`
                : "Trop peu d'éléments vérifiables : cette catégorie n'entre pas dans la note globale."}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
