import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** Pagination par adresse (`?page=N`) : précédent / suivant et position. */
export function Pagination({ page, pageCount, hrefFor }: { page: number; pageCount: number; hrefFor: (page: number) => string }) {
  if (pageCount <= 1) return null;
  const cls = "btn btn-sm";
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
      {page > 1 ? <Link href={hrefFor(page - 1)} className={cls}><ChevronLeft size={16} aria-hidden />Précédent</Link> : <span className={`${cls} opacity-40`} aria-disabled="true"><ChevronLeft size={16} aria-hidden />Précédent</span>}
      <span className="text-sm text-[var(--muted)]">Page {page} sur {pageCount}</span>
      {page < pageCount ? <Link href={hrefFor(page + 1)} className={cls}>Suivant<ChevronRight size={16} aria-hidden /></Link> : <span className={`${cls} opacity-40`} aria-disabled="true">Suivant<ChevronRight size={16} aria-hidden /></span>}
    </nav>
  );
}
