import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPgClient } from "@/db/pg";
import { asRole } from "@/db/role-client";

/**
 * État de la file, en LECTURE SEULE (rôle app_prospecting) : à lancer sur le serveur du worker.
 *   docker compose -f deploy/worker/docker-compose.yml exec worker npx tsx scripts/worker-status.ts
 * Code de sortie : 0 file saine ; 1 attention (tâches en attente depuis trop longtemps, ou baux expirés) ; 2 erreur de connexion.
 * N'affiche ni secret ni contenu de tâche.
 */
async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL n'est pas configurée.");
  const caFile = resolve(process.cwd(), process.env.DATABASE_SSL_CA_FILE ?? "docs/certs/supabase-root-2021-ca.pem");
  const caPem = process.env.DATABASE_SSL_CA?.replace(/\\n/g, "\n") ?? (existsSync(caFile) ? readFileSync(caFile, "utf8") : undefined);
  const pg = createPgClient({ connectionString: url, caPem, disableTls: process.env.DATABASE_SSL === "disable" });
  const db = asRole(Object.assign(pg.scoped("app_prospecting"), { scoped: pg.scoped }), "app_prospecting");
  try {
    const byState = (await db.query<{ step: string; status: string; n: number }>("select step, status, count(*)::int n from agency.jobs group by 1, 2 order by 1, 2")).rows;
    const waiting = (await db.query<{ n: number; oldest_min: number | null }>(
      "select count(*)::int n, round(extract(epoch from (now() - min(available_at))) / 60)::int oldest_min from agency.jobs where status = 'queued' and available_at <= now()")).rows[0]!;
    const expired = (await db.query<{ n: number }>("select count(*)::int n from agency.jobs where status = 'running' and lease_until < now()")).rows[0]!.n;
    const last = (await db.query<{ at: string | null }>("select max(updated_at)::text at from agency.jobs where status = 'done'")).rows[0]!.at;
    console.log("Tâches par étape et état :");
    for (const r of byState) console.log(`  ${r.step.padEnd(16)} ${r.status.padEnd(12)} ${r.n}`);
    console.log(`Prêtes à traiter : ${waiting.n}${waiting.oldest_min !== null ? ` (la plus ancienne attend depuis ${waiting.oldest_min} min)` : ""}`);
    console.log(`Baux expirés (worker interrompu, reprise à la prochaine passe) : ${expired}`);
    console.log(`Dernière tâche terminée : ${last ?? "aucune"}`);
    const attention = expired > 0 || (waiting.oldest_min ?? 0) > 30;
    console.log(attention ? "ATTENTION : la file n'avance pas normalement." : "File saine.");
    return attention ? 1 : 0;
  } finally {
    await pg.close();
  }
}
main().then((c) => process.exit(c), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
