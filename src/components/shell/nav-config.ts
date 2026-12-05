import { ClipboardCheck, Globe, Hammer, Handshake, House, LayoutDashboard, MessageSquareText, SearchCheck, Send, Settings2, Telescope, Users, type LucideIcon } from "lucide-react";

/** Navigation commune à toute la plateforme (barre latérale, rail tablette, tiroir mobile). Une seule source. */
export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  { label: "Pilotage", items: [{ href: "/assistant", label: "Assistant WebAI", icon: MessageSquareText }, { href: "/", label: "Accueil", icon: House }] },
  {
    label: "Prospection",
    items: [
      { href: "/prospector", label: "Prospector", icon: Users },
      { href: "/research", label: "Research", icon: Telescope },
      { href: "/auditor", label: "Auditor", icon: SearchCheck },
    ],
  },
  {
    label: "Création",
    items: [
      { href: "/builder", label: "Builder", icon: Hammer },
      { href: "/publisher", label: "Publisher", icon: Globe },
    ],
  },
  {
    label: "Commercial",
    items: [
      { href: "/outreach", label: "Outreach", icon: Send },
      { href: "/sales", label: "Ventes", icon: Handshake },
      { href: "/onboarding", label: "Onboarding", icon: ClipboardCheck },
    ],
  },
  { label: "Administration", items: [{ href: "/command-center", label: "Centre de contrôle", icon: LayoutDashboard }, { href: "/configuration", label: "Configuration", icon: Settings2 }] },
];

/** Les quatre destinations les plus utilisées au pouce ; la cinquième entrée ouvre le menu complet. */
export const BOTTOM_NAV: NavItem[] = [
  { href: "/assistant", label: "Assistant", icon: MessageSquareText },
  { href: "/", label: "Accueil", icon: House },
  { href: "/prospector", label: "Prospects", icon: Users },
  { href: "/sales", label: "Ventes", icon: Handshake },
];

export function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/** Libellé de la section courante, pour la barre supérieure mobile. */
export function sectionTitle(pathname: string): string {
  for (const g of NAV_GROUPS) for (const i of g.items) if (isActive(pathname, i.href)) return i.label;
  return "WebAI";
}
