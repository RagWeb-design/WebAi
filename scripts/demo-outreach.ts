import { FixtureProvider } from "@/agents/prospector/fixture-provider";
import { runDiscovery } from "@/agents/prospector/prospector";
import { OutreachAdminRepository } from "@/agents/outreach/repository";
import { OutreachAgent } from "@/agents/outreach/agent";
import { hashInput } from "@/core/jobs";
import { getDevDb } from "@/db/dev";
import { asRole } from "@/db/role-client";
import { processNextJob } from "@/runners/worker";

/**
 * Démonstration HORS LIGNE de l'Outreach : aucun message envoyé, aucun compte connecté, aucun trafic externe, aucun service payant.
 *   npm run demo:outreach
 * Met en scène des prospects FICTIFS (audits fictifs) pour montrer les états du tableau de bord :
 *   Chez Soleil : message validé et déclaré « envoyé » par un humain, relance programmée  |  Hôtel Palmeraie : brouillons en attente de validation
 *   Cabinet Équilibre : refus enregistré (aucune relance)                                 |  Boutique Wax Élégance : audit, rien de préparé
 * Les validations et déclarations sont des actes HUMAINS : posés ici avec l'humain déclaré de la base locale, uniquement pour la démonstration.
 * Réservé à la base locale : à lancer serveur Next arrêté. Résultat visible dans /outreach.
 */
const SITES = [
  { from: "Clinique Exemple Santé", name: "Chez Soleil", domain: "chez-soleil.exemple-fictif.test" },
  { from: "Hôtel Exemple Kaloum", name: "Hôtel Palmeraie", domain: "hotel-palmeraie.exemple-fictif.test" },
  { from: "Garage Exemple Auto Plus", name: "Cabinet Équilibre", domain: "cabinet-equilibre.exemple-fictif.test" },
  { from: "Boutique Exemple Mode", name: "Boutique Wax Élégance", domain: "wax-elegance.exemple-fictif.test" },
];
const FINDINGS = [
  { id: "mobile.viewport", category: "mobile", severity: "critical", confidence: "high", title: "Site non adapté au téléphone", evidence: "La page n'indique pas de largeur d'affichage mobile.", recommendation: "Ajouter la balise viewport." },
  { id: "seo.meta_description", category: "seo", severity: "major", confidence: "high", title: "Description de la page absente", evidence: "Aucune description n'est déclarée pour la page d'accueil.", recommendation: "Rédiger une description." },
  { id: "trust.legal", category: "trust", severity: "minor", confidence: "medium", title: "Mentions légales introuvables", evidence: "Aucun lien vers des mentions légales.", recommendation: "Ajouter une page." },
];

async function main(): Promise<void> {
  const { db, adminUserId } = await getDevDb();
  const prospecting = asRole(db, "app_prospecting");
  await runDiscovery({ db: prospecting, provider: new FixtureProvider(), maxResultsCap: 40 }, { sector: "any", city: "Conakry", limit: 40, trigger: "manual" });
  const ids: Record<string, string> = {};
  let n = 0;
  for (const s of SITES) {
    const r = await db.query<{ id: string }>(
      "update agency.businesses set name = $2, normalized_name = lower($2), website_url = $3, website_domain = $4, phone_e164 = $5, source = 'manual', source_id = source_id || '-outreach' where name = $1 returning id",
      [s.from, s.name, `https://${s.domain}/`, s.domain, `+22461100${String(1100 + ++n)}`]);
    if (!r.rows[0]) continue;
    const id = r.rows[0].id;
    ids[s.name] = id;
    await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'whatsapp', (select phone_e164 from agency.businesses where id = $1)) on conflict do nothing", [id]);
    await db.query("insert into agency.contacts (business_id, channel, value) values ($1, 'email', $2) on conflict do nothing", [id, `contact@${s.domain}`]);
    await db.query(
      `insert into agency.audits (business_id, url, tech, problems, obsolescence_score, rubric_version, classification, commercial_priority, overall_score, category_scores, confidence)
       values ($1, $2, '{}'::jsonb, $3::jsonb, 48, 'demo', 'NEEDS_IMPROVEMENT', 'medium', 52, '{}'::jsonb, 'medium')`, [id, `https://${s.domain}/`, JSON.stringify(FINDINGS)]);
  }
  const sender = { agencyName: "Atelier Web (démonstration)", senderName: "Awa (démonstration)" };
  const agent = new OutreachAgent({ db: prospecting, sender });
  const human = new OutreachAdminRepository(asRole(db, "app_admin", { adminUserId }), adminUserId, sender);
  const draft = async (name: string, payload: Record<string, unknown> = {}) => {
    const p = { businessId: ids[name], intent: "first_approach", ...payload };
    await db.query("select agency.enqueue_job('draft_outreach', $1::uuid, null, $2::jsonb, $3, $4)", [ids[name], JSON.stringify(p), `demo-outreach-${name}-${JSON.stringify(payload)}`, hashInput(p)]);
    const r = await processNextJob({ db: prospecting, handlers: { draft_outreach: agent }, allowedSteps: ["draft_outreach"], workerId: "demo" });
    process.stdout.write(`${name} : ${r?.outcome}${r?.error ? ` (${r.error})` : ""}\n`);
  };
  for (const name of ["Chez Soleil", "Hôtel Palmeraie", "Cabinet Équilibre"]) if (ids[name]) await draft(name);
  const msg = async (name: string, channel: string, variant: string) => (await db.query<{ id: string }>("select id from agency.outreach_messages where business_id = $1 and channel = $2 and variant = $3 and status = 'pending_validation'", [ids[name], channel, variant])).rows[0]?.id;
  const w = await msg("Chez Soleil", "whatsapp", "short");
  if (w) {
    process.stdout.write(`validation humaine : ${JSON.stringify(await human.validateMessage(w, "Démonstration"))}\n`);
    process.stdout.write(`envoi déclaré : ${JSON.stringify(await human.markSent(w, "Envoyé par l'humain (mise en scène)"))}\n`);
  }
  const c = await msg("Cabinet Équilibre", "whatsapp", "short");
  if (c) { await human.validateMessage(c, null); await human.markSent(c, null); }
  if (ids["Cabinet Équilibre"]) process.stdout.write(`refus : ${JSON.stringify(await human.decide(ids["Cabinet Équilibre"], "refused", "A répondu non (mise en scène)"))}\n`);
  const rows = await db.query("select b.name, p.status, (select count(*) from agency.outreach_messages m where m.business_id = b.id and m.status = 'pending_validation') as en_attente, (select count(*) from agency.outreach_followups f where f.business_id = b.id and f.status = 'scheduled') as relances from agency.businesses b left join agency.outreach_prospects p on p.business_id = b.id where b.name in ('Chez Soleil', 'Hôtel Palmeraie', 'Cabinet Équilibre', 'Boutique Wax Élégance') order by b.name");
  console.log(JSON.stringify(rows.rows, null, 1));
  await db.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
