import { randomUUID } from "node:crypto";
import { HUMAN_ONLY, PIPELINE, type LeadStatus } from "@/core/status";
import type { AppRole, TestDb } from "./db";

/** Rôle qui, dans l'architecture, effectue le passage vers `status`. */
function roleFor(status: LeadStatus): AppRole {
  if (HUMAN_ONLY.has(status)) return "app_admin";
  const idx = (PIPELINE as readonly string[]).indexOf(status);
  return idx >= PIPELINE.indexOf("client_accounts_ready") ? "app_production" : "app_prospecting";
}

/** Fait avancer un prospect d'une étape à la fois jusqu'à `target`, avec le bon acteur à chaque étape. */
export async function advanceTo(db: TestDb, businessId: string, target: LeadStatus): Promise<void> {
  const cur = (await db.query<{ status: LeadStatus }>("select status from agency.businesses where id = $1", [businessId])).rows[0]!
    .status;
  const from = PIPELINE.indexOf(cur as (typeof PIPELINE)[number]);
  const to = PIPELINE.indexOf(target as (typeof PIPELINE)[number]);
  for (let i = from + 1; i <= to; i++) {
    const next = PIPELINE[i]!;
    await db.as(roleFor(next), () => db.query("update agency.businesses set status = $1 where id = $2", [next, businessId]), {
      adminUserId: db.adminId,
    });
  }
}

/** Crée un accord accepté (acte humain). Renvoie son identifiant. */
export async function acceptedDeal(db: TestDb, businessId: string, priceGnf = 1_000_000, packageType = "static"): Promise<string> {
  return db.as(
    "app_admin",
    async () => {
      const r = await db.query<{ id: string }>(
        `insert into agency.deals (business_id, package_type, price_gnf, status, accepted_at, acceptance_evidence)
         values ($1, $2, $3, 'accepted', now(), 'WhatsApp du client : « OK pour le site » (exemple)') returning id`,
        [businessId, packageType, priceGnf],
      );
      return r.rows[0]!.id;
    },
    { adminUserId: db.adminId },
  );
}

/** Enregistre un paiement confirmé par un humain. */
export async function confirmedPayment(db: TestDb, dealId: string, amountGnf: number, kind = "deposit"): Promise<string> {
  return db.as(
    "app_admin",
    async () => {
      const r = await db.query<{ id: string }>(
        `insert into agency.payments (deal_id, kind, provider, provider_ref, amount_gnf, status, confirmed_by, confirmed_at)
         values ($1, $2, 'orange_money', $3, $4, 'confirmed', $5, now()) returning id`,
        [dealId, kind, `OM-${randomUUID()}`, amountGnf, db.adminId],
      );
      return r.rows[0]!.id;
    },
    { adminUserId: db.adminId },
  );
}

/** Gabarit + version publiée + configuration de démonstration pour un prospect. */
export async function demoSiteConfig(db: TestDb, businessId: string): Promise<{ siteConfigId: string; templateVersionId: string }> {
  const tpl = await db.query<{ id: string }>(
    "insert into agency.templates (slug, sector, name) values ($1, 'restaurant', 'Restaurant') returning id",
    [`restaurant-${randomUUID().slice(0, 8)}`],
  );
  const ver = await db.query<{ id: string }>(
    "insert into agency.template_versions (template_id, version, schema, status) values ($1, '1.0.0', '{}'::jsonb, 'published') returning id",
    [tpl.rows[0]!.id],
  );
  const cfg = await db.as("app_prospecting", () =>
    db.query<{ id: string }>(
      `insert into agency.site_configs (business_id, kind, template_version_id, expires_at)
       values ($1, 'demo', $2, now() + interval '30 days') returning id`,
      [businessId, ver.rows[0]!.id],
    ),
  );
  return { siteConfigId: cfg.rows[0]!.id, templateVersionId: ver.rows[0]!.id };
}
