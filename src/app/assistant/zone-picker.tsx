"use client";

import { Globe2, MessageCircle, Mail } from "lucide-react";
import { ZONE_IDS, ZONE_LABEL, countriesOf, modeOfSelection, type ZoneSelection } from "@/workspace/zones";
import { useSelection } from "./selection";

/** Mode de prospection : la zone choisie détermine le canal (Afrique = WhatsApp manuel, autres zones = e-mail). */
export function ZonePicker() {
  const { zone, country, choose, saving } = useSelection();
  const mode = modeOfSelection(zone);
  const zones: ZoneSelection[] = [...ZONE_IDS, "all"];
  const countries = zone === "all" ? [] : countriesOf(zone);
  const hasWa = mode.channels.includes("whatsapp_manual");
  const hasMail = mode.channels.includes("email");
  return (
    <div className="grid gap-3">
      <div role="radiogroup" aria-label="Zone géographique" className="flex flex-wrap gap-1.5">
        {zones.map((z) => (
          <button
            key={z}
            type="button"
            role="radio"
            aria-checked={zone === z}
            onClick={() => choose(z, null)}
            className={`inline-flex min-h-10 items-center rounded-full border px-3 text-sm font-medium ${zone === z ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--on-primary)]" : "border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)]"}`}
          >
            {ZONE_LABEL[z]}
          </button>
        ))}
      </div>
      {countries.length > 0 && (
        <label className="grid gap-1 text-xs font-medium text-[var(--muted)]">
          Pays (facultatif)
          <select
            className="input text-sm"
            value={country?.code ?? ""}
            onChange={(e) => { const c = countries.find((x) => x.code === e.target.value); choose(zone, c ?? null); }}
          >
            <option value="">Tous les pays de la zone</option>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </label>
      )}
      <div className={`rounded-[var(--radius-md)] border p-3 text-sm ${hasWa && !hasMail ? "border-[color-mix(in_srgb,var(--primary)_30%,transparent)] bg-[var(--primary-soft)]" : "border-[var(--line)] bg-[var(--surface-2)]"}`}>
        <p className="flex items-center gap-2 font-semibold">
          {hasWa && hasMail ? <Globe2 size={16} aria-hidden /> : hasWa ? <MessageCircle size={16} aria-hidden /> : <Mail size={16} aria-hidden />}
          {mode.label}
        </p>
        <p className="mt-1 text-xs text-[var(--muted)]">{mode.description}</p>
      </div>
      <p className="text-[0.7rem] text-[var(--muted)]" aria-live="polite">{saving ? "Enregistrement…" : "Choix mémorisé sur cet appareil. La recherche d'entreprises se fait par ville."}</p>
    </div>
  );
}
