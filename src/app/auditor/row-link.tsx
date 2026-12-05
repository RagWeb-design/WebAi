"use client";

import { useRouter } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";

/**
 * Ligne de tableau cliquable (affichage ordinateur) : un clic ou une frappe sur la ligne ouvre le rapport.
 * Les liens et boutons à l'intérieur gardent leur comportement habituel (clic du milieu, nouvel onglet, clavier) ;
 * une sélection de texte en cours n'ouvre rien. Sans JavaScript, le bouton « Voir le rapport » de la ligne reste un vrai lien.
 */
export function ClickableRow({ href, className, style, children }: { href: string; className?: string; style?: CSSProperties; children: ReactNode }) {
  const router = useRouter();
  return (
    <tr
      data-href={href}
      className={`cursor-pointer hover:bg-[var(--surface)] ${className ?? ""}`}
      style={style}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a, button, input, select, textarea, label")) return;
        if (window.getSelection()?.toString()) return;
        if (e.metaKey || e.ctrlKey) {
          window.open(href, "_blank", "noopener");
          return;
        }
        router.push(href);
      }}
    >
      {children}
    </tr>
  );
}
