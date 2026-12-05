"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bell, Ellipsis, Menu, Search, Settings, X } from "lucide-react";
import { Brand } from "./brand";
import { BOTTOM_NAV, NAV_GROUPS, isActive, sectionTitle } from "./nav-config";
import { PageToc } from "./page-toc";

/**
 * Coque de l'application (Workspace), commune aux modules. Interface claire : fond blanc et gris très clair, vert WebAI.
 *  - ordinateur (≥ 1024 px) : zone A, barre latérale fixe (logo, recherche globale, navigation, profil) ; la page occupe le reste ;
 *  - tablette (768 à 1023 px) : rail d'icônes (libellés en infobulle) ;
 *  - téléphone (< 768 px) : barre supérieure compacte, navigation inférieure (Assistant, Accueil, Prospects, Ventes, Plus) et tiroir complet.
 * Le contenu de la page (`children`) reste rendu côté serveur.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const workspace = pathname === "/assistant" || pathname.startsWith("/assistant/");

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const current = (href: string) => (isActive(pathname, href) ? "page" : undefined);
  const row = "flex min-h-11 items-center gap-3 rounded-[var(--radius-md)] px-3 text-sm font-medium transition-colors";

  const searchForm = (idSuffix: string) => (
    <form action="/command-center/search" method="get" role="search" className="relative">
      <label htmlFor={`gs-${idSuffix}`} className="sr-only">Recherche globale</label>
      <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--nav-muted)]" />
      <input
        id={`gs-${idSuffix}`}
        ref={idSuffix === "side" ? searchRef : undefined}
        name="q"
        type="search"
        minLength={2}
        maxLength={80}
        placeholder="Rechercher…"
        className="input bg-[var(--nav-hover)] pl-9 pr-14"
      />
      {idSuffix === "side" && <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-[var(--nav-line)] bg-[var(--surface)] px-1.5 py-0.5 text-[0.68rem] text-[var(--nav-muted)] lg:block">Ctrl K</kbd>}
    </form>
  );

  const navList = (labels: boolean, big = false) => (
    <>
      {NAV_GROUPS.map((g) => (
        <div key={g.label} className={labels ? "mb-3" : "mb-2"}>
          {labels && g.items.length > 1 && <p className="mb-1 px-3 text-xs font-medium text-[var(--nav-muted)]">{g.label}</p>}
          <ul className="grid gap-0.5">
            {g.items.map((i) => {
              const Icon = i.icon;
              const active = isActive(pathname, i.href);
              return (
                <li key={i.href}>
                  <Link
                    href={i.href}
                    title={i.label}
                    aria-current={current(i.href)}
                    className={`${row} ${big ? "min-h-12 text-base" : ""} ${labels ? "" : "justify-center lg:justify-start"} ${active ? "bg-[var(--nav-active)] text-[var(--nav-active-fg)]" : "text-[var(--nav-fg)] hover:bg-[var(--nav-hover)]"}`}
                  >
                    <Icon size={big ? 21 : 19} aria-hidden className={active ? "" : "text-[var(--nav-muted)]"} />
                    {labels ? <span>{i.label}</span> : (<><span className="hidden lg:inline">{i.label}</span><span className="sr-only lg:hidden">{i.label}</span></>)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );

  const profile = (
    <div className="flex items-center gap-3 rounded-[var(--radius-md)] border border-[var(--nav-line)] p-2.5">
      <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] text-sm font-bold text-[var(--primary-text)]">WA</span>
      <span className="min-w-0 flex-1 max-lg:hidden">
        <span className="block truncate text-sm font-semibold">Espace WebAI</span>
        <span className="block truncate text-xs text-[var(--nav-muted)]">Administrateur</span>
      </span>
      <Link href="/command-center/team" aria-label="Paramètres : équipe et droits" title="Paramètres" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-[var(--nav-muted)] hover:bg-[var(--nav-hover)]">
        <Settings size={18} aria-hidden />
      </Link>
    </div>
  );

  return (
    <div className="min-h-dvh md:pl-[4.5rem] lg:pl-64 print:pl-0">
      <a href="#contenu" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-[var(--surface)] focus:px-3 focus:py-2 focus:shadow-md">
        Aller au contenu
      </a>

      {/* Zone A : barre latérale (tablette : rail d'icônes ; ordinateur : complète) */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[4.5rem] flex-col border-r border-[var(--nav-line)] bg-[var(--nav-bg)] text-[var(--nav-fg)] md:flex lg:w-64 print:hidden" aria-label="Navigation principale">
        <Link href="/" className="flex h-16 shrink-0 items-center justify-center lg:justify-start lg:px-5" aria-label="WebAI, accueil">
          <span className="lg:hidden"><Brand className="[&>span:last-child]:hidden" /></span>
          <span className="hidden lg:inline"><Brand /></span>
        </Link>
        <div className="px-3 pb-3 max-lg:hidden">{searchForm("side")}</div>
        <nav className="flex-1 overflow-y-auto px-2 pb-4 lg:px-3" aria-label="Modules">{navList(false)}</nav>
        <div className="shrink-0 p-2 lg:p-3">{profile}</div>
      </aside>

      {/* Barre supérieure mobile */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-1 border-b border-[var(--nav-line)] bg-[var(--nav-bg)] px-2 text-[var(--nav-fg)] md:hidden print:hidden">
        <button type="button" onClick={() => setOpen(true)} aria-label="Ouvrir le menu" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--nav-hover)]">
          <Menu size={22} aria-hidden />
        </button>
        <Link href="/" className="flex min-h-11 min-w-0 flex-1 items-center truncate">
          {pathname === "/" || workspace ? <Brand /> : <span className="text-base font-semibold">{sectionTitle(pathname)}</span>}
        </Link>
        <Link href="/command-center/notifications" aria-label="Notifications" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--nav-hover)]">
          <Bell size={21} aria-hidden />
        </Link>
      </header>

      <main id="contenu" className={workspace ? "w-full px-0 pb-16 md:pb-0" : "mx-auto w-full max-w-6xl px-4 pb-28 pt-5 md:px-8 md:pb-12 md:pt-8 print:max-w-none print:p-0"}>
        {!workspace && <PageToc />}
        {children}
      </main>

      {/* Navigation inférieure mobile */}
      <nav aria-label="Navigation rapide" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-[var(--nav-line)] bg-[var(--surface)] pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
        {BOTTOM_NAV.map((i) => {
          const Icon = i.icon;
          const active = isActive(pathname, i.href);
          return (
            <Link key={i.href} href={i.href} aria-current={current(i.href)} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[0.7rem] font-medium ${active ? "text-[var(--primary-text)]" : "text-[var(--muted)]"}`}>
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
        className="m-0 h-dvh max-h-none w-[min(20rem,88vw)] max-w-none bg-[var(--nav-bg)] p-0 text-[var(--nav-fg)] backdrop:bg-black/40 md:hidden"
      >
        <div className="flex h-full flex-col">
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--nav-line)] px-3">
            <Brand className="pl-1" />
            <button type="button" onClick={() => setOpen(false)} aria-label="Fermer le menu" className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--nav-hover)]">
              <X size={22} aria-hidden />
            </button>
          </div>
          <div className="shrink-0 px-3 pt-3">{searchForm("drawer")}</div>
          <nav className="flex-1 overflow-y-auto px-3 pb-4 pt-3" aria-label="Tous les modules">{navList(true, true)}</nav>
          <div className="shrink-0 p-3">{profile}</div>
        </div>
      </dialog>
    </div>
  );
}
