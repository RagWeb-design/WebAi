"use client";

import { LoaderCircle } from "lucide-react";
import { useFormStatus } from "react-dom";
import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";

type Variant = "primary" | "secondary" | "danger" | "ghost";

/**
 * Bouton d'envoi de formulaire : se désactive et affiche un indicateur pendant l'action (fin des doubles clics).
 * Accepte tous les attributs d'un bouton (name, value, formAction, disabled…) : le comportement du formulaire est inchangé.
 */
export function SubmitButton({ variant = "secondary", size, block, className, children, disabled, pendingLabel, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm"; block?: boolean; pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      {...rest}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-pending={pending && !pendingLabel ? "true" : undefined}
      className={cx("btn", variant === "primary" && "btn-primary", variant === "danger" && "btn-danger", variant === "ghost" && "btn-ghost", size === "sm" && "btn-sm", block && "btn-block", className)}
    >
      {pending && pendingLabel ? (<><LoaderCircle size={16} aria-hidden className="animate-spin" />{pendingLabel}</>) : children}
    </button>
  );
}
