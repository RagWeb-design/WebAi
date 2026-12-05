import { beforeEach, describe, expect, it, vi } from "vitest";

/** Route d'aperçu : la page est servie avec sa feuille de style et son script intégrés, la CSP les autorise par empreinte ; le reste est inchangé. */
const PAGE = '<!doctype html><html><head><link rel="stylesheet" href="assets/site.css"><script src="assets/site.js" defer></script></head><body><h1>Bonjour</h1></body></html>';
const CSS = "h1{color:red}";
const JS = "window.__ok=1;";
const stored: Record<string, { content: Buffer; contentType: string }> = {
  "review/index.html": { content: Buffer.from(PAGE), contentType: "text/html; charset=utf-8" },
  "review/assets/site.css": { content: Buffer.from(CSS), contentType: "text/css; charset=utf-8" },
  "review/assets/site.js": { content: Buffer.from(JS), contentType: "text/javascript; charset=utf-8" },
  "share/index.html": { content: Buffer.from(PAGE), contentType: "text/html; charset=utf-8" },
};
let reviewStatus = "pending";

vi.mock("@/db/app-db", () => ({ getAppDb: async () => ({ db: { query: async () => ({ rows: [{ preview_key: "d71b697e0f28-91ea45c2d6098588", review_status: reviewStatus }] }) }, adminUserId: "x" }) }));
vi.mock("@/db/role-client", () => ({ asRole: (db: unknown) => db }));
vi.mock("@/runners/stores", () => ({
  createStores: () => ({ demo: { read: async (_k: string, mode: string, path: string) => stored[`${mode}/${path === "" || path.endsWith("/") ? `${path}index.html` : path}`] ?? null } }),
}));

const ID = "11111111-1111-4111-8111-111111111111";
async function get(mode: string, path: string[]) {
  const { GET } = await import("@/app/builder/preview/[id]/[mode]/[[...path]]/route");
  return GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: ID, mode, path }) });
}

beforeEach(() => { reviewStatus = "pending"; });

describe("route d'aperçu", () => {
  it("page HTML : feuille de style et script intégrés, CSP avec leurs empreintes, protections habituelles conservées", async () => {
    const r = await get("review", ["index.html"]);
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).toContain(`<style>${CSS}</style>`);
    expect(body).toContain(`<script>${JS}</script>`);
    expect(body).not.toContain("<link rel=\"stylesheet\"");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toMatch(/style-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    expect(csp).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/=]+'/);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(csp).toContain("default-src 'none'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-robots-tag")).toContain("noindex");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("une URL de dossier (« / ») est traitée comme sa page index.html", async () => {
    const r = await get("review", []);
    expect((await r.text())).toContain(`<style>${CSS}</style>`);
  });

  it("feuille de style et script servis seuls : contenu et CSP d'origine, inchangés", async () => {
    const css = await get("review", ["assets", "site.css"]);
    expect(await css.text()).toBe(CSS);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect(css.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
  });

  it("la version partageable reste fermée avant validation humaine, ouverte après", async () => {
    expect((await get("share", ["index.html"])).status).toBe(403);
    reviewStatus = "validated";
    expect((await get("share", ["index.html"])).status).toBe(200);
  });

  it("fichier inconnu, mode inconnu, identifiant invalide : 404", async () => {
    expect((await get("review", ["absent.html"])).status).toBe(404);
    expect((await get("autre", ["index.html"])).status).toBe(404);
  });
});
