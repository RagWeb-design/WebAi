import type { DemoStore } from "../website-builder/store";
import { buildPackage, PackageError } from "./package";
import type { PublisherRepository } from "./repository";
import { effectiveState, evaluateGates } from "./rules";

export type DownloadDecision =
  | { ok: true; zip: Buffer; filename: string; sha256: string; publicationId: string }
  | { ok: false; status: 403 | 404 | 409 | 410; reason: string };

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Décide si un ZIP peut être téléchargé MAINTENANT. Les conditions sont revérifiées à chaque téléchargement (une autorisation révoquée,
 * une publication désactivée ou expirée, une version devenue obsolète ou un fichier altéré bloquent immédiatement) ; le paquet est reconstruit
 * depuis le stockage et doit avoir EXACTEMENT l'empreinte enregistrée à la publication.
 */
export async function decideDownload(repo: PublisherRepository, store: DemoStore, buildId: string, publicationId: string, now: Date = new Date()): Promise<DownloadDecision> {
  if (!UUID.test(buildId) || !UUID.test(publicationId)) return { ok: false, status: 404, reason: "Introuvable." };
  const pub = await repo.publication(publicationId);
  if (!pub || pub.buildId !== buildId || pub.channel !== "zip") return { ok: false, status: 404, reason: "Export introuvable." };
  const loaded = await repo.loadBuild(buildId);
  if (!loaded) return { ok: false, status: 404, reason: "Version introuvable." };
  const state = effectiveState(pub, { isLatest: loaded.isLatest, now });
  if (state === "deactivated") return { ok: false, status: 410, reason: "Cet export a été désactivé." };
  if (state === "expired") return { ok: false, status: 410, reason: "Cet export a expiré." };
  if (state === "superseded") return { ok: false, status: 409, reason: "Une version plus récente existe : cet export est obsolète." };
  const share = await repo.activeShare(buildId, "zip_export");
  if (!share || share.id !== pub.shareId) return { ok: false, status: 403, reason: "L'autorisation de partage qui couvrait cet export n'est plus en vigueur." };
  const gates = evaluateGates({
    channel: "zip", now, prospectStatus: loaded.business.status,
    build: {
      verdict: loaded.build.verdict, reviewStatus: loaded.build.reviewStatus, reviewedBy: loaded.build.reviewedBy, isLatest: loaded.isLatest, validationErrors: loaded.build.validationErrors,
      shareVerdict: loaded.build.shareVerdict, hasShareFiles: loaded.build.files.some((f) => f.mode === "share" && f.path === "index.html"),
    },
    builderRunning: false, config: loaded.config, share: { id: share.id, status: share.status, expiresAt: share.expiresAt }, hosting: { enabled: false, providerConfigured: false },
  });
  if (!gates.ok) return { ok: false, status: 403, reason: gates.refusals.map((r) => r.message).join(" ") };
  try {
    const pkg = await buildPackage(loaded.build, pub.expiresAt, store);
    if (pkg.sha256 !== pub.packageSha256) return { ok: false, status: 409, reason: "Le contenu ne correspond plus à l'export enregistré : régénérez l'export." };
    return { ok: true, zip: pkg.zip, filename: `${pkg.rootDir}.zip`, sha256: pkg.sha256, publicationId: pub.id };
  } catch (e) {
    if (e instanceof PackageError) return { ok: false, status: 409, reason: e.message };
    throw e;
  }
}
