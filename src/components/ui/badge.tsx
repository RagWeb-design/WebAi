import { cx } from "./cx";

type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "brand";
const TONE: Record<Tone, string> = {
  neutral: "bg-[var(--surface-2)] text-[var(--muted)] border-[var(--line-strong)]",
  ok: "bg-[var(--success-soft)] text-[var(--success)] border-[color-mix(in_srgb,var(--success)_35%,transparent)]",
  warn: "bg-[var(--warning-soft)] text-[var(--warning-text)] border-[color-mix(in_srgb,var(--warning)_45%,transparent)]",
  danger: "bg-[var(--danger-soft)] text-[var(--danger-text)] border-[color-mix(in_srgb,var(--danger)_35%,transparent)]",
  info: "bg-[var(--info-soft)] text-[var(--info-text)] border-[color-mix(in_srgb,var(--info)_35%,transparent)]",
  brand: "bg-[var(--primary-soft)] text-[var(--primary-text)] border-[color-mix(in_srgb,var(--primary)_35%,transparent)]",
};

/** Badge de statut (texte toujours présent : la couleur ne porte jamais seule l'information). */
export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium", TONE[tone], className)}>{children}</span>;
}

/** Pastille d'initiales (entreprise, personne). */
export function Avatar({ name, size = 40 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]).join("").toUpperCase() || "?";
  return (
    <span aria-hidden style={{ width: size, height: size, fontSize: size * 0.38 }} className="inline-flex shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--primary-soft)] font-bold text-[var(--primary-text)]">
      {initials}
    </span>
  );
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} className="bar">
      <span style={{ width: `${v}%` }} />
    </div>
  );
}

/** Anneau de note sur 100. `value` nul : note non attribuée (jamais présentée comme zéro). */
export function ScoreRing({ value, size = 56, label = "Note" }: { value: number | null; size?: number; label?: string }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  const color = value === null ? "var(--line-strong)" : value >= 85 ? "var(--c-excellent)" : value >= 70 ? "var(--primary-2)" : value >= 45 ? "var(--warning)" : "var(--danger)";
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={value === null ? `${label} : non attribuée` : `${label} : ${value} sur 100`}>
      <svg viewBox="0 0 48 48" width={size} height={size} className="-rotate-90">
        <circle cx="24" cy="24" r={r} fill="none" stroke="var(--line)" strokeWidth="5" />
        {value !== null && <circle cx="24" cy="24" r={r} fill="none" stroke={color} strokeWidth="5" strokeLinecap="round" strokeDasharray={`${(c * value) / 100} ${c}`} />}
      </svg>
      <span className="absolute text-sm font-bold tabular-nums" style={{ fontSize: size * 0.3 }}>{value === null ? "–" : value}</span>
    </span>
  );
}
