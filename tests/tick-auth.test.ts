import { beforeEach, describe, expect, it } from "vitest";
import { resetTickReplayCache, signatureMatches, tickSignature, verifyTick } from "@/core/tick-auth";

/** Authentification de l'appel planifié : signature HMAC horodatée, fenêtre anti-rejeu, secret dédié. Aucun réseau. */
const secret = "k".repeat(40);
const NOW = 1_800_000_000;
const sign = (ts = NOW, sec = secret) => tickSignature(sec, String(ts), "POST", "/api/worker/tick");
const verify = (over: Partial<Parameters<typeof verifyTick>[0]> = {}) =>
  verifyTick({ secret, timestamp: String(NOW), signature: sign(), method: "POST", path: "/api/worker/tick", nowSeconds: NOW, ...over });

beforeEach(() => resetTickReplayCache());

describe("verifyTick", () => {
  it("accepte une signature valide, une seule fois (anti-rejeu)", () => {
    expect(verify()).toBe("ok");
    expect(verify()).toBe("replayed");
  });
  it("refuse un secret absent ou trop court : la route est fermée par défaut", () => {
    expect(verify({ secret: undefined })).toBe("not_configured");
    expect(verify({ secret: "court" })).toBe("not_configured");
  });
  it("refuse une signature modifiée, un autre secret, une autre méthode ou un autre chemin", () => {
    expect(verify({ signature: sign().replace(/.$/, (c) => (c === "0" ? "1" : "0")) })).toBe("bad_signature");
    expect(verify({ signature: sign(NOW, "z".repeat(40)) })).toBe("bad_signature");
    expect(verify({ method: "GET" })).toBe("bad_request");
    expect(verify({ path: "/sales", signature: tickSignature(secret, String(NOW), "POST", "/sales") })).toBe("bad_request");
  });
  it("fenêtre de ±120 s : un horodatage trop ancien ou trop avancé est refusé", () => {
    expect(verify({ timestamp: String(NOW - 121), signature: sign(NOW - 121) })).toBe("expired");
    expect(verify({ timestamp: String(NOW + 121), signature: sign(NOW + 121) })).toBe("expired");
    expect(verify({ timestamp: String(NOW - 119), signature: sign(NOW - 119) })).toBe("ok");
  });
  it("une signature d'un horodatage ne vaut pas pour un autre", () => {
    expect(verify({ timestamp: String(NOW + 1), signature: sign(NOW) })).toBe("bad_signature");
  });
  it("refuse les en-têtes absents ou mal formés", () => {
    expect(verify({ timestamp: null })).toBe("bad_request");
    expect(verify({ signature: null })).toBe("bad_request");
    expect(verify({ timestamp: "12abc" })).toBe("bad_request");
    expect(verify({ signature: "xyz" })).toBe("bad_request");
  });
});

describe("signatureMatches (contrôle de la route)", () => {
  it("vrai seulement pour la signature exacte du chemin du tick", () => {
    expect(signatureMatches(secret, String(NOW), sign())).toBe(true);
    expect(signatureMatches(secret, String(NOW), sign(NOW + 1))).toBe(false);
    expect(signatureMatches(secret, String(NOW), "pas-une-signature")).toBe(false);
  });
});
