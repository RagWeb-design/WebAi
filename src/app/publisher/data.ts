import { effectiveState, type PublicationState } from "@/agents/demo-publisher/rules";
import type { SqlClient } from "@/db/sql";

/** Requêtes de lecture du tableau de bord du Demo Publisher. Lecture seule : aucune écriture ici. */

export type ShareState = "none" | "authorized" | "expired" | "revoked";
export const SHARE_LABEL: Record<ShareState, string> = { none: "Non autorisé", authorized: "Autorisé", expired: "Autorisation expirée", revoked: "Révoqué" };
export const PUB_LABEL: Record<PublicationState | "none", string> = { none: "Aucun export", active: "Export actif", expired: "Expiré", deactivated: "Désactivé", superseded: "Obsolète" };

export const FILTERS = ["", "to_authorize", "authorized", "active", "expired", "deactivated", "awaiting_review"] as const;
export type Filter = (typeof FILTERS)[number];
export const FILTER_LABEL: Record<Filter, string> = {
  "": "Toutes", to_authorize: "Validées, à autoriser", authorized: "Partage autorisé", active: "Export actif", expired: "Expirées", deactivated: "Désactivées", awaiting_review: "En attente de validation",
};

export interface PublisherRow {
  buildId: string;
  businessId: string;
  name: string;
  city: string | null;
  sector: string;
  version: number;
  verdict: string;
  review: "pending" | "validated" | "needs_fix";
  builtAt: string;
  demoExpiresAt: string | null;
  share: ShareState;
  shareExpiresAt: string | null;
  publication: PublicationState | "none";
  publicationExpiresAt: string | null;
  exports: number;
}

export interface PublisherStats {
  validated: number;
  toAuthorize: number;
  authorized: number;
  activeExports: number;
  expired: number;
  deactivated: number;
  awaitingReview: number;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());

/** Dernière version de chaque prospect, avec l'autorisation et la publication les plus récentes du canal ZIP. */
export async function listDemos(db: SqlClient, f: { q: string; filter: Filter }, now: Date = new Date()): Promise<PublisherRow[]> {
  const rows = (await db.query<Record<string, unknown>>(
    `with latest as (select distinct on (business_id) * from agency.site_builds order by business_id, version desc)
     select b.id as build_id, b.business_id, bs.name, bs.city, bs.sector, b.version, b.verdict, b.review_status, b.created_at, c.expires_at as demo_expires,
            sh.status as share_status, sh.expires_at as share_expires,
            pu.status as pub_status, pu.expires_at as pub_expires,
            (select count(*) from agency.demo_publications x where x.site_build_id = b.id and x.channel = 'zip') as exports
       from latest b
       join agency.businesses bs on bs.id = b.business_id
       join agency.site_configs c on c.id = b.site_config_id
       left join lateral (select status, expires_at from agency.demo_shares where site_build_id = b.id and scope = 'zip_export' order by granted_at desc, id limit 1) sh on true
       left join lateral (select status, expires_at from agency.demo_publications where site_build_id = b.id and channel = 'zip' order by (status = 'active') desc, created_at desc, id limit 1) pu on true
      where ($1 = '' or bs.name ilike '%' || $1 || '%' or coalesce(bs.city, '') ilike '%' || $1 || '%')
      order by case b.review_status when 'validated' then 0 when 'pending' then 1 else 2 end, b.created_at desc`, [f.q.slice(0, 80)])).rows;
  const out = rows.map((r): PublisherRow => {
    const shareStatus = r["share_status"] as string | null;
    const shareExp = iso(r["share_expires"]);
    const share: ShareState = shareStatus === null ? "none" : shareStatus === "revoked" ? "revoked" : shareExp && new Date(shareExp) <= now ? "expired" : "authorized";
    const pubExp = iso(r["pub_expires"]);
    return {
      buildId: r["build_id"] as string, businessId: r["business_id"] as string, name: r["name"] as string, city: (r["city"] as string | null) ?? null, sector: r["sector"] as string,
      version: Number(r["version"]), verdict: r["verdict"] as string, review: r["review_status"] as PublisherRow["review"], builtAt: iso(r["created_at"])!, demoExpiresAt: iso(r["demo_expires"]),
      share, shareExpiresAt: shareExp,
      publication: r["pub_status"] === null ? "none" : effectiveState({ status: r["pub_status"] as string, expiresAt: pubExp! }, { isLatest: true, now }),
      publicationExpiresAt: pubExp, exports: Number(r["exports"]),
    };
  });
  return out.filter((r) => {
    switch (f.filter) {
      case "to_authorize": return r.review === "validated" && r.share !== "authorized";
      case "authorized": return r.share === "authorized";
      case "active": return r.publication === "active";
      case "expired": return r.publication === "expired" || r.share === "expired";
      case "deactivated": return r.publication === "deactivated" || r.share === "revoked";
      case "awaiting_review": return r.review === "pending";
      default: return true;
    }
  });
}

export function statsOf(all: PublisherRow[]): PublisherStats {
  return {
    validated: all.filter((r) => r.review === "validated").length,
    toAuthorize: all.filter((r) => r.review === "validated" && r.share !== "authorized").length,
    authorized: all.filter((r) => r.share === "authorized").length,
    activeExports: all.filter((r) => r.publication === "active").length,
    expired: all.filter((r) => r.publication === "expired" || r.share === "expired").length,
    deactivated: all.filter((r) => r.publication === "deactivated" || r.share === "revoked").length,
    awaitingReview: all.filter((r) => r.review === "pending").length,
  };
}
