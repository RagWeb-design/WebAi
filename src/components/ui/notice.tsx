import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import { cx } from "./cx";

type Tone = "ok" | "error" | "info" | "warn";
const ICON = { ok: CircleCheck, error: CircleAlert, info: Info, warn: TriangleAlert } as const;

/** Message d'état : succès, erreur, information ou avertissement. Les erreurs sont annoncées aux lecteurs d'écran (role="alert"). */
export function Notice({ tone = "info", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  const Icon = ICON[tone];
  return (
    <p role={tone === "error" ? "alert" : "status"} className={cx("notice", `notice-${tone}`, className)}>
      <Icon size={18} aria-hidden className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

/** Messages de retour d'une action (paramètres `?ok=` et `?error=` de l'adresse). */
export function FlashNotices({ ok, error }: { ok?: string | undefined; error?: string | undefined }) {
  return (
    <>
      {error && <Notice tone="error">{error}</Notice>}
      {ok && <Notice tone="ok">{ok}</Notice>}
    </>
  );
}
