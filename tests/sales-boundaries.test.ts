import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS } from "@/agents";

/**
 * Frontières du Sales Manager vérifiées sur le code source : l'agent PRÉPARE ; il ne confirme aucun paiement, n'accepte aucun devis, ne dépense rien, ne crée
 * aucune infrastructure et n'appelle aucun service. Les actes engageants sont confinés aux actions du tableau de bord (rôle humain).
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
const AGENT_FILES = walk(join(ROOT, "src/agents/sales-manager"));
const UI_FILES = walk(join(ROOT, "src/app/sales"));
const all = (files: string[]) => files.map((f) => ({ f: rel(f), s: src(f) }));
const MIGRATION = readFileSync(join(ROOT, "supabase/migrations/20261201000013_sales_manager.sql"), "utf8");

describe("le Sales Manager n'a aucun moyen de joindre un service, d'encaisser ou de dépenser", () => {
  it("aucun module réseau, sous-processus, système de fichiers ni navigateur ; ni fetch ni accès à l'environnement", () => {
    for (const { f, s } of all(AGENT_FILES)) {
      expect(s, f).not.toMatch(/node:(net|http|https|http2|tls|dns|dgram|child_process|worker_threads|cluster|fs)|undici|playwright|require\(/);
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|WebSocket|process\.env|eval\(|new Function/);
    }
    for (const { f, s } of all(UI_FILES)) {
      expect(s, f).not.toMatch(/(^|[^.\w])fetch\s*\(|XMLHttpRequest|node:(net|http|https|child_process|fs)|dangerouslySetInnerHTML/);
    }
  });

  it("aucun fournisseur de paiement, de messagerie, d'infrastructure ni de banque ; aucune clé", () => {
    for (const { f, s } of all([...AGENT_FILES, ...UI_FILES])) {
      expect(s, f).not.toMatch(/stripe|paypal|flutterwave|paystack|orange[- ]?money[- ]?api|momo[- ]?api|mtn[- ]?momo|wave\.com|checkout\.session|paymentIntent|payment_intent|charge\.create|transfers?\.create|payouts?\./i);
      expect(s, f).not.toMatch(/\b(vercel|supabase|netlify|cloudflare|aws|gcp)\b|DATABASE_URL|API_KEY|SERVICE_ROLE|apiKey|Bearer |nodemailer|twilio|sendgrid|mailto:|wa\.me\/\w|api\.whatsapp/i);
      expect(s, f).not.toMatch(/\biban\b|\bswift\b|\bbic\b|rib\b|account_number|numéro de compte/i);
    }
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((n) => /stripe|paypal|flutterwave|paystack|payment|billing|mobile-?money|vercel|supabase-js|aws-sdk|nodemailer|twilio/i.test(n))).toEqual([]);
  });

  it("aucune écriture hors des tables commerciales (et aucune table de production, de déploiement, de paiement hérité ou de clients)", () => {
    for (const { f, s } of all([...AGENT_FILES, ...UI_FILES])) {
      expect(s, f).not.toMatch(/agency\.(deployments|payments|deals|clients|production_projects|production_packages|messages)\b/);
      const writes = [...s.matchAll(/(insert\s+into|update|delete\s+from)\s+agency\.(\w+)/gi)].map((m) => m[2]!);
      expect(writes.filter((t) => !t.startsWith("sales_")), f).toEqual([]);
    }
  });

  it("l'agent ne met aucune tâche en file : il ne déclenche ni déploiement, ni provision, ni envoi", () => {
    expect(AGENT_FILES.filter((f) => /enqueue_job/.test(src(f))).map(rel)).toEqual([]);
    const agent = src(join(ROOT, "src/agents/sales-manager/agent.ts"));
    expect([...agent.matchAll(/next: \[[^\]]*\]/g)].every((m) => m[0] === "next: []")).toBe(true);
    expect(agent).not.toMatch(/provision|publish_demo|prepare_package|draft_outreach/);
    const act = src(join(ROOT, "src/app/sales/actions.ts"));
    expect([...act.matchAll(/enqueue_job\('(\w+)'/g)].map((m) => m[1])).toEqual(["follow_up"]);
  });
});

describe("séparation des rôles : l'agent propose, un humain décide", () => {
  it("la partie « agent » du dépôt n'a aucune méthode humaine (confirmer, valider, accepter, déclarer, configurer) ni identité d'administrateur", () => {
    const repo = src(join(ROOT, "src/agents/sales-manager/repository.ts"));
    const cut = repo.indexOf("class SalesAdminRepository");
    expect(cut).toBeGreaterThan(0);
    const agentPart = repo.slice(0, cut);
    const adminPart = repo.slice(cut);
    expect(agentPart).not.toMatch(/'human'|adminUserId|app_admin|admin_user_id|confirmed_by|validated_by|sent_by|rejected_by|declared_by|resolved_by|uploaded_by/);
    expect(agentPart).not.toMatch(/insert into agency\.(sales_payments|sales_quote_decisions|sales_documents|sales_prices|sales_price_items|sales_discounts|sales_settings|sales_currencies|sales_payment_methods)/i);
    for (const verb of ["confirmPayment", "rejectPayment", "declarePayment", "recordDecision", "validateVersion", "markQuoteSent", "validateHandoff", "setPrice", "updateSettings", "upsertPriceItem", "upsertDiscount", "upsertCurrency", "upsertPaymentMethod", "transition", "confirm", "addDocument", "resolveBlocker"]) {
      expect(adminPart, verb).toContain(`async ${verb}(`);
      expect(agentPart, verb).not.toContain(`async ${verb}(`);
    }
    for (const { f, s } of all(AGENT_FILES.filter((p) => !p.endsWith("repository.ts")))) expect(s, f).not.toMatch(/app_admin|app\.admin_user_id|adminUserId|'human'/);
  });

  it("le rôle d'administration n'apparaît que dans les actions du tableau de bord ; les pages lisent avec les privilèges de la prospection", () => {
    const files = all(UI_FILES);
    expect(files.filter(({ s }) => /app_admin/.test(s)).map(({ f }) => f)).toEqual(["src/app/sales/actions.ts"]);
    for (const { f, s } of files.filter(({ f }) => /(page\.tsx|route\.ts)$/.test(f))) {
      expect(s, f).toMatch(/app_prospecting/);
      expect(s, f).not.toMatch(/app_admin|NEXT_PUBLIC/);
    }
    expect(src(join(ROOT, "src/app/sales/actions.ts"))).toMatch(/^"use server"|"use server"/);
  });

  it("aucune action du tableau de bord ne confirme ou n'accepte sans case de confirmation explicite", () => {
    const act = src(join(ROOT, "src/app/sales/actions.ts"));
    for (const name of ["confirmPayment", "recordDecision", "markQuoteSent", "validateHandoff"]) {
      const body = act.slice(act.indexOf(`export async function ${name}(`), act.indexOf("export async function", act.indexOf(`export async function ${name}(`) + 10));
      expect(body, name).toMatch(/confirm: z\.literal\("yes"/);
    }
  });

  it("l'agent est enregistré en A1 (consomme follow_up, ne produit rien) et branché au runner de prospection, pas à celui de production", () => {
    const a = AGENTS.find((x) => x.id === "sales-manager")!;
    expect(a).toMatchObject({ autonomy: "A1", status: "in_progress", consumes: ["follow_up"], produces: [] });
    expect(AGENTS.filter((x) => x.consumes.includes("follow_up")).map((x) => x.id)).toEqual(["sales-manager"]);
    expect(src(join(ROOT, "src/runners/handlers.ts"))).toMatch(/follow_up: new SalesManagerAgent\(/);
    expect(src(join(ROOT, "src/runners/production.ts"))).not.toMatch(/sales|SalesManager/i);
  });

  it("les montants sont des entiers en unités mineures : aucun nombre à virgule flottante ni conversion de devise", () => {
    for (const { f, s } of all(AGENT_FILES)) {
      expect(s, f).not.toMatch(/exchange_?rate|fxRate|convertCurrency|toFixed\(|parseFloat\(/i);
    }
  });
});

describe("migration 13", () => {
  it("locale : avertissement, sans extension ni droit de production, sans suppression, chaque table sous RLS, historiques en ajout seul", () => {
    expect(MIGRATION).toMatch(/NE PAS APPLIQUER À DISTANCE/);
    expect(MIGRATION).not.toMatch(/create extension|grant [^;]*to app_production|alter table agency\.(deployments|payments|messages|deals|clients|production_projects)\b/i);
    expect(MIGRATION).toMatch(/revoke all on agency\.%I from public/);
    expect(MIGRATION).toMatch(/enable row level security/);
    expect((MIGRATION.match(/sales_append_only/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(MIGRATION).not.toMatch(/\bdrop table\b|\btruncate\b|grant delete on agency\.sales_(payments|events|quote_decisions|opportunities|quote_versions)/i);
  });
  it("plancher d'acompte de 50 % inscrit dans les contraintes ; les barrières de production existantes sont étendues, pas contournées", () => {
    expect(MIGRATION).toMatch(/min_deposit_bps\s+integer not null default 5000 check \(min_deposit_bps between 5000 and 10000\)/);
    expect(MIGRATION).toMatch(/deposit_bps\s+integer not null check \(deposit_bps between 5000 and 10000\)/);
    expect(MIGRATION).toMatch(/create or replace function agency\.deposit_paid/);
    expect(MIGRATION).toMatch(/create or replace function agency\.fully_paid/);
    expect(MIGRATION).not.toMatch(/security definer[^$]*\$\$[^$]*update agency\.sales_payments/i);
  });
});
