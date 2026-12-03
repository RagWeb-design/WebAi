import Link from "next/link";
import { notFound } from "next/navigation";
import { SECTOR_LABEL_FR, type Sector } from "@/agents/prospector/classify";
import { OutreachRepository, type MessageRow } from "@/agents/outreach/repository";
import { demoMode, eligibility, selectFindings } from "@/agents/outreach/rules";
import { validationBlockers } from "@/agents/outreach/validation";
import { CHANNELS, CHANNEL_LABEL, KINDS, KIND_LABEL, VARIANT_LABEL, type Channel, type Kind, type OutreachContext } from "@/agents/outreach/types";
import { STATUS_LABEL_FR as PIPELINE_LABEL, type LeadStatus } from "@/core/status";
import { loadProspectingEnv } from "@/core/env";
import { getAppDb } from "@/db/app-db";
import { asRole } from "@/db/role-client";
import { cancelFollowup, decide, editMessage, logReply, markSent, prepareMessages, rejectMessage, validateMessage } from "../actions";
import { MessageChip, StatusChip, frDate } from "../ui";

export const dynamic = "force-dynamic";

const border = { borderColor: "var(--line)" } as const;
const field = "w-full min-w-0 rounded-md border bg-transparent px-2 py-2 text-sm";
const btn = "rounded-md border px-3 py-1.5 text-sm font-medium";

