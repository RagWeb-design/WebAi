import type { SqlClient } from "@/db/sql";
import type { ManifestEntry } from "../website-builder/engine";
import type { Channel } from "./rules";

/**
 * Accès aux données du Demo Publisher.
 *  - PublisherRepository : privilèges du rôle `app_prospecting` (l'agent) : lire, enregistrer une publication SOUS GARDE SQL, la faire expirer,
 *    consigner l'historique. Il ne peut ni accorder une autorisation de partage ni désactiver : ce sont des actes humains.
 *  - PublisherAdminRepository : rôle `app_admin` avec l'identité d'un humain déclaré : autoriser, révoquer, désactiver, consigner un téléchargement.
 * Aucun accès aux paiements, déploiements, messages ni à la production.
 */

export type ShareScope = "zip_export" | "hosted_preview";
export const SCOPE_OF: Record<Channel, ShareScope> = { zip: "zip_export", hosted: "hosted_preview" };

export type EventKind =
  | "share_authorized" | "share_revoked" | "publication_created" | "publication_refused" | "export_downloaded" | "publication_deactivated" | "publication_expired";

const iso = (v: unknown): string => new Date(v as string | number | Date).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

export interface ShareRow {
  id: string;
  buildId: string;
  scope: ShareScope;
  status: "authorized" | "revoked";
  grantedBy: string;
  grantedAt: string;
  note: string | null;
  expiresAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface PublicationRow {
  id: string;
  buildId: string;
  shareId: string;
  channel: Channel;
  status: "active" | "deactivated" | "expired";
  packageSha256: string;
  packageBytes: number;
  fileCount: number;
  url: string | null;
  expiresAt: string;
  createdAt: string;
  deactivatedAt: string | null;
  deactivateReason: string | null;
}

export interface EventRow {
  id: string;
  kind: EventKind;
  actorKind: "human" | "agent" | "system";
  actorId: string | null;
  publicationId: string | null;
  shareId: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface LoadedBuild {
  business: { id: string; name: string; status: string; sector: string };
  build: {
    id: string; version: number; verdict: string; partial: boolean; reviewStatus: string; reviewedBy: string | null; previewKey: string;
    files: ManifestEntry[]; validationErrors: string[]; shareVerdict: string | null; contentHash: string; templateSlug: string; builderVersion: string;
    createdAt: string; siteName: string; siteConfigId: string;
  };
  isLatest: boolean;
  builderRunning: boolean;
  config: { status: string; expiresAt: string | null };
}

type BuildSql = {
  id: string; business_id: string; version: number; verdict: string; partial: boolean; review_status: string; reviewed_by: string | null; preview_key: string;
  files: ManifestEntry[]; validation: { errors?: string[]; modes?: { share?: { verdict?: string } } }; content_hash: string; template_slug: string; builder_version: string;
  created_at: unknown; config: { identity?: { name?: { text?: string } } }; site_config_id: string; cstatus: string; cexp: unknown; latest: number; building: boolean;
  bname: string; bstatus: string; bsector: string;
};

const mapShare = (r: Record<string, unknown>): ShareRow => ({
  id: r["id"] as string, buildId: r["site_build_id"] as string, scope: r["scope"] as ShareScope, status: r["status"] as ShareRow["status"], grantedBy: r["granted_by"] as string,
  grantedAt: iso(r["granted_at"]), note: (r["note"] as string | null) ?? null, expiresAt: iso(r["expires_at"]), revokedBy: (r["revoked_by"] as string | null) ?? null,
  revokedAt: isoOrNull(r["revoked_at"]), revokeReason: (r["revoke_reason"] as string | null) ?? null,
});
const mapPub = (r: Record<string, unknown>): PublicationRow => ({
  id: r["id"] as string, buildId: r["site_build_id"] as string, shareId: r["share_id"] as string, channel: r["channel"] as Channel, status: r["status"] as PublicationRow["status"],
  packageSha256: (r["package_sha256"] as string).trim(), packageBytes: Number(r["package_bytes"]), fileCount: Number(r["file_count"]), url: (r["url"] as string | null) ?? null,
  expiresAt: iso(r["expires_at"]), createdAt: iso(r["created_at"]), deactivatedAt: isoOrNull(r["deactivated_at"]), deactivateReason: (r["deactivate_reason"] as string | null) ?? null,
});

export class PublisherRepository {
  constructor(protected readonly db: SqlClient) {}

