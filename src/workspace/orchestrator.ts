import { moneyByCurrency } from "@/app/sales/ui";
import { SalesRepository } from "@/agents/sales-manager/repository";
import { getStats as outreachStats } from "@/app/outreach/data";
import { loadJobs, loadLane, loadRecentProspects } from "@/app/home-data";
import { AGENTS } from "@/agents";
import { SECTORS, SECTOR_LABEL_FR } from "@/agents/prospector/classify";
import type { ProspectingEnv } from "@/core/env";
import { hashInput, type JobStep } from "@/core/jobs";
import type { SqlClient } from "@/db/sql";
import { processNextJob, type Handlers } from "@/runners/worker";
import { QUOTA_MARKER } from "@/integrations/quota";
import { countTestProspects, loadCandidates, loadWhatsAppProspects, type Candidate } from "./data";
import { planEmailCampaign, EXCLUSION_LABEL, DEFAULT_DAILY_LIMIT } from "./email-plan";
import { interpret, type InterpretContext, type Intent, type Interpretation } from "./intents";
import { ACTION_CLASS, CLASS_LABEL, classOf, planNeedsConfirmation, type ActionClass } from "./policy";
import type { AssistantReply, ResultCard, StepResult } from "./types";
import { WA_STATUS_LABEL, WA_STATUSES } from "./contact-status";
import { toInternationalPhone } from "./whatsapp";
import { ZONE_LABEL, channelForCountry, type ZoneSelection } from "./zones";

/**
 * Orchestrateur central du Workspace. Il COMMANDE les agents existants : il n'en réimplémente aucun.
 * Chaque opération est une vraie tâche de la file `agency.jobs` (même file, mêmes agents, mêmes garde-fous que les boutons des modules),
 * suivie par son identifiant, et protégée contre la double exécution : une demande (`requestId`) ne s'exécute qu'UNE fois.
 * L'orchestrateur n'affirme jamais qu'une opération a eu lieu si elle n'a pas eu lieu.
 */

export interface OrchestratorDeps {
  /** Client de base de données du rôle `app_prospecting` (lecture et tâches de prospection). */
  db: SqlClient;
  env: Pick<ProspectingEnv, "PROSPECTOR_PROVIDER">;
  handlers: Handlers;
  allowedSteps: JobStep[];
  now?: () => Date;
}

export interface AssistantRequest {
  requestId: string;
  text: string;
  zone: ZoneSelection;
  /** Pays choisi dans le panneau (facultatif) : sert de pays par défaut quand la demande n'en cite pas. */
  country?: { code: string; name: string } | null;
  /** Prospect en contexte (« ce prospect »), s'il y en a un. */
  contextBusinessId?: string | null;
  /** L'utilisateur a explicitement confirmé les actions sensibles du plan. */
  confirmed?: boolean;
}

export const MAX_DISCOVER = 200;
export const MAX_AUDITS_PER_REQUEST = 5;
export const MAX_DRAFTS_PER_REQUEST = 25;
const MAX_CLAIMS = 30;
const IDEMPOTENCE_WINDOW_MIN = 15;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const step = (kind: Intent["kind"], p: Partial<StepResult> & Pick<StepResult, "status" | "title" | "summary">, ctx: { paid: boolean }): StepResult => ({
  kind, actionClass: classOf({ kind }, { paidProvider: ctx.paid }), cards: [], jobIds: [], businessIds: [], ...p,
});

export const HELP_TEXT = "Je comprends des demandes en français, par exemple : « Trouve 50 restaurants à Conakry », « Analyse les nouveaux prospects », « Prépare les messages WhatsApp des 20 meilleurs prospects », « Montre-moi les résultats de mes campagnes », « Crée un site Internet pour ce prospect », « Affiche mes ventes du mois ». Je lance les vraies tâches de WebAI ; les actions sensibles (envoi, dépense) demandent votre confirmation.";

const log = (db: SqlClient, type: string, data: Record<string, unknown>, businessId: string | null = null) =>
  db.query("select agency.log_event($1, $2::uuid, $3::jsonb)", [type, businessId, JSON.stringify(data)]);

/** Met une tâche en file puis la traite jusqu'à ce qu'elle soit terminée (ou jusqu'à épuisement des essais). Renvoie l'état final lu en base. */
async function runJob(deps: OrchestratorDeps, jobStep: JobStep, businessId: string | null, payload: Record<string, unknown>, key: string) {
  const enq = await deps.db.query<{ id: string | null }>("select agency.enqueue_job($1, $2::uuid, null, $3::jsonb, $4, $5) as id", [jobStep, businessId, JSON.stringify(payload), key, hashInput({ key })]);
  const jobId = enq.rows[0]?.id ?? null;
  if (!jobId) return { jobId: null, status: "duplicate" as const, error: "Cette opération a déjà été mise en file : elle n'est pas relancée." };
  const handler = deps.handlers[jobStep];
  if (!handler) return { jobId, status: "no_handler" as const, error: `Aucun agent n'est branché sur l'étape « ${jobStep} ».` };
  for (let i = 0; i < MAX_CLAIMS; i++) {
    const cur = (await deps.db.query<{ status: string }>("select status from agency.jobs where id = $1", [jobId])).rows[0]?.status;
    if (cur && cur !== "queued" && cur !== "running") break;
    const r = await processNextJob({ db: deps.db, handlers: { [jobStep]: handler }, allowedSteps: deps.allowedSteps, workerId: "assistant" });
    if (!r) break;
  }
  const row = (await deps.db.query<{ status: string; last_error: string | null }>("select status, last_error from agency.jobs where id = $1", [jobId])).rows[0];
  return { jobId, status: (row?.status ?? "unknown") as string, error: row?.last_error ?? null };
}

