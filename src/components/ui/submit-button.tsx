"use client";

import { useFormStatus } from "react-dom";
import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";

type Variant = "primary" | "secondary" | "danger" | "ghost";

/**
 * Bouton d'envoi de formulaire : se désactive et affiche un indicateur pendant l'action (fin des doubles clics).
 * Accepte tous les attributs d'un bouton (name, value, formAction, disabled…) : le comportement du formulaire est inchangé.
 */
export function SubmitButton({ variant = "secondary", size, block, className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm"; block?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      {...rest}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-pending={pending ? "true" : undefined}
      className={cx("btn", variant === "primary" && "btn-primary", variant === "danger" && "btn-danger", variant === "ghost" && "btn-ghost", size === "sm" && "btn-sm", block && "btn-block", className)}
    >
      {children}
    </button>
  );
}
