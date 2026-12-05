"use client";

import { useEffect, useState } from "react";
import { PanelRightClose, PanelRightOpen, SlidersHorizontal, X } from "lucide-react";
import type { ZoneSelection } from "@/workspace/zones";
import { Chat } from "./chat";
import { SelectionProvider } from "./selection";

const KEY = "webai.panel.collapsed";

/**
 * Espace de travail : zone B (conversation) et zone C (panneau contextuel).
 *  - ordinateur large (≥ 1280 px) : le panneau est à droite ; il peut être réduit (choix mémorisé) ;
 *  - tablette et téléphone : le panneau devient un tiroir ouvert par le bouton « Contexte ».
 * Le contenu du panneau est rendu côté serveur (données réelles) et passé en `panel`.
 */
export function Workspace({ initialZone, initialCountry, initialContextBusinessId, panel }: { initialZone: ZoneSelection; initialCountry: { code: string; name: string } | null; initialContextBusinessId: string | null; panel: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  useEffect(() => { try { setCollapsed(window.localStorage.getItem(KEY) === "1"); } catch { /* stockage indisponible */ } }, []);
  const toggleCollapsed = () => { setCollapsed((c) => { try { window.localStorage.setItem(KEY, c ? "0" : "1"); } catch { /* ignoré */ } return !c; }); };

  const trailing = (
    <>
      <button type="button" onClick={() => setDrawer(true)} className="btn btn-sm xl:hidden" aria-label="Ouvrir le panneau contextuel"><SlidersHorizontal size={16} aria-hidden /><span className="max-sm:sr-only">Contexte</span></button>
      <button type="button" onClick={toggleCollapsed} className="btn btn-sm hidden xl:inline-flex" aria-label={collapsed ? "Afficher le panneau contextuel" : "Masquer le panneau contextuel"} aria-pressed={!collapsed}>
        {collapsed ? <PanelRightOpen size={16} aria-hidden /> : <PanelRightClose size={16} aria-hidden />}
      </button>
    </>
  );

  return (
    <SelectionProvider initialZone={initialZone} initialCountry={initialCountry}>
      <div className="flex h-[calc(100dvh-7.5rem)] min-h-0 md:h-dvh">
        <section aria-label="Conversation" className="min-w-0 flex-1 bg-[var(--bg)]">
          <Chat initialContextBusinessId={initialContextBusinessId} trailing={trailing} />
        </section>
        {drawer && <div aria-hidden className="fixed inset-0 z-40 bg-black/40 xl:hidden" onClick={() => setDrawer(false)} />}
        <aside
          aria-label="Panneau contextuel"
          className={`fixed inset-y-0 right-0 z-50 w-[min(24rem,92vw)] overflow-y-auto border-l border-[var(--line)] bg-[var(--bg)] p-4 shadow-[var(--shadow-md)] transition-transform ${drawer ? "translate-x-0" : "translate-x-full"} xl:static xl:z-auto xl:w-[22rem] xl:shrink-0 xl:translate-x-0 xl:shadow-none ${collapsed ? "xl:hidden" : ""}`}
        >
          <div className="mb-3 flex items-center justify-between xl:hidden">
            <h2 className="text-base font-semibold">Contexte</h2>
            <button type="button" onClick={() => setDrawer(false)} aria-label="Fermer le panneau" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--surface-2)]"><X size={20} aria-hidden /></button>
          </div>
          <div className="grid gap-4">{panel}</div>
        </aside>
      </div>
    </SelectionProvider>
  );
}
