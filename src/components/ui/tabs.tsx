import Link from "next/link";
import { cx } from "./cx";

/** Onglets-liens (navigation par adresse : fonctionne sans JavaScript, défilent au doigt sur petit écran). */
export function Tabs({ items, label }: { items: { href: string; label: string; active?: boolean; count?: number }[]; label: string }) {
  return (
    <nav aria-label={label} className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
      <ul className="flex w-max gap-2 md:w-auto md:flex-wrap">
        {items.map((t) => (
          <li key={t.href}>
            <Link
              href={t.href}
              aria-current={t.active ? "page" : undefined}
              className={cx("inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-sm font-medium", t.active ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--on-primary)]" : "border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)]")}
            >
              {t.label}
              {t.count !== undefined && <span className={cx("text-xs tabular-nums", t.active ? "opacity-90" : "text-[var(--muted)]")}>({t.count})</span>}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
