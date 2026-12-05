"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface CcNavItem { href: string; label: string; count: number }

/**
 * Navigation du Centre de contrôle : onglets défilants au doigt sous 1280 px, liste verticale au-delà.
 * La page active est marquée. Les compteurs (à traiter) viennent des données réelles, calculées par la mise en page.
 */
export function CcNav({ items }: { items: CcNavItem[] }) {
  const pathname = usePathname();
  const active = (href: string) => (href === "/command-center" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));
  return (
    <nav aria-label="Sections" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:-mx-8 md:px-8 xl:mx-0 xl:grid xl:gap-0.5 xl:overflow-visible xl:px-0 xl:pb-0">
      {items.map((n) => {
        const on = active(n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={on ? "page" : undefined}
            className={`flex min-h-10 shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-full border px-3.5 text-sm font-medium xl:min-h-10 xl:rounded-[var(--radius-md)] xl:border-0 ${on ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--on-primary)] xl:bg-[var(--primary-soft)] xl:text-[var(--primary-text)]" : "border-[var(--line-strong)] bg-[var(--surface)] xl:bg-transparent xl:hover:bg-[var(--surface-2)]"}`}
          >
            <span>{n.label}</span>
            {n.count > 0 && (
              <span className={`rounded-full px-2 text-xs font-semibold tabular-nums ${on ? "bg-white/25 xl:bg-[var(--primary)] xl:text-[var(--on-primary)]" : "bg-[var(--primary)] text-[var(--on-primary)]"}`} aria-label={`${n.count} à traiter`}>
                {n.count}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
