import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cx } from "./cx";

export function Breadcrumbs({ items }: { items: { label: string; href?: string }[] }) {
  return (
    <nav aria-label="Fil d'Ariane" className="mb-2">
      <ol className="flex flex-wrap items-center gap-1 text-sm text-[var(--muted)]">
        {items.map((it, i) => (
          <li key={`${it.label}-${i}`} className="flex items-center gap-1">
            {i > 0 && <ChevronRight size={14} aria-hidden />}
            {it.href ? <Link href={it.href} className="inline-flex min-h-8 items-center hover:underline">{it.label}</Link> : <span aria-current="page" className="text-[var(--fg)]">{it.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** En-tête de page : titre, description concise, actions principales (toujours visibles, en pleine largeur sur mobile). */
export function PageHeader({ title, description, actions, breadcrumbs, meta }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; breadcrumbs?: { label: string; href?: string }[]; meta?: React.ReactNode }) {
  return (
    <header className="min-w-0">
      {breadcrumbs && <Breadcrumbs items={breadcrumbs} />}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold sm:text-[1.75rem]">{title}</h1>
          {description && <p className="mt-1 max-w-2xl text-sm text-[var(--muted)]">{description}</p>}
          {meta && <div className="mt-2 flex flex-wrap items-center gap-2">{meta}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap gap-2 [&>*]:max-sm:flex-1 [&>form]:max-sm:contents">{actions}</div>}
      </div>
    </header>
  );
}

/** Section d'une page : titre, aide, contenu. Les `id` alimentent la navigation « Sur cette page ». */
export function Section({ id, title, hint, actions, children, className }: { id: string; title: string; hint?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cx("grid min-w-0 gap-3 [&>*]:min-w-0", className)}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0">
          <h2 id={id} className="text-lg font-semibold">{title}</h2>
          {hint && <p className="text-sm text-[var(--muted)]">{hint}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** État vide : explique pourquoi et propose la suite. */
export function EmptyState({ title, children, action, icon }: { title: string; children?: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-[var(--radius-lg)] border border-dashed border-[var(--line-strong)] bg-[var(--surface)] px-6 py-10 text-center">
      {icon && <div className="flex size-12 items-center justify-center rounded-full bg-[var(--primary-soft)] text-[var(--primary-text)]">{icon}</div>}
      <p className="text-base font-semibold">{title}</p>
      {children && <p className="max-w-md text-sm text-[var(--muted)]">{children}</p>}
      {action}
    </div>
  );
}
