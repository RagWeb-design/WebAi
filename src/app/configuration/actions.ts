"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { loadIntegrationsConfig } from "@/integrations/config";
import { testHunterConnection, testLlmConnection } from "@/integrations/diagnostics";
import { LLM_REQUESTS } from "@/integrations/llm/interpreter";
import { EventsQuotaLedger, QuotaGuard } from "@/integrations/quota";
import { quotaRules } from "@/integrations/rules";

/**
 * « Tester la connexion » : action humaine (page protégée par la porte d'accès). Valide qu'une clé posée dans Vercel fonctionne, sans jamais l'afficher.
 * Délai de 15 s entre deux tests ; le test Groq compte pour 1 requête dans le plafond quotidien (prudence) ; le test Hunter est gratuit.
 */
const COOLDOWN_S = 15;

export async function testConnection(formData: FormData): Promise<void> {
  const svc = z.enum(["groq", "hunter"]).safeParse(formData.get("service"));
  if (!svc.success) redirect("/configuration?error=Demande%20invalide.");
  const service = svc.data!;
  let out: { ok: string } | { error: string };
  try {
    const cfg = loadIntegrationsConfig(process.env);
    const { db } = await getAppDb();
    const reader = asRole(db, "app_prospecting");
    const recent = Number((await reader.query<{ n: number }>("select count(*)::int n from agency.events where type = 'diagnostic.connection_test' and data->>'service' = $1 and at > now() - ($2::int * interval '1 second')", [service, COOLDOWN_S])).rows[0]!.n);
    if (recent > 0) throw new Error(`Un test vient d'être lancé : patientez ${COOLDOWN_S} secondes.`);
    await reader.query("select agency.log_event('diagnostic.connection_test', null, $1::jsonb)", [JSON.stringify({ service })]);
    if (service === "groq") {
      if (cfg.llm.apiKey) await new QuotaGuard(new EventsQuotaLedger(reader), quotaRules(cfg, 20)).reserve(LLM_REQUESTS, 1);
      const r = await testLlmConnection(cfg.llm);
      out = r.ok
        ? { ok: `Connexion Groq valide. Modèles disponibles avec votre clé : ${r.models.join(", ").slice(0, 700) || "aucun"}. Choisissez-en un qui gère les appels d'outils, puis posez ASSISTANT_LLM_MODEL dans Vercel.` }
        : { error: r.error };
    } else {
      const r = await testHunterConnection(cfg.hunter);
      out = r.ok
        ? { ok: `Connexion Hunter valide : ${r.used} crédit(s) utilisé(s), ${r.available} disponible(s)${r.resetDate ? `, remise à zéro le ${r.resetDate}` : ""}. Aucun crédit consommé par ce test.` }
        : { error: r.error };
    }
  } catch (e) {
    out = { error: (e as Error).message.slice(0, 300) };
  }
  redirect(`/configuration?${new URLSearchParams(out).toString()}`);
}