  async loadBuild(buildId: string): Promise<LoadedBuild | null> {
    if (!/^[0-9a-f-]{36}$/i.test(buildId)) return null;
    const r = (await this.db.query<BuildSql>(
      `select b.id, b.business_id, b.version, b.verdict, b.partial, b.review_status, b.reviewed_by, b.preview_key, b.files, b.validation, b.content_hash, b.template_slug,
              b.builder_version, b.created_at, b.config, b.site_config_id, c.status as cstatus, c.expires_at as cexp,
              (select max(x.version) from agency.site_builds x where x.business_id = b.business_id) as latest,
              exists (select 1 from agency.jobs j where j.business_id = b.business_id and j.step = 'build_demo' and j.status in ('queued', 'running')) as building,
              bs.name as bname, bs.status as bstatus, bs.sector as bsector
         from agency.site_builds b join agency.site_configs c on c.id = b.site_config_id join agency.businesses bs on bs.id = b.business_id where b.id = $1`, [buildId])).rows[0];
    if (!r) return null;
    const siteName = (typeof r.config?.identity?.name?.text === "string" && r.config.identity.name.text.trim() !== "" ? r.config.identity.name.text : r.bname).slice(0, 120);
    return {
      business: { id: r.business_id, name: r.bname, status: r.bstatus, sector: r.bsector },
      build: {
        id: r.id, version: r.version, verdict: r.verdict, partial: r.partial, reviewStatus: r.review_status, reviewedBy: r.reviewed_by, previewKey: r.preview_key, files: r.files ?? [],
        validationErrors: r.validation?.errors ?? [], shareVerdict: r.validation?.modes?.share?.verdict ?? null, contentHash: r.content_hash, templateSlug: r.template_slug,
        builderVersion: r.builder_version, createdAt: iso(r.created_at), siteName, siteConfigId: r.site_config_id,
      },
      isLatest: r.version === Number(r.latest), builderRunning: r.building, config: { status: r.cstatus, expiresAt: isoOrNull(r.cexp) },
    };
  }

  /** Autorisation ACTIVE (accordée, non révoquée) du périmètre demandé : la date d'expiration est vérifiée par les règles. */
  async activeShare(buildId: string, scope: ShareScope): Promise<ShareRow | null> {
    const r = (await this.db.query<Record<string, unknown>>("select * from agency.demo_shares where site_build_id = $1 and scope = $2 and status = 'authorized'", [buildId, scope])).rows[0];
    return r ? mapShare(r) : null;
  }

  async shares(buildId: string): Promise<ShareRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.demo_shares where site_build_id = $1 order by granted_at desc, id", [buildId])).rows.map(mapShare);
  }

  async publications(buildId: string): Promise<PublicationRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.demo_publications where site_build_id = $1 order by created_at desc, id", [buildId])).rows.map(mapPub);
  }

