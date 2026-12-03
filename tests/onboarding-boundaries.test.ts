import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS } from "@/agents";
import { DisabledInfrastructureGateway, ExternalCallsDisabledError } from "@/agents/client-onboarding/infrastructure";

/**
 * Frontières du Client Onboarding vérifiées sur le code source : l'agent PRÉPARE ; il ne confirme aucun paiement, ne valide rien au nom du client, ne crée aucun
 * compte, n'achète aucun domaine, ne déploie rien et n'appelle aucun service. Les actes engageants sont confinés aux actions du tableau de bord (rôle humain).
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
const AGENT_FILES = walk(join(ROOT, "src/agents/client-onboarding"));
const UI_FILES = walk(join(ROOT, "src/app/onboarding"));
const all = (files: string[]) => files.map((f) => ({ f: rel(f), s: src(f) }));
const MIGRATION = readFileSync(join(ROOT, "supabase/migrations/20261201000014_client_onboarding.sql"), "utf8");

describe("l'onboarding n'a aucun moyen de joindre un service, de créer un compte ou de déployer", () => {
  it("aucun module réseau, sous-processus, système de fichiers ni navigateur ; ni fetch ni accès à l'environnement", () => {
    for (const { f, s } of all(AGENT_FILES)) {
      expect(s, f).not.toMatch(/node:(net|http|https|http2|tls|dns|dgram|child_process|worker_threads|cluster|fs)|undici|playwright|require\(/);
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|WebSocket|process\.env|eval\(|new Function/);
    }
    for (const { f, s } of all(UI_FILES)) {
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|node:(net|http|https|child_process|fs)|dangerouslySetInnerHTML/);
    }
  });

  it("aucune bibliothèque cliente d'infrastructure, de paiement ou de messagerie ; aucune clé ni secret", () => {
    for (const { f, s } of all([...AGENT_FILES, ...UI_FILES])) {
      expect(s, f).not.toMatch(/from "(@vercel\/|@supabase\/|vercel|supabase|stripe|twilio|nodemailer|aws-sdk|@aws-sdk)/);
      expect(s, f).not.toMatch(/DATABASE_URL|process\.env|Bearer [A-Za-z0-9]/);
      // les détecteurs de secrets (infrastructure.ts, testing.ts) contiennent des MOTIFS de secrets : ils sont les seuls à les nommer
      if (!/\/(infrastructure|testing)\.ts$/.test(f)) expect(s, f).not.toMatch(/SERVICE_ROLE_KEY|sk_live|sk_test|eyJ[A-Za-z0-9_-]{20,}|BEGIN [A-Z ]*PRIVATE KEY|apiKey/);
      expect(s, f).not.toMatch(/stripe|paypal|flutterwave|paystack|checkout\.session|paymentIntent|payment_intent|charge\.create|transfers?\.create|payouts?\./i);
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => /stripe|paypal|flutterwave|paystack|billing|vercel|supabase-js|@supabase|aws-sdk|nodemailer|twilio/i.test(n))).toEqual([]);
  });

  it("la passerelle d'infrastructure est désactivée : chaque opération externe est refusée, rien n'est jamais appelé", async () => {
    const gw = new DisabledInfrastructureGateway();
    const ops = Object.getOwnPropertyNames(Object.getPrototypeOf(gw)).filter((n) => n !== "constructor");
    expect(ops.length).toBeGreaterThan(3);
    for (const op of ops) {
      const fn = (gw as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[op]!;
      await expect(Promise.resolve().then(() => fn.call(gw, {})), op).rejects.toBeInstanceOf(ExternalCallsDisabledError);
    }
    expect(src(join(ROOT, "src/agents/client-onboarding/agent.ts"))).not.toMatch(/Gateway|infrastructure\//);
  });

  it("aucune écriture hors des tables d'onboarding (hors note de transmission au Sales Manager) ; aucune table de production, de déploiement ou de paiement", () => {
    for (const { f, s } of all([...AGENT_FILES, ...UI_FILES])) {
      expect(s, f).not.toMatch(/agency\.(deployments|payments|deals|clients|production_projects|production_packages|messages)\b/);
      const writes = [...s.matchAll(/(insert\s+into|update|delete\s+from)\s+agency\.(\w+)/gi)].map((m) => m[2]!);
      expect(writes.filter((t) => !t.startsWith("onb_") && t !== "sales_negotiation_notes"), f).toEqual([]);
      expect(s, f).not.toMatch(/(insert\s+into|update)\s+agency\.sales_(payments|quote_|handoffs|opportunities|price|settings|discounts|currencies)/i);
    }
  });

  it("seule la tâche de préparation est mise en file ; jamais de provision, de déploiement ni d'envoi", () => {
    const enq = AGENT_FILES.filter((f) => /enqueue_job/.test(src(f))).map(rel);
    expect(enq).toEqual([]);   // l'agent renvoie des tâches suivantes au moteur, il ne les insère pas lui-même
    const agent = src(join(ROOT, "src/agents/client-onboarding/agent.ts"));
    expect([...agent.matchAll(/step: "(\w+)"/g)].map((m) => m[1])).toEqual(["prepare_package"]);
    expect(agent).not.toMatch(/provision|publish_demo|draft_outreach|follow_up/);
    expect([...src(join(ROOT, "src/app/onboarding/actions.ts")).matchAll(/enqueue_job\('(\w+)'/g)].map((m) => m[1])).toEqual(["prepare_package"]);
  });
});

describe("séparation des rôles : l'agent propose, un humain décide", () => {
  it("la partie « agent » du dépôt n'a aucune méthode humaine ni identité d'administrateur", () => {
    const repo = src(join(ROOT, "src/agents/client-onboarding/repository.ts"));
    const cut = repo.indexOf("class OnboardingAdminRepository");
    expect(cut).toBeGreaterThan(0);
    const agentPart = repo.slice(0, cut);
    const adminPart = repo.slice(cut);
    expect(agentPart).not.toMatch(/'human'|adminUserId|app_admin|admin_user_id/);
    // l'agent peut LIRE ces colonnes (affichage) mais n'écrit jamais l'identité d'un humain
    expect(agentPart).not.toMatch(/(insert\s+into|update)\s+agency\.\w+[^`"]*?\b(verified_by|validated_by|recorded_by|signed_by|uploaded_by|decided_by)\s*(=|,|\))/i);
    for (const verb of ["transition", "validateSpec", "recordDecision", "verifyInfo", "uploadDocument", "signDelivery", "finalizeReport", "classifyInScope", "clearBlock", "updateTech", "recordResult", "setDeliveryItem"]) {
      expect(adminPart, verb).toContain(`async ${verb}(`);
      expect(agentPart, verb).not.toContain(`async ${verb}(`);
    }
    for (const { f, s } of all(AGENT_FILES.filter((p) => !p.endsWith("repository.ts")))) expect(s, f).not.toMatch(/app_admin|app\.admin_user_id|adminUserId|'human'/);
  });

  it("le rôle d'administration n'apparaît que dans les actions du tableau de bord ; les pages lisent avec les privilèges de la prospection", () => {
    const files = all(UI_FILES);
    expect(files.filter(({ s }) => /app_admin/.test(s)).map(({ f }) => f)).toEqual(["src/app/onboarding/actions.ts"]);
    for (const { f, s } of files.filter(({ f }) => /(page\.tsx|route\.ts)$/.test(f))) {
      expect(s, f).toMatch(/app_prospecting/);
      expect(s, f).not.toMatch(/app_admin|NEXT_PUBLIC/);
    }
    expect(src(join(ROOT, "src/app/onboarding/actions.ts"))).toMatch(/"use server"/);
  });

  it("une action serveur n'exporte que des fonctions asynchrones ; chaque acte engageant exige une case de confirmation explicite", () => {
    const act = src(join(ROOT, "src/app/onboarding/actions.ts"));
    expect([...act.matchAll(/^export (?!async function)(.+)$/gm)].map((m) => m[0])).toEqual([]);
    const body = (name: string) => act.slice(act.indexOf(`export async function ${name}(`), act.indexOf("export async function", act.indexOf(`export async function ${name}(`) + 10));
    for (const name of ["verifyInfo", "validateSpec", "recordValidation", "finalizeReport", "signDelivery", "cancelProject", "clearBlock", "classifyRequest"]) expect(body(name), name).toMatch(/confirm: yes/);
    expect(body("transition")).toMatch(/confirm: yes\.optional\(\)[\s\S]*Cochez la confirmation/);
  });

  it("l'interface ne confirme aucun paiement : elle renvoie vers « Ventes »", () => {
    for (const { f, s } of all(UI_FILES)) {
      expect(s, f).not.toMatch(/confirmPayment|declarePayment|recordPayment|sales_payments/);
    }
    expect(src(join(ROOT, "src/app/onboarding/[id]/page.tsx"))).toMatch(/Gérer les paiements dans « Ventes »/);
  });

  it("le téléchargement d'un document est toujours une pièce jointe isolée, liée au projet de l'URL", () => {
    const route = src(join(ROOT, "src/app/onboarding/[id]/document/[docId]/route.ts"));
    expect(route).toMatch(/content-disposition.*attachment/);
    expect(route).toMatch(/x-content-type-options.*nosniff/);
    expect(route).toMatch(/default-src 'none'; sandbox/);
    expect(route).toMatch(/repo\.document\(id, docId\)/);
  });

  it("l'agent est enregistré en A1 (consomme prepare_package et provision), branché au runner de prospection pour prepare_package seulement", () => {
    const a = AGENTS.find((x) => x.id === "client-onboarding")!;
    expect(a).toMatchObject({ autonomy: "A1", status: "in_progress" });
    expect(a.consumes).toEqual(expect.arrayContaining(["prepare_package", "provision"]));
    const handlers = src(join(ROOT, "src/runners/handlers.ts"));
    expect(handlers).toMatch(/prepare_package: new ClientOnboardingAgent\(/);
    expect(handlers).not.toMatch(/provision:\s*new/);
    expect(src(join(ROOT, "src/runners/production.ts"))).not.toMatch(/ClientOnboarding|client-onboarding/);
  });

  it("les montants sont des entiers en unités mineures : ni flottants ni conversion de devise", () => {
    for (const { f, s } of all(AGENT_FILES)) expect(s, f).not.toMatch(/exchange_?rate|fxRate|convertCurrency|toFixed\(|parseFloat\(/i);
  });
});

describe("migration 14", () => {
  it("locale : avertissement, aucune extension, aucun droit de production, aucune suppression, RLS sur chaque table", () => {
    expect(MIGRATION).toMatch(/ne s'applique JAMAIS à un Supabase distant/);
    expect(MIGRATION).not.toMatch(/create extension|grant [^;]*to app_production|alter table agency\.(deployments|payments|messages|deals|clients|production_projects)\b/i);
    expect(MIGRATION).toMatch(/enable row level security/);
    expect(MIGRATION).not.toMatch(/\bdrop table\b|\btruncate\b|grant delete on agency\.onb_(events|validations|projects|spec_versions|deliveries)/i);
    expect(MIGRATION).not.toMatch(/health|hlth|platform_id/i);   // aucune relation avec un autre projet
  });
  it("conditions d'entrée écrites en SQL : acompte d'au moins 50 %, confirmé par un administrateur déclaré, devis identique à la version enregistrée", () => {
    expect(MIGRATION).toMatch(/create function agency\.onb_entry_problems/);
    expect(MIGRATION).toMatch(/\* 0\.5|5000/);
    expect(MIGRATION).toMatch(/confirmed_by/);
    expect(MIGRATION).toMatch(/content_hash/);
    expect(MIGRATION).toMatch(/agency\.admins/);
    expect(MIGRATION).not.toMatch(/security definer[^$]*\$\$[^$]*update agency\.(sales_payments|onb_)/i);
  });
});
