"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * « Sur cette page » : sur une page longue, barre de sections à faire défiler au doigt, collée sous la barre supérieure.
 * Construite à partir des sections existantes (`section[aria-labelledby]` et leur titre `h2`) : aucune page n'a besoin d'être modifiée.
 * Désactivée si la page fournit déjà sa propre navigation interne (`[data-own-toc]`) ou compte moins de quatre sections.
 */
export function PageToc() {
  const pathname = usePathname();
  const [items, setItems] = useState<{ id: string; label: string }[]>([]);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const main = document.getElementById("contenu");
    if (!main || main.querySelector("[data-own-toc]")) { setItems([]); return; }
    const found: { id: string; label: string }[] = [];
    main.querySelectorAll<HTMLElement>("section[aria-labelledby]").forEach((s) => {
      const h = document.getElementById(s.getAttribute("aria-labelledby") ?? "");
      const label = h?.textContent?.replace(/\s+/g, " ").trim();
      if (h && label && h.tagName === "H2" && !h.classList.contains("sr-only")) { if (!h.id) return; found.push({ id: h.id, label }); }
    });
    setItems(found.length >= 4 ? found : []);
  }, [pathname]);

  useEffect(() => {
    if (items.length === 0) return;
    const obs = new IntersectionObserver(
      (entries) => { const v = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (v) setCurrent(v.target.id); },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    items.forEach((i) => { const el = document.getElementById(i.id); if (el) obs.observe(el); });
    return () => obs.disconnect();
  }, [items]);

  if (items.length === 0) return null;
  return (
    <nav aria-label="Sur cette page" className="sticky top-14 z-20 -mx-4 mb-4 overflow-x-auto border-b border-[var(--line)] bg-[var(--bg)]/95 px-4 py-2 backdrop-blur md:hidden print:hidden">
      <ul className="flex w-max gap-2">
        {items.map((i) => (
          <li key={i.id}>
            <a
              href={`#${i.id}`}
              aria-current={current === i.id ? "location" : undefined}
              className={`inline-flex min-h-10 items-center whitespace-nowrap rounded-full border px-3.5 text-sm font-medium ${current === i.id ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--on-primary)]" : "border-[var(--line-strong)] bg-[var(--surface)]"}`}
            >
              {i.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
