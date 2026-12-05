import Link from "next/link";
import { ChevronRight, ExternalLink } from "lucide-react";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { Avatar, ScoreRing } from "@/components/ui";
import type { AuditRow } from "./data";
import { ClassChip, PriorityChip, frDate } from "./ui";
import { ClickableRow } from "./row-link";

/**
 * Liste des audits, deux présentations d'une même donnée :
 *  - téléphone et tablette (< 1024 px) : une carte par audit (une colonne, deux sur tablette), sans défilement horizontal. La carte ENTIÈRE est
 *    cliquable (lien étiré depuis le bouton « Voir le rapport », cible tactile de 44 px au moins) ;
 *  - ordinateur (≥ 1024 px) : tableau dont la ligne entière est cliquable, avec le même bouton « Voir le rapport » (clavier, nouvel onglet).
 * Le rapport est toujours `/auditor/<identifiant de l'audit>`.
 */

const reportHref = (r: Pick<AuditRow, "id">) => `/auditor/${r.id}`;
const place = (r: AuditRow) => `${r.city ?? "ville inconnue"}, ${SECTOR_LABEL_FR[r.sector as Sector] ?? r.sector}`;
const site = (r: AuditRow) => (r.url ? r.url.replace(/^https?:\/\//, "").replace(/\/$/, "") : null);

function Score({ value }: { value: number | null }) {
  return value === null ? (
    <span className="text-[var(--muted)]">non notée</span>
  ) : (
    <>
      <strong>{value}</strong>
      <span className="text-[var(--muted)]"> / 100</span>
    </>
  );
}

export function AuditList({ rows }: { rows: AuditRow[] }) {
  return (
    <>
      <ul data-view="mobile" className="grid gap-3 sm:grid-cols-2 lg:hidden" aria-label="Audits">
        {rows.map((r) => (
          <li key={r.id} className="card card-pad relative flex min-w-0 flex-col gap-3 text-sm transition-shadow active:shadow-[var(--shadow-md)]">
            <div className="flex items-start gap-3">
              <Avatar name={r.name} size={44} />
              <div className="min-w-0 flex-1">
                <p className="break-words text-base font-semibold leading-snug">{r.name}</p>
                <p className="text-xs text-[var(--muted)]">{place(r)}</p>
                <p className="mt-0.5 flex items-center gap-1 break-all text-xs">{site(r) ? (<>{site(r)}<ExternalLink size={12} aria-hidden className="shrink-0 text-[var(--muted)]" /></>) : <span className="text-[var(--muted)]">aucun site</span>}</p>
              </div>
              <span className="shrink-0 text-right text-sm tabular-nums">
                {r.overall !== null ? <ScoreRing value={r.overall} size={52} /> : <Score value={r.overall} />}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <ClassChip value={r.classification} />
              <PriorityChip value={r.priority} />
            </div>
            <div className="mt-auto flex items-center justify-between gap-3 pt-1">
              <span className="text-xs tabular-nums text-[var(--muted)]">{frDate(r.fetchedAt)}</span>
              <Link
                href={reportHref(r)}
                aria-label={`Voir le rapport : ${r.name}`}
                className="btn btn-primary min-h-11 after:absolute after:inset-0 after:content-['']"
              >
                Voir le rapport
                <ChevronRight size={16} aria-hidden />
              </Link>
            </div>
          </li>
        ))}
      </ul>

      <div data-view="desktop" className="card relative hidden overflow-hidden lg:block">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="bg-[var(--surface-2)] text-[var(--muted)]">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-semibold">Entreprise</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Site</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Résultat</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Note</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Priorité commerciale</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">Analysé le</th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  <span className="sr-only">Rapport</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <ClickableRow key={r.id} href={reportHref(r)} className="border-t align-top" style={{ borderColor: "var(--line)" }}>
                  <td className="min-w-[13rem] px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Avatar name={r.name} size={36} />
                      <span className="min-w-0">
                        <span className="block font-medium">{r.name}</span>
                        <span className="block text-xs text-[var(--muted)]">{place(r)}</span>
                      </span>
                    </div>
                  </td>
                  <td className="max-w-[14rem] truncate px-3 py-3" title={r.url ?? undefined}>
                    {site(r) ?? <span className="text-[var(--muted)]">aucun</span>}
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
                  <td className="whitespace-nowrap px-3 py-3 text-xs tabular-nums text-[var(--muted)]">{frDate(r.fetchedAt)}</td>
                  <td className="px-3 py-3 text-right">
                    <Link href={reportHref(r)} aria-label={`Voir le rapport : ${r.name}`} className="btn btn-sm whitespace-nowrap">
                      Voir le rapport
                    </Link>
                  </td>
                </ClickableRow>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
