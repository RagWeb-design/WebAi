import { DIRECTORY_FIXTURE } from "../fixtures";
import { nameSimilarity, normalizeName } from "../../prospector/normalize";
import { emptyOutput, type ProviderContext, type ProviderOutput, type ResearchProvider } from "./types";

/**
 * Annuaires publics. Aucun annuaire réel n'est branché : tout fournisseur qui exigerait une clé ou un abonnement reste
 * DÉSACTIVÉ par défaut (règle projet : aucun service payant sans autorisation). Seul l'annuaire FICTIF local existe, pour les
 * tests et la démonstration hors ligne. Une correspondance n'est retenue que si elle est sans ambiguïté.
 */

export interface DirectoryEntry {
  name: string;
  phone: string | null;
  address: string | null;
  category: string | null;
  url: string;
}

export interface DirectoryClient {
  id: string;
  lookup(name: string, city: string | null): Promise<DirectoryEntry[]>;
}

export class FixtureDirectoryClient implements DirectoryClient {
  id = "fixture";
  async lookup(name: string): Promise<DirectoryEntry[]> {
    const n = normalizeName(name);
    return Object.entries(DIRECTORY_FIXTURE)
      .filter(([k]) => nameSimilarity(normalizeName(k), n) >= 0.5)
      .map(([k, v]) => ({ ...v, url: `https://annuaire.fixture.test/fiche/${k.replace(/\s+/g, "-")}` }));
  }
}

export const MATCH_THRESHOLD = 0.85;

export function directoryProvider(client: DirectoryClient): ResearchProvider {
  return {
    id: client.id === "fixture" ? "fixture" : "directory",
    label: `Annuaire (${client.id})`,
    async run(ctx: ProviderContext): Promise<ProviderOutput> {
      const out = emptyOutput();
      let entries: DirectoryEntry[];
      try {
        entries = await client.lookup(ctx.subject.name, ctx.subject.city);
      } catch (e) {
        out.limitations.push(`Annuaire « ${client.id} » indisponible : ${(e as Error).message}`);
        return out;
      }
      const target = normalizeName(ctx.subject.name);
      const matches = entries.filter((e) => nameSimilarity(normalizeName(e.name), target) >= MATCH_THRESHOLD);
      if (matches.length === 0) {
        out.limitations.push(`Aucune fiche d'annuaire ne correspond sans ambiguïté à « ${ctx.subject.name} ».`);
        return out;
      }
      if (matches.length > 1) {
        out.limitations.push(`Plusieurs fiches d'annuaire correspondent à « ${ctx.subject.name} » : aucune n'est retenue (ambiguïté).`);
        return out;
      }
      const m = matches[0]!;
      const ref = ctx.allocRef();
      out.sources.push({
        ref, provider: client.id === "fixture" ? "fixture" : "directory", kind: "directory", url: m.url, title: `Fiche d'annuaire : ${m.name}`, fetchedAt: ctx.now().toISOString(),
        httpStatus: null, contentSha256: null, bytes: null, status: "ok", note: "Fiche d'annuaire : valeurs déclaratives, moins fiables qu'une source officielle.", reliability: 0.55,
      });
      const snippet = `Fiche d'annuaire : ${m.name}${m.phone ? ` · ${m.phone}` : ""}${m.address ? ` · ${m.address}` : ""}`;
      out.observations.push({ key: "identity.commercial_name", value: m.name, sourceRef: ref, evidenceType: "directory_listing", snippet });
      if (m.phone) out.observations.push({ key: "contact.phone", value: m.phone, sourceRef: ref, evidenceType: "directory_listing", snippet });
      if (m.address) out.observations.push({ key: "identity.location.address", value: m.address, sourceRef: ref, evidenceType: "directory_listing", snippet });
      return out;
    },
  };
}
