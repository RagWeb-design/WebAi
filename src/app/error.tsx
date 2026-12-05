"use client";

import { TriangleAlert } from "lucide-react";

/** Erreur inattendue d'une page : message clair, nouvel essai possible, retour à l'accueil. Le détail technique n'est jamais affiché. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-lg py-10">
      <div role="alert" className="flex flex-col items-center gap-3 rounded-[var(--radius-lg)] border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-6 py-10 text-center">
        <TriangleAlert size={26} aria-hidden className="text-[var(--danger-text)]" />
        <p className="text-base font-semibold text-[var(--danger-text)]">Cette page n&apos;a pas pu s&apos;afficher</p>
        <p className="max-w-md text-sm text-[var(--fg)]">Une erreur est survenue. Vos données ne sont pas modifiées. Réessayez ; si le problème continue, notez le code ci-dessous.</p>
        {error.digest && <p className="rounded bg-[var(--surface)] px-2 py-1 font-mono text-xs">Code : {error.digest}</p>}
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" onClick={reset} className="btn btn-primary">Réessayer</button>
          <a href="/" className="btn">Retour à l&apos;accueil</a>
        </div>
      </div>
    </div>
  );
}
