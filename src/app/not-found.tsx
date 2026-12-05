import { SearchX } from "lucide-react";
import { EmptyState, LinkButton } from "@/components/ui";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-lg py-10">
      <EmptyState icon={<SearchX size={22} aria-hidden />} title="Page introuvable" action={<LinkButton href="/" variant="primary">Retour à l&apos;accueil</LinkButton>}>
        Cette adresse n&apos;existe pas ou l&apos;élément a été retiré. Vérifiez le lien ou revenez au tableau de bord.
      </EmptyState>
    </div>
  );
}
