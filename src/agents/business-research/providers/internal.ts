import { isRestrictedProvider } from "../reliability";
import { emptyOutput, type ProviderContext, type ProviderOutput, type ResearchProvider } from "./types";

/**
 * Données déjà présentes dans NOTRE base (fiche du prospect), issues des phases précédentes.
 *
 * Décision D-013 (question juridique sur Google Places toujours ouverte) : si la fiche du prospect provient de Google Places,
 * AUCUNE de ses valeurs (adresse, téléphone, catégorie…) n'est reprise dans le dossier. Seuls l'adresse du site Internet
 * (nécessaire pour savoir OÙ chercher) et le nom (graine de recherche, jamais enregistrés comme faits) restent utilisés.
 * Le dossier devra alors confirmer lui-même ces informations à partir du site officiel ou d'autres sources autorisées.
 */
export const internalProvider: ResearchProvider = {
  id: "internal",
  label: "Fiche prospect interne",
  async run(ctx: ProviderContext): Promise<ProviderOutput> {
    const out = emptyOutput();
    const s = ctx.subject;
    if (isRestrictedProvider(s.prospectSource)) {
      out.limitations.push(
        "Les données de la fiche prospect proviennent de Google Places : leur réutilisation est suspendue (décision D-013 ouverte). Aucune n'est reprise dans ce dossier ; elles doivent être confirmées par une autre source.",
      );
      return out;
    }
    const ref = ctx.allocRef();
    const label = `Fiche prospect (source : ${s.prospectSource})`;
    out.sources.push({
      ref, provider: "internal", kind: "internal_record", url: null, title: label, fetchedAt: ctx.now().toISOString(), httpStatus: null,
      contentSha256: null, bytes: null, status: "ok", note: `Données déjà collectées par le Prospector depuis « ${s.prospectSource} ».`, reliability: 0.7,
    });
    const add = (key: string, value: string | null) => {
      if (value && value.trim() !== "") out.observations.push({ key, value, sourceRef: ref, evidenceType: "internal_record", snippet: `${label} · ${key} = ${value}` });
    };
    add("identity.commercial_name", s.name);
    add("identity.location.city", s.city);
    add("identity.location.address", s.address);
    add("contact.phone", s.phoneE164);
    add("contact.facebook", s.facebookUrl);
    for (const c of s.contacts) {
      if (c.channel === "email") add("contact.email", c.value);
      else if (c.channel === "whatsapp") add("contact.whatsapp", c.value);
      else if (c.channel === "phone") add("contact.phone", c.value);
    }
    return out;
  },
};