  async publication(id: string): Promise<PublicationRow | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const r = (await this.db.query<Record<string, unknown>>("select * from agency.demo_publications where id = $1", [id])).rows[0];
    return r ? mapPub(r) : null;
  }

  async events(buildId: string): Promise<EventRow[]> {
    return (await this.db.query<Record<string, unknown>>("select * from agency.demo_publication_events where site_build_id = $1 order by created_at, id", [buildId])).rows.map((r) => ({
      id: r["id"] as string, kind: r["kind"] as EventKind, actorKind: r["actor_kind"] as EventRow["actorKind"], actorId: (r["actor_id"] as string | null) ?? null,
      publicationId: (r["publication_id"] as string | null) ?? null, shareId: (r["share_id"] as string | null) ?? null, detail: (r["detail"] as Record<string, unknown>) ?? {}, createdAt: iso(r["created_at"]),
    }));
  }

  /** Consigne un événement d'agent ou du système (jamais un acte humain). */
  async logEvent(e: { kind: EventKind; businessId: string; buildId: string; publicationId?: string | null; shareId?: string | null; actor: "agent" | "system"; detail?: Record<string, unknown> }, db: SqlClient = this.db): Promise<void> {
    await db.query(
      "insert into agency.demo_publication_events (business_id, site_build_id, publication_id, share_id, kind, actor_kind, detail) values ($1, $2, $3, $4, $5, $6, $7::jsonb)",
      [e.businessId, e.buildId, e.publicationId ?? null, e.shareId ?? null, e.kind, e.actor, JSON.stringify(e.detail ?? {})],
    );
    await db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [`publisher.${e.kind}`, e.businessId, JSON.stringify({ buildId: e.buildId, publicationId: e.publicationId ?? null, ...(e.detail ?? {}) })]);
  }

  /**
   * Enregistre la publication (idempotent : même autorisation, même canal, même empreinte de paquet = même publication). La base refuse toute
   * publication hors autorisation active, hors validation humaine ou au-delà de l'expiration.
   */
  async createPublication(p: {
    businessId: string; buildId: string; shareId: string; channel: Channel; sha256: string; bytes: number; fileCount: number; url: string | null; jobId: string | null; expiresAt: string;
  }): Promise<{ id: string; created: boolean }> {
    return this.db.transaction(async (tx) => {
      if (p.jobId) {
        const dup = (await tx.query<{ id: string }>("select id from agency.demo_publications where job_id = $1", [p.jobId])).rows[0];
        if (dup) return { id: dup.id, created: false };
      }
      const ins = await tx.query<{ id: string }>(
        `insert into agency.demo_publications (site_build_id, business_id, share_id, channel, package_sha256, package_bytes, file_count, url, job_id, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict (share_id, channel, package_sha256) do nothing returning id`,
        [p.buildId, p.businessId, p.shareId, p.channel, p.sha256, p.bytes, p.fileCount, p.url, p.jobId, p.expiresAt],
      );
      const id = ins.rows[0]?.id;
      if (!id) {
        const again = (await tx.query<{ id: string }>("select id from agency.demo_publications where share_id = $1 and channel = $2 and package_sha256 = $3", [p.shareId, p.channel, p.sha256])).rows[0]!;
        return { id: again.id, created: false };
      }
      await this.logEvent({ kind: "publication_created", businessId: p.businessId, buildId: p.buildId, publicationId: id, shareId: p.shareId, actor: "agent", detail: { channel: p.channel, sha256: p.sha256, bytes: p.bytes, files: p.fileCount, expiresAt: p.expiresAt } }, tx);
      return { id, created: true };
    });
  }

  /** Expiration : toute publication active dont l'échéance est passée devient « expirée » (la base refuse d'expirer avant l'heure). */
  async expireDue(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const due = (await tx.query<{ id: string; site_build_id: string; business_id: string; share_id: string }>(
        "select id, site_build_id, business_id, share_id from agency.demo_publications where status = 'active' and expires_at <= now() for update")).rows;
      for (const d of due) {
        await tx.query("update agency.demo_publications set status = 'expired' where id = $1 and status = 'active'", [d.id]);
        await this.logEvent({ kind: "publication_expired", businessId: d.business_id, buildId: d.site_build_id, publicationId: d.id, shareId: d.share_id, actor: "system" }, tx);
      }
      return due.length;
    });
  }
}

export type AdminResult = { ok: true; id?: string } | { ok: false; reason: string };

/** Actes HUMAINS. À utiliser UNIQUEMENT avec le client du rôle `app_admin` et une identité d'humain déclarée : la base refuse tout autre appelant. */
export class PublisherAdminRepository extends PublisherRepository {
  constructor(db: SqlClient, private readonly adminUserId: string) {
    super(db);
  }

