import { PERMISSIONS, PERMISSION_LABEL, ROLES, ROLE_LABEL } from "@/agents/agency-orchestrator/types";
import { ROLE_PERMISSIONS } from "@/agents/agency-orchestrator/policies";
import { saveMember } from "../actions";
import { allowed, session } from "../data";
import { Card, Denied, Notice, PageHeader, Section, border, btn, field, frDate, muted, table } from "../ui";

export default async function TeamPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const s = await session();
  if (!allowed(s, "team.view")) return <Denied permission="team.view" role={s.me.role} />;
  const [members, declared] = await Promise.all([s.read.members(), s.admin.declaredAdmins().catch(() => [] as string[])]);
  const manage = allowed(s, "team.manage");
  const known = new Set(members.map((m) => m.userId));
  return (
    <div className="grid min-w-0 [&>*]:min-w-0 gap-8">
      <PageHeader title="Équipe et rôles">
        Les rôles préparent la future authentification, ils ne la remplacent pas : <strong>une identité déclarée dans la base n&apos;est pas une authentification fiable</strong>. Tant qu&apos;elle n&apos;existe pas, ne pas exposer ce centre publiquement.
      </PageHeader>
      <Notice ok={sp.ok} error={sp.error} />
      <Section id="members" title={`Membres (${members.length})`}>
        {members.length === 0 ? <Card className="text-sm">Aucun membre. Le premier humain déclaré peut initialiser le centre depuis le tableau de bord.</Card> : (
          <div className="relative overflow-x-auto rounded-lg border" style={border}><table className={table}><thead><tr className="border-b text-xs uppercase" style={{ ...border, ...muted }}><th className="p-3">Nom</th><th className="p-3">Rôle</th><th className="p-3">Actif</th><th className="p-3">Depuis</th>{manage && <th className="p-3">Modifier</th>}</tr></thead><tbody>
            {members.map((m) => (
              <tr key={m.userId} className="border-b align-top last:border-0" style={border}>
                <td className="p-3">{m.displayName}<div className="font-mono text-xs" style={muted}>{m.userId}</div></td><td className="p-3">{ROLE_LABEL[m.role]}</td><td className="p-3">{m.active ? "Oui" : "Non"}</td><td className="p-3">{frDate(m.createdAt)}</td>
                {manage && <td className="p-3"><form action={saveMember} className="flex flex-wrap gap-1"><input type="hidden" name="userId" value={m.userId} /><input type="hidden" name="displayName" value={m.displayName} />
                  <select name="role" defaultValue={m.role} aria-label={`Rôle de ${m.displayName}`} className={field} style={border}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select>
                  <select name="active" defaultValue={String(m.active)} aria-label={`Actif : ${m.displayName}`} className={field} style={border}><option value="true">Actif</option><option value="false">Désactivé</option></select>
                  <button type="submit" className={btn} style={border}>Enregistrer</button></form></td>}
              </tr>
            ))}
          </tbody></table></div>
        )}
        {manage && (
          <Card className="mt-3"><p className="mb-2 text-sm font-medium">Ajouter un membre</p>
            <form action={saveMember} className="grid gap-2 sm:grid-cols-4">
              <label className="grid gap-1 text-sm sm:col-span-2"><span style={muted}>Identité déclarée (administrateurs de la base)</span>
                <select name="userId" required defaultValue="" className={field} style={border}><option value="" disabled>Choisir…</option>{declared.filter((u) => !known.has(u)).map((u) => <option key={u} value={u}>{u}</option>)}</select></label>
              <label className="grid gap-1 text-sm"><span style={muted}>Nom affiché</span><input name="displayName" required minLength={2} maxLength={120} className={field} style={border} /></label>
              <label className="grid gap-1 text-sm"><span style={muted}>Rôle</span><select name="role" defaultValue="observer" className={field} style={border}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></label>
              <input type="hidden" name="active" value="true" />
              <div className="sm:col-span-4"><button type="submit" className={btn} style={border}>Ajouter</button></div>
            </form>
          </Card>
        )}
      </Section>
      <Section id="matrix" title="Droits par rôle" hint="Même matrice dans le code et dans la base ; la base fait foi (un droit absent est refusé même si l'interface le proposait).">
        <div className="relative overflow-x-auto rounded-lg border" style={border}><table className="w-full min-w-[48rem] text-left text-sm"><caption className="sr-only">Matrice des droits par rôle</caption><thead><tr className="border-b text-xs" style={{ ...border, ...muted }}><th scope="col" className="p-3">Droit</th>{ROLES.map((r) => <th key={r} scope="col" className="p-3">{ROLE_LABEL[r]}</th>)}</tr></thead><tbody>
          {PERMISSIONS.map((p) => (
            <tr key={p} className="border-b last:border-0" style={border}><th scope="row" className="p-3 font-normal">{PERMISSION_LABEL[p]}</th>{ROLES.map((r) => <td key={r} className="p-3">{ROLE_PERMISSIONS[r].includes(p) ? <span aria-label="autorisé">✓</span> : <span aria-label="refusé" style={muted}>—</span>}</td>)}</tr>
          ))}
        </tbody></table></div>
      </Section>
    </div>
  );
}