function Block({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-3">
      <div>
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {hint && <p className="text-sm" style={{ color: "var(--muted)" }}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}

const SEV_FR: Record<string, string> = { critical: "critique", major: "majeur", minor: "mineur", info: "info" };

export default async function OutreachDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { db } = await getAppDb();
  const repo = new OutreachRepository(asRole(db, "app_prospecting"));
  const env = loadProspectingEnv(process.env);
  const sender = { agencyName: env.OUTREACH_AGENCY_NAME ?? null, senderName: env.OUTREACH_SENDER_NAME ?? null };
  const base = await repo.loadContext(id, "first_approach", sender);
  if (!base) notFound();
  const perKind = Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, (await repo.loadContext(id, k, sender)) as OutreachContext] as const))) as Record<Kind, OutreachContext>;
  const [messages, followups, comms, audit, validations] = await Promise.all([repo.messages(id), repo.followups(id), repo.communications(id), repo.auditLog(id), repo.validations(id)]);
  const pipeline = (await asRole(db, "app_prospecting").query<{ status: string }>("select status from agency.businesses where id = $1", [id])).rows[0]!.status;
  const contactById = new Map(base.contacts.map((c) => [c.id, c]));
  const findings = selectFindings(base.audit, 99);
  const counts = { CONFIRMED: 0, INFERRED: 0, UNKNOWN: 0 };
  for (const f of base.dossier?.facts ?? []) counts[f.status]++;
  const conflicts = base.dossier?.conflictKeys.length ?? 0;
  const mode = demoMode(base.demo);
  const final = base.outreachStatus === "do_not_contact" || base.outreachStatus === "converted";
  const live = messages.filter((m) => m.status !== "superseded");
  const history = messages.filter((m) => m.status === "superseded");
  const revisionsOf = new Map<string, Awaited<ReturnType<OutreachRepository["revisions"]>>>();
  for (const m of live.filter((x) => x.editedByHuman)) revisionsOf.set(m.id, await repo.revisions(m.id));
  const kindsByEligibility = KINDS.map((k) => ({ kind: k, e: eligibility(perKind[k], k) }));

  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <nav aria-label="Fil d'Ariane" className="text-sm"><Link href="/outreach" className="underline" style={{ color: "var(--muted)" }}>← Outreach</Link></nav>
      <header className="grid gap-2">
        <h1 className="text-2xl font-semibold">{base.prospect.name}</h1>
        <p className="text-sm" style={{ color: "var(--muted)" }}>
          {base.prospect.city ?? "ville inconnue"}, {SECTOR_LABEL_FR[base.prospect.sector as Sector] ?? base.prospect.sector} · statut commercial : {PIPELINE_LABEL[pipeline as LeadStatus] ?? pipeline}
          {base.prospect.websiteUrl ? <> · site : {base.prospect.websiteDomain}</> : " · aucun site connu"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={base.outreachStatus} />
          <Link href={`/auditor`} className="text-sm underline">Audit</Link>
          <Link href={`/research`} className="text-sm underline">Recherche</Link>
          {base.demo && <Link href={`/publisher/${base.demo.buildId}`} className="text-sm underline">Démonstration v{base.demo.version}</Link>}
        </div>
        <p className="rounded-md border px-3 py-2 text-sm" style={{ ...border, background: "var(--surface)" }}>
          <strong>Aucun message n&apos;est envoyé depuis cette plateforme.</strong> <span style={{ color: "var(--muted)" }}>Aucun compte WhatsApp, e-mail ou SMS n&apos;est connecté : vous envoyez vous-même le message validé, puis vous le déclarez « envoyé manuellement ».</span>
        </p>
      </header>

      {sp.error && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">{sp.error}</p>}
      {sp.ok && <p role="status" className="rounded-md border border-emerald-600/40 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">{sp.ok}</p>}
      {base.blockedReason && <p role="alert" className="rounded-md border border-rose-600/50 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">Ce prospect ne peut pas recevoir de message de prospection ({base.blockedReason}). Les règles de suppression, de refus et d&apos;opposition sont appliquées par la base de données.</p>}

      <div className="grid gap-6 lg:grid-cols-2">
        <Block id="profile" title="Prospect et coordonnées">
          <div className="rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
            <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt style={{ color: "var(--muted)" }}>Source</dt><dd>{base.prospect.source}</dd>
              <dt style={{ color: "var(--muted)" }}>Téléphone</dt><dd>{base.prospect.phoneE164 ?? "inconnu"}</dd>
              <dt style={{ color: "var(--muted)" }}>Coordonnées</dt>
              <dd>{base.contacts.length === 0 ? "aucune" : base.contacts.map((c) => `${c.channel} ${c.value}${c.optedOut ? " (désinscrit)" : ""}${c.isPublicProfessional ? "" : " (privé)"}`).join(" · ")}</dd>
            </dl>
          </div>
        </Block>
        <Block id="audit" title="Résultats de l'audit" hint="Seuls les constats vérifiés, assez graves et assez sûrs peuvent figurer dans un message.">
          {base.audit ? (
            <div className="rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
              <p><strong>{base.audit.classification}</strong>{base.audit.overallScore !== null ? ` · note ${base.audit.overallScore}/100` : " · non notée"}{base.audit.transportUnverified ? " · mode instantané (transport non vérifié)" : ""}</p>
              <ul className="mt-2 grid gap-1">
                {findings.selected.slice(0, 5).map((f) => <li key={f.id}><span className="font-medium">{f.title}</span> <span className="text-xs" style={{ color: "var(--muted)" }}>({SEV_FR[f.severity]}, confiance {f.confidence}) — {f.evidence}</span></li>)}
                {findings.selected.length === 0 && <li style={{ color: "var(--muted)" }}>Aucun constat utilisable dans un message.</li>}
              </ul>
              {findings.excluded.length > 0 && <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>{findings.excluded.length} constat(s) écarté(s) : information, confiance faible ou état technique.</p>}
            </div>
          ) : <p className="rounded-lg border p-4 text-sm" style={{ ...border, color: "var(--muted)" }}>Pas d&apos;audit : aucun problème ne sera évoqué.</p>}
        </Block>
        <Block id="research" title="Recherche commerciale" hint="Seuls les faits CONFIRMÉS sans contradiction peuvent être repris.">
          {base.dossier ? (
            <div className="rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
              <p>Complétude {base.dossier.completeness}/100 · {counts.CONFIRMED} confirmé(s), {counts.INFERRED} hypothèse(s), {counts.UNKNOWN} inconnu(s){conflicts > 0 ? ` · ${conflicts} contradiction(s) non utilisée(s)` : ""}.</p>
              <p className="mt-1 text-xs" style={{ color: "var(--muted)" }}>Offres confirmées : {base.dossier.facts.filter((f) => /^offer\./.test(f.key) && f.status === "CONFIRMED" && !f.conflict && f.value).slice(0, 4).map((f) => f.value).join(", ") || "aucune"}</p>
            </div>
          ) : <p className="rounded-lg border p-4 text-sm" style={{ ...border, color: "var(--muted)" }}>Pas de dossier de recherche.</p>}
        </Block>
        <Block id="demo" title="Démonstration">
          <div className="rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
            {base.demo ? <p>Version {base.demo.version} · {base.demo.validated ? "validée par un humain" : "non validée"} · export : {base.demo.exportActive ? "actif" : "aucun"}. {mode === "none" ? "Elle ne sera pas mentionnée dans les messages." : mode === "available" ? "Les messages proposent de la présenter." : "Les messages proposent de l'envoyer ou de la montrer."}</p> : <p style={{ color: "var(--muted)" }}>Aucune démonstration : les messages proposent d&apos;en préparer une.</p>}
          </div>
        </Block>
      </div>

      <Block id="prepare" title="Préparer des messages" hint="L'agent compose des variantes par canal à partir des seuls faits vérifiés. Rien n'est envoyé : vous relisez, modifiez, puis validez.">
        <form action={prepareMessages} className="grid gap-3 rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
          <input type="hidden" name="businessId" value={id} />
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label className="grid gap-1">Objet du message
              <select name="intent" className={field} style={border} defaultValue="first_approach">
                {kindsByEligibility.map(({ kind, e }) => <option key={kind} value={kind} disabled={!e.ok}>{KIND_LABEL[kind]}{e.ok ? "" : ` — indisponible : ${e.reason}`}</option>)}
              </select>
            </label>
            <fieldset className="grid gap-1"><legend>Canaux (tous si rien n&apos;est coché)</legend>
              <div className="flex flex-wrap gap-3">{CHANNELS.map((c) => <label key={c} className="flex items-center gap-1.5"><input type="checkbox" name="channels" value={c} />{CHANNEL_LABEL[c as Channel]}</label>)}</div>
            </fieldset>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" name="force" value="1" /> Nouvelle version (remplace les brouillons en attente de même objet)</label>
          <div><button type="submit" disabled={final} className="rounded-md px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-45" style={{ background: "var(--accent)" }}>Préparer les messages</button></div>
        </form>
      </Block>

      <Block id="messages" title={`Messages (${live.length})`} hint="Chaque message est lié à ses sources. Un texte modifié doit être validé à nouveau ; seul un message validé peut être déclaré envoyé.">
        {live.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucun message préparé.</p> : (
          <div className="grid gap-4">
            {live.map((m: MessageRow) => {
              const blockers = validationBlockers(m.checks);
              const contact = m.recipientContactId ? contactById.get(m.recipientContactId) : null;
              const to = m.recipientKind === "contact" && contact ? `${contact.channel} ${contact.value}` : m.recipientKind === "business_phone" ? `téléphone de la fiche ${base.prospect.phoneE164 ?? ""}` : "support au choix";
              const g = m.grounding as { findings?: { id: string; evidence: string }[]; facts?: { id: string; key: string; value: string }[]; policyClaims?: string[]; demo?: { version: number; mentioned: boolean } | null };
              return (
                <article key={m.id} className="grid min-w-0 gap-3 rounded-lg border p-4" style={{ ...border, background: "var(--surface)" }}>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <strong>{CHANNEL_LABEL[m.channel]}</strong><span style={{ color: "var(--muted)" }}>· {KIND_LABEL[m.kind]} · {VARIANT_LABEL[m.variant]}</span><MessageChip status={m.status} />
                    {m.editedByHuman && <span className="chip chip-unknown">modifié par un humain</span>}
                  </div>
                  <p className="text-xs" style={{ color: "var(--muted)" }}>À envoyer à : {to} · préparé le {frDate(m.createdAt)}{m.validatedAt ? ` · validé le ${frDate(m.validatedAt)}` : ""}{m.sentAt ? ` · envoyé le ${frDate(m.sentAt)}` : ""}</p>
                  {m.subject && <p className="text-sm"><span style={{ color: "var(--muted)" }}>Objet :</span> <strong>{m.subject}</strong></p>}
                  <pre className="whitespace-pre-wrap break-words rounded-md border p-3 font-sans text-sm" style={border}>{m.body}</pre>
                  {(blockers.length > 0 || m.checks.warnings.length > 0) && (
                    <ul className="grid gap-1 text-xs">
                      {blockers.map((b) => <li key={b} className="text-rose-700 dark:text-rose-300">✕ {b}</li>)}
                      {m.checks.warnings.filter((w) => w.code !== "placeholders").map((w) => <li key={w.code + w.message} style={{ color: "var(--muted)" }}>! {w.message}</li>)}
                    </ul>
                  )}
                  <details className="text-xs"><summary className="cursor-pointer">Sources de chaque affirmation</summary>
                    <ul className="mt-1 grid gap-1" style={{ color: "var(--muted)" }}>
                      {(g.findings ?? []).map((f) => <li key={f.id}>Constat <code>{f.id}</code> : {f.evidence}</li>)}
                      {(g.facts ?? []).map((f) => <li key={f.id}>Fait confirmé <code>{f.key}</code> : {f.value}</li>)}
                      {(g.policyClaims ?? []).map((c) => <li key={c}>Affirmation de politique commerciale : <code>{c}</code></li>)}
                      {g.demo ? <li>Démonstration v{g.demo.version} : {g.demo.mentioned ? "mentionnée" : "non mentionnée"}</li> : null}
                      {(g.findings ?? []).length + (g.facts ?? []).length + (g.policyClaims ?? []).length === 0 && <li>Aucune affirmation sur le prospect : introduction neutre.</li>}
                    </ul>
                  </details>
                  {revisionsOf.get(m.id) && <details className="text-xs"><summary className="cursor-pointer">Révisions ({revisionsOf.get(m.id)!.length})</summary><ol className="mt-1 grid gap-1" style={{ color: "var(--muted)" }}>{revisionsOf.get(m.id)!.map((r) => <li key={r.revision}>#{r.revision} · {r.authorKind === "human" ? "humain" : "agent"} · {frDate(r.createdAt)}</li>)}</ol></details>}
                  {(m.status === "pending_validation" || m.status === "validated" || m.status === "rejected") && (
                    <details className="text-sm"><summary className="cursor-pointer font-medium">Modifier le texte</summary>
                      <form action={editMessage} className="mt-2 grid gap-2">
                        <input type="hidden" name="businessId" value={id} /><input type="hidden" name="messageId" value={m.id} />
                        {m.channel === "email" && <label className="grid gap-1">Objet<input name="subject" defaultValue={m.subject ?? ""} maxLength={200} className={field} style={border} /></label>}
                        <label className="grid gap-1">Texte<textarea name="body" defaultValue={m.body} rows={Math.min(18, Math.max(6, m.body.split("\n").length + 1))} className={field} style={border} /></label>
                        <label className="grid gap-1">Note (facultatif)<input name="note" maxLength={1000} className={field} style={border} /></label>
                        <div><button type="submit" className={btn} style={border}>Enregistrer la modification</button></div>
                      </form>
                    </details>
                  )}
                  <div className="flex flex-wrap items-end gap-3">
                    {m.status === "pending_validation" && (
                      <>
                        <form action={validateMessage} className="flex flex-wrap items-end gap-2">
                          <input type="hidden" name="businessId" value={id} /><input type="hidden" name="messageId" value={m.id} />
                          <input name="note" placeholder="Note (facultatif)" maxLength={1000} className="min-w-0 rounded-md border bg-transparent px-2 py-1.5 text-sm" style={border} />
                          <button type="submit" disabled={blockers.length > 0 || !!base.blockedReason} className="rounded-md px-3 py-1.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-45" style={{ background: "var(--accent)" }}>Valider</button>
                        </form>
                      </>
                    )}
                    {(m.status === "pending_validation" || m.status === "validated") && (
                      <form action={rejectMessage} className="flex flex-wrap items-end gap-2">
                        <input type="hidden" name="businessId" value={id} /><input type="hidden" name="messageId" value={m.id} />
                        <input name="reason" placeholder="Motif du rejet" maxLength={1000} className="min-w-0 rounded-md border bg-transparent px-2 py-1.5 text-sm" style={border} />
                        <button type="submit" className={btn} style={border}>Rejeter</button>
                      </form>
                    )}
                  </div>
                  {m.status === "validated" && (
                    <form action={markSent} className="grid gap-2 rounded-md border p-3 text-sm" style={border}>
                      <input type="hidden" name="businessId" value={id} /><input type="hidden" name="messageId" value={m.id} />
                      <p style={{ color: "var(--muted)" }}>Copiez le texte, envoyez-le vous-même ({CHANNEL_LABEL[m.channel]}), puis déclarez-le ici.</p>
                      <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" required className="mt-1" /><span>Je confirme avoir envoyé ce message moi-même, tel que validé.</span></label>
                      <label className="grid gap-1">Note (facultatif)<input name="note" maxLength={1000} className={field} style={border} /></label>
                      <div><button type="submit" className={btn} style={border}>Déclarer « envoyé manuellement »</button></div>
                    </form>
                  )}
                </article>
              );
            })}
          </div>
        )}
        {history.length > 0 && <details className="text-sm"><summary className="cursor-pointer">Messages remplacés ({history.length})</summary><ul className="mt-2 grid gap-1 text-xs" style={{ color: "var(--muted)" }}>{history.map((m) => <li key={m.id}>{CHANNEL_LABEL[m.channel]} · {KIND_LABEL[m.kind]} · {VARIANT_LABEL[m.variant]} · {frDate(m.createdAt)}</li>)}</ul></details>}
      </Block>

      <div className="grid gap-6 lg:grid-cols-2">
        <Block id="decisions" title="Réponses et décisions" hint="Actes humains : ils arrêtent les relances en cours.">
          <form action={logReply} className="grid gap-2 rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
            <input type="hidden" name="businessId" value={id} />
            <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <label className="grid gap-1">Canal<select name="channel" className={field} style={border}>{CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c as Channel]}</option>)}</select></label>
              <label className="grid gap-1">Réponse reçue (texte)<textarea name="text" rows={3} maxLength={4000} required className={field} style={border} /></label>
            </div>
            <div><button type="submit" disabled={final} className={`${btn} disabled:opacity-45`} style={border}>Enregistrer la réponse</button></div>
          </form>
          <form action={decide} className="grid gap-2 rounded-lg border p-4 text-sm" style={{ ...border, background: "var(--surface)" }}>
            <input type="hidden" name="businessId" value={id} />
            <label className="grid gap-1">Décision
              <select name="to" className={field} style={border} defaultValue="interested">
                <option value="interested">Intéressé</option><option value="to_follow_up">À relancer</option><option value="converted">Converti</option>
                <option value="refused">Refus</option><option value="do_not_contact">Ne plus contacter (exclusion définitive)</option>
              </select>
            </label>
            <label className="grid gap-1">Note (facultatif)<input name="note" maxLength={1000} className={field} style={border} /></label>
            <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1" /><span>Je confirme (obligatoire pour « Refus » et « Ne plus contacter » : toute relance s&apos;arrête, l&apos;exclusion est définitive).</span></label>
            <div><button type="submit" disabled={final} className={`${btn} disabled:opacity-45`} style={border}>Enregistrer la décision</button></div>
          </form>
        </Block>

        <Block id="followups" title="Relances" hint="Proposées selon les délais de la campagne. Toute relance est validée par un humain avant envoi ; jamais après un refus, une réponse ou une opposition.">
          {followups.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucune relance programmée (elle se programme à l&apos;envoi d&apos;un premier message).</p> : (
            <ul className="grid gap-2 text-sm">
              {followups.map((f) => (
                <li key={f.id} className="grid gap-1 rounded-lg border p-3" style={{ ...border, background: "var(--surface)" }}>
                  <div><strong>Relance n°{f.sequenceNo}</strong> · {f.status === "scheduled" ? "programmée" : f.status === "proposed" ? "proposée" : f.status === "drafted" ? "brouillon à valider" : f.status === "done" ? "terminée" : "annulée"} · échéance {frDate(f.dueAt)}</div>
                  {f.cancelReason && <div className="text-xs" style={{ color: "var(--muted)" }}>{f.cancelReason}</div>}
                  {["scheduled", "proposed", "drafted"].includes(f.status) && (
                    <form action={cancelFollowup} className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="businessId" value={id} /><input type="hidden" name="followupId" value={f.id} />
                      <input name="reason" placeholder="Motif d'annulation" maxLength={1000} className="min-w-0 rounded-md border bg-transparent px-2 py-1 text-xs" style={border} />
                      <button type="submit" className="rounded-md border px-3 py-1 text-xs font-medium" style={border}>Annuler</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form action={prepareMessages} className="flex flex-wrap items-center gap-3 text-sm">
            <input type="hidden" name="businessId" value={id} /><input type="hidden" name="intent" value="follow_up" />
            <button type="submit" disabled={!kindsByEligibility.find((k) => k.kind === "follow_up")!.e.ok} className={`${btn} disabled:cursor-not-allowed disabled:opacity-45`} style={border}>Préparer une relance maintenant</button>
            {!kindsByEligibility.find((k) => k.kind === "follow_up")!.e.ok && <span className="text-xs" style={{ color: "var(--muted)" }}>{kindsByEligibility.find((k) => k.kind === "follow_up")!.e.reason}</span>}
          </form>
        </Block>
      </div>

      <Block id="comms" title="Historique des communications" hint="Messages envoyés (déclarés par un humain) et réponses reçues (saisies par un humain).">
        {comms.length === 0 ? <p className="text-sm" style={{ color: "var(--muted)" }}>Aucune communication.</p> : (
          <ol className="grid gap-2 text-sm">
            {comms.map((c) => (
              <li key={c.id} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 border-t pt-2" style={border}>
                <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>{frDate(c.occurredAt)}</span>
                <span className="min-w-0 break-words"><strong>{c.direction === "outbound" ? "Envoyé" : "Reçu"}</strong> · {CHANNEL_LABEL[c.channel]}<span className="block whitespace-pre-wrap text-xs" style={{ color: "var(--muted)" }}>{c.summary.slice(0, 400)}{c.summary.length > 400 ? "…" : ""}</span></span>
              </li>
            ))}
          </ol>
        )}
      </Block>

      <Block id="audit-log" title="Journal d'audit" hint="Ajout seul : préparation, validation (avec l'empreinte du texte), rejet, modification, envoi déclaré, réponse, décision, relance.">
        <ol className="grid gap-2 text-sm">
          {audit.map((a) => (
            <li key={a.id} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 border-t pt-2" style={border}>
              <span className="text-xs tabular-nums" style={{ color: "var(--muted)" }}>{frDate(a.createdAt)}</span>
              <span className="min-w-0 break-words"><strong>{a.action}</strong> <span className="text-xs" style={{ color: "var(--muted)" }}>· {a.actorKind === "human" ? `humain ${a.actorId?.slice(0, 8)}` : a.actorKind === "agent" ? "agent" : "système"}</span></span>
            </li>
          ))}
          {audit.length === 0 && <li style={{ color: "var(--muted)" }}>Aucune entrée.</li>}
        </ol>
        {validations.length > 0 && <p className="text-xs" style={{ color: "var(--muted)" }}>{validations.length} décision(s) de validation enregistrée(s), chacune liée à l&apos;empreinte SHA-256 du texte exact.</p>}
      </Block>
    </div>
  );
}

/** Les actions de cette page peuvent exécuter un agent : durée maximale d'une fonction Vercel (plafond du forfait gratuit avec Fluid Compute). */
export const maxDuration = 300;