  private async humanEvent(db: SqlClient, e: { kind: EventKind; businessId: string; buildId: string; publicationId?: string | null; shareId?: string | null; detail?: Record<string, unknown> }): Promise<void> {
    await db.query(
      "insert into agency.demo_publication_events (business_id, site_build_id, publication_id, share_id, kind, actor_kind, actor_id, detail) values ($1, $2, $3, $4, $5, 'human', $6, $7::jsonb)",
      [e.businessId, e.buildId, e.publicationId ?? null, e.shareId ?? null, e.kind, this.adminUserId, JSON.stringify(e.detail ?? {})],
    );
    await db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [`publisher.${e.kind}`, e.businessId, JSON.stringify({ buildId: e.buildId, by: this.adminUserId, ...(e.detail ?? {}) })]);
  }

  /** Autorisation de partage : acte distinct de la validation, qui doit PRÉCÉDER (version validée, vérifiée, dernière). */
  async grantShare(buildId: string, o: { scope: ShareScope; days: number; note: string | null }): Promise<AdminResult> {
    if (!/^[0-9a-f-]{36}$/i.test(buildId)) return { ok: false, reason: "Identifiant invalide." };
    const days = Math.max(1, Math.min(30, Math.floor(o.days)));
    const note = o.note ? o.note.trim().slice(0, 1000) || null : null;
    try {
      return await this.db.transaction(async (tx) => {
        const b = (await tx.query<{ id: string; business_id: string; version: number; verdict: string; review_status: string }>("select id, business_id, version, verdict, review_status from agency.site_builds where id = $1 for update", [buildId])).rows[0];
        if (!b) return { ok: false as const, reason: "Version introuvable." };
        if (b.review_status !== "validated") return { ok: false as const, reason: "Aucun partage avant la validation humaine de cette version : validez-la d'abord dans le Builder." };
        if (b.verdict !== "passed" && b.verdict !== "passed_with_warnings") return { ok: false as const, reason: "Une version dont la vérification n'a pas réussi ne peut pas être partagée." };
        const latest = Number((await tx.query<{ v: string }>("select max(version) v from agency.site_builds where business_id = $1", [b.business_id])).rows[0]!.v);
        if (b.version !== latest) return { ok: false as const, reason: "Seule la dernière version peut être partagée." };
        const active = (await tx.query<{ id: string }>("select id from agency.demo_shares where site_build_id = $1 and scope = $2 and status = 'authorized' and expires_at > now()", [buildId, o.scope])).rows[0];
        if (active) return { ok: false as const, reason: "Une autorisation active existe déjà pour cette version : révoquez-la avant d'en accorder une nouvelle." };
        await tx.query("update agency.demo_shares set status = 'revoked', revoked_by = $2, revoked_at = now(), revoke_reason = 'Autorisation expirée, remplacée par une nouvelle' where site_build_id = $1 and scope = $3 and status = 'authorized' and expires_at <= now()", [buildId, this.adminUserId, o.scope]);
        const ins = await tx.query<{ id: string; expires_at: unknown }>(
          "insert into agency.demo_shares (site_build_id, business_id, scope, granted_by, note, expires_at) values ($1, $2, $3, $4, $5, now() + make_interval(days => $6::int)) returning id, expires_at",
          [buildId, b.business_id, o.scope, this.adminUserId, note, days],
        );
        const share = ins.rows[0]!;
        await this.humanEvent(tx, { kind: "share_authorized", businessId: b.business_id, buildId, shareId: share.id, detail: { scope: o.scope, days, expiresAt: iso(share.expires_at), note } });
        return { ok: true as const, id: share.id };
      });
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  /** Révocation d'une autorisation : les publications qu'elle couvrait sont désactivées dans la même transaction. */
  async revokeShare(shareId: string, reason: string | null): Promise<AdminResult> {
    if (!/^[0-9a-f-]{36}$/i.test(shareId)) return { ok: false, reason: "Identifiant invalide." };
    const why = reason?.trim().slice(0, 1000) || null;
    try {
      return await this.db.transaction(async (tx) => {
        const s = (await tx.query<{ id: string; site_build_id: string; business_id: string; status: string }>("select id, site_build_id, business_id, status from agency.demo_shares where id = $1 for update", [shareId])).rows[0];
        if (!s) return { ok: false as const, reason: "Autorisation introuvable." };
        if (s.status === "revoked") return { ok: false as const, reason: "Cette autorisation est déjà révoquée." };
        await this.deactivateFor(tx, "share_id", shareId, s.business_id, s.site_build_id, why ?? "Autorisation de partage révoquée");
        await tx.query("update agency.demo_shares set status = 'revoked', revoked_by = $2, revoked_at = now(), revoke_reason = $3 where id = $1", [shareId, this.adminUserId, why]);
        await this.humanEvent(tx, { kind: "share_revoked", businessId: s.business_id, buildId: s.site_build_id, shareId, detail: { reason: why } });
        return { ok: true as const };
      });
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  private async deactivateFor(tx: SqlClient, col: "share_id" | "site_build_id" | "id", value: string, businessId: string, buildId: string, reason: string): Promise<number> {
    const rows = (await tx.query<{ id: string; share_id: string }>(`select id, share_id from agency.demo_publications where ${col} = $1 and status = 'active' for update`, [value])).rows;
    for (const p of rows) {
      await tx.query("update agency.demo_publications set status = 'deactivated', deactivated_by = $2, deactivated_at = now(), deactivate_reason = $3 where id = $1", [p.id, this.adminUserId, reason]);
      await this.humanEvent(tx, { kind: "publication_deactivated", businessId, buildId, publicationId: p.id, shareId: p.share_id, detail: { reason } });
    }
    return rows.length;
  }

  /** Désactivation d'une publication seule (l'autorisation de partage reste en vigueur). */
  async deactivatePublication(publicationId: string, reason: string | null): Promise<AdminResult> {
    const why = reason?.trim().slice(0, 1000) || "Désactivée par un humain";
    try {
      return await this.db.transaction(async (tx) => {
        const p = (await tx.query<{ id: string; business_id: string; site_build_id: string; status: string }>("select id, business_id, site_build_id, status from agency.demo_publications where id = $1 for update", [publicationId])).rows[0];
        if (!p) return { ok: false as const, reason: "Publication introuvable." };
        if (p.status !== "active") return { ok: false as const, reason: "Cette publication n'est plus active." };
        await this.deactivateFor(tx, "id", publicationId, p.business_id, p.site_build_id, why);
        return { ok: true as const };
      });
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  /** Désactivation de la démonstration : toutes ses publications actives sont désactivées ET ses autorisations révoquées (un nouveau partage exigera une nouvelle autorisation). */
  async deactivateDemo(buildId: string, reason: string | null): Promise<AdminResult> {
    const why = reason?.trim().slice(0, 1000) || "Démonstration désactivée par un humain";
    if (!/^[0-9a-f-]{36}$/i.test(buildId)) return { ok: false, reason: "Identifiant invalide." };
    try {
      return await this.db.transaction(async (tx) => {
        const b = (await tx.query<{ id: string; business_id: string }>("select id, business_id from agency.site_builds where id = $1 for update", [buildId])).rows[0];
        if (!b) return { ok: false as const, reason: "Version introuvable." };
        const n = await this.deactivateFor(tx, "site_build_id", buildId, b.business_id, buildId, why);
        const shares = (await tx.query<{ id: string }>("select id from agency.demo_shares where site_build_id = $1 and status = 'authorized' for update", [buildId])).rows;
        for (const s of shares) {
          await tx.query("update agency.demo_shares set status = 'revoked', revoked_by = $2, revoked_at = now(), revoke_reason = $3 where id = $1", [s.id, this.adminUserId, why]);
          await this.humanEvent(tx, { kind: "share_revoked", businessId: b.business_id, buildId, shareId: s.id, detail: { reason: why } });
        }
        if (n === 0 && shares.length === 0) return { ok: false as const, reason: "Rien à désactiver : aucune publication active ni autorisation en vigueur." };
        return { ok: true as const };
      });
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
  }

  /** Journalise un téléchargement d'export (chaque export est consigné). */
  async recordDownload(p: PublicationRow, detail: Record<string, unknown> = {}): Promise<void> {
    const b = (await this.db.query<{ business_id: string }>("select business_id from agency.site_builds where id = $1", [p.buildId])).rows[0];
    if (!b) return;
    await this.humanEvent(this.db, { kind: "export_downloaded", businessId: b.business_id, buildId: p.buildId, publicationId: p.id, shareId: p.shareId, detail: { sha256: p.packageSha256, bytes: p.packageBytes, ...detail } });
  }
}
