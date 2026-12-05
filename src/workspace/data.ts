import type { OutreachStatus } from "@/agents/outreach/types";
import type { SqlClient } from "@/db/sql";
import { countriesOf } from "./zones";
import { deriveWaStatus, isExcluded, type WaStatus } from "./contact-status";
import { findPlaceholders } from "./whatsapp";

/** Lecture des données du Workspace (rôle de prospection, lecture seule). Aucun résultat n'est inventé : tout vient de la base. */

const AFRICA_CODES = countriesOf("africa").map((c) => c.code);
const iso = (v: unknown): string | null => (v ? new Date(String(v)).toISOString() : null);

export interface WaProspect {
  businessId: string;
  name: string;
  city: string | null;
  countryCode: string;
  phone: string | null;
  priority: string | null;
  messageId: string | null;
  message: string | null;
  /** Champs encore à compléter dans le message (vide = prêt). */
  missing: string[];
  messageStatus: string | null;
  status: WaStatus;
  openedAt: string | null;
  sentAt: string | null;
}

/** Entreprises d'Afrique (mode WhatsApp manuel) avec le dernier message WhatsApp préparé et le statut de contact dérivé. */
export async function loadWhatsAppProspects(db: SqlClient, opts: { limit?: number; now?: Date; status?: WaStatus | ""; q?: string } = {}): Promise<WaProspect[]> {
  const now = opts.now ?? new Date();
  const res = await db.query<Record<string, unknown>>(
    `select b.id, b.name, b.city, b.country_code, b.phone_e164, p.status as ostatus,
            m.id as message_id, m.body, m.status as mstatus, m.sent_at,
            (select max(e.at) from agency.events e where e.type = 'assistant.whatsapp_opened' and e.business_id = b.id) as opened_at,
            agency.is_suppressed(b.id) as suppressed, a.commercial_priority
       from agency.businesses b
       left join agency.outreach_prospects p on p.business_id = b.id
       left join lateral (select id, body, status, sent_at from agency.outreach_messages
                           where business_id = b.id and channel = 'whatsapp' and status in ('pending_validation', 'validated', 'sent_manually')
                           order by created_at desc, id limit 1) m on true
       left join lateral (select commercial_priority from agency.audits where business_id = b.id and classification is not null order by fetched_at desc, id limit 1) a on true
      where b.country_code = any($1::text[]) and b.source <> 'fixture' and ($2 = '' or b.name ilike '%' || $2 || '%' or coalesce(b.city, '') ilike '%' || $2 || '%')
      order by case a.commercial_priority when 'very_high' then 0 when 'high' then 1 when 'medium' then 2 when 'low' then 3 else 4 end, b.name
      limit $3`,
    [AFRICA_CODES, (opts.q ?? "").slice(0, 80), opts.limit ?? 200],
  );
  const out: WaProspect[] = [];
  for (const r of res.rows) {
    const ostatus = (r["ostatus"] as OutreachStatus | null) ?? null;
    if (r["suppressed"] === true || isExcluded(ostatus)) continue; // refus, opposition : jamais dans la liste de prospection
    const sentAt = iso(r["sent_at"]);
    const openedAt = iso(r["opened_at"]);
    const status = deriveWaStatus({ outreachStatus: ostatus, hasWhatsAppMessage: r["message_id"] != null, openedAt: openedAt ? new Date(openedAt) : null, sentAt: sentAt ? new Date(sentAt) : null, now });
    if (opts.status && status !== opts.status) continue;
    out.push({
      businessId: r["id"] as string, name: r["name"] as string, city: (r["city"] as string | null) ?? null, countryCode: String(r["country_code"]).trim(), phone: (r["phone_e164"] as string | null) ?? null,
      priority: (r["commercial_priority"] as string | null) ?? null, messageId: (r["message_id"] as string | null) ?? null, message: (r["body"] as string | null) ?? null, missing: findPlaceholders(r["body"] as string | null),
      messageStatus: (r["mstatus"] as string | null) ?? null, status, openedAt, sentAt,
    });
  }
  return out;
}

export interface Candidate { businessId: string; name: string; city: string | null; countryCode: string; phone: string | null; email: string | null; suppressed: boolean; /** Donnée de test fictive (source `fixture`) : jamais un contact réel. */ isTest: boolean }

/** Nombre d'entreprises de TEST (source `fixture`) : elles ne figurent dans aucune liste de contact. */
export async function countTestProspects(db: SqlClient): Promise<number> {
  return Number((await db.query<{ n: number }>("select count(*)::int n from agency.businesses where source = 'fixture'")).rows[0]!.n);
}

/** Entreprises candidates à une préparation : les mieux classées (priorité commerciale), les plus récentes, ou une liste d'identifiants. */
export async function loadCandidates(db: SqlClient, opts: { scope: "best" | "new" | "ids" | "all"; ids?: readonly string[]; limit: number }): Promise<Candidate[]> {
  const order = opts.scope === "new" ? "b.created_at desc" : "coalesce(sc.total, -1) desc, b.created_at desc";
  const res = await db.query<Record<string, unknown>>(
    `select b.id, b.name, b.city, b.country_code, b.phone_e164, agency.is_suppressed(b.id) as suppressed, (b.source = 'fixture') as is_test,
            (select c.value from agency.contacts c where c.business_id = b.id and c.channel = 'email' and c.opted_out_at is null order by c.created_at limit 1) as email
       from agency.businesses b
       left join lateral (select total from agency.scores where business_id = b.id order by created_at desc limit 1) sc on true
      where ($1::uuid[] is null or b.id = any($1::uuid[]))
      order by ${order} limit $2`,
    [opts.scope === "ids" ? (opts.ids ?? []) : null, opts.limit],
  );
  return res.rows.map((r) => ({ businessId: r["id"] as string, name: r["name"] as string, city: (r["city"] as string | null) ?? null, countryCode: String(r["country_code"]).trim(), phone: (r["phone_e164"] as string | null) ?? null, email: (r["email"] as string | null) ?? null, suppressed: r["suppressed"] === true, isTest: r["is_test"] === true }));
}
