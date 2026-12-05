import Link from "next/link";
import { allowed, session } from "../data";
import { Card, Denied, Empty, PageHeader, Section, border, btn, field, muted } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "search.use")) return <Denied permission="search.use" role={s.me.role} />;
  const q = (sp.q ?? "").trim().slice(0, 80);
  const r = q.length >= 2 ? await s.read.search(q, 8) : null;
  const total = r ? r.businesses.length + r.projects.length + r.incidents.length + r.tasks.length : 0;
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-6">
      <PageHeader title="Recherche globale">Prospects, projets, incidents et tâches.</PageHeader>
      <form method="get" className="flex gap-2" role="search"><label className="grid flex-1 gap-1 text-sm"><span className="sr-only">Recherche</span><input name="q" defaultValue={q} placeholder="Au moins 2 caractères" className={field} style={border} /></label><SubmitButton variant="secondary">Chercher</SubmitButton></form>
      {r === null ? <Empty>Saisissez au moins 2 caractères.</Empty> : total === 0 ? <Empty>Aucun résultat pour « {q} ».</Empty> : (
        <>
          {r.businesses.length > 0 && <Section id="b" title="Prospects"><ul className="grid gap-2">{r.businesses.map((b) => <li key={b.id}><Card className="text-sm">{b.name} <span className="text-muted">({b.status})</span></Card></li>)}</ul></Section>}
          {r.projects.length > 0 && <Section id="p" title="Projets"><ul className="grid gap-2">{r.projects.map((p) => <li key={p.id}><Card className="text-sm"><Link className="underline" href={`/onboarding/${p.id}`}>{p.companyName}</Link> <span className="text-muted">({p.reference}, {p.status})</span></Card></li>)}</ul></Section>}
          {r.incidents.length > 0 && <Section id="i" title="Incidents"><ul className="grid gap-2">{r.incidents.map((i) => <li key={i.id}><Card className="text-sm"><Link className="underline" href={`/command-center/monitoring/${i.id}`}>{i.code}</Link> — {i.title} <span className="text-muted">({i.status})</span></Card></li>)}</ul></Section>}
          {r.tasks.length > 0 && <Section id="t" title="Tâches"><ul className="grid gap-2">{r.tasks.map((t) => <li key={t.id}><Card className="text-sm"><Link className="underline" href={`/command-center/tasks/${t.id}`}>{t.step}</Link> <span className="text-muted">({t.status})</span></Card></li>)}</ul></Section>}
        </>
      )}
    </div>
  );
}
