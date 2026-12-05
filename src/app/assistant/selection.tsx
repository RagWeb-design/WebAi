"use client";

import { createContext, useContext, useMemo, useState, useTransition } from "react";
import { setProspectingZone } from "./actions";
import type { ZoneSelection } from "@/workspace/zones";

/** Zone (et pays) de prospection choisis. Partagés entre le panneau contextuel et la conversation ; mémorisés dans un cookie. */
interface Selection { zone: ZoneSelection; country: { code: string; name: string } | null; choose: (zone: ZoneSelection, country?: { code: string; name: string } | null) => void; saving: boolean }
const Ctx = createContext<Selection | null>(null);

export function SelectionProvider({ initialZone, initialCountry, children }: { initialZone: ZoneSelection; initialCountry: { code: string; name: string } | null; children: React.ReactNode }) {
  const [zone, setZone] = useState(initialZone);
  const [country, setCountry] = useState(initialCountry);
  const [saving, start] = useTransition();
  const value = useMemo<Selection>(() => ({
    zone, country, saving,
    choose: (z, c = null) => { setZone(z); setCountry(c); start(async () => { await setProspectingZone(z, c?.code ?? null); }); },
  }), [zone, country, saving]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSelection(): Selection {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSelection doit être utilisé dans <SelectionProvider>.");
  return v;
}
