-- Migration 17 (PROPOSÉE) : durcissement des fonctions du schéma `agency`. Aucune table, aucune ligne, aucune politique RLS n'est touchée.
--
-- 1. EXECUTE. La migration 7 voulait des fonctions privées par défaut, mais `alter default privileges in schema agency revoke … from public` est SANS EFFET :
--    un défaut propre à un schéma s'ajoute au défaut global (qui donne EXECUTE à PUBLIC), il ne le retire pas. Les fonctions créées après la 7 (migrations 8 à 15)
--    sont donc exécutables par PUBLIC. On fige d'abord, rôle par rôle, ce que chaque rôle applicatif peut exécuter AUJOURD'HUI (privilège explicite),
--    puis on retire PUBLIC et on corrige le défaut global : les droits effectifs des rôles applicatifs ne changent pas.
-- 2. search_path. Toutes les fonctions reçoivent un search_path fixe `pg_catalog, pg_temp` (aucun objet non qualifié : tout est déjà écrit `agency.…`).
--    Les six fonctions SECURITY DEFINER perdent au passage `public` de leur chemin.
set local check_function_bodies = off;

do $$
declare f record; r text;
begin
  for f in select p.oid, p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and p.prokind = 'f' loop
    foreach r in array array['app_prospecting', 'app_production', 'app_admin'] loop
      if has_function_privilege(r, f.oid, 'EXECUTE') then
        execute format('grant execute on function %s to %I', f.sig, r);
      end if;
    end loop;
  end loop;
end
$$;

revoke execute on all functions in schema agency from public;
alter default privileges revoke execute on functions from public;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'agency' and p.prokind = 'f' loop
    execute format('alter function %s set search_path = pg_catalog, pg_temp', f.sig);
  end loop;
end
$$;
