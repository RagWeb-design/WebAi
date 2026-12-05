"use client";

import { useEffect, useRef } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Section de page repliable sur téléphone (pages longues : fiches, formulaires).
 *  - ordinateur et tablette (≥ 768 px) : toujours dépliée, comme une section ordinaire ;
 *  - téléphone : repliée, sauf la première section de la page, la section visée par l'adresse (`#id`) et toutes les sections quand la page
 *    revient d'une action (`?ok=` ou `?error=`), pour que le résultat reste visible ;
 *  - sans JavaScript : toujours dépliée (rien n'est caché).
 * Le titre reste un `h2` identifié : la navigation « Sur cette page » et les liens d'ancre fonctionnent, et ouvrent la section visée.
 */
export function FoldSection({ id, title, hint, actions, children, className = "" }: { id: string; title: string; hint?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const mobile = window.matchMedia("(max-width: 767.98px)").matches;
    const first = document.querySelector("main details[data-fold]") === d;
    const returned = /[?&](ok|error)=/.test(window.location.search);
    if (mobile && !first && !returned && window.location.hash !== `#${id}`) d.open = false;
    const onHash = () => { if (window.location.hash === `#${id}`) { d.open = true; d.scrollIntoView({ block: "start" }); } };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [id]);

  return (
    <section aria-labelledby={id} className={`min-w-0 scroll-mt-20 ${className}`}>
      <details ref={ref} open data-fold className="group">
        <summary
          className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-[var(--radius-md)] max-md:border max-md:border-[var(--line)] max-md:bg-[var(--surface)] max-md:px-4 max-md:py-2 md:cursor-default [&::-webkit-details-marker]:hidden"
          onClick={(e) => { if (window.matchMedia("(min-width: 768px)").matches) e.preventDefault(); }}
        >
          <span className="min-w-0">
            <h2 id={id} className="text-lg font-semibold">{title}</h2>
            {hint && <span className="block text-sm font-normal text-[var(--muted)]">{hint}</span>}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {actions}
            <ChevronDown size={18} aria-hidden className="transition-transform group-open:rotate-180 md:hidden" />
          </span>
        </summary>
        <div className="grid min-w-0 gap-3 pt-3 [&>*]:min-w-0">{children}</div>
      </details>
    </section>
  );
}
