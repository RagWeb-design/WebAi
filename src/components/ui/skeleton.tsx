import { cx } from "./cx";

export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cx("skeleton", className)} />;

/** Squelette de page : en-tête, indicateurs et liste. Affiché pendant le chargement d'un module. */
export function PageSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Chargement en cours" className="grid gap-6">
      <div className="grid gap-2"><Skeleton className="h-8 w-48" /><Skeleton className="h-4 w-full max-w-md" /></div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>
      <div className="grid gap-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>
      <span className="sr-only">Chargement en cours…</span>
    </div>
  );
}
