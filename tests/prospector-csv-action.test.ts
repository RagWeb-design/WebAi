import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newTestDb, type TestDb } from "./helpers/db";

/** Action « Importer » : la redirection (exception de contrôle) ne doit jamais être avalée par la gestion d'erreur. */
const h = vi.hoisted(() => ({ db: null as unknown, adminId: "" }));
vi.mock("@/db/app-db", () => ({ getAppDb: async () => ({ db: h.db, adminUserId: h.adminId }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`NEXT_REDIRECT ${url}`); } }));
import { importProspects } from "@/app/prospector/actions";

let db: TestDb;
beforeEach(async () => { db = await newTestDb(); h.db = db; h.adminId = db.adminId; });
afterEach(async () => db.close());

const submit = async (csv: string | null, mode = "import", extra: Record<string, string> = {}): Promise<URLSearchParams> => {
  const fd = new FormData();
  fd.set("mode", mode); fd.set("country", "GN"); fd.set("enqueueAudit", "yes");
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  if (csv !== null) fd.set("file", new File([csv], "liste.csv", { type: "text/csv" }));
  const e = await importProspects(fd).then(() => null, (x: Error) => x);
  expect(e?.message).toMatch(/^NEXT_REDIRECT \/prospector\?/);
  return new URL(e!.message.replace("NEXT_REDIRECT ", ""), "http://local").searchParams;
};
const count = async (sql: string) => Number((await db.query<{ n: string }>(sql)).rows[0]!.n);

describe("action importProspects", () => {
  it("import : message de réussite (pas d'erreur NEXT_REDIRECT), prospects créés, tâches d'audit si la case est cochée", async () => {
    const q = await submit("nom,ville\nChez Awa,Conakry\nGarage Bah,Labé");
    expect(q.get("imp")).toMatch(/Import terminé : 2 nouveau/);
    expect(q.get("imperr")).toBeNull();
    expect(await count("select count(*) n from agency.businesses where source = 'manual'")).toBe(2);
    expect(await count("select count(*) n from agency.jobs where step = 'audit'")).toBe(2);
  });
  it("aperçu : rien n'est écrit ; case décochée : aucune tâche", async () => {
    expect((await submit("nom,ville\nChez Awa,Conakry", "preview")).get("imp")).toMatch(/Aperçu \(RIEN n'est enregistré\).*1 à importer/);
    expect(await count("select count(*) n from agency.businesses")).toBe(0);
    const fd = new FormData(); fd.set("mode", "import"); fd.set("country", "GN"); fd.set("file", new File(["nom,ville\nChez Awa,Conakry"], "l.csv"));
    await importProspects(fd).catch(() => undefined);
    expect(await count("select count(*) n from agency.jobs")).toBe(0);
    expect(await count("select count(*) n from agency.businesses")).toBe(1);
  });
  it("erreurs claires : fichier absent, sans colonne nom, formulaire invalide ; rien n'est écrit", async () => {
    expect((await submit(null)).get("imperr")).toMatch(/Choisissez un fichier/);
    expect((await submit("ville\nConakry")).get("imperr")).toMatch(/Colonne « nom »/);
    expect((await submit("nom\nX", "n'importe quoi")).get("imperr")).toMatch(/Formulaire invalide/);
    expect(await count("select count(*) n from agency.businesses")).toBe(0);
  });
});
