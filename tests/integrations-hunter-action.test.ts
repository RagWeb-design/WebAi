import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertBusiness, newTestDb, type TestDb } from "./helpers/db";
import { reply } from "./helpers/fake-http";

/**
 * Parcours COMPLET de l'action « Trouver l'e-mail » (configuration → rôle humain → quota → Hunter simulé → base → redirection), sans réseau :
 * `fetch` global est remplacé par un faux Hunter ; la base est locale (PGlite).
 */
const h = vi.hoisted(() => ({ db: null as unknown, adminId: "" }));
vi.mock("@/db/app-db", () => ({ getAppDb: async () => ({ db: h.db, adminUserId: h.adminId }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`NEXT_REDIRECT ${url}`); } }));

import { findEmail } from "@/app/outreach/actions";

let db: TestDb;
const calls: { url: string; headers: Record<string, string> }[] = [];
let used = 0;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  db = await newTestDb();
  h.db = db; h.adminId = db.adminId;
  calls.length = 0; used = 0;
  vi.stubEnv("HUNTER_ENABLED", "true"); vi.stubEnv("HUNTER_API_KEY", "k".repeat(24));
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    if (url.endsWith("/account")) return reply(200, { data: { reset_date: "2027-01-01", requests: { credits: { used, available: 50 - used } } } });
    used += 1;
    return reply(200, { data: { domain: "acme.example.test", emails: [{ value: "info@acme.example.test", type: "generic", confidence: 96 }, { value: "jean@acme.example.test", type: "personal", confidence: 99 }] } });
  }) as unknown as typeof fetch;
});
afterEach(async () => { globalThis.fetch = realFetch; vi.unstubAllEnvs(); await db.close(); });

const submit = async (businessId: string): Promise<URL> => {
  const fd = new FormData(); fd.set("businessId", businessId);
  const err = await findEmail(fd).then(() => null, (e: Error) => e);
  expect(err?.message).toMatch(/^NEXT_REDIRECT /);
  return new URL(err!.message.replace("NEXT_REDIRECT ", ""), "http://local");
};
const mk = () => insertBusiness(db, { name: "Acme", normalized_name: "acme", website_domain: "acme.example.test", source: "manual" });

describe("action « Trouver l'e-mail » : parcours complet", () => {
  it("un clic : adresse générique enregistrée, crédit consommé, historique et journal humain ; la clé ne sort que dans l'en-tête vers api.hunter.io", async () => {
    const id = await mk();
    const url = await submit(id);
    expect(url.pathname).toBe(`/outreach/${id}`);
    expect(url.searchParams.get("ok")).toMatch(/1 adresse\(s\) e-mail enregistrée\(s\).*Crédits Hunter consommés : 1/);
    expect((await db.query<{ value: string }>("select value from agency.contacts where business_id = $1 and channel = 'email'", [id])).rows).toEqual([{ value: "info@acme.example.test" }]);
    expect(calls.every((c) => new URL(c.url).host === "api.hunter.io" && !c.url.includes("kkkk") && c.headers["x-api-key"] === "k".repeat(24))).toBe(true);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/v2/account", "/v2/domain-search", "/v2/account"]); // compteur, recherche, compteur
    const q = (await db.query<{ data: { service: string; units: number; provider: string } }>("select data from agency.events where type = 'quota.use'")).rows;
    expect(q.map((r) => [r.data.service, r.data.units, r.data.provider])).toEqual([["hunter.credits", 1, "hunter"]]);
    const actor = (await db.query<{ actor: string }>("select actor from agency.events where type = 'hunter.emails_found'")).rows[0]!.actor;
    expect(actor).toBe(`human:${db.adminId}`); // action humaine tracée
  });

  it("désactivé : aucun appel, message clair", async () => {
    vi.stubEnv("HUNTER_ENABLED", "false");
    const url = await submit(await mk());
    expect(url.searchParams.get("error")).toMatch(/Hunter est désactivé/);
    expect(calls).toHaveLength(0);
  });

  it("quota : 49 crédits déjà utilisés chez Hunter → blocage AVANT la recherche (seul le compteur gratuit est lu)", async () => {
    used = 49;
    const url = await submit(await mk());
    expect(url.searchParams.get("error")).toMatch(/Quota gratuit atteint.*crédits Hunter/);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(["/v2/account"]);
  });

  it("double envoi : la 2e demande est refusée, aucun crédit supplémentaire", async () => {
    const id = await mk();
    await submit(id);
    const before = calls.length;
    const url = await submit(id);
    expect(url.searchParams.get("error")).toMatch(/moins de 24 h|patientez/);
    expect(calls).toHaveLength(before);
  });

  it("identifiant invalide : refus sans appel ni écriture", async () => {
    const url = await submit("pas-un-uuid");
    expect(url.pathname).toBe("/outreach");
    expect(url.searchParams.get("error")).toMatch(/invalide/i);
    expect(calls).toHaveLength(0);
  });
});