const now = (deps: OrchestratorDeps) => deps.now?.() ?? new Date();
const dbNow = async (db: SqlClient) => (await db.query<{ t: string }>("select now() as t")).rows[0]!.t;

// ---------- étapes ----------

async function findProspects(deps: OrchestratorDeps, i: Intent, req: AssistantRequest, idx: number, paid: boolean): Promise<StepResult> {
  const p = i.params;
  const title = "Recherche d'entreprises";
  if (p.unsupportedSector) return step(i.kind, { status: "blocked", title, summary: `Prospector ne recherche pas le secteur « ${p.unsupportedSector} ». Secteurs pris en charge : ${SECTORS.filter((s) => s !== "unknown").map((s) => SECTOR_LABEL_FR[s]).join(", ")}. Reformulez avec l'un d'eux, ou dites « entreprises » pour ne filtrer aucun secteur.` }, { paid });
  if (!p.city) return step(i.kind, { status: "needs_input", title, summary: "Dans quelle ville ? Prospector recherche par ville (par exemple : « Trouve 50 restaurants à Conakry »). Rien n'a été lancé." }, { paid });
  const zoneOnly = !p.country && p.zone && p.zone !== "africa" && p.zone !== "all";
  if (zoneOnly) return step(i.kind, { status: "needs_input", title, summary: `Précisez le pays de ${p.city} (par exemple « ${p.city}, France ») : la zone « ${ZONE_LABEL[p.zone!]} » ne suffit pas à rechercher une ville. Rien n'a été lancé.` }, { paid });
  const limit = Math.max(1, Math.min(MAX_DISCOVER, p.count ?? 20));
  const countryCode = p.country?.code ?? "GN";
  const sector = p.sector ?? "any";
  const t0 = await dbNow(deps.db);
  const out = await runJob(deps, "discover", null, { sector, city: p.city, countryCode, limit, trigger: "manual" }, `assistant-${req.requestId}-${idx}`);
  const fixture = deps.env.PROSPECTOR_PROVIDER === "fixture";
  const osm = deps.env.PROSPECTOR_PROVIDER === "openstreetmap";
  if (out.status !== "done") return step(i.kind, { status: out.status === "duplicate" ? "skipped" : out.error?.includes(QUOTA_MARKER) ? "blocked" : "failed", title, summary: `La recherche n'a pas abouti : ${out.error ?? `état « ${out.status} »`}.`, jobIds: out.jobId ? [out.jobId] : [] }, { paid });
  const created = (await deps.db.query<{ id: string; name: string; city: string | null }>(
    `select b.id, b.name, b.city from agency.events e join agency.businesses b on b.id = e.business_id
      where e.type = 'prospector.business_created' and e.at >= $1::timestamptz order by e.at, e.id`, [t0])).rows;
  const counters = (await deps.db.query<{ counters: Record<string, number> }>("select counters from agency.runs where started_at >= $1::timestamptz order by started_at desc limit 1", [t0])).rows[0]?.counters ?? {};
  const cards: ResultCard[] = [{ type: "metrics", title: "Résultat de la recherche", items: [
    { label: "Trouvées", value: String(counters["found"] ?? created.length) }, { label: "Nouveaux prospects", value: String(created.length) },
    { label: "Doublons ignorés", value: String(counters["duplicates"] ?? 0) }, { label: "Exclus", value: String(counters["suppressed"] ?? 0) },
  ] }];
  if (created.length > 0) cards.push({ type: "list", title: "Nouveaux prospects", rows: created.slice(0, 8).map((c) => ({ title: c.name, subtitle: c.city ?? "ville inconnue", href: "/prospector" })), ...(created.length > 8 ? { more: `et ${created.length - 8} autre(s) dans Prospector` } : {}) });
  if (fixture) cards.push({ type: "notice", tone: "warn", text: "Source : DONNÉES DE TEST FICTIVES. Aucune source réelle n'est activée : ces entreprises ne sont pas réelles et le nombre demandé n'est pas garanti." });
  if (osm) {
    cards.push({ type: "notice", tone: "info", text: "Source : OpenStreetMap (gratuit). © les contributeurs d'OpenStreetMap, licence ODbL. Les téléphones et sites web sont souvent absents ; le nombre demandé n'est pas garanti." });
    const cached = Number((await deps.db.query<{ n: number }>("select count(*)::int n from agency.events where type = 'prospector.query_cached' and at >= $1::timestamptz", [t0])).rows[0]?.n ?? 0);
    if (cached > 0) cards.push({ type: "notice", tone: "info", text: "Cette recherche a déjà été faite récemment : aucune nouvelle requête n'a été envoyée à OpenStreetMap (cache) ; les entreprises trouvées sont déjà enregistrées dans Prospector." });
  }
  return step(i.kind, {
    status: "done", title, jobIds: out.jobId ? [out.jobId] : [], businessIds: created.map((c) => c.id), cards,
    summary: `${created.length} nouveau(x) prospect(s) enregistré(s) à ${p.city} (${p.country?.name ?? "Guinée, pays par défaut"})${(counters["duplicates"] ?? 0) > 0 ? `, ${counters["duplicates"]} doublon(s) ignoré(s)` : ""}.${fixture ? " Source : données de test fictives." : osm ? " Source : OpenStreetMap." : ""}`,
  }, { paid });
}

