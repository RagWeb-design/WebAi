import Link from "next/link";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import type { AuditRow } from "./data";
import { ClassChip, PriorityChip, frDate } from "./ui";
import { ClickableRow } from "./row-link";

/**
 * Liste des audits, deux présentations d'une même donnée :
 *  - téléphone (< 768 px) : une carte par audit, sans défilement horizontal. La carte ENTIÈRE est cliquable (lien étiré
 *    depuis le bouton « Voir le rapport », cible tactile de 44 px au moins) ;
 *  - ordinateur : tableau dont la ligne entière est cliquable, avec le même bouton « Voir le rapport » (clavier, nouvel onglet).
 * Le rapport est toujours `/auditor/<identifiant de l'audit>`.
 */

const reportHref = (r: Pick<AuditRow, "id">) => `/auditor/${r.id}`;
const place = (r: AuditRow) => `${r.city ?? "ville inconnue"}, ${SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}`;
const site = (r: AuditRow) => (r.url ? r.url.replace(/^https?:\/\//, "") : null);

function Score({ value }: { value: number | null }) {
  return value === null ? (
    <span style={{ color: "var(--muted)" }}>non notée</span>
  ) : (
    <>
      <strong>{value}</strong>
      <span style={{ color: "var(--muted)" }}> / 100</span>
    </>
  );
}

export function AuditList({ rows }: { rows: AuditRow[] }) {
  return (
    <>
      <ul data-view="mobile" className="grid gap-3 md:hidden" aria-label="Audits">
        {rows.map((r) => (
          <li
            key={r.id}
            className="relative rounded-lg border p-4 text-sm transition-colors active:bg-[var(--surface)]"
            style={{ borderColor: "var(--line)", background: "var(--surface)" }}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="break-words text-base font-semibold">{r.name}</p>
                <p className="text-xs" style={{ color: "var(--muted)" }}>
                  {place(r)}
                </p>
                <p className="mt-1 break-all text-xs">{site(r) ?? <span style={{ color: "var(--muted)" }}>aucun site</span>}</p>
              </div>
              <p className="shrink-0 text-right tabular-nums">
                <Score value={r.overall} />
              </p>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <ClassChip value={r.classification} />
              <PriorityChip value={r.priority} />
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                {frDate(r.fetchedAt)}
              </span>
              <Link
                href={reportHref(r)}
                aria-label={`Voir le rapport : ${r.name}`}
                className="inline-flex min-h-11 items-center rounded-md px-4 text-sm font-medium text-white after:absolute after:inset-0 after:content-['']"
                style={{ background: "var(--accent)" }}
              >
                Voir le rapport
              </Link>
            </div>
          </li>
        ))}
      </ul>

      <div data-view="desktop" className="relative hidden overflow-x-auto rounded-lg border md:block" style={{ borderColor: "var(--line)" }}>
        <table className="w-full min-w-[56rem] text-left text-sm">
          <thead style={{ background: "var(--surface)", color: "var(--muted)" }}>
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Entreprise</th>
              <th scope="col" className="px-3 py-2 font-medium">Site</th>
              <th scope="col" className="px-3 py-2 font-medium">Résultat</th>
              <th scope="col" className="px-3 py-2 font-medium">Note</th>
              <th scope="col" className="px-3 py-2 font-medium">Priorité commerciale</th>
              <th scope="col" className="px-3 py-2 font-medium">Analysé le</th>
              <th scope="col" className="px-3 py-2 font-medium">
                <span className="sr-only">Rapport</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <ClickableRow key={r.id} href={reportHref(r)} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                <td className="min-w-[11rem] px-3 py-3">
                  <span className="font-medium">{r.name}</span>
                  <div className="text-xs" style={{ color: "var(--muted)" }}>
                    {place(r)}
                  </div>
                </td>
                <td className="max-w-[14rem] truncate px-3 py-3" title={r.url ?? undefined}>
                  {site(r) ?? <span style={{ color: "var(--muted)" }}>aucun</span>}
                </td>
                <td className="px-3 py-3">
                  <ClassChip value={r.classification} />
                </td>
                <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                  <Score value={r.overall} />
                </td>
                <td className="px-3 py-3">
                  <PriorityChip value={r.priority} />
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-xs tabular-nums" style={{ color: "var(--muted)" }}>
                  {frDate(r.fetchedAt)}
                </td>
                <td className="px-3 py-3 text-right">
                  <Link
                    href={reportHref(r)}
                    aria-label={`Voir le rapport : ${r.name}`}
                    className="inline-flex min-h-9 items-center whitespace-nowrap rounded-md border px-3 text-sm font-medium hover:underline"
                    style={{ borderColor: "var(--line)" }}
                  >
                    Voir le rapport
                  </Link>
                </td>
              </ClickableRow>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
