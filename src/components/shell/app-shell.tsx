"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bell, Ellipsis, Menu, X } from "lucide-react";
import { Brand } from "./brand";
import { BOTTOM_NAV, NAV_GROUPS, isActive, sectionTitle } from "./nav-config";
import { PageToc } from "./page-toc";

/**
 * Coque de l'application, commune aux dix modules.
 *  - téléphone (< 768 px) : barre supérieure compacte, navigation inférieure (4 destinations + « Plus »), tiroir de navigation groupée ;
 *  - tablette (768 à 1023 px) : rail d'icônes à gauche (libellés en infobulle) ;
 *  - ordinateur (≥ 1024 px) : barre latérale fixe avec libellés et groupes.
 * Le contenu de la page (`children`) reste rendu côté serveur.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);

  const link = (href: string) => (isActive(pathname, href) ? "page" : undefined);

  return (
    <div className="min-h-dvh md:pl-[4.5rem] lg:pl-64 print:pl-0">
      <a href="#contenu" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-[var(--surface)] focus:px-3 focus:py-2 focus:shadow-md">
        Aller au contenu
      </a>

      {/* Barre latérale (tablette : rail d'icônes ; ordinateur : complète) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[4.5rem] flex-col bg-[var(--nav-bg)] text-[var(--nav-fg)] md:flex lg:w-64 print:hidden" aria-label="Navigation principale">
        <Link href="/" className="flex h-16 items-center justify-center border-b border-[var(--nav-line)] lg:justify-start lg:px-5" aria-label="WebAI, accueil">
          <span className="lg:hidden"><Brand className="[&>span:last-child]:hidden" /></span>
          <span className="hidden lg:inline"><Brand /></span>
        </Link>
        <nav className="flex-1 overflow-y-auto px-2 py-4 lg:px-3">
          {NAV_GROUPS.map((g) => (
            <div key={g.label} className="mb-4">
              <p className="mb-1 hidden px-3 text-xs font-medium text-[var(--nav-muted)] lg:block">{g.label}</p>
              <ul className="grid gap-0.5">
                {g.items.map((i) => {
                  const Icon = i.icon;
                  const active = isActive(pathname, i.href);
                  return (
                    <li key={i.href}>
                      <Link
                        href={i.href}
                        title={i.label}
                        aria-current={link(i.href)}
                        className={`flex min-h-11 items-center justify-center gap-3 rounded-[var(--radius-md)] px-3 text-sm font-medium transition-colors lg:justify-start ${active ? "bg-[var(--nav-active)] text-white" : "text-[var(--nav-fg)] hover:bg-[var(--nav-active)]/60"}`}
                      >
                        <Icon size={20} aria-hidden className={active ? "text-[#7be3ae]" : "text-[var(--nav-muted)]"} />
                        <span className="hidden lg:inline">{i.label}</span>
                        <span className="sr-only lg:hidden">{i.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      {/* Barre supérieure mobile */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-1 bg-[var(--nav-bg)] px-2 text-[var(--nav-fg)] md:hidden print:hidden">
        <button type="button" onClick={() => setOpen(true)} aria-label="Ouvrir le menu" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--nav-active)]">
          <Menu size={22} aria-hidden />
        </button>
        <Link href="/" className="flex min-h-11 min-w-0 flex-1 items-center truncate">
          {pathname === "/" ? <Brand /> : <span className="text-base font-semibold">{sectionTitle(pathname)}</span>}
        </Link>
        <Link href="/command-center/notifications" aria-label="Notifications" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--nav-active)]">
          <Bell size={21} aria-hidden />
        </Link>
      </header>

      <main id="contenu" className="mx-auto w-full max-w-6xl px-4 pb-28 pt-5 md:px-8 md:pb-12 md:pt-8 print:max-w-none print:p-0">
        <PageToc />
        {children}
      </main>

      {/* Navigation inférieure mobile */}
      <nav aria-label="Navigation rapide" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-[var(--line)] bg-[var(--surface)] pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_16px_rgb(0_0_0/0.05)] md:hidden print:hidden">
        {BOTTOM_NAV.map((i) => {
          const Icon = i.icon;
          const active = isActive(pathname, i.href);
          return (
            <Link key={i.href} href={i.href} aria-current={link(i.href)} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-medium ${active ? "text-[var(--primary-text)]" : "text-[var(--muted)]"}`}>
              <Icon size={22} aria-hidden />
              {i.label}
            </Link>
          );
        })}
        <button type="button" onClick={() => setOpen(true)} className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-medium text-[var(--muted)]">
          <Ellipsis size={22} aria-hidden />
          Plus
        </button>
      </nav>

      {/* Tiroir de navigation (dialogue natif : focus piégé, Échap, arrière-plan inerte) */}
      <dialog
        ref={dialogRef}
        onClose={() => setOpen(false)}
        onClick={(e) => { if (e.target === dialogRef.current) setOpen(false); }}
        aria-label="Menu de navigation"
        className="m-0 h-dvh max-h-none w-[min(20rem,88vw)] max-w-none bg-[var(--nav-bg)] p-0 text-[var(--nav-fg)] backdrop:bg-black/50 md:hidden"
      >
        <div className="flex h-full flex-col">
          <div className="flex h-14 items-center justify-between px-3">
            <Brand className="pl-1" />
            <button type="button" onClick={() => setOpen(false)} aria-label="Fermer le menu" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--nav-active)]">
              <X size={22} aria-hidden />
            </button>
          </div>
          <nav className="flex-1 overflow-y-auto px-3 pb-8" aria-label="Tous les modules">
            {NAV_GROUPS.map((g) => (
              <div key={g.label} className="mb-4">
                <p className="mb-1 px-3 text-xs font-medium text-[var(--nav-muted)]">{g.label}</p>
                <ul className="grid gap-0.5">
                  {g.items.map((i) => {
                    const Icon = i.icon;
                    const active = isActive(pathname, i.href);
                    return (
                      <li key={i.href}>
                        <Link href={i.href} aria-current={link(i.href)} className={`flex min-h-12 items-center gap-3 rounded-[var(--radius-md)] px-3 text-base font-medium ${active ? "bg-[var(--nav-active)] text-white" : "hover:bg-[var(--nav-active)]/60"}`}>
                          <Icon size={21} aria-hidden className={active ? "text-[#7be3ae]" : "text-[var(--nav-muted)]"} />
                          {i.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
        </div>
      </dialog>
    </div>
  );
}
