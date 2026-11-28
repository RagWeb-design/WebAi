-- Migration 7/7 : privilèges et sécurité par ligne (RLS).
--
-- Principe : refus par défaut. Aucun privilège pour PUBLIC, anon et authenticated (les rôles de
-- l'API Data de Supabase). Trois rôles applicatifs, chacun avec le strict nécessaire.
--
--  app_prospecting : runner de prospection et de préparation locale (P1/P2).
--                    JAMAIS d'écriture sur payments, deals, production_projects, ni la tâche `provision`.
--  app_production  : runner de production (P3). Lit les accords et paiements, écrit les projets
--                    de production ; les gardes de la migration 6 exigent l'acompte.
--  app_admin       : tableau de bord. Toutes ses lignes exigent agency.is_admin().

-- Refus par défaut pour les rôles de l'API Data de Supabase (si présents).
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema agency from %I', r);
      execute format('revoke all on all tables in schema agency from %I', r);
      execute format('revoke all on all functions in schema agency from %I', r);
    end if;
  end loop;
end
$$;

revoke all on all tables in schema agency from public;
revoke all on all functions in schema agency from public;
alter default privileges in schema agency revoke all on tables from public;
alter default privileges in schema agency revoke all on functions from public;

-- Activer la RLS sur toutes les tables.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'agency' loop
    execute format('alter table agency.%I enable row level security', t);
  end loop;
end
$$;

-- Fonctions : exécutables uniquement par les trois rôles applicatifs.
grant execute on all functions in schema agency to app_prospecting, app_production, app_admin;

-- ---------- app_admin : tout, mais seulement s'il est un humain déclaré ----------
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'agency' and tablename not in ('events', 'admins') loop
    execute format('grant select, insert, update on agency.%I to app_admin', t);
    execute format('create policy admin_all on agency.%I for all to app_admin using (agency.is_admin()) with check (agency.is_admin())', t);
  end loop;
end
$$;
grant delete on agency.contacts, agency.facts, agency.audits, agency.scores, agency.tasks,
  agency.site_configs, agency.deployments, agency.messages, agency.suppression_list to app_admin;
create policy admin_events_select on agency.events for select to app_admin using (agency.is_admin());
grant select, insert on agency.events to app_admin;
create policy admin_events_insert on agency.events for insert to app_admin with check (agency.is_admin());

-- ---------- Lecture de la liste des humains (nécessaire à agency.is_admin()) ----------
grant select on agency.admins to app_prospecting, app_production, app_admin;
-- Lisible sans passer par agency.is_admin() (qui lit cette table : sinon récursion infinie).
-- Personne n'écrit dans cette table via un rôle applicatif : les administrateurs sont déclarés par le propriétaire.
create policy admins_readable on agency.admins for select to app_prospecting, app_production, app_admin using (true);

-- ---------- app_prospecting ----------
grant select, insert, update on agency.campaigns, agency.runs, agency.contacts, agency.facts,
  agency.audits, agency.scores, agency.tasks, agency.clients, agency.production_packages to app_prospecting;
grant select, insert on agency.businesses to app_prospecting;
grant update on agency.businesses to app_prospecting;
grant select on agency.templates, agency.template_versions, agency.deals, agency.payments to app_prospecting;
grant select, insert on agency.suppression_list to app_prospecting;
grant select, insert, update, delete on agency.site_configs, agency.deployments to app_prospecting;
grant delete on agency.facts, agency.audits, agency.scores, agency.tasks to app_prospecting;
grant select, insert, update on agency.messages to app_prospecting;
grant select, insert, update on agency.jobs to app_prospecting;
grant select, insert on agency.events to app_prospecting;
grant usage on sequence agency.events_id_seq to app_prospecting, app_production, app_admin;

do $$
declare t text;
begin
  for t in select unnest(array['campaigns', 'runs', 'businesses', 'contacts', 'facts', 'audits', 'scores', 'tasks',
                              'clients', 'production_packages', 'templates', 'template_versions', 'deals',
                              'payments', 'suppression_list', 'events']) loop
    execute format('create policy prospecting_select on agency.%I for select to app_prospecting using (true)', t);
  end loop;
  for t in select unnest(array['campaigns', 'runs', 'businesses', 'contacts', 'facts', 'audits', 'scores', 'tasks',
                              'clients', 'production_packages', 'suppression_list', 'events']) loop
    execute format('create policy prospecting_insert on agency.%I for insert to app_prospecting with check (true)', t);
  end loop;
  for t in select unnest(array['campaigns', 'runs', 'businesses', 'contacts', 'facts', 'audits', 'scores', 'tasks',
                              'clients', 'production_packages']) loop
    execute format('create policy prospecting_update on agency.%I for update to app_prospecting using (true) with check (true)', t);
  end loop;
  for t in select unnest(array['facts', 'audits', 'scores', 'tasks']) loop
    execute format('create policy prospecting_delete on agency.%I for delete to app_prospecting using (true)', t);
  end loop;
end
$$;

-- Démonstrations seulement : la prospection ne touche jamais aux configurations ni aux déploiements de production.
create policy prospecting_site_configs on agency.site_configs for all to app_prospecting
  using (kind = 'demo') with check (kind = 'demo');
create policy prospecting_deployments on agency.deployments for all to app_prospecting
  using (kind = 'demo') with check (kind = 'demo');
-- Messages : brouillons sortants seulement (approbation et envoi sont humains).
create policy prospecting_messages_select on agency.messages for select to app_prospecting using (true);
create policy prospecting_messages_insert on agency.messages for insert to app_prospecting
  with check (direction = 'outbound' and status in ('draft', 'rejected'));
create policy prospecting_messages_update on agency.messages for update to app_prospecting
  using (status in ('draft', 'rejected')) with check (direction = 'outbound' and status in ('draft', 'rejected'));
-- Tâches : tout sauf `provision`.
create policy prospecting_jobs on agency.jobs for all to app_prospecting
  using (step <> 'provision') with check (step <> 'provision');
-- Pas de suppression ni de mise à jour des événements.

-- ---------- app_production ----------
grant select on agency.businesses, agency.deals, agency.payments, agency.clients, agency.site_configs,
  agency.template_versions, agency.templates, agency.production_packages, agency.deployments to app_production;
grant update (status, previous_status, status_changed_at, updated_at) on agency.businesses to app_production;
grant select, insert, update on agency.production_projects to app_production;
grant insert, update on agency.deployments to app_production;
grant select, insert, update on agency.jobs to app_production;
grant select, insert on agency.events to app_production;
grant update (status) on agency.production_packages to app_production;

do $$
declare t text;
begin
  for t in select unnest(array['businesses', 'deals', 'payments', 'clients', 'site_configs', 'template_versions',
                              'templates', 'production_packages', 'production_projects', 'events']) loop
    execute format('create policy production_select on agency.%I for select to app_production using (true)', t);
  end loop;
end
$$;
create policy production_businesses_update on agency.businesses for update to app_production using (true) with check (true);
create policy production_packages_update on agency.production_packages for update to app_production using (true) with check (true);
create policy production_projects_insert on agency.production_projects for insert to app_production with check (true);
create policy production_projects_update on agency.production_projects for update to app_production using (true) with check (true);
create policy production_deployments_select on agency.deployments for select to app_production using (true);
create policy production_deployments_insert on agency.deployments for insert to app_production with check (kind = 'production');
create policy production_deployments_update on agency.deployments for update to app_production using (kind = 'production') with check (kind = 'production');
create policy production_jobs on agency.jobs for all to app_production
  using (step = 'provision') with check (step = 'provision');
create policy production_events_insert on agency.events for insert to app_production with check (true);
