import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS } from "@/agents";
import { automaticEdges, HUMAN_HANDOFFS } from "@/agents/agency-orchestrator/dependencies";
import { FORBIDDEN_STEPS, MANUAL_DISPATCH_STEPS } from "@/agents/agency-orchestrator/policies";

/**
 * Frontières du centre de contrôle vérifiées sur le code source. L'orchestrateur COORDONNE : il ne contacte personne, ne touche pas aux paiements,
 * n'exécute aucun agent à la place de son runner, ne crée pas de seconde file et n'applique rien à une base distante.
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
const MODULE = walk(join(ROOT, "src/agents/agency-orchestrator")).map((f) => ({ f: rel(f), s: src(f) }));
const UI = walk(join(ROOT, "src/app/command-center")).map((f) => ({ f: rel(f), s: src(f) }));
const MIGRATION_RAW = readFileSync(join(ROOT, "supabase/migrations/20261201000015_command_center.sql"), "utf8");
const MIGRATION = MIGRATION_RAW.replace(/^\s*--.*$/gm, ""); // le code SQL sans ses commentaires (l'en-tête cite le projet à ne jamais toucher)

describe("le centre de contrôle n'a aucun moyen de joindre un service extérieur", () => {
  it("aucun réseau, sous-processus, fetch, navigateur ni eval dans le module et l'interface", () => {
    for (const { f, s } of [...MODULE, ...UI]) {
      expect(s, f).not.toMatch(/node:(net|http|https|http2|tls|dns|dgram|child_process|worker_threads|cluster)|undici|playwright|(^|[^.\w])require\(\s*["'`]/);
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|WebSocket|eval\(|new Function|dangerouslySetInnerHTML/);
    }
  });
  it("aucune bibliothèque de messagerie, de paiement ou d'infrastructure ; aucun secret", () => {
    for (const { f, s } of [...MODULE, ...UI]) {
      expect(s, f).not.toMatch(/from "(@vercel\/|@supabase\/|vercel|supabase|stripe|twilio|nodemailer|aws-sdk|@aws-sdk)/);
      expect(s, f).not.toMatch(/SERVICE_ROLE_KEY|DATABASE_URL|sk_live|sk_test|eyJ[A-Za-z0-9_-]{20,}|BEGIN [A-Z ]*PRIVATE KEY|apiKey/);
      expect(s, f).not.toMatch(/stripe|paypal|flutterwave|paystack|checkout\.session|payment_intent|charge\.create|payouts?\./i);
    }
  });
  it("l'environnement n'est lu que par data.ts (nom d'expéditeur affiché), jamais par le module", () => {
    for (const { f, s } of MODULE) expect(s, f).not.toMatch(/process\.env/);
    for (const { f, s } of UI) if (!f.endsWith("command-center/data.ts")) expect(s, f).not.toMatch(/process\.env/);
  });
});

describe("l'orchestrateur ne contourne pas les autorisations des agents", () => {
  it("il n'est pas un agent : il ne figure pas dans le registre et n'a aucun contrat", () => {
    expect(AGENTS.map((a) => a.id)).not.toContain("agency-orchestrator");
    expect(AGENTS.some((a) => /orchestrat/i.test(a.id) || /orchestrat/i.test(a.name))).toBe(false);
  });
  it("aucun import d'un exécutant d'agent : les runners existants restent seuls à exécuter", () => {
    for (const { f, s } of MODULE) {
      expect(s, f).not.toMatch(/from "@\/runners\//);
      expect(s, f).not.toMatch(/\.run\(\s*job|processNextJob|handler\.run/);
    }
  });
  it("aucune écriture sur les paiements : ils ne sont que lus (confirmés)", () => {
    for (const { f, s } of [...MODULE, ...UI]) {
      expect(s, f).not.toMatch(/(insert\s+into|update|delete\s+from)\s+agency\.(sales_payments|payments|sales_payment_[a-z_]+)/i);
      expect(s, f).not.toMatch(/confirmPayment|confirm_payment|declarePayment|recordPayment/);
    }
  });
  it("aucun envoi de message, aucune mise en production, aucune création d'infrastructure", () => {
    for (const { f, s } of [...MODULE, ...UI]) {
      expect(s, f).not.toMatch(/\.(send|sendMessage|deploy|provision|publish)\s*\(/);
      expect(s, f).not.toMatch(/Gateway|infrastructure\//);
    }
  });
  it("la file n'est alimentée que par agency.enqueue_job ; aucun insert direct dans agency.jobs, aucune seconde file", () => {
    for (const { f, s } of [...MODULE, ...UI]) {
      expect(s, f).not.toMatch(/insert\s+into\s+agency\.jobs/i);
      expect(s, f).not.toMatch(/create\s+table[^;]*\b(queue|jobs?_queue|task_queue)\b/i);
    }
    expect(MODULE.some(({ s }) => /agency\.enqueue_job/.test(s))).toBe(true);
    expect(MIGRATION).not.toMatch(/insert\s+into\s+agency\.jobs\b/i);
    expect(MIGRATION).not.toMatch(/create\s+table\s+(if\s+not\s+exists\s+)?agency\.(queue|job_queue|task_queue|cmd_queue)\b/i);
  });
  it("« provision » (mise en production) n'est jamais planifiable ni relançable", () => {
    expect(FORBIDDEN_STEPS).toContain("provision");
    expect(MANUAL_DISPATCH_STEPS).not.toContain("provision");
    expect(MIGRATION).toMatch(/step\s*(<>|!=)\s*'provision'|step\s+in\s*\(/i);
  });
});

describe("aucune dépendance automatique n'est inventée", () => {
  it("les liens automatiques sont dérivés des contrats ; les passages de relais humains ne sont jamais automatiques", () => {
    const auto = automaticEdges().map((e) => `${e.from}>${e.to}`);
    const human = HUMAN_HANDOFFS.map((e) => `${e.from}>${e.to}`);
    for (const h of human) expect(auto, h).not.toContain(h);
    expect(human.length).toBeGreaterThanOrEqual(3);
    for (const e of HUMAN_HANDOFFS) expect(e.label.length, `${e.from}>${e.to}`).toBeGreaterThan(5);
  });
});

describe("la migration reste locale et conserve les traces", () => {
  it("aucune référence à un projet distant ; commence par check_function_bodies off", () => {
    expect(MIGRATION).not.toMatch(/supabase\.co|health[\s_-]*platform|dblink|postgres_fdw|copy\s+.*\s+(to|from)\s+program/i);
    expect(MIGRATION_RAW).toMatch(/NE PAS APPLIQUER À DISTANCE/);
    expect(MIGRATION.trimStart()).toMatch(/^set local check_function_bodies = off;/);
  });
  it("aucune suppression de traces : pas de delete/truncate/drop sur les tables d'exécution, incidents, décisions ni événements", () => {
    expect(MIGRATION).not.toMatch(/\b(truncate|drop\s+table)\b/i);
    expect(MIGRATION).not.toMatch(/delete\s+from\s+agency\.(cmd_events|cmd_job_runs|cmd_incident_log|cmd_incidents|cmd_approval_decisions)/i);
    for (const { f, s } of [...MODULE, ...UI]) expect(s, f).not.toMatch(/delete\s+from\s+agency\.(cmd_events|cmd_job_runs|cmd_incident_log|cmd_incidents|cmd_approval_decisions|jobs)\b/i);
  });
  it("toutes les tables cmd_* ont la sécurité par ligne activée (boucle sur le catalogue) et sont retirées à « public »", () => {
    expect(MIGRATION).toMatch(/tablename like 'cmd\\_%'[\s\S]*enable row level security[\s\S]*revoke all on agency\.%I from public/);
    expect([...MIGRATION.matchAll(/create table (?:if not exists )?agency\.(cmd_[a-z_]+)/gi)].length).toBeGreaterThanOrEqual(10);
  });
});
