import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS } from "@/agents";
import { loadProspectingEnv } from "@/core/env";
import { PLAN, TEMPLATES, MAX_CHARS } from "@/agents/outreach/templates";
import { CHANNELS, KINDS } from "@/agents/outreach/types";

/**
 * Frontières de l'Outreach vérifiées sur le code source : AUCUN envoi, AUCUN compte connecté, aucun réseau, aucun paiement ; actes humains confinés ;
 * l'agent n'a aucun moyen d'agir à la place d'un humain.
 */
const ROOT = process.cwd();
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
};
const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
const src = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
const AGENT_FILES = walk(join(ROOT, "src/agents/outreach"));
const UI_FILES = walk(join(ROOT, "src/app/outreach"));
const all = (files: string[]) => files.map((f) => ({ f: rel(f), s: src(f) }));

describe("l'Outreach n'a aucun moyen d'envoyer un message ni de se connecter à un service", () => {
  it("aucun module réseau, sous-processus, système de fichiers ou navigateur ; ni fetch ni accès à l'environnement ; aucun client de messagerie", () => {
    for (const { f, s } of all(AGENT_FILES)) {
      expect(s, f).not.toMatch(/node:(net|http|https|http2|tls|dns|dgram|child_process|worker_threads|cluster|fs)|undici|playwright|require\(/);
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|WebSocket|process\.env|eval\(|new Function/);
      expect(s, f).not.toMatch(/nodemailer|smtp|twilio|sendgrid|mailgun|postmark|baileys|whatsapp-web|wa\.me\/\w|api\.whatsapp|graph\.facebook|telegram|sms-?gateway|mailto:|imap|pop3/i);
    }
    for (const { f, s } of all(UI_FILES)) {
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|nodemailer|smtp|twilio|sendgrid|mailgun|api\.whatsapp|mailto:|wa\.me\/\w|window\.open|location\.href\s*=/i);
    }
  });

  it("aucune dépendance de messagerie ni de service de communication dans le projet", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(names.filter((n) => /mail|smtp|twilio|whatsapp|baileys|sendgrid|telegram|sms|vonage|nexmo|messagebird|africastalking/i.test(n))).toEqual([]);
  });

  it("aucune référence à un fournisseur d'infrastructure, de paiement ou à une clé ; aucune écriture hors des tables d'approche (et des listes d'exclusion pour une opposition)", () => {
    for (const { f, s } of all([...AGENT_FILES, ...UI_FILES.filter((u) => !u.endsWith("actions.ts"))])) {
      expect(s, f).not.toMatch(/\b(vercel|supabase|stripe|netlify|cloudflare|aws|gcp)\b|DATABASE_URL|API_KEY|SERVICE_ROLE|apiKey|Bearer /i);
      expect(s, f).not.toMatch(/agency\.(deployments|payments|deals|messages|clients|production_packages)/);
      const writes = [...s.matchAll(/(insert\s+into|update|delete\s+from)\s+agency\.(\w+)/gi)].map((m) => m[2]!);
      expect(writes.filter((t) => !t.startsWith("outreach_") && !["suppression_list", "contacts", "businesses"].includes(t)), f).toEqual([]);
    }
    const act = src(join(ROOT, "src/app/outreach/actions.ts"));
    expect(act).not.toMatch(/agency\.(deployments|payments|deals|messages)/);
  });

  it("l'agent n'écrit ni la liste de suppression, ni les coordonnées, ni le statut commercial : ces actes sont dans la classe des actes humains", () => {
    const repo = src(join(ROOT, "src/agents/outreach/repository.ts"));
    const agentPart = repo.slice(0, repo.indexOf("class OutreachAdminRepository"));
    expect(agentPart).not.toMatch(/suppression_list|update agency\.contacts|update agency\.businesses|insert into agency\.outreach_communications|insert into agency\.outreach_followups/);
    expect(agentPart).not.toMatch(/'human'|adminUserId|app_admin/);
    const adminPart = repo.slice(repo.indexOf("class OutreachAdminRepository"));
    for (const verb of ["editMessage", "validateMessage", "rejectMessage", "markSent", "logReply", "decide", "cancelFollowup", "updateCampaign"]) {
      expect(adminPart).toContain(`async ${verb}(`);
      expect(agentPart).not.toContain(`async ${verb}(`);
    }
    for (const { f, s } of all(AGENT_FILES.filter((p) => !p.endsWith("repository.ts")))) expect(s, f).not.toMatch(/app_admin|app\.admin_user_id|adminUserId|'human'/);
  });

  it("l'agent ne met aucune tâche en file (aucun envoi, aucune publication, aucune suite) et ne fait que préparer", () => {
    expect(AGENT_FILES.filter((f) => /enqueue_job/.test(src(f))).map(rel)).toEqual([]);
    const agent = src(join(ROOT, "src/agents/outreach/agent.ts"));
    expect(agent.match(/next: \[[^\]]*\]/g)).toEqual(["next: []", "next: []"]);
    const act = src(join(ROOT, "src/app/outreach/actions.ts"));
    expect([...act.matchAll(/enqueue_job\('(\w+)'/g)].map((m) => m[1])).toEqual(["draft_outreach", "draft_outreach"]);
  });
});

