import { describe, expect, it } from "vitest";
import { loadProspectingEnv } from "@/core/env";
import { PermanentError, TransientError } from "@/core/errors";
import { FallbackProvider, PROVIDER_IDS, REGISTRY, providerInfo } from "@/agents/prospector/provider-registry";
import { createProvider } from "@/agents/prospector/prospector";
import type { PlaceCandidate, PlacesProvider, SearchQuery } from "@/agents/prospector/types";
import { prospecting } from "./helpers/builder-db";
import { newTestDb } from "./helpers/db";

const Q: SearchQuery = { sector: "restaurant", city: "Conakry", countryCode: "GN", limit: 5 };
const cand = (source: PlaceCandidate["source"], id: string): PlaceCandidate => ({ source, sourceId: id, name: "X", types: [], countryCode: "GN" });
const fake = (name: PlaceCandidate["source"], run: () => Promise<PlaceCandidate[]>): PlacesProvider => ({ name, search: run });

describe("registre des sources : un seul endroit pour ajouter ou remplacer une source", () => {
  it("les identifiants du registre sont EXACTEMENT ceux acceptés par la configuration (aucune dérive)", () => {
    for (const id of PROVIDER_IDS) expect(loadProspectingEnv({ PROSPECTOR_PROVIDER: id }).PROSPECTOR_PROVIDER).toBe(id);
    expect(() => loadProspectingEnv({ PROSPECTOR_PROVIDER: "inconnue" })).toThrow();
    expect(Object.keys(REGISTRY).sort()).toEqual([...PROVIDER_IDS].sort());
  });
  it("chaque entrée décrit sa nature (test / gratuite / payante) ; seule la source de test est fictive ; la gratuite réelle porte son attribution", () => {
    expect(REGISTRY.fixture).toMatchObject({ kind: "test", realData: false });
    expect(REGISTRY.openstreetmap).toMatchObject({ kind: "free", realData: true, attribution: expect.stringMatching(/OpenStreetMap.*ODbL/) });
    expect(REGISTRY.google_places).toMatchObject({ kind: "paid", realData: true });
    expect(providerInfo("n'importe quoi").id).toBe("fixture"); // valeur inconnue : jamais une source réelle par défaut
  });
  it("createProvider passe par le registre : exigences de clé et de base respectées ; la source de test reste le défaut", async () => {
    expect(() => createProvider({ PROSPECTOR_PROVIDER: "google_places", GOOGLE_PLACES_API_KEY: undefined })).toThrow(/GOOGLE_PLACES_API_KEY/);
    expect(() => createProvider({ PROSPECTOR_PROVIDER: "openstreetmap", GOOGLE_PLACES_API_KEY: undefined })).toThrow(/accès base/);
    expect(createProvider({ PROSPECTOR_PROVIDER: "fixture", GOOGLE_PLACES_API_KEY: undefined }).name).toBe("fixture");
    const db = await newTestDb();
    try { expect(createProvider({ PROSPECTOR_PROVIDER: "openstreetmap", GOOGLE_PLACES_API_KEY: undefined }, { db: prospecting(db) }).name).toBe("openstreetmap"); } finally { await db.close(); }
  });
});

describe("FallbackProvider : basculer sans jamais contourner un plafond ni mélanger du fictif au réel", () => {
  it("bascule sur la source suivante après une erreur passagère, et le dit", async () => {
    const a = fake("openstreetmap", async () => { throw new TransientError("indisponible"); });
    const b = fake("google_places", async () => [cand("google_places", "g1")]);
    const f = new FallbackProvider([a, b]);
    expect((await f.search(Q)).map((c) => c.sourceId)).toEqual(["g1"]);
    expect(f.lastUsed).toBe("google_places");
  });
  it("NE bascule PAS après un quota atteint ou une erreur permanente (contournement interdit)", async () => {
    let called = 0;
    const a = fake("openstreetmap", async () => { throw new PermanentError("Quota gratuit atteint : …"); });
    const b = fake("google_places", async () => { called++; return []; });
    await expect(new FallbackProvider([a, b]).search(Q)).rejects.toThrow(/Quota gratuit atteint/);
    expect(called).toBe(0);
  });
  it("toutes les sources en panne : la dernière erreur passagère est renvoyée ; une source de test est refusée dans la chaîne ; chaîne vide refusée", async () => {
    const down = (n: PlaceCandidate["source"]) => fake(n, async () => { throw new TransientError(`${n} en panne`); });
    await expect(new FallbackProvider([down("openstreetmap"), down("google_places")]).search(Q)).rejects.toThrow(/google_places en panne/);
    expect(() => new FallbackProvider([down("openstreetmap"), fake("fixture", async () => [])])).toThrow(/source de test/);
    expect(() => new FallbackProvider([])).toThrow(/vide/);
  });
});
