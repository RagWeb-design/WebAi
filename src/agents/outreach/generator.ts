import { createHash } from "node:crypto";
import { demoMode, eligibility, selectFacts, selectFindings, selectRecipient } from "./rules";
import { MAX_CHARS, PLAN, TEMPLATES, TEMPLATE_VERSION, type Slots } from "./templates";
import { CLAIMS, PLACEHOLDER } from "./templates/claims";
import { checkMessage } from "./validation";
import { CHANNELS, type Channel, type Draft, type FindingInput, type Grounding, type Kind, type OutreachContext, type Skipped, type Variant } from "./types";

export const GENERATOR_VERSION = `outreach-generator/1.0.0+templates/${TEMPLATE_VERSION}`;

const OBS_LIMIT: Record<Variant, number> = { short: 1, professional: 2, detailed: 3 };
const lowerFirst = (s: string) => (s.length === 0 ? s : s[0]!.toLowerCase() + s.slice(1));

/** Formulation d'un constat : fidèle au constat de l'Auditor, jamais plus forte. */
export function phraseFor(f: FindingInput): string {
  if (f.id === "detection.no_website") return "je n'ai pas trouvé de site officiel de votre entreprise";
  if (f.id === "detection.redirects_to_social") return "l'adresse de votre site renvoie vers une page de réseau social";
  return lowerFirst(f.title.trim().replace(/[.\s]+$/, ""));
}

const frDate = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

export interface GenerateOptions {
  /** Restreint les canaux (par défaut : tous). */
  channels?: readonly Channel[];
  /** Nonce de régénération explicite : une demande humaine de « nouvelle version » change l'empreinte du brouillon. */
  force?: string | null;
}

export interface GenerateResult {
  drafts: Draft[];
  skipped: Skipped[];
}

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

/**
 * Compose les brouillons d'un objet (première approche, relance…) pour chaque canal et chaque variante prévue. Chaque brouillon est vérifié par les règles de
 * validation : un brouillon qui en enfreint une est ÉCARTÉ (journalisé), jamais enregistré. Aucune donnée inconnue n'est complétée : un nom d'expéditeur absent
 * de la configuration devient un emplacement « {{…}} » qu'un humain doit renseigner avant de valider.
 */
export function generateDrafts(ctx: OutreachContext, kind: Kind, opts: GenerateOptions = {}): GenerateResult {
  const drafts: Draft[] = [];
  const skipped: Skipped[] = [];
  const channels = (opts.channels ?? CHANNELS).filter((c): c is Channel => (CHANNELS as readonly string[]).includes(c));
  const elig = eligibility(ctx, kind);
  if (!elig.ok) {
    for (const channel of channels) skipped.push({ channel, kind, variant: null, reason: `blocked:${elig.code}` });
    return { drafts, skipped };
  }
  const mode = kind === "info_reply" || kind === "refusal_reply" ? "none" : demoMode(ctx.demo);
  const facts = selectFacts(ctx.dossier);
  const lastSent = [...ctx.priorMessages].filter((m) => m.status === "sent_manually" && m.sentAt).sort((a, b) => (a.sentAt! < b.sentAt! ? 1 : -1))[0];

  for (const channel of channels) {
    const choice = selectRecipient(channel, ctx);
    if (!choice.recipient) {
      skipped.push({ channel, kind, variant: null, reason: `no_recipient:${choice.reason}` });
      continue;
    }
    for (const variant of PLAN[channel][kind]) {
      const template = TEMPLATES[channel][kind]?.[variant];
      if (!template) { skipped.push({ channel, kind, variant, reason: "no_template" }); continue; }
      const wantObs = kind === "refusal_reply" || kind === "info_reply" || kind === "demo_presentation" ? 0 : OBS_LIMIT[variant];
      let body = "";
      let subject: string | null = null;
      let selection = selectFindings(ctx.audit, wantObs);
      let slots: Slots | null = null;
      // réduit les constats jusqu'à tenir dans la limite du canal (jamais en tronquant un texte)
      for (let n = wantObs; n >= 0; n--) {
        selection = selectFindings(ctx.audit, n);
        const offers = variant === "detailed" && kind === "first_approach" ? facts.offers : [];
        slots = {
          name: ctx.prospect.name, city: ctx.prospect.city, agency: ctx.sender.agencyName ?? PLACEHOLDER.agency, sender: ctx.sender.senderName ?? PLACEHOLDER.sender,
          observation: selection.selected.map(phraseFor),
          site: selection.selected.length > 0 && !selection.selected.some((f) => f.id.startsWith("detection.")) ? ctx.prospect.websiteDomain : null,
          offers: offers.map((o) => o.value!), demo: mode, priorSentDate: lastSent ? frDate(lastSent.sentAt!) : null,
        };
        body = template.body(slots);
        subject = template.subject ? template.subject(slots) : null;
        if (body.length <= MAX_CHARS[channel]) break;
      }
      if (!slots || body.length > MAX_CHARS[channel]) { skipped.push({ channel, kind, variant, reason: "invalid:too_long" }); continue; }
      // seuls les constats RÉELLEMENT cités dans le texte sont rattachés au brouillon (le modèle court n'en cite pas toujours autant que demandé)
      const cited = selection.selected.filter((f) => body.includes(phraseFor(f)));
      const grounding: Grounding = {
        prospectName: ctx.prospect.name, city: ctx.prospect.city,
        findings: cited.map((f) => ({ id: f.id, severity: f.severity, confidence: f.confidence, evidence: f.evidence, phrase: phraseFor(f) })),
        facts: slots.offers.length > 0 ? facts.offers.map((o) => ({ id: o.id, key: o.key, value: o.value!, selfDeclared: o.selfDeclared })) : [],
        excluded: [
          ...selection.excluded.map((e) => ({ key: e.id, reason: (e.reason === "info" ? "limit" : e.reason === "technical" ? "limit" : e.reason) as "limit" | "low_confidence" })),
          ...facts.excluded.map((e) => ({ key: e.key, reason: e.reason })),
        ],
        demo: ctx.demo ? { buildId: ctx.demo.buildId, version: ctx.demo.version, mentioned: mode !== "none" } : null,
        auditId: ctx.audit?.auditId ?? null, dossierId: ctx.dossier?.dossierId ?? null,
        policyClaims: (Object.entries(CLAIMS) as [string, string][]).filter(([, text]) => body.includes(text)).map(([id]) => id),
        priorMessageIds: lastSent ? [lastSent.id] : [],
      };
      const checks = checkMessage({ channel, kind, subject, body }, ctx, grounding);
      if (!checks.ok) {
        skipped.push({ channel, kind, variant, reason: `invalid:${checks.blocking.map((b) => b.code).join(",")}` });
        continue;
      }
      drafts.push({
        channel, kind, variant, subject, body, grounding, checks, recipient: choice.recipient, generatorVersion: GENERATOR_VERSION,
        sourceHash: sha({ b: ctx.prospect.id, channel, kind, variant, subject, body, g: GENERATOR_VERSION, r: choice.recipient, f: opts.force ?? null }),
      });
    }
  }
  return { drafts, skipped };
}