async function analyzeProspects(deps: OrchestratorDeps, i: Intent, paid: boolean): Promise<StepResult> {
  const title = "Analyse des sites";
  const pendingBefore = Number((await deps.db.query<{ n: number }>("select count(*)::int n from agency.jobs where step = 'audit' and status = 'queued'")).rows[0]!.n);
  if (pendingBefore === 0) return step(i.kind, { status: "done", title, summary: "Aucun site n'est en attente d'analyse : tous les prospects enregistrés ont déjà été audités.", cards: [{ type: "links", links: [{ label: "Voir les audits", href: "/auditor" }] }] }, { paid });
  const handler = deps.handlers["audit"];
  if (!handler) return step(i.kind, { status: "blocked", title, summary: "Aucun agent n'est branché sur l'étape d'audit." }, { paid });
  const t0 = await dbNow(deps.db);
  const tally = { done: 0, retry: 0, failed: 0 };
  const jobIds: string[] = [];
  for (let n = 0; n < Math.min(MAX_AUDITS_PER_REQUEST, pendingBefore); n++) {
    const r = await processNextJob({ db: deps.db, handlers: { audit: handler }, allowedSteps: deps.allowedSteps, workerId: "assistant" });
    if (!r) break;
    jobIds.push(r.jobId);
    if (r.outcome === "done") tally.done++; else if (r.outcome === "retry") tally.retry++; else tally.failed++;
  }
  const audits = (await deps.db.query<{ aid: string; bid: string; name: string; cls: string | null; score: number | null }>(
    `select a.id as aid, b.id as bid, b.name, a.classification as cls, a.overall_score as score from agency.audits a join agency.businesses b on b.id = a.business_id
      where a.fetched_at >= $1::timestamptz and a.classification is not null order by a.fetched_at`, [t0])).rows;
  const remaining = Math.max(0, pendingBefore - tally.done - tally.retry - tally.failed);
  const cards: ResultCard[] = [{ type: "metrics", title: "Analyses", items: [{ label: "Terminées", value: String(tally.done) }, { label: "À réessayer", value: String(tally.retry) }, { label: "En échec", value: String(tally.failed) }, { label: "Encore en attente", value: String(remaining) }] }];
  if (audits.length > 0) cards.push({ type: "list", title: "Rapports d'audit", rows: audits.map((a) => ({ title: a.name, subtitle: a.score === null ? "non notée" : `${a.score} / 100`, href: `/auditor/${a.aid}`, badge: a.cls ?? undefined })) });
  const status = tally.failed > 0 || tally.retry > 0 ? (tally.done > 0 ? "partial" : "failed") : remaining > 0 ? "partial" : "done";
  return step(i.kind, {
    status, title, cards, jobIds, businessIds: audits.map((a) => a.bid),
    summary: `${tally.done} analyse(s) terminée(s)${tally.retry ? `, ${tally.retry} à réessayer plus tard` : ""}${tally.failed ? `, ${tally.failed} en échec` : ""}.${remaining > 0 ? ` ${remaining} site(s) attendent encore : redemandez « Analyse les nouveaux prospects » pour continuer (${MAX_AUDITS_PER_REQUEST} par demande).` : ""}`,
  }, { paid });
}

async function draftsFor(deps: OrchestratorDeps, req: AssistantRequest, idx: number, channel: "whatsapp" | "email", list: Candidate[]) {
  const done: Candidate[] = [];
  const blocked: { c: Candidate; reason: string }[] = [];
  const jobIds: string[] = [];
  for (const c of list) {
    const out = await runJob(deps, "draft_outreach", c.businessId, { businessId: c.businessId, intent: "first_approach", channels: [channel] }, `assistant-${req.requestId}-${idx}-${channel}-${c.businessId}`);
    if (out.jobId) jobIds.push(out.jobId);
    if (out.status === "done") done.push(c); else blocked.push({ c, reason: out.error ?? `état « ${out.status} »` });
  }
  return { done, blocked, jobIds };
}

/** Candidats à un contact. Les données de TEST (source `fixture`) sont écartées : elles ne deviennent jamais des contacts réels. */
async function pickCandidates(deps: OrchestratorDeps, i: Intent, previousIds: readonly string[]): Promise<Candidate[]> {
  const scope = i.params.scope === "previous" && previousIds.length > 0 ? "ids" : i.params.scope === "new" ? "new" : "best";
  const all = await loadCandidates(deps.db, { scope, ids: previousIds, limit: 200 });
  return all.filter((c) => !c.isTest);
}

