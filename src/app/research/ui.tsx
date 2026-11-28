import type { FactStatus } from "@/agents/business-research/types";
import type { ProfileItem } from "@/agents/business-research/dossier";

export function frDate(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Lien web sûr : uniquement http(s), jamais javascript:, data: ou file: (valeur issue d'un site tiers). */
export function safeHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function ExternalLink({ href, children }: { href: string | null; children: React.ReactNode }) {
  const safe = safeHref(href);
  if (!safe) return <>{children}</>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer nofollow" className="break-all underline underline-offset-2">
      {children}
    </a>
  );
}

const STATUS: Record<FactStatus, { cls: string; label: string }> = {
  CONFIRMED: { cls: "chip-confirmed", label: "Confirmé" },
  INFERRED: { cls: "chip-inferred", label: "Hypothèse" },
  UNKNOWN: { cls: "chip-unknown", label: "Inconnu" },
};
export function FactChip({ status }: { status: FactStatus }) {
  return <span className={`chip ${STATUS[status].cls}`}>{STATUS[status].label}</span>;
}
export function ConflictChip() {
  return <span className="chip chip-conflict">Contradiction</span>;
}
export function SelfChip() {
  return <span className="chip chip-self">Déclaré par l&apos;entreprise</span>;
}

export function CompletenessChip({ status }: { status: "complete" | "incomplete" }) {
  return <span className={`chip ${status === "complete" ? "chip-excellent" : "chip-needs_improvement"}`}>{status === "complete" ? "Dossier complet" : "Dossier incomplet"}</span>;
}

export function ScoreBar({ score, label }: { score: number; label: string }) {
  return (
    <div className="bar" role="img" aria-label={`${label} : ${score} sur 100`}>
      <span style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
    </div>
  );
}

const HEX = /^#[0-9a-f]{6}$/i;
export function Swatch({ color }: { color: string }) {
  if (!HEX.test(color)) return null; // seule une couleur hexadécimale valide est utilisée comme style
  return <span aria-hidden className="inline-block h-4 w-4 shrink-0 rounded-sm border align-middle" style={{ background: color, borderColor: "var(--line)" }} />;
}

/** Une ligne de profil : libellé, valeur, fiabilité, et rappel honnête quand la valeur est déclarée, contredite ou supposée. */
export function ItemRow({ item }: { item: ProfileItem }) {
  const isColor = HEX.test(item.value);
  return (
    <li className="grid gap-1 border-t py-3 first:border-t-0" style={{ borderColor: "var(--line)" }}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{item.label}</span>
        <FactChip status={item.status} />
        {item.conflict && <ConflictChip />}
        {item.self_declared && <SelfChip />}
        {item.status !== "UNKNOWN" && item.confidence > 0 && (
          <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>
            confiance {Math.round(item.confidence * 100)} %
          </span>
        )}
      </div>
      <p className="min-w-0 break-words text-sm">
        {isColor && <Swatch color={item.value} />} {safeHref(item.value) ? <ExternalLink href={item.value}>{item.value}</ExternalLink> : item.value}
      </p>
      {item.note && (
        <p className="text-xs" style={{ color: "var(--muted)" }}>
          {item.note}
        </p>
      )}
    </li>
  );
}
