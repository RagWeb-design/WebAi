import { cx } from "./cx";

/**
 * Tableau de données responsive : tableau classique dès 768 px, une carte par ligne en dessous.
 * Chaque cellule `<td>` porte `data-label="Libellé de la colonne"` (affiché dans la carte mobile). Une cellule d'actions reçoit `className="cell-actions"`.
 */
export function DataTable({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cx("overflow-hidden rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-sm)] max-md:border-0 max-md:bg-transparent max-md:shadow-none", className)}>
      <div className="relative md:overflow-x-auto">
        <table className="data-table">{children}</table>
      </div>
    </div>
  );
}
