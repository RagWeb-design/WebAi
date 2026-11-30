-- Migration 10/10 : Website Builder (agent 4 du registre, phase 6).
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite.
--
-- Une démonstration reste LOCALE : aucune URL publique, aucun déploiement, aucun projet d'hébergement.
-- Principes portés par la base :
--  * l'historique des versions (`site_builds`) est immuable : seul l'avis humain (validée / à corriger) peut changer ;
--  * « validée » est un acte humain (agency.is_admin()), jamais d'un agent ; une version dont la validation automatique a échoué
--    ne peut pas être validée ;
--  * une tâche = une version (`job_id` unique) : une reprise après panne ne crée aucun doublon ;
--  * aucun accès pour le rôle de production ;
--  * le catalogue de modèles publiés est inscrit ici (et vérifié contre le code par les tests).

create table agency.site_builds (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references agency.businesses(id) on delete cascade,
  site_config_id   uuid not null references agency.site_configs(id) on delete cascade,
  dossier_id       uuid not null references agency.research_dossiers(id) on delete cascade,
  job_id           uuid,
  version          integer not null check (version >= 1),
  builder_version  text not null check (builder_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  config_version   text not null check (config_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  template_slug    text not null check (template_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  template_version text not null check (template_version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  content_hash     char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),   -- empreinte de la configuration : même entrée = même version
  verdict          text not null check (verdict in ('passed', 'passed_with_warnings', 'failed', 'partial')),
  partial          boolean not null default false,                               -- construite depuis un dossier incomplet
  completeness     smallint not null check (completeness between 0 and 100),
  preview_key      text not null check (preview_key ~ '^[A-Za-z0-9_-]{8,80}$'),  -- dossier de la prévisualisation locale
  files            jsonb not null default '[]'::jsonb,                           -- inventaire : chemin, taille, SHA-256
  validation       jsonb not null default '{}'::jsonb,                           -- rapport de validation
  screenshots      jsonb not null default '[]'::jsonb,
  config           jsonb not null,                                               -- configuration structurée du site (rejouable)
  review_status    text not null default 'pending' check (review_status in ('pending', 'validated', 'needs_fix')),
  review_note      text check (review_note is null or length(review_note) <= 1000),
  reviewed_by      uuid,
  reviewed_at      timestamptz,
  duration_ms      integer check (duration_ms >= 0),
  created_at       timestamptz not null default now(),
  unique (business_id, version),
  check ((review_status = 'pending') = (reviewed_by is null)),
  check ((review_status = 'pending') = (reviewed_at is null)),
  check (review_status <> 'validated' or verdict in ('passed', 'passed_with_warnings')),
  check (jsonb_typeof(config) = 'object')
);
create unique index site_builds_job_idx on agency.site_builds (job_id) where job_id is not null;
create index site_builds_business_idx on agency.site_builds (business_id, version desc);
create index site_builds_config_idx on agency.site_builds (site_config_id);
create index site_builds_dossier_idx on agency.site_builds (dossier_id);

-- Immuabilité : seul l'avis humain évolue ; et il exige un humain déclaré.
create function agency.site_builds_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if (new.business_id, new.site_config_id, new.dossier_id, new.job_id, new.version, new.builder_version, new.config_version, new.template_slug,
      new.template_version, new.content_hash, new.verdict, new.partial, new.completeness, new.preview_key, new.files, new.validation,
      new.screenshots, new.config, new.duration_ms, new.created_at)
     is distinct from
     (old.business_id, old.site_config_id, old.dossier_id, old.job_id, old.version, old.builder_version, old.config_version, old.template_slug,
      old.template_version, old.content_hash, old.verdict, old.partial, old.completeness, old.preview_key, old.files, old.validation,
      old.screenshots, old.config, old.duration_ms, old.created_at) then
    raise exception 'Version de démonstration immuable : seul l''avis humain peut changer.' using errcode = 'insufficient_privilege';
  end if;
  if (new.review_status, new.review_note, new.reviewed_by, new.reviewed_at) is distinct from (old.review_status, old.review_note, old.reviewed_by, old.reviewed_at)
     and not agency.is_admin() then
    raise exception 'La validation d''une démonstration est un acte humain.' using errcode = 'insufficient_privilege';
  end if;
  if new.review_status <> 'pending' and new.reviewed_by is distinct from admin_id then
    raise exception 'reviewed_by doit être l''humain connecté.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger site_builds_guard before update on agency.site_builds
  for each row execute function agency.site_builds_guard();

-- Une version créée par un agent est toujours « en attente d'avis » : jamais validée à la création.
create function agency.site_builds_insert_guard() returns trigger
language plpgsql
as $$
begin
  if new.review_status <> 'pending' and not agency.is_admin() then
    raise exception 'Une démonstration ne peut pas être créée déjà validée.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger site_builds_insert_guard before insert on agency.site_builds
  for each row execute function agency.site_builds_insert_guard();

-- Une configuration passe à « ready » (prête à être présentée) uniquement par un humain.
create function agency.site_configs_ready_guard() returns trigger
language plpgsql
as $$
begin
  if new.status = 'ready' and (tg_op = 'INSERT' or old.status is distinct from 'ready') and not agency.is_admin() then
    raise exception 'Seul un humain peut déclarer une démonstration prête.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger site_configs_ready_guard before insert or update on agency.site_configs
  for each row execute function agency.site_configs_ready_guard();

-- Privilèges : prospection (lecture, création de versions) ; tableau de bord (lecture, avis humain). Rien pour la production.
alter table agency.site_builds enable row level security;
grant select, insert on agency.site_builds to app_prospecting;
create policy prospecting_select on agency.site_builds for select to app_prospecting using (true);
create policy prospecting_insert on agency.site_builds for insert to app_prospecting with check (review_status = 'pending');
grant select, insert, update on agency.site_builds to app_admin;
create policy admin_all on agency.site_builds for all to app_admin using (agency.is_admin()) with check (agency.is_admin());
revoke all on agency.site_builds from public;

-- Catalogue des modèles publiés (identique au code : src/agents/website-builder/templates.ts, vérifié par les tests).
insert into agency.templates (slug, sector, name) values
  ('restaurant-warm', 'restaurant', 'Restaurant chaleureux'),
  ('hotel-elegant', 'hotel', 'Hôtel élégant'),
  ('professional-clean', 'professional_services', 'Cabinet professionnel'),
  ('shop-catalog', 'retail', 'Boutique et catalogue'),
  ('product-showcase', 'retail', 'Présentation de produits'),
  ('services-solid', 'construction', 'Entreprise de services'),
  ('beauty-soft', 'beauty', 'Beauté et bien-être'),
  ('corporate-showcase', 'unknown', 'Site d''entreprise'),
  ('generic-vitrine', 'unknown', 'Site vitrine générique');
insert into agency.template_versions (template_id, version, schema, status)
  select id, '1.0.0', '{"config_version": "1.0.0"}'::jsonb, 'published' from agency.templates;
