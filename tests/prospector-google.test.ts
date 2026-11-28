import { describe, expect, it } from "vitest";
import { FIELD_MASK, GooglePlacesProvider, type FetchLike } from "@/agents/prospector/google-places-provider";
import { PermanentError, TransientError } from "@/core/errors";

const KEY = "AIza-fausse-cle-de-test-0000";
const query = { sector: "restaurant", city: "Conakry", countryCode: "GN", limit: 25 };

function mockFetch(pages: unknown[], status = 200) {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const body = pages[Math.min(calls.length - 1, pages.length - 1)];
    return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { impl, calls };
}

const place = (n: number, over: Record<string, unknown> = {}) => ({
  id: `place-${n}`,
  displayName: { text: `Restaurant Test ${n}` },
  formattedAddress: `Rue ${n}, Conakry`,
  location: { latitude: 9.5, longitude: -13.7 },
  types: ["restaurant"],
  internationalPhoneNumber: `+224 600 00 00 ${String(n).padStart(2, "0")}`,
  businessStatus: "OPERATIONAL",
  ...over,
});

describe("GooglePlacesProvider (fetch simulé, aucun appel réseau)", () => {
  it("envoie la clé et le masque de champs en en-têtes, jamais dans l'URL", async () => {
    const { impl, calls } = mockFetch([{ places: [place(1)] }]);
    await new GooglePlacesProvider(KEY, impl).search({ ...query, limit: 5 });
    const { url, init } = calls[0]!;
    expect(url).toBe("https://places.googleapis.com/v1/places:searchText");
    expect(url).not.toContain(KEY);
    expect(init.method).toBe("POST");
    expect(init.headers["X-Goog-Api-Key"]).toBe(KEY);
    expect(init.headers["X-Goog-FieldMask"]).toBe(FIELD_MASK);
    expect(JSON.parse(init.body)).toMatchObject({ textQuery: "restaurant Conakry", languageCode: "fr", regionCode: "GN", pageSize: 5 });
  });

  it("ne demande que les champs nécessaires (Google facture selon les champs)", () => {
    const fields = FIELD_MASK.split(",");
    expect(fields).toContain("places.id");
    expect(fields).not.toContain("places.reviews");
    expect(fields).not.toContain("places.photos");
    expect(fields).not.toContain("places.regularOpeningHours");
  });

  it("convertit les résultats et ignore ceux qui sont fermés ou sans nom", async () => {
    const { impl } = mockFetch([
      { places: [place(1), place(2, { businessStatus: "CLOSED_PERMANENTLY" }), place(3, { displayName: undefined }), place(4, { id: undefined })] },
    ]);
    const out = await new GooglePlacesProvider(KEY, impl).search({ ...query, limit: 10 });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      source: "google_places", sourceId: "place-1", name: "Restaurant Test 1", types: ["restaurant"], city: "Conakry",
      countryCode: "GN", lat: 9.5, lng: -13.7,
    });
  });

  it("suit la pagination mais ne dépasse jamais le nombre de pages nécessaire (chaque page est facturée)", async () => {
    const page1 = { places: Array.from({ length: 20 }, (_, i) => place(i + 1)), nextPageToken: "t2" };
    const page2 = { places: Array.from({ length: 20 }, (_, i) => place(i + 21)), nextPageToken: "t3" };
    const { impl, calls } = mockFetch([page1, page2]);
    const out = await new GooglePlacesProvider(KEY, impl).search({ ...query, limit: 25 });
    expect(out).toHaveLength(25);
    expect(calls).toHaveLength(2); // ceil(25 / 20) pages, pas une de plus malgré nextPageToken
    expect(JSON.parse(calls[1]!.init.body)).toMatchObject({ pageToken: "t2", pageSize: 5 });
  });

  it("s'arrête quand il n'y a plus de page", async () => {
    const { impl, calls } = mockFetch([{ places: [place(1)] }]);
    expect(await new GooglePlacesProvider(KEY, impl).search({ ...query, limit: 60 })).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("répond une liste vide quand Google ne renvoie rien", async () => {
    const { impl } = mockFetch([{}]);
    expect(await new GooglePlacesProvider(KEY, impl).search(query)).toEqual([]);
  });

  it("classe les erreurs : 429 et 5xx transitoires, 400/403 permanentes, réseau transitoire", async () => {
    for (const status of [429, 500, 503]) {
      await expect(new GooglePlacesProvider(KEY, mockFetch([{}], status).impl).search(query)).rejects.toBeInstanceOf(TransientError);
    }
    for (const status of [400, 403]) {
      await expect(new GooglePlacesProvider(KEY, mockFetch([{}], status).impl).search(query)).rejects.toBeInstanceOf(PermanentError);
    }
    const down: FetchLike = async () => { throw new Error("ECONNRESET"); };
    await expect(new GooglePlacesProvider(KEY, down).search(query)).rejects.toBeInstanceOf(TransientError);
  });

  it("ne laisse jamais la clé apparaître dans un message d'erreur", async () => {
    for (const status of [403, 429]) {
      try {
        await new GooglePlacesProvider(KEY, mockFetch([{ error: { message: `API key ${KEY} not valid` } }], status).impl).search(query);
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).not.toContain(KEY);
      }
    }
  });

  it("refuse une clé manifestement invalide", () => {
    expect(() => new GooglePlacesProvider("court")).toThrow(PermanentError);
  });
});
