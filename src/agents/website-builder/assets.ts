import { createHash } from "node:crypto";

/**
 * Images FOURNIES PAR LE CLIENT (aucune image tierce n'est jamais reprise d'un site). Le contenu est vérifié par sa signature :
 * seuls PNG, JPEG et WebP sont acceptés (pas de SVG, qui peut contenir du script), taille bornée.
 */
export interface ClientAsset {
  id: string;
  bytes: Buffer;
  alt: string;
  caption?: string | null;
  license: "client_provided";
}
export interface InspectedAsset {
  id: string;
  contentType: "image/png" | "image/jpeg" | "image/webp";
  sha256: string;
  bytes: number;
  ext: "png" | "jpg" | "webp";
}
export const MAX_ASSET_BYTES = 3_000_000;
export const MAX_ASSETS = 12;

export function sniff(b: Buffer): InspectedAsset["contentType"] | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

export function inspectAsset(a: ClientAsset): InspectedAsset | { error: string } {
  if (!/^[a-z0-9-]{4,40}$/.test(a.id)) return { error: `Identifiant d'image invalide : ${a.id.slice(0, 20)}` };
  if (a.bytes.length === 0 || a.bytes.length > MAX_ASSET_BYTES) return { error: `Image « ${a.id} » vide ou trop lourde (max ${MAX_ASSET_BYTES} octets).` };
  const type = sniff(a.bytes);
  if (!type) return { error: `Image « ${a.id} » : format non pris en charge (PNG, JPEG ou WebP uniquement).` };
  if (a.alt.trim().length < 3) return { error: `Image « ${a.id} » : texte alternatif obligatoire.` };
  return { id: a.id, contentType: type, sha256: createHash("sha256").update(a.bytes).digest("hex"), bytes: a.bytes.length, ext: type === "image/png" ? "png" : type === "image/jpeg" ? "jpg" : "webp" };
}
