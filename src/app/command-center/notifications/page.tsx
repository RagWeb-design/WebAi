import Link from "next/link";
import { markAllRead } from "../actions";
import { allowed, session } from "../data";
import { Card, Denied, Empty, Notice, PageHeader, SeverityChip, border, btn, frDate, muted } from "../ui";
import { SubmitButton } from "@/components/ui/submit-button";

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "notifications.view")) return <Denied permission="notifications.view" role={s.me.role} />;
  const list = await s.read.notifications(s.me.userId, s.me.role, 100);
  const unread = list.filter((n) => !n.read).length;
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-6">
      <PageHeader title="Notifications" actions={unread > 0 ? <form action={markAllRead}><SubmitButton variant="secondary">Tout marquer comme lu</SubmitButton></form> : null}>
        Incidents, validations en attente, tâches bloquées. {unread} non lue(s).
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      {list.length === 0 ? <Empty>Aucune notification.</Empty> : (
        <ul className="grid gap-2">{list.map((n) => (
          <li key={n.id}><Card className="text-sm"><div className="flex flex-wrap items-center gap-2"><SeverityChip severity={n.severity} />{!n.read && <span className="chip chip-needs_improvement">Non lue</span>}<strong>{n.title}</strong><span className="text-xs" style={muted}>{frDate(n.createdAt)}</span></div>
            {n.body && <p className="mt-1" style={muted}>{n.body}</p>}{n.link && n.link.startsWith("/") && <p className="mt-1"><Link className="underline" href={n.link}>Ouvrir</Link></p>}</Card></li>
        ))}</ul>
      )}
    </div>
  );
}
