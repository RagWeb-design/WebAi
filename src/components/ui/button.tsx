import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes } from "react";
import { cx } from "./cx";

type Variant = "primary" | "secondary" | "danger" | "ghost";
const cls = (variant: Variant, size?: "sm", block?: boolean, extra?: string) =>
  cx("btn", variant === "primary" && "btn-primary", variant === "danger" && "btn-danger", variant === "ghost" && "btn-ghost", size === "sm" && "btn-sm", block && "btn-block", extra);

/** Bouton (hors formulaire envoyé au serveur : pour un envoi, utiliser `SubmitButton`). */
export function Button({ variant = "secondary", size, block, className, type = "button", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm"; block?: boolean }) {
  return <button type={type} className={cls(variant, size, block, className)} {...rest} />;
}

/** Lien qui a l'apparence d'un bouton (navigation). */
export function LinkButton({ href, variant = "secondary", size, block, className, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string; variant?: Variant; size?: "sm"; block?: boolean }) {
  return <Link href={href} className={cls(variant, size, block, className)} {...rest} />;
}
