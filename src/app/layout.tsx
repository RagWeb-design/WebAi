import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "AI Web Agency Agent",
  description: "Tableau de bord de l'agence web automatisée.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body className="min-h-screen font-sans antialiased">
        <header className="border-b print:hidden" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
          <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm">
            <Link href="/" className="font-semibold">
              AI Web Agency
            </Link>
            <Link href="/prospector" style={{ color: "var(--muted)" }}>
              Prospector
            </Link>
            <Link href="/auditor" style={{ color: "var(--muted)" }}>
              Auditor
            </Link>
            <Link href="/research" style={{ color: "var(--muted)" }}>
              Research
            </Link>
            <Link href="/builder" style={{ color: "var(--muted)" }}>
              Builder
            </Link>
            <Link href="/publisher" style={{ color: "var(--muted)" }}>
              Publisher
            </Link>
            <Link href="/outreach" style={{ color: "var(--muted)" }}>
              Outreach
            </Link>
            <Link href="/sales" style={{ color: "var(--muted)" }}>
              Ventes
            </Link>
            <Link href="/onboarding" style={{ color: "var(--muted)" }}>
              Onboarding
            </Link>
            <Link href="/command-center" style={{ color: "var(--muted)" }}>
              Centre de contrôle
            </Link>
          </nav>
        </header>
        <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
