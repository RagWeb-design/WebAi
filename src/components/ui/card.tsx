import { cx } from "./cx";

export function Card({ children, className, pad = true, as: Tag = "div" }: { children: React.ReactNode; className?: string; pad?: boolean; as?: "div" | "section" | "article" | "li" }) {
  return <Tag className={cx("card min-w-0", pad && "card-pad", className)}>{children}</Tag>;
}

/** Indicateur chiffré : valeur issue des données, libellé, précision éventuelle. Jamais de valeur inventée. */
export function StatCard({ label, value, note, tone, href }: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: "ok" | "warn" | "danger"; href?: string }) {
  const color = tone === "danger" ? "var(--danger-text)" : tone === "warn" ? "var(--warning-text)" : tone === "ok" ? "var(--success)" : "var(--fg)";
  const body = (
    <>
      <p className="text-[0.8125rem] leading-tight text-[var(--muted)] sm:text-sm">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums sm:text-2xl" style={{ color }}>{value}</p>
      {note && <p className={`mt-0.5 text-xs text-[var(--muted)] ${tone ? "" : "max-sm:hidden"}`}>{note}</p>}
    </>
  );
  return href ? (
    <a href={href} className="card block min-w-0 p-3 transition-shadow hover:shadow-[var(--shadow-md)] sm:p-5">{body}</a>
  ) : (
    <div className="card min-w-0 p-3 sm:p-5">{body}</div>
  );
}

/** Liste de paires libellé / valeur (fiches). Deux colonnes dès 640 px. */
export function KeyValue({ items }: { items: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <dt className="text-[var(--muted)]">{it.label}</dt>
          <dd className="break-words font-medium">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}
