import { z } from "zod";
import {
  FIELDS, PROJECT_TYPES, REQUIRED_FOR_HANDOFF, REQUIRED_FOR_PROPOSAL, URGENCIES,
  type ProjectType, type Requirement, type RequirementField, type ReqStatus, type SourceKind,
} from "./types";

/**
 * Qualification commerciale. Règle d'or : ne JAMAIS inventer un besoin. Chaque information est CONFIRMÉE (dite par le client, saisie par un humain),
 * DÉDUITE (tirée d'une donnée existante, avec sa base, à confirmer) ou INCONNUE. Un agent n'écrit que « déduit » et « inconnu » ; seule une saisie humaine
 * confirme. Un devis n'est jamais chiffré à partir d'une déduction.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
export const FIELD_SCHEMAS: Record<RequirementField, z.ZodType<unknown>> = {
  company_name: text(200),
  contact_name: text(200),
  contact_channels: z.array(z.object({ channel: z.enum(["whatsapp", "phone", "email", "other"]), value: text(200) })).min(1).max(10),
  sector: text(120),
  project_type: z.enum(PROJECT_TYPES),
  site_goal: text(1000),
  page_count: z.number().int().min(1).max(500),
  features: z.array(text(120)).min(1).max(50),
  special_needs: text(2000),
  languages: z.array(z.string().regex(/^[a-z]{2}$/)).min(1).max(6),
  deadline: text(200),
  budget: z.object({ amount: z.number().int().min(0), currency: z.string().regex(/^[A-Z]{3}$/) }),
  urgency: z.enum(URGENCIES),
};

export function parseRequirementValue(field: RequirementField, value: unknown): unknown {
  const r = FIELD_SCHEMAS[field].safeParse(value);
  if (!r.success) throw new Error(`Valeur invalide pour « ${field} » : ${r.error.issues.map((i) => i.message).join(" ; ")}`);
  return r.data;
}

export interface Entry {
  field: RequirementField;
  status: ReqStatus;
  value: unknown | null;
  sourceKind: SourceKind;
  sourceRef: string | null;
  note: string | null;
}

/** Sources d'inférence : la fiche du prospect, rien d'autre. Jamais un montant, une page, une fonctionnalité. */
export interface ProspectRecord {
  name: string;
  sector: string | null;
  sectorConfidence: number | null;
  contacts: { channel: string; value: string; optedOut: boolean }[];
  phone: string | null;
}

const SECTOR_TO_PROJECT: Record<string, ProjectType> = { restaurant: "restaurant", hotel: "hotel" };
const CHANNEL_MAP: Record<string, "whatsapp" | "phone" | "email"> = { whatsapp: "whatsapp", phone: "phone", email: "email" };

/**
 * Entrées à enregistrer pour une opportunité, d'après la fiche du prospect. Tout est « déduit » (jamais confirmé) ; ce qui n'est pas établi est « inconnu ».
 */
export function inferFromRecord(rec: ProspectRecord): Entry[] {
  const out: Entry[] = [];
  const unknown = (field: RequirementField): Entry => ({ field, status: "unknown", value: null, sourceKind: "agent_inference", sourceRef: null, note: "Non établi : à demander au client." });
  out.push(rec.name.trim()
    ? { field: "company_name", status: "inferred", value: rec.name.trim(), sourceKind: "prospect_record", sourceRef: "fiche prospect", note: "Nom enregistré sur la fiche du prospect : à confirmer avec le client." }
    : unknown("company_name"));
  out.push(unknown("contact_name"));
  const channels: { channel: string; value: string }[] = [];
  for (const c of rec.contacts) {
    const ch = CHANNEL_MAP[c.channel];
    if (ch && !c.optedOut && !channels.some((x) => x.channel === ch && x.value === c.value)) channels.push({ channel: ch, value: c.value });
  }
  if (rec.phone && !channels.some((x) => x.value === rec.phone)) channels.push({ channel: "phone", value: rec.phone });
  out.push(channels.length > 0
    ? { field: "contact_channels", status: "inferred", value: channels.slice(0, 10), sourceKind: "prospect_record", sourceRef: "fiche prospect", note: "Coordonnées publiques de la fiche (hors coordonnées désinscrites) : à confirmer." }
    : unknown("contact_channels"));
  const sector = rec.sector && rec.sector !== "unknown" ? rec.sector : null;
  out.push(sector
    ? { field: "sector", status: "inferred", value: sector, sourceKind: "prospect_record", sourceRef: "fiche prospect", note: `Secteur détecté sur la fiche${rec.sectorConfidence !== null ? ` (confiance ${Math.round(rec.sectorConfidence * 100)} %)` : ""} : à confirmer.` }
    : unknown("sector"));
  const pt = sector ? SECTOR_TO_PROJECT[sector] : undefined;
  out.push(pt
    ? { field: "project_type", status: "inferred", value: pt, sourceKind: "agent_inference", sourceRef: `secteur : ${sector}`, note: `Déduit du secteur « ${sector} » : à confirmer, jamais chiffré tel quel.` }
    : unknown("project_type"));
  for (const f of ["site_goal", "page_count", "features", "special_needs", "languages", "deadline", "budget", "urgency"] as const) out.push(unknown(f));
  return out;
}

/** Entrées à écrire compte tenu de l'existant : jamais écraser une valeur confirmée ; ne remplacer que l'inconnu ou une déduction qui a changé. */
export function entriesToWrite(current: readonly Requirement[], wanted: readonly Entry[]): Entry[] {
  const byField = new Map(current.filter((r) => r.current).map((r) => [r.field, r]));
  return wanted.filter((w) => {
    const cur = byField.get(w.field);
    if (!cur) return true;
    if (cur.status === "confirmed") return false;
    if (cur.status === "unknown") return w.status !== "unknown";
    return w.status === "inferred" && JSON.stringify(cur.value) !== JSON.stringify(w.value);
  });
}

export interface Assessment {
  confirmed: RequirementField[];
  inferred: RequirementField[];
  unknown: RequirementField[];
  missingForProposal: RequirementField[];
  missingForHandoff: RequirementField[];
  readyForProposal: boolean;
  readyForHandoff: boolean;
}

export function assess(current: readonly Requirement[]): Assessment {
  const cur = new Map(current.filter((r) => r.current).map((r) => [r.field, r]));
  const status = (f: RequirementField): ReqStatus => cur.get(f)?.status ?? "unknown";
  const ok = (f: RequirementField) => status(f) === "confirmed" && cur.get(f)?.value !== null;
  const confirmed = FIELDS.filter((f) => status(f) === "confirmed");
  const inferred = FIELDS.filter((f) => status(f) === "inferred");
  const unknown = FIELDS.filter((f) => status(f) === "unknown");
  const missingForProposal = REQUIRED_FOR_PROPOSAL.filter((f) => !ok(f));
  const missingForHandoff = REQUIRED_FOR_HANDOFF.filter((f) => !ok(f));
  return { confirmed, inferred, unknown, missingForProposal, missingForHandoff, readyForProposal: missingForProposal.length === 0, readyForHandoff: missingForHandoff.length === 0 };
}

/** Valeurs CONFIRMÉES seulement (base de tout devis). */
export function confirmedValues(current: readonly Requirement[]): Partial<Record<RequirementField, unknown>> {
  const out: Partial<Record<RequirementField, unknown>> = {};
  for (const r of current) if (r.current && r.status === "confirmed" && r.value !== null) out[r.field] = r.value;
  return out;
}
