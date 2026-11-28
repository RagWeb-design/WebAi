import { AGENTS } from "@/agents";

const STATUS_FR = { planned: "Prévu", in_progress: "En cours", ready: "Prêt" } as const;
const ZONE_FR = { prospecting: "Prospection", preparation: "Préparation", production: "Production" } as const;

export default function HomePage() {
  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Les huit agents</h1>
        <p className="mt-1 max-w-2xl text-sm" style={{ color: "var(--muted)" }}>
          La production n&apos;est jamais atteinte par la prospection : seul l&apos;agent 8 dispose d&apos;une zone de production,
          et uniquement après confirmation de l&apos;acompte.
        </p>
      </div>
      <ol className="grid gap-3 sm:grid-cols-2">
        {AGENTS.map((a) => (
          <li key={a.id} className="rounded-lg border p-4" style={{ borderColor: "var(--line)", background: "var(--surface)" }}>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="font-medium">
                {a.number}. {a.name}
              </h2>
              <span className="text-xs" style={{ color: "var(--accent)" }}>
                {STATUS_FR[a.status]}
              </span>
            </div>
            <p className="mt-1 text-sm" style={{ color: "var(--muted)" }}>
              {a.summary}
            </p>
            <p className="mt-2 text-xs" style={{ color: "var(--muted)" }}>
              {a.zones.map((z) => ZONE_FR[z]).join(" · ")} · autonomie {a.autonomy}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
