import { demoMode } from "./rules";
import { MAX_CHARS } from "./templates";
import { OPT_OUT } from "./templates/claims";
import type { Channel, CheckIssue, CheckReport, Grounding, Kind, OutreachContext } from "./types";

/**
 * Règles de validation d'un message, par canal et par objet. Elles s'appliquent à TOUT texte, quelle qu'en soit l'origine : brouillon généré, texte
 * modifié par un humain, ou (plus tard) texte produit par un modèle de langage. Un brouillon qui enfreint une règle BLOQUANTE n'est jamais enregistré ;
 * un texte modifié par un humain qui en enfreint une ne peut pas être validé.
 */

/** Mot entier, insensible à la casse et aux accents composés. */
const W = (src: string) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`, "iu");

const PATTERNS = {
  falseContact: W("comme (?:convenu|promis|discut[ée]|annonc[ée])|suite à (?:notre|votre) (?:échange|appel|conversation|entretien|rencontre|rendez-vous|discussion)|(?:je|nous) vous (?:ai|avons) (?:déjà )?(?:contact[ée]|appel[ée]|[ée]crit|envoy[ée]|relanc[ée])|lors de notre (?:dernier |précédent )?(?:échange|appel|conversation|entretien)|(?:comme )?(?:je|nous) vous le disais"),
  priorMessageRef: W("(?:mon|notre) (?:précédent|dernier|premier|1er) (?:message|mail|e-mail|courriel|courrier)|(?:mon|notre) (?:message|mail|e-mail|courriel|courrier) (?:précédent|d'hier|de la semaine dernière)|mon message du"),
  impersonation: W("je suis (?:un|une|votre|l'un de vos|l'une de vos) (?:client|cliente|employ[ée]e?|salari[ée]e?|collaborat(?:eur|rice))|en tant qu(?:e |')(?:un |une )?(?:client|cliente|employ[ée]e?|salari[ée]e?)|de la part de (?:votre|la) direction|je travaille (?:chez|pour) vous|je suis de votre (?:équipe|entreprise|société)"),
  guarantee: W("garanti(?:e|s|es|r|ssons|t)?|garantit|résultats? (?:garantis?|assurés?|certains?|immédiats?)|assur(?:er|ons|é) (?:des |vos )?résultats?|100 ?%|(?:vous )?(?:allez|aurez) (?:plus de|davantage de|de nouveaux) clients|doubl(?:er|ez) (?:vos|votre)|tripl(?:er|ez) (?:vos|votre)|augment(?:er|ez) (?:vos|votre) (?:ventes|chiffre d'affaires)|(?:n°|numéro) ?(?:1|un)|meilleur(?:e)? (?:site|agence) de"),
  pressure: W("dernière chance|offre (?:limitée|exceptionnelle)|urgent(?:e|es|s)?|urgence|immédiatement|sans attendre|avant (?:demain|ce soir|vendredi|la fin de la semaine)|vous perdez|en train de perdre|honte|nul(?:le)?s?|catastrophique|lamentable|ridicule|incompétent(?:e|s)?|faute de quoi|vous n'avez (?:pas le choix|aucune excuse)|dépêchez"),
  observationLead: W("j'ai (?:relevé|remarqué|constaté|observé|vu)|en consultant (?:votre|les)"),
  demoPrepared: W("j'ai pr[ée]par[ée]e? (?:une |la |votre )?démonstration|démonstration (?:que )?(?:j'ai|nous avons) pr[ée]par[ée]e?|nous avons pr[ée]par[ée]e? (?:une |la )?démonstration|ma démonstration|notre démonstration"),
  sendDemo: W("vous l'envoyer"),
  placeholder: /\{\{[^}]*\}\}/g,
  url: /\bhttps?:\/\/\S+|\bwww\.\S+|\b[\w-]+\.(?:com|net|org|info|biz|gn|fr|io|co|app|site|shop)\b/gi,
  email: /[\w.+-]+@[\w-]+\.[\w.-]+/g,
  refusalPitch: W("démonstration|tarifs?|prix|offre|proposition|site web|rendez-vous|disponible|présenter|échange"),
} as const;

const issue = (code: string, message: string, severity: CheckIssue["severity"] = "blocking"): CheckIssue => ({ code, severity, message });

const fr = (iso: string) => {
  const d = new Date(iso);
  const dd = String(d.getUTCDate()).padStart(2, "0"), mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return [`${dd}/${mm}`, `${dd}/${mm}/${d.getUTCFullYear()}`, `${d.getUTCDate()}/${d.getUTCMonth() + 1}`];
};

export interface MessageToCheck {
  channel: Channel;
  kind: Kind;
  subject: string | null;
  body: string;
}

/** Applique toutes les règles. `grounding` décrit ce que le brouillon prétend établi ; `ctx` ce que les agents précédents ont réellement établi. */
export function checkMessage(msg: MessageToCheck, ctx: OutreachContext, grounding: Grounding): CheckReport {
  const blocking: CheckIssue[] = [];
  const warnings: CheckIssue[] = [];
  const text = `${msg.subject ?? ""}\n${msg.body}`;
  const placeholders = [...new Set(text.match(PATTERNS.placeholder) ?? [])];

  // forme et canal
  if (msg.body.trim() === "") blocking.push(issue("empty", "Le message est vide."));
  const max = MAX_CHARS[msg.channel];
  if (msg.body.length > max) blocking.push(issue("too_long", `Message trop long pour ce canal (${msg.body.length} > ${max} caractères).`));
  if (msg.channel === "email" && (!msg.subject || msg.subject.trim() === "")) blocking.push(issue("missing_subject", "Un e-mail exige un objet."));
  if (msg.channel !== "email" && msg.subject) blocking.push(issue("subject_not_allowed", "Seul un e-mail a un objet."));
  if (msg.subject && msg.subject.length > 200) blocking.push(issue("subject_too_long", "Objet trop long (200 caractères au plus)."));
  if (msg.channel === "sms" && msg.body.length > 160) warnings.push(issue("sms_segments", "Plus de 160 caractères : le SMS sera découpé en plusieurs segments.", "warning"));

  // jamais prétendre avoir contacté l'entreprise (sauf relance référençant un message réellement envoyé)
  const sent = ctx.priorMessages.filter((m) => m.status === "sent_manually" && m.sentAt);
  if (PATTERNS.falseContact.test(text)) blocking.push(issue("false_contact_claim", "Le message prétend à un échange ou à un contact antérieur qui n'a pas eu lieu."));
  if (msg.kind !== "follow_up" && msg.kind !== "info_reply" && PATTERNS.priorMessageRef.test(text) && sent.length === 0) blocking.push(issue("false_contact_claim", "Le message évoque un message précédent : aucun n'a été envoyé."));
  if (msg.kind === "follow_up") {
    const dates = sent.flatMap((m) => fr(m.sentAt!));
    if (sent.length === 0) blocking.push(issue("no_prior_contact", "Une relance suppose un message réellement envoyé : aucun ne l'a été."));
    else if (!dates.some((d) => text.includes(d))) warnings.push(issue("missing_prior_reference", "La relance ne cite pas la date du message précédent.", "warning"));
  }
  if (PATTERNS.impersonation.test(text)) blocking.push(issue("impersonation", "Le message se fait passer pour un client, un employé ou un membre de l'entreprise."));
  if (PATTERNS.guarantee.test(text)) blocking.push(issue("guarantee", "Le message promet ou garantit un résultat commercial."));
  if (PATTERNS.pressure.test(text)) blocking.push(issue("pressure", "Ton agressif, urgence artificielle ou pression : refusé."));

  // aucune observation sans constat vérifié ; aucun constat sans source
  const allowedFindings = new Set(grounding.findings.map((f) => f.id));
  const usable = ctx.audit?.findings.filter((f) => allowedFindings.has(f.id)).length ?? 0;
  if (PATTERNS.observationLead.test(text) && grounding.findings.length === 0) blocking.push(issue("ungrounded_observation", "Le message prétend avoir observé quelque chose, sans constat vérifié à l'appui."));
  if (grounding.findings.length > 0 && usable !== grounding.findings.length) blocking.push(issue("unknown_finding", "Un constat cité n'existe pas dans le rapport d'audit."));
  for (const f of grounding.findings) if (!msg.body.includes(f.phrase)) warnings.push(issue("edited_observation", `Le constat « ${f.id} » n'apparaît plus tel qu'établi : relisez-le avant validation.`, "warning"));

  // hypothèses et contradictions : jamais présentées comme des faits
  for (const f of ctx.dossier?.facts ?? []) {
    if (f.value === null || f.value.trim().length < 4) continue;
    const v = f.value.trim().toLowerCase();
    if (!text.toLowerCase().includes(v)) continue;
    if (f.conflict || ctx.dossier!.conflictKeys.includes(f.key)) blocking.push(issue("contradicted_fact_used", `Une information contradictoire (${f.key}) est utilisée comme un fait.`));
    else if (f.status === "INFERRED") blocking.push(issue("inferred_as_fact", `Une hypothèse (${f.key}) est présentée comme un fait.`));
  }

  // démonstration : n'existe pour un message que validée par un humain ; l'envoi par l'agence n'est annoncé que si un export est actif
  const mode = demoMode(ctx.demo);
  if (mode === "none" && PATTERNS.demoPrepared.test(text)) blocking.push(issue("demo_not_available", "Le message annonce une démonstration préparée : aucune n'est validée."));
  if (mode !== "exportable" && PATTERNS.sendDemo.test(text)) blocking.push(issue("export_not_available", "Le message propose d'envoyer la démonstration : aucun export n'est actif."));
  if (msg.kind === "demo_presentation" && mode === "none") blocking.push(issue("demo_not_available", "Aucune démonstration validée à présenter."));

  // liens, adresses : jamais inventés
  const domain = (ctx.prospect.websiteDomain ?? "").toLowerCase();
  for (const u of text.match(PATTERNS.url) ?? []) if (!domain || !u.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").startsWith(domain.replace(/^www\./, ""))) blocking.push(issue("unknown_link", `Lien ou adresse non autorisé : ${u}`));
  if (PATTERNS.email.test(text)) blocking.push(issue("unknown_email", "Adresse e-mail non autorisée dans le texte."));

  // aucun chiffre qui ne vienne pas du dossier ou des messages réellement envoyés
  const sources = [ctx.prospect.name, ctx.prospect.city ?? "", ctx.prospect.websiteDomain ?? "", ...grounding.facts.map((f) => f.value), ...grounding.findings.flatMap((f) => [f.evidence, f.phrase]), ...sent.flatMap((m) => fr(m.sentAt!))].join("\n");
  const scanned = text.replace(/^\s*\d\.\s/gm, "").replace(/\{\{[^}]*\}\}/g, "");
  for (const n of new Set(scanned.match(/\d+(?:[.,/]\d+)*/g) ?? [])) if (!sources.includes(n)) blocking.push(issue("invented_number", `Nombre non établi par le dossier : ${n} (prix, durée, année et chiffres ne s'inventent pas).`));

  // désinscription et réponse à un refus
  const hasOptOut = text.includes(OPT_OUT.default) || text.includes(OPT_OUT.sms) || /ne (?:plus )?(?:me |nous )?(?:recontacter|recontactez|contacter|écrire|solliciter)|répondez stop/i.test(text);
  if (msg.kind !== "refusal_reply" && !hasOptOut) blocking.push(issue("missing_opt_out", "Tout message de prospection doit offrir un moyen simple de refuser d'être recontacté."));
  if (msg.kind === "refusal_reply" && PATTERNS.refusalPitch.test(msg.body)) blocking.push(issue("pitch_in_refusal_reply", "Une réponse à un refus ne contient aucune offre ni relance commerciale."));

  // ton : avertissements
  if ((text.match(/!/g) ?? []).length > 1) warnings.push(issue("exclamation", "Plusieurs points d'exclamation : ton à adoucir.", "warning"));
  if ((text.match(/\b[A-ZÉÈÀ]{4,}\b/g) ?? []).filter((w) => w !== "STOP").length > 1) warnings.push(issue("shouting", "Mots en majuscules : ton à adoucir.", "warning"));
  if (grounding.findings.length === 0 && (msg.kind === "first_approach") && mode === "none") warnings.push(issue("no_verified_observation", "Aucun constat vérifié ni démonstration : message d'introduction neutre seulement.", "warning"));
  if (placeholders.length > 0) warnings.push(issue("placeholders", `Emplacements à compléter par un humain avant validation : ${placeholders.join(", ")}`, "warning"));

  const unique = (xs: CheckIssue[]) => xs.filter((x, i) => xs.findIndex((y) => y.code === x.code && y.message === x.message) === i);
  const b = unique(blocking);
  return { ok: b.length === 0, blocking: b, warnings: unique(warnings), placeholders, chars: msg.body.length };
}

/** Peut-on valider ce message maintenant ? Règles respectées ET aucun emplacement non renseigné. */
export function validationBlockers(report: CheckReport): string[] {
  return [...report.blocking.map((b) => b.message), ...(report.placeholders.length > 0 ? [`Emplacement(s) à compléter : ${report.placeholders.join(", ")}`] : [])];
}
