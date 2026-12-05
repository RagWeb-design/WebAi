"use client";

import { useRef } from "react";
import { X } from "lucide-react";

/**
 * Boîte de confirmation (dialogue natif : focus piégé, Échap, arrière-plan inerte). `children` contient le VRAI formulaire de l'action :
 * l'action serveur, ses champs et sa validation ne changent pas ; la boîte ajoute seulement une confirmation explicite.
 */
export function ConfirmDialog({ triggerLabel, title, description, children, tone = "danger", triggerClassName }: { triggerLabel: string; title: string; description?: string; children: React.ReactNode; tone?: "danger" | "primary"; triggerClassName?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" onClick={() => ref.current?.showModal()} className={triggerClassName ?? `btn btn-sm ${tone === "danger" ? "btn-danger" : ""}`}>
        {triggerLabel}
      </button>
      <dialog
        ref={ref}
        aria-labelledby="dialog-title"
        onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}
        className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-[var(--radius-lg)] border border-[var(--line)] bg-[var(--surface)] p-0 text-[var(--fg)] shadow-[var(--shadow-md)] backdrop:bg-black/50"
      >
        <div className="grid gap-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <h2 id="dialog-title" className="text-lg font-semibold">{title}</h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label="Fermer" className="-m-2 inline-flex size-10 items-center justify-center rounded-full hover:bg-[var(--surface-2)]"><X size={18} aria-hidden /></button>
          </div>
          {description && <p className="text-sm text-[var(--muted)]">{description}</p>}
          <div className="grid gap-3">{children}</div>
          <button type="button" onClick={() => ref.current?.close()} className="btn btn-block">Annuler</button>
        </div>
      </dialog>
    </>
  );
}
