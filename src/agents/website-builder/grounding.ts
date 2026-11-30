import type { Dossier } from "@/agents/business-research/dossier";
import { ctasOf, textsOf, type SiteConfig } from "./config";

/**
 * Ancrage : chaque texte « confirmé » ou « déclaré » de la configuration DOIT être contenu dans la valeur d'un fait CONFIRMED du
 * dossier qu'il cite ; chaque prix, numéro ou adresse électronique de bouton doit être celui du fait. C'est la défense contre un
 * planificateur (ou un futur gabarit) qui inventerait une information : l'erreur est levée AVANT toute génération.
 */
export class UngroundedContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UngroundedContentError";
  }
}

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9@+.]+/g, " ").trim();

function valuesOf(f: Dossier["facts"][number]): string[] {
  const out: string[] = [];
  if (f.value) out.push(f.value);
  const j = f.valueJson as Record<string, unknown> | null;
  if (j && typeof j === "object") for (const k of ["description", "question", "answer", "quote", "item"]) if (typeof j[k] === "string") out.push(j[k] as string);
  return out.map(norm);
}

export function assertGrounded(config: SiteConfig, dossier: Dossier): void {
  const facts = new Map(dossier.facts.map((f) => [f.id, f]));
  const fail = (msg: string): never => { throw new UngroundedContentError(msg); };
  for (const p of config.pages) {
    for (const s of p.sections) {
      for (const t of textsOf(s)) {
        const { origin, factIds } = t.prov;
        if (origin !== "confirmed" && origin !== "declared") continue;
        const text = norm(t.text);
        const ok = factIds.some((id) => {
          const f = facts.get(id);
          return f && f.status === "CONFIRMED" && !f.conflict && valuesOf(f).some((v) => v.includes(text));
        });
        if (!ok) fail(`Texte non ancré dans un fait confirmé : « ${t.text.slice(0, 60)} » (${factIds.join(", ") || "aucun fait"})`);
        if (origin === "declared" && !factIds.every((id) => facts.get(id)?.selfDeclared)) fail(`Texte « déclaré » dont le fait n'est pas une affirmation de l'entreprise : « ${t.text.slice(0, 40)} »`);
      }
      if (s.type === "services" || s.type === "products") {
        for (const it of s.items) {
          if (!it.price) continue;
          const f = facts.get(it.price.factId);
          const j = f?.valueJson as { amount?: number; currency?: string } | null;
          if (!f || f.status !== "CONFIRMED" || f.conflict || j?.amount !== it.price.amount || j?.currency !== it.price.currency) fail(`Prix non ancré : ${it.name.text} ${it.price.amount} ${it.price.currency}`);
        }
      }
      for (const c of ctasOf(s)) {
        if (c.kind === "page") continue;
        const f = c.prov.factIds.map((id) => facts.get(id))[0];
        const digits = (v: string) => v.replace(/\D/g, "");
        const same = f && f.status === "CONFIRMED" && !f.conflict && (c.kind === "email" ? (f.value ?? "").toLowerCase() === c.target.toLowerCase() : digits(f.value ?? "").endsWith(digits(c.target).slice(-8)));
        if (!same) fail(`Bouton « ${c.label} » : cible non ancrée (${c.target}).`);
      }
    }
  }
  const name = config.identity.name;
  if (name.prov.origin === "confirmed" && !name.prov.factIds.every((id) => facts.get(id)?.status === "CONFIRMED")) fail("Nom commercial non ancré.");
}
