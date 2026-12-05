import type { InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cx } from "./cx";

/** Classes des champs de formulaire (16 px sur téléphone, cible de 44 px au doigt). À utiliser sur un champ natif quand `Field` est trop lourd. */
export const inputClass = "input";

/** Champ étiqueté : libellé toujours visible, aide et erreur reliées au champ. */
export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cx("grid min-w-0 gap-1.5 text-sm", className)}>
      <span className="font-medium">{label}</span>
      {children}
      {hint && !error && <span className="text-xs text-[var(--muted)]">{hint}</span>}
      {error && <span role="alert" className="text-xs text-[var(--danger-text)]">{error}</span>}
    </label>
  );
}

export const TextInput = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input className={cx("input", className)} {...p} />;
export const SelectInput = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select className={cx("input", className)} {...p} />;
export const TextArea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea className={cx("input", className)} {...p} />;
