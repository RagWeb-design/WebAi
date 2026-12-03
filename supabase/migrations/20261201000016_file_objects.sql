-- Migration 16 : stockage des fichiers générés dans PostgreSQL (déploiement Vercel).
--
-- NE PAS APPLIQUER À DISTANCE sans validation explicite : voir docs/DEPLOYMENT-VERCEL.md. Elle ne touche jamais le projet Supabase de HEALTH PLATFORM.
--
-- Pourquoi : sur Vercel, le disque est en lecture seule (hors /tmp éphémère, non partagé entre instances). Les sites de démonstration générés, leurs
-- captures d'écran et les exports ZIP (reconstruits depuis les sites) ne peuvent donc pas vivre dans `.data/`. Les documents des devis et de l'onboarding
-- sont déjà des `bytea` en base : cette table applique le même principe aux autres fichiers, sans nouveau service, sans nouvelle clé, sans second système.
-- Une seule table ; les interfaces `DemoStore` et `ScreenshotStore` du code sont inchangées.
set local check_function_bodies = off;

create table agency.file_objects (
  namespace    text   not null check (namespace in ('demo', 'shot_audit', 'shot_builder')),
  object_key   text   not null check (object_key ~ '^[A-Za-z0-9_-]{1,80}$'),
  path         text   not null check (length(path) between 1 and 200 and path !~ '(^/|\.\.|[\\\x00-\x1f])'),
  content      bytea  not null,
  content_type text   not null check (length(content_type) between 3 and 100),
  size_bytes   integer generated always as (octet_length(content)) stored,
  created_at   timestamptz not null default now(),
  primary key (namespace, object_key, path),
  check (octet_length(content) <= 20000000)
);

alter table agency.file_objects enable row level security;
revoke all on agency.file_objects from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on agency.file_objects from %I', r);
    end if;
  end loop;
end
$$;

-- Les agents écrivent et purgent ; le tableau de bord lit (aperçus, captures, téléchargements). Jamais le rôle de production.
grant select, insert, delete on agency.file_objects to app_prospecting;
grant select on agency.file_objects to app_admin;
create policy prospecting_select on agency.file_objects for select to app_prospecting using (true);
create policy prospecting_insert on agency.file_objects for insert to app_prospecting with check (true);
create policy prospecting_delete on agency.file_objects for delete to app_prospecting using (true);
create policy admin_select on agency.file_objects for select to app_admin using (agency.is_admin());