async function testDataNotice(deps: OrchestratorDeps): Promise<ResultCard[]> {
  const n = await countTestProspects(deps.db);
  return n > 0 ? [{ type: "notice", tone: "info", text: `${n} entreprise(s) proviennent de la source de test (données fictives) : elles sont exclues de toute préparation de contact et ne sont jamais traitées comme de vrais prospects.` }] : [];
}

async function prepareWhatsApp(deps: OrchestratorDeps, i: Intent, req: AssistantRequest, idx: number, prev: readonly string[], paid: boolean): Promise<StepResult> {
  const title = "Messages WhatsApp (mode Afrique)";
  const all = await pickCandidates(deps, i, prev);
  const africa = all.filter((c) => { const d = channelForCountry(c.countryCode); return d.kind === "channel" && d.channel === "whatsapp_manual" && !c.suppressed; });
  const withPhone = africa.filter((c) => toInternationalPhone(c.phone) !== null);
  const existing = new Set((await deps.db.query<{ business_id: string }>("select distinct business_id from agency.outreach_messages where channel = 'whatsapp' and status in ('pending_validation', 'validated', 'sent_manually')")).rows.map((r) => r.business_id));
  const todo = withPhone.filter((c) => !existing.has(c.businessId));
  const wanted = Math.max(1, Math.min(MAX_DRAFTS_PER_REQUEST, i.params.count ?? 20));
  const batch = todo.slice(0, wanted);
  const notAfrica = all.length - africa.length;
  const cards: ResultCard[] = [{ type: "links", links: [{ label: "Ouvrir la liste de prospection WhatsApp", href: "/outreach/whatsapp" }] }, ...(await testDataNotice(deps))];
  if (batch.length === 0) {
    return step(i.kind, { status: africa.length === 0 ? "blocked" : "done", title, cards, summary: africa.length === 0
      ? `Aucune entreprise d'Afrique à contacter par WhatsApp parmi ${all.length} prospect(s)${notAfrica > 0 ? ` (${notAfrica} relèvent du mode e-mail ou d'un pays à qualifier)` : ""}.`
      : `Rien à préparer : ${withPhone.length} entreprise(s) d'Afrique avec un numéro valide ont déjà un message${africa.length - withPhone.length > 0 ? `, et ${africa.length - withPhone.length} n'ont pas de numéro international valide` : ""}.` }, { paid });
  }
  const r = await draftsFor(deps, req, idx, "whatsapp", batch);
  cards.unshift({ type: "metrics", title: "Préparation WhatsApp", items: [
    { label: "Messages préparés", value: String(r.done.length) }, { label: "Refusés par Outreach", value: String(r.blocked.length) },
    { label: "Sans numéro valide", value: String(africa.length - withPhone.length) }, { label: "Hors Afrique (e-mail)", value: String(notAfrica) },
  ] });
  if (r.done.length > 0) {
    const holes = Number((await deps.db.query<{ n: number }>("select count(*)::int n from agency.outreach_messages where channel = 'whatsapp' and business_id = any($1::uuid[]) and body ~ '\\{\\{[^{}]+\\}\\}'", [r.done.map((c) => c.businessId)])).rows[0]!.n);
    if (holes > 0) cards.push({ type: "notice", tone: "warn", text: `${holes} message(s) contiennent encore des champs à compléter (par exemple {{VOTRE_NOM}}) : l'identité de l'expéditeur n'est pas configurée. Outreach refuse de valider un message à trous, et WebAI n'ouvre pas WhatsApp avec un message incomplet. Renseignez OUTREACH_SENDER_NAME et OUTREACH_AGENCY_NAME, ou modifiez chaque message dans Outreach.` });
  }
  if (r.blocked.length > 0) cards.push({ type: "list", title: "Non préparés (raison donnée par Outreach)", rows: r.blocked.slice(0, 6).map((b) => ({ title: b.c.name, subtitle: b.reason, tone: "warn" as const })) });
  return step(i.kind, {
    status: r.blocked.length === 0 ? "done" : r.done.length > 0 ? "partial" : "failed", title, cards, jobIds: r.jobIds, businessIds: r.done.map((c) => c.businessId),
    summary: `${r.done.length} message(s) WhatsApp préparé(s). Rien n'est envoyé : pour chaque entreprise, vous ouvrez WhatsApp, relisez le message puis l'envoyez vous-même.${r.blocked.length ? ` ${r.blocked.length} entreprise(s) refusée(s) par les règles d'Outreach.` : ""}${todo.length > batch.length ? ` ${todo.length - batch.length} autre(s) restent à préparer (${MAX_DRAFTS_PER_REQUEST} par demande).` : ""}`,
  }, { paid });
}

async function prepareEmail(deps: OrchestratorDeps, i: Intent, req: AssistantRequest, idx: number, prev: readonly string[], paid: boolean): Promise<StepResult> {
  const title = "Campagne e-mail (autres zones)";
  const all = await pickCandidates(deps, i, prev);
  const plan = planEmailCampaign(all.map((c) => ({ businessId: c.businessId, name: c.name, email: c.email, countryCode: c.countryCode, suppressed: c.suppressed })));
  const byReason = new Map<string, number>();
  for (const e of plan.excluded) byReason.set(EXCLUSION_LABEL[e.reason], (byReason.get(EXCLUSION_LABEL[e.reason]) ?? 0) + 1);
  const wanted = Math.max(1, Math.min(MAX_DRAFTS_PER_REQUEST, i.params.count ?? MAX_DRAFTS_PER_REQUEST));
  const emailOf = new Map(all.map((c) => [c.businessId, c]));
  const batch = plan.eligible.slice(0, wanted).map((e) => emailOf.get(e.businessId)!).filter(Boolean);
  const r = batch.length > 0 ? await draftsFor(deps, req, idx, "email", batch) : { done: [] as Candidate[], blocked: [] as { c: Candidate; reason: string }[], jobIds: [] as string[] };
  const cards: ResultCard[] = [{ type: "metrics", title: "Préparation de la campagne e-mail", items: [
    { label: "Éligibles", value: String(plan.eligible.length), note: `réparties sur ${plan.days} jour(s), ${plan.dailyLimit}/jour au plus` }, { label: "Exclus", value: String(plan.excluded.length) },
    { label: "Brouillons préparés", value: String(r.done.length) }, { label: "Refusés par Outreach", value: String(r.blocked.length) },
  ] }];
  cards.push(...(await testDataNotice(deps)));
  if (byReason.size > 0) cards.push({ type: "list", title: "Pourquoi certaines entreprises sont exclues", rows: [...byReason].map(([label, n]) => ({ title: label, badge: String(n), tone: "neutral" as const })) });
  cards.push({ type: "notice", tone: "warn", text: `La campagne n'est PAS créée et aucun e-mail ne partira : l'enregistrement des campagnes (activation explicite, historique, désabonnements) demande de nouvelles tables, et aucun fournisseur d'envoi d'e-mails n'est connecté. Les brouillons sont dans Outreach, à relire. Volume prévu à l'activation : ${DEFAULT_DAILY_LIMIT} e-mails par jour au plus.` });
  cards.push({ type: "links", links: [{ label: "Relire les brouillons dans Outreach", href: "/outreach" }] });
  return step(i.kind, {
    status: "partial", title, cards, jobIds: r.jobIds, businessIds: r.done.map((c) => c.businessId),
    summary: `${r.done.length} brouillon(s) d'e-mail préparé(s) sur ${plan.eligible.length} entreprise(s) éligible(s) (${plan.excluded.length} exclue(s)). La campagne elle-même n'est pas créée et aucun e-mail n'est envoyé (voir l'avertissement ci-dessous).`,
  }, { paid });
}

async function showCampaignResults(deps: OrchestratorDeps, i: Intent, paid: boolean): Promise<StepResult> {
  const s = await outreachStats(deps.db);
  const wa = await loadWhatsAppProspects(deps.db, { limit: 500, now: now(deps) });
  const counts = Object.fromEntries(WA_STATUSES.map((k) => [k, wa.filter((w) => w.status === k).length]));
  return step(i.kind, {
    status: "done", title: "Résultats des campagnes", summary: `${s.prepared} message(s) préparé(s), ${s.sent} envoyé(s) manuellement (déclarés par vous), ${s.replies} réponse(s). Aucune campagne e-mail n'est enregistrée.`,
    cards: [
      { type: "metrics", title: "Outreach (tous canaux)", items: [
        { label: "Prospects concernés", value: String(s.prospects) }, { label: "Messages préparés", value: String(s.prepared) }, { label: "À valider", value: String(s.pending) }, { label: "Validés", value: String(s.validated) },
        { label: "Envoyés manuellement", value: String(s.sent), note: "déclarés par vous" }, { label: "Réponses", value: String(s.replies) }, { label: "Intéressés", value: String(s.interested) }, { label: "Relances à traiter", value: String(s.followupsDue + s.followupsDrafted) },
      ] },
      { type: "metrics", title: "WhatsApp (Afrique)", items: WA_STATUSES.map((k) => ({ label: WA_STATUS_LABEL[k], value: String(counts[k] ?? 0) })) },
      { type: "notice", tone: "info", text: "E-mail : aucune campagne n'est enregistrée et aucun envoi n'a eu lieu. Les envois e-mail ne sont pas encore disponibles." },
      { type: "links", links: [{ label: "Liste de prospection WhatsApp", href: "/outreach/whatsapp" }, { label: "Module Outreach", href: "/outreach" }] },
    ],
  }, { paid });
}

async function showSales(deps: OrchestratorDeps, i: Intent, paid: boolean): Promise<StepResult> {
  const repo = new SalesRepository(deps.db);
  const [d, currencies] = await Promise.all([repo.dashboard(), repo.currencies()]);
  const period = i.params.period === "month" ? " Le suivi commercial ne distingue pas encore les mois : ces chiffres sont la situation actuelle, depuis le début." : "";
  return step(i.kind, {
    status: "done", title: "Ventes", summary: `${d.opportunitiesInProgress} opportunité(s) en cours, ${d.quotesAccepted} devis accepté(s), ventes gagnées ${d.salesWon} / perdues ${d.salesLost}.${period}`,
    cards: [
      { type: "metrics", title: "Suivi commercial", items: [
        { label: "Opportunités en cours", value: String(d.opportunitiesInProgress) }, { label: "Devis en attente", value: String(d.quotesAwaiting) }, { label: "Devis acceptés", value: String(d.quotesAccepted) },
        { label: "Ventes gagnées / perdues", value: `${d.salesWon} / ${d.salesLost}` }, { label: "Montant des opportunités", value: moneyByCurrency(d.opportunityAmount, currencies) }, { label: "Chiffre d'affaires encaissé", value: moneyByCurrency(d.revenueConfirmed, currencies), note: "paiements confirmés uniquement" },
      ] },
      { type: "links", links: [{ label: "Ouvrir Ventes", href: "/sales" }] },
    ],
  }, { paid });
}

async function showProspects(deps: OrchestratorDeps, i: Intent, paid: boolean): Promise<StepResult> {
  const [lane, recent] = await Promise.all([loadLane(deps.db), loadRecentProspects(deps.db, 6)]);
  return step(i.kind, {
    status: "done", title: "Prospects", summary: `${lane.total} prospect(s) enregistré(s).`,
    cards: [
      { type: "metrics", title: "Couloir du prospect", items: lane.steps.map((s) => ({ label: s.label, value: String(s.count) })) },
      { type: "list", title: "Derniers prospects", rows: recent.map((r) => ({ title: r.name, subtitle: r.city ?? "ville inconnue", href: r.auditId ? `/auditor/${r.auditId}` : "/prospector", badge: r.classification ?? "pas encore audité" })) },
      { type: "links", links: [{ label: "Tous les prospects", href: "/prospector" }] },
    ],
  }, { paid });
}

async function showTasks(deps: OrchestratorDeps, i: Intent, paid: boolean): Promise<StepResult> {
  const j = await loadJobs(deps.db);
  return step(i.kind, {
    status: "done", title: "Tâches en cours", summary: `${j.running} en cours, ${j.queued} en attente${j.needsAttention ? `, ${j.needsAttention} à examiner` : ""}.`,
    cards: [
      { type: "metrics", title: "File de tâches", items: [{ label: "En cours", value: String(j.running) }, { label: "En attente", value: String(j.queued) }, { label: "À examiner", value: String(j.needsAttention) }] },
      ...(j.active.length ? [{ type: "list" as const, title: "Tâches actives", rows: j.active.map((a) => ({ title: a.step, subtitle: a.business ?? undefined, badge: a.status })) }] : []),
      { type: "links", links: [{ label: "Suivi détaillé (Centre de contrôle)", href: "/command-center/tasks" }] },
    ],
  }, { paid });
}

async function showAgents(deps: OrchestratorDeps, i: Intent, paid: boolean): Promise<StepResult> {
  const j = await loadJobs(deps.db);
  return step(i.kind, {
    status: "done", title: "Agents", summary: `${AGENTS.length} agents. ${j.running} tâche(s) en cours, ${j.queued} en attente.`,
    cards: [{ type: "list", title: "Les agents", rows: AGENTS.map((a) => ({ title: `${a.number}. ${a.name}`, subtitle: a.summary, badge: a.status === "ready" ? "Prêt" : a.status === "in_progress" ? "En cours" : "Prévu" })) }, { type: "links", links: [{ label: "Statut détaillé", href: "/command-center/agents" }] }],
  }, { paid });
}

async function createSite(deps: OrchestratorDeps, i: Intent, req: AssistantRequest, idx: number, prev: readonly string[], paid: boolean): Promise<StepResult> {
  const title = "Création d'un site de démonstration";
  let businessId: string | null = i.params.scope === "context" ? req.contextBusinessId ?? null : null;
  if (!businessId && i.params.businessName) {
    const rows = (await deps.db.query<{ id: string; name: string }>("select id, name from agency.businesses where name ilike '%' || $1 || '%' order by created_at desc limit 5", [i.params.businessName])).rows;
    if (rows.length === 1) businessId = rows[0]!.id;
    if (rows.length > 1) return step(i.kind, { status: "needs_input", title, summary: `Plusieurs entreprises correspondent à « ${i.params.businessName} » : précisez laquelle. Rien n'a été lancé.`, cards: [{ type: "list", title: "Correspondances", rows: rows.map((r) => ({ title: r.name, href: "/builder" })) }] }, { paid });
  }
  if (!businessId && prev.length === 1) businessId = prev[0]!;
  if (!businessId) {
    const recent = await loadRecentProspects(deps.db, 5);
    return step(i.kind, { status: "needs_input", title, summary: "Pour quel prospect ? Citez son nom (« Crée un site pour Garage Exemple ») ou ouvrez d'abord sa fiche. Rien n'a été lancé.", cards: [{ type: "list", title: "Prospects récents", rows: recent.map((r) => ({ title: r.name, subtitle: r.city ?? undefined, href: "/builder" })) }] }, { paid });
  }
  const dossier = (await deps.db.query<{ id: string; status: string; completeness: number }>("select id, status, completeness from agency.research_dossiers where business_id = $1 order by created_at desc, id limit 1", [businessId])).rows[0];
  const name = (await deps.db.query<{ name: string }>("select name from agency.businesses where id = $1", [businessId])).rows[0]?.name ?? "ce prospect";
  if (!dossier) return step(i.kind, { status: "blocked", title, summary: `Impossible de créer le site de ${name} : aucun dossier de recherche n'existe. Lancez d'abord Research pour ce prospect (le Builder n'invente aucun contenu).`, cards: [{ type: "links", links: [{ label: "Ouvrir Research", href: "/research" }] }] }, { paid });
  const lim = (await deps.db.query<{ pending: string; recent: string }>("select count(*) filter (where business_id = $1 and status in ('queued', 'running')) as pending, count(*) filter (where business_id = $1 and created_at > now() - interval '2 minutes') as recent from agency.jobs where step = 'build_demo' and payload->>'manual' = 'true'", [businessId])).rows[0]!;
  if (Number(lim.pending) > 0) return step(i.kind, { status: "blocked", title, summary: `Une génération est déjà en cours pour ${name}.` }, { paid });
  if (Number(lim.recent) > 0) return step(i.kind, { status: "blocked", title, summary: `Une génération vient d'être demandée pour ${name} : attendez 2 minutes entre deux générations.` }, { paid });
  const out = await runJob(deps, "build_demo", businessId, { businessId, dossierId: dossier.id, manual: true }, `assistant-${req.requestId}-${idx}`);
  if (out.status !== "done") return step(i.kind, { status: "failed", title, summary: `La génération du site de ${name} n'a pas abouti : ${out.error ?? `état « ${out.status} »`}.`, jobIds: out.jobId ? [out.jobId] : [], businessIds: [businessId] }, { paid });
  const build = (await deps.db.query<{ id: string; version: number }>("select id, version from agency.site_builds where business_id = $1 order by version desc limit 1", [businessId])).rows[0];
  return step(i.kind, {
    status: "done", title, jobIds: out.jobId ? [out.jobId] : [], businessIds: [businessId],
    summary: `Site de démonstration généré pour ${name}${build ? ` (version ${build.version})` : ""}. Rien n'est publié ni partagé : un humain doit valider la version.`,
    cards: [{ type: "links", links: [{ label: "Voir et valider la version", href: build ? `/builder/${build.id}` : "/builder" }] }],
  }, { paid });
}

async function blockedSend(i: Intent, paid: boolean): Promise<StepResult> {
  return step(i.kind, {
    status: "blocked", title: "Envoi de la campagne e-mail",
    summary: "Aucun e-mail n'a été envoyé et rien n'est simulé. L'envoi automatique n'est pas disponible : aucun fournisseur d'envoi d'e-mails n'est connecté, et les campagnes (activation explicite, historique, désabonnements) ne sont pas encore enregistrées en base. Les brouillons restent à relire dans Outreach.",
    cards: [{ type: "links", links: [{ label: "Brouillons dans Outreach", href: "/outreach" }] }],
  }, { paid });
}

// ---------- point d'entrée ----------

const STEP_TITLE: Record<Intent["kind"], string> = {
  find_prospects: "Rechercher des entreprises", analyze_prospects: "Analyser les sites", prepare_whatsapp: "Préparer les messages WhatsApp", prepare_email_campaign: "Préparer la campagne e-mail",
  prepare_campaign: "Préparer la campagne de prospection", send_email_campaign: "Envoyer la campagne e-mail", show_campaign_results: "Afficher les résultats des campagnes", create_site: "Créer le site de démonstration",
  show_sales: "Afficher les ventes", show_prospects: "Afficher les prospects", show_tasks: "Afficher les tâches en cours", show_agents: "Afficher les agents", help: "Aide",
};

async function previousReply(db: SqlClient, requestId: string): Promise<{ reply?: AssistantReply; inProgress?: boolean }> {
  const fin = (await db.query<{ data: { reply?: AssistantReply } }>("select data from agency.events where type = 'assistant.run_finished' and data->>'requestId' = $1 order by id desc limit 1", [requestId])).rows[0];
  if (fin?.data?.reply) return { reply: fin.data.reply };
  const started = (await db.query<{ n: number }>("select count(*)::int n from agency.events where type = 'assistant.run_started' and data->>'requestId' = $1 and at > now() - make_interval(mins => $2::int)", [requestId, IDEMPOTENCE_WINDOW_MIN])).rows[0]!.n;
  return started > 0 ? { inProgress: true } : {};
}

export async function runAssistant(deps: OrchestratorDeps, req: AssistantRequest, interpreter: (t: string, c: InterpretContext) => Interpretation | Promise<Interpretation> = interpret): Promise<AssistantReply> {
  const at = now(deps).toISOString();
  const reply = (r: Omit<AssistantReply, "requestId" | "at">): AssistantReply => ({ requestId: req.requestId, at, ...r });
  if (!UUID_RE.test(req.requestId)) return reply({ understood: false, text: "Demande invalide : identifiant manquant. Rien n'a été exécuté.", steps: [] });
  const text = req.text.trim().slice(0, 1000);
  if (text === "") return reply({ understood: false, text: HELP_TEXT, steps: [] });

  // protection contre la double exécution : la même demande n'est jamais rejouée
  const prev = await previousReply(deps.db, req.requestId);
  if (prev.reply) return { ...prev.reply, replayed: true };
  if (prev.inProgress) return reply({ understood: true, text: "Cette demande est déjà en cours d'exécution : elle n'est pas relancée. Patientez, puis consultez les tâches en cours.", steps: [] });

  const it = await interpreter(text, { zone: req.zone, country: req.country ?? null });
  if (!it.understood) return reply({ understood: false, text: `Je n'ai pas compris cette demande, et je ne lance rien dans le doute.${it.note ? ` ${it.note}` : ""} ${HELP_TEXT}`, steps: [] });
  if (it.intents.length === 1 && it.intents[0]!.kind === "help") return reply({ understood: true, text: HELP_TEXT, steps: [] });

  const paid = deps.env.PROSPECTOR_PROVIDER === "google_places";
  const ctx = { paidProvider: paid };
  if (planNeedsConfirmation(it.intents, ctx) && !req.confirmed) {
    const sens = it.intents.filter((i) => classOf(i, ctx) === "sensitive");
    return reply({
      understood: true, text: "Cette demande contient une action sensible : confirmez-la explicitement pour que je l'exécute. Rien n'a été lancé.",
      steps: [], confirmation: { reasons: sens.map((i) => (i.kind === "find_prospects" ? "Recherche sur une source payante (Google Places) : elle est facturée." : `${STEP_TITLE[i.kind]} : action sensible.`)), stepTitles: it.intents.map((i) => `${STEP_TITLE[i.kind]} (${CLASS_LABEL[classOf(i, ctx)]})`) },
    });
  }

  await log(deps.db, "assistant.run_started", { requestId: req.requestId, text: text.slice(0, 300), steps: it.intents.map((i) => i.kind), zone: req.zone });
  const results: StepResult[] = [];
  let previousIds: string[] = [];
  let stop = false;
  for (const [idx, i] of it.intents.entries()) {
    if (stop) { results.push(step(i.kind, { status: "skipped", title: STEP_TITLE[i.kind], summary: "Non lancée : l'étape précédente n'a pas abouti." }, { paid })); continue; }
    let r: StepResult;
    try {
      switch (i.kind) {
        case "find_prospects": r = await findProspects(deps, i, req, idx, paid); break;
        case "analyze_prospects": r = await analyzeProspects(deps, i, paid); break;
        case "prepare_whatsapp": r = await prepareWhatsApp(deps, i, req, idx, previousIds, paid); break;
        case "prepare_email_campaign": r = await prepareEmail(deps, i, req, idx, previousIds, paid); break;
        case "prepare_campaign": r = i.params.zone === "africa" || i.params.country && channelForCountry(i.params.country.code).kind === "channel" && (channelForCountry(i.params.country.code) as { zone: string }).zone === "africa"
          ? await prepareWhatsApp(deps, i, req, idx, previousIds, paid) : await prepareEmail(deps, i, req, idx, previousIds, paid); break;
        case "send_email_campaign": r = await blockedSend(i, paid); break;
        case "show_campaign_results": r = await showCampaignResults(deps, i, paid); break;
        case "create_site": r = await createSite(deps, i, req, idx, previousIds, paid); break;
        case "show_sales": r = await showSales(deps, i, paid); break;
        case "show_prospects": r = await showProspects(deps, i, paid); break;
        case "show_tasks": r = await showTasks(deps, i, paid); break;
        case "show_agents": r = await showAgents(deps, i, paid); break;
        default: r = step(i.kind, { status: "done", title: STEP_TITLE[i.kind], summary: HELP_TEXT }, { paid });
      }
    } catch (e) {
      r = step(i.kind, { status: "failed", title: STEP_TITLE[i.kind], summary: `Erreur pendant cette étape : ${(e as Error).message.slice(0, 300)}` }, { paid });
    }
    results.push(r);
    if (r.businessIds.length > 0) previousIds = r.businessIds;
    if (r.status === "failed" || r.status === "needs_input" || r.status === "blocked") stop = true;
  }

  const ok = results.filter((r) => r.status === "done").length;
  const LEAD: Record<StepResult["status"], string> = {
    done: "Voici le résultat.", partial: "Exécutée en partie : voir le détail ci-dessous.", needs_input: "Il me manque une information pour continuer.",
    blocked: "Cette action n'est pas possible actuellement.", failed: "Cette opération a échoué.", skipped: "Cette étape n'a pas été lancée.",
  };
  const headline = results.length === 1 ? LEAD[results[0]!.status]
    : results.every((r) => r.status === "done") ? `Terminé : ${ok} étape(s) exécutée(s).`
    : `${ok} étape(s) sur ${results.length} terminée(s) ; les autres demandent votre attention (voir ci-dessous).`;
  const final = reply({ understood: true, text: it.source === "llm" ? `${headline} (Demande interprétée par le modèle de langage gratuit ; les actions restent contrôlées par WebAI.)` : headline, steps: results });
  await log(deps.db, "assistant.run_finished", { requestId: req.requestId, statuses: results.map((r) => r.status), jobIds: results.flatMap((r) => r.jobIds), reply: final });
  return final;
}

export { ACTION_CLASS };
export type { ActionClass };
