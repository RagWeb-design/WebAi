import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/page";
import { FlashNotices } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page";
import { SubmitButton } from "@/components/ui/submit-button";
import { Tabs } from "@/components/ui/tabs";
import { declareContacted, prepareWhatsAppMessage } from "@/app/assistant/actions";
import { WA_STATUSES, WA_STATUS_HINT, WA_STATUS_LABEL, type WaStatus } from "@/workspace/contact-status";
import { loadWhatsAppProspects } from "@/workspace/data";
import { buildWhatsAppLink } from "@/workspace/whatsapp";
import { countryName } from "@/workspace/zones";
import { frDate } from "../ui";
import { WhatsAppButton } from "./whatsapp-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Prospection WhatsApp" };

const TONE: Record<WaStatus, "neutral" | "brand" | "ok" | "warn" | "info"> = { to_prepare: "neutral", prepared: "info", whatsapp_opened: "warn", contacted_manually: "ok", reply_received: "brand", no_reply: "neutral", to_follow_up: "warn" };

export default async function WhatsAppProspectionPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const filter = (WA_STATUSES as readonly string[]).includes(sp.status ?? "") ? (sp.status as WaStatus) : "";
  const q = (sp.q ?? "").trim().slice(0, 80);
  const { db } = await getAppDb();
  const reader = asRole(db, "app_prospecting");
  const all = await loadWhatsAppProspects(reader, { q });
  const counts = Object.fromEntries(WA_STATUSES.map((s) => [s, all.filter((r) => r.status === s).length])) as Record<WaStatus, number>;
  const rows = filter ? all.filter((r) => r.status === filter) : all;

  return (
    <div className="grid min-w-0 gap-6 [&>*]:min-w-0">
      <PageHeader
        breadcrumbs={[{ label: "Outreach", href: "/outreach" }, { label: "Prospection WhatsApp" }]}
        title="Prospection WhatsApp (Afrique)"
        description={<>Entreprises d&apos;Afrique à contacter par WhatsApp. <strong>WebAI n&apos;envoie aucun message</strong> : le bouton ouvre WhatsApp avec le message prérempli, vous le relisez puis l&apos;envoyez vous-même. « Contacté manuellement » est votre déclaration : WebAI ne peut pas savoir si un message est réellement parti.</>}
      />
      <FlashNotices ok={sp.ok} error={sp.error} />

      <Tabs
        label="Filtrer par statut"
        items={[{ href: "/outreach/whatsapp", label: "Tous", active: filter === "", count: all.length }, ...WA_STATUSES.map((s) => ({ href: `/outreach/whatsapp?status=${s}`, label: WA_STATUS_LABEL[s], active: filter === s, count: counts[s] }))]}
      />

      <form method="get" className="flex flex-wrap items-end gap-3">
        {filter && <input type="hidden" name="status" value={filter} />}
        <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium sm:max-w-sm">
          Rechercher
          <input name="q" defaultValue={q} placeholder="Nom ou ville" className="input" />
        </label>
        <button type="submit" className="btn">Filtrer</button>
      </form>

      {rows.length === 0 ? (
        <EmptyState title={all.length === 0 ? "Aucune entreprise d'Afrique pour l'instant" : "Aucune entreprise dans ce statut"}>
          {all.length === 0 ? "Les entreprises d'Afrique trouvées par Prospector apparaissent ici. Demandez par exemple à l'assistant : « Trouve 20 restaurants à Conakry »." : "Choisissez un autre statut."}
        </EmptyState>
      ) : (
        <DataTable>
          <thead>
            <tr>
              <th>Entreprise</th>
              <th>Téléphone</th>
              <th>Statut</th>
              <th>Message préparé</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const incomplete = r.missing.length > 0;
              const link = r.message && !incomplete ? buildWhatsAppLink(r.phone, r.message) : null;
              const canDeclare = r.messageId !== null && !incomplete && (r.status === "prepared" || r.status === "whatsapp_opened");
              return (
                <tr key={r.businessId}>
                  <td data-label="Entreprise">
                    <span className="block font-medium">{r.name}</span>
                    <span className="block text-xs text-[var(--muted)]">{r.city ?? "ville inconnue"}, {countryName(r.countryCode) ?? r.countryCode}</span>
                  </td>
                  <td data-label="Téléphone" className="tabular-nums">{r.phone ?? <span className="text-[var(--muted)]">non renseigné</span>}</td>
                  <td data-label="Statut">
                    <Badge tone={TONE[r.status]}>{WA_STATUS_LABEL[r.status]}</Badge>
                    <span className="mt-1 block text-xs text-[var(--muted)]">{WA_STATUS_HINT[r.status]}</span>
                    {r.openedAt && r.status === "whatsapp_opened" && <span className="block text-xs text-[var(--muted)]">Ouvert le {frDate(r.openedAt)}</span>}
                    {r.sentAt && <span className="block text-xs text-[var(--muted)]">Déclaré envoyé le {frDate(r.sentAt)}</span>}
                  </td>
                  <td data-label="Message préparé">
                    {r.message ? (
                      <details>
                        <summary className="cursor-pointer text-sm font-medium text-[var(--primary-text)]">Lire le message</summary>
                        <p className="mt-2 max-w-md whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-[var(--surface-2)] p-3 text-sm">{r.message}</p>
                      </details>
                    ) : <span className="text-[var(--muted)]">aucun</span>}
                  </td>
                  <td className="cell-actions">
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {!r.messageId && (
                        <form action={prepareWhatsAppMessage}>
                          <input type="hidden" name="businessId" value={r.businessId} />
                          <SubmitButton size="sm" variant="primary" pendingLabel="Préparation…">Préparer le message</SubmitButton>
                        </form>
                      )}
                      {r.messageId && incomplete && (
                        <div className="grid max-w-xs gap-1.5 text-xs">
                          <p className="text-[var(--warning-text)]"><strong>Message à compléter</strong> avant envoi : {r.missing.join(", ")}. Renseignez l&apos;identité de l&apos;expéditeur (variables OUTREACH_SENDER_NAME et OUTREACH_AGENCY_NAME) ou modifiez le message.</p>
                          <Link href={`/outreach/${r.businessId}`} className="btn btn-sm">Modifier le message</Link>
                        </div>
                      )}
                      {r.messageId && link?.ok && <WhatsAppButton href={link.url} businessId={r.businessId} messageId={r.messageId} name={r.name} />}
                      {r.messageId && link && !link.ok && <span className="max-w-xs text-xs text-[var(--danger-text)]">{link.reason}</span>}
                      {canDeclare && (
                        <form action={declareContacted}>
                          <input type="hidden" name="businessId" value={r.businessId} />
                          <input type="hidden" name="messageId" value={r.messageId!} />
                          <SubmitButton size="sm" pendingLabel="Enregistrement…">J&apos;ai envoyé le message</SubmitButton>
                        </form>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      )}
    </div>
  );
}