describe("rôles, registre et configuration", () => {
  it("le rôle d'administration n'apparaît que dans les actions du tableau de bord ; les pages lisent avec les privilèges de la prospection", () => {
    const files = all(UI_FILES);
    expect(files.filter(({ s }) => /app_admin/.test(s)).map(({ f }) => f)).toEqual(["src/app/outreach/actions.ts"]);
    for (const { f, s } of files.filter(({ f }) => f.endsWith("page.tsx"))) {
      expect(s, f).toMatch(/app_prospecting/);
      expect(s, f).not.toMatch(/app_admin|NEXT_PUBLIC|dangerouslySetInnerHTML/);
    }
  });

  it("l'agent est enregistré en A1, consomme draft_outreach, ne produit rien ; il est branché dans le runner de prospection", () => {
    const a = AGENTS.find((x) => x.id === "outreach")!;
    expect(a).toMatchObject({ number: 6, autonomy: "A1", status: "in_progress", consumes: ["draft_outreach"], produces: [] });
    expect(AGENTS.filter((x) => x.consumes.includes("draft_outreach")).map((x) => x.id)).toEqual(["outreach"]);
    expect(src(join(ROOT, "src/runners/handlers.ts"))).toMatch(/draft_outreach: new OutreachAgent\(/);
    expect(src(join(ROOT, "src/runners/production.ts"))).not.toMatch(/outreach/i);
  });

  it("l'identité de l'expéditeur est facultative (jamais inventée) ; aucune clé n'est requise", () => {
    const env = loadProspectingEnv({});
    expect(env.OUTREACH_AGENCY_NAME).toBeUndefined();
    expect(env.OUTREACH_SENDER_NAME).toBeUndefined();
    expect(loadProspectingEnv({ OUTREACH_AGENCY_NAME: "Atelier", OUTREACH_SENDER_NAME: "Awa" }).OUTREACH_SENDER_NAME).toBe("Awa");
  });
});

describe("modèles et migration", () => {
  it("chaque canal a ses propres modèles pour chaque objet ; les variantes prévues existent ; les limites suivent le catalogue SQL", () => {
    for (const c of CHANNELS) for (const k of KINDS) {
      expect(PLAN[c][k].length, `${c}/${k}`).toBeGreaterThan(0);
      for (const v of PLAN[c][k]) expect(TEMPLATES[c][k]?.[v], `${c}/${k}/${v}`).toBeTruthy();
    }
    const sql = readFileSync(join(ROOT, "supabase/migrations/20261201000012_outreach.sql"), "utf8");
    for (const c of CHANNELS) expect(sql).toMatch(new RegExp(`\\('${c}', '[^']+', ${MAX_CHARS[c]}, `));
    expect(new Set(CHANNELS.map((c) => JSON.stringify(PLAN[c].first_approach))).size).toBeGreaterThan(1); // pas un modèle unique pour tous
  });

  it("migration 12 : locale, sans extension, sans droit pour la production, comptes externes impossibles, historiques en ajout seul", () => {
    const sql = readFileSync(join(ROOT, "supabase/migrations/20261201000012_outreach.sql"), "utf8");
    expect(sql).toMatch(/NE PAS APPLIQUER À DISTANCE/);
    expect(sql).not.toMatch(/create extension|app_production|alter table agency\.(deployments|payments|messages|deals)/i);
    expect(sql).toMatch(/account_connected boolean not null default false check \(account_connected = false\)/);
    expect(sql).toMatch(/revoke all on agency\.%I from public/);
    expect((sql.match(/outreach_append_only/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });
});
