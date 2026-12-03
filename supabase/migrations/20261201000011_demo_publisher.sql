-- Migration 11/11 : Demo Publisher (agent 5 du registre, phase 7).
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite.
--
-- Rien n'est hébergé ici : l'export ZIP est LOCAL et l'hébergement distant reste désactivé. Principes portés par la base :
--  * la VALIDATION humaine d'une version (migration 10) et l'AUTORISATION DE PARTAGE sont deux décisions distinctes : deux tables, deux actes humains,
--    deux dates, deux auteurs. Aucune publication sans les deux ;
--  * une autorisation exige une version déjà validée par un humain, la dernière du prospect, dont la vérification a réussi ; elle expire ; elle se révoque ;
--  * une publication (export ZIP, ou hébergée plus tard) ne peut être créée que si une autorisation active la couvre, et jamais au-delà de son expiration ;
--  * l'historique (`demo_publication_events`) est en ajout seul : chaque autorisation, révocation, export, désactivation et refus y est consigné ;
--  * aucun accès pour le rôle de production ; aucun déploiement, paiement ni message n'est créé par cette migration.

-- Autorisations de partage : acte HUMAIN, distinct de la validation.
create table agency.demo_shares (
  id            uuid primary key default gen_random_uuid(),
  site_build_id uuid not null references agency.site_builds(id) on delete cascade,
  business_id   uuid not null references agency.businesses(id) on delete cascade,
  scope         text not null default 'zip_export' check (scope in ('zip_export', 'hosted_preview')),
  status        text not null default 'authorized' check (status in ('authorized', 'revoked')),
  granted_by    uuid not null,
  granted_at    timestamptz not null default now(),
  note          text check (note is null or length(note) <= 1000),
  expires_at    timestamptz not null,
  revoked_by    uuid,
  revoked_at    timestamptz,
  revoke_reason text check (revoke_reason is null or length(revoke_reason) <= 1000),
  check (expires_at > granted_at),
  check ((status = 'revoked') = (revoked_at is not null)),
  check ((status = 'revoked') = (revoked_by is not null))
);
create unique index demo_shares_one_active_idx on agency.demo_shares (site_build_id, scope) where status = 'authorized';
create index demo_shares_business_idx on agency.demo_shares (business_id, granted_at desc);

-- Publications : un export ZIP préparé (ou, plus tard, une page hébergée). Idempotent par contenu (empreinte du paquet).
create table agency.demo_publications (
  id                 uuid primary key default gen_random_uuid(),
  site_build_id      uuid not null references agency.site_builds(id) on delete cascade,
  business_id        uuid not null references agency.businesses(id) on delete cascade,
  share_id           uuid not null references agency.demo_shares(id) on delete cascade,
  channel            text not null check (channel in ('zip', 'hosted')),
  status             text not null default 'active' check (status in ('active', 'deactivated', 'expired')),
  package_sha256     char(64) not null check (package_sha256 ~ '^[0-9a-f]{64}$'),
  package_bytes      integer not null check (package_bytes > 0),
  file_count         integer not null check (file_count > 0),
  url                text check (url is null or url ~ '^https://'),      -- hébergé uniquement ; jamais renseigné pour un ZIP
  job_id             uuid,
  expires_at         timestamptz not null,
  deactivated_by     uuid,
  deactivated_at     timestamptz,
  deactivate_reason  text check (deactivate_reason is null or length(deactivate_reason) <= 1000),
  created_at         timestamptz not null default now(),
  check ((channel = 'hosted') = (url is not null)),
  check ((status = 'deactivated') = (deactivated_at is not null)),
  check ((status = 'deactivated') = (deactivated_by is not null)),
  unique (share_id, channel, package_sha256)
);
create unique index demo_publications_job_idx on agency.demo_publications (job_id) where job_id is not null;
create index demo_publications_business_idx on agency.demo_publications (business_id, created_at desc);
create index demo_publications_build_idx on agency.demo_publications (site_build_id, created_at desc);
create index demo_publications_share_idx on agency.demo_publications (share_id);
create index demo_publications_expiry_idx on agency.demo_publications (expires_at) where status = 'active';

-- Historique : ajout seul.
create table agency.demo_publication_events (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references agency.businesses(id) on delete cascade,
  site_build_id  uuid not null references agency.site_builds(id) on delete cascade,
  publication_id uuid references agency.demo_publications(id) on delete cascade,
  share_id       uuid references agency.demo_shares(id) on delete cascade,
  kind           text not null check (kind in (
    'share_authorized', 'share_revoked', 'publication_created', 'publication_refused', 'export_downloaded', 'publication_deactivated', 'publication_expired')),
  actor_kind     text not null check (actor_kind in ('human', 'agent', 'system')),
  actor_id       uuid,
  detail         jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  check ((actor_kind = 'human') = (actor_id is not null))
);
create index demo_publication_events_build_idx on agency.demo_publication_events (site_build_id, created_at, id);
create index demo_publication_events_business_idx on agency.demo_publication_events (business_id, created_at desc);
create index demo_publication_events_publication_idx on agency.demo_publication_events (publication_id);
create index demo_publication_events_share_idx on agency.demo_publication_events (share_id);

create function agency.demo_publication_events_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'L''historique des publications est en ajout seul.' using errcode = 'insufficient_privilege';
end
$$;
create trigger demo_publication_events_no_update before update on agency.demo_publication_events
  for each row execute function agency.demo_publication_events_append_only();

-- Autorisation de partage : humain déclaré, version validée par un humain, dernière version, vérification réussie.
create function agency.demo_shares_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  b record;
begin
  if tg_op = 'INSERT' then
    if not agency.is_admin() or new.granted_by is distinct from admin_id then
      raise exception 'L''autorisation de partage est un acte humain.' using errcode = 'insufficient_privilege';
    end if;
    select * into b from agency.site_builds where id = new.site_build_id;
    if b.review_status <> 'validated' or b.reviewed_by is null then
      raise exception 'Aucun partage avant la validation humaine de cette version.' using errcode = 'insufficient_privilege';
    end if;
    if b.verdict not in ('passed', 'passed_with_warnings') then
      raise exception 'Une version dont la vérification n''a pas réussi ne peut pas être partagée.' using errcode = 'insufficient_privilege';
    end if;
    if b.business_id <> new.business_id then
      raise exception 'Version et prospect incohérents.' using errcode = 'insufficient_privilege';
    end if;
    if b.version <> (select max(version) from agency.site_builds where business_id = b.business_id) then
      raise exception 'Seule la dernière version peut être partagée.' using errcode = 'insufficient_privilege';
    end if;
    if new.status <> 'authorized' then
      raise exception 'Une autorisation naît « accordée ».' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  -- mise à jour : seule la révocation, par un humain ; rien d'autre ne change
  if (new.site_build_id, new.business_id, new.scope, new.granted_by, new.granted_at, new.note, new.expires_at)
     is distinct from (old.site_build_id, old.business_id, old.scope, old.granted_by, old.granted_at, old.note, old.expires_at) then
    raise exception 'Une autorisation de partage est immuable : seule sa révocation est possible.' using errcode = 'insufficient_privilege';
  end if;
  if old.status = 'revoked' and (new.status, new.revoked_by, new.revoked_at, new.revoke_reason) is distinct from (old.status, old.revoked_by, old.revoked_at, old.revoke_reason) then
    raise exception 'Une autorisation révoquée ne change plus.' using errcode = 'insufficient_privilege';
  end if;
  if new.status = 'revoked' and old.status = 'authorized' and (not agency.is_admin() or new.revoked_by is distinct from admin_id) then
    raise exception 'La révocation est un acte humain.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger demo_shares_guard before insert or update on agency.demo_shares
  for each row execute function agency.demo_shares_guard();

-- Publication : seulement sous une autorisation ACTIVE, non expirée, d'une version validée, vérifiée et à jour ; jamais au-delà de l'autorisation
-- ni de l'expiration de la démonstration ; l'hébergement distant exige son propre périmètre d'autorisation.
create function agency.demo_publications_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  s record;
  b record;
  c record;
begin
  if tg_op = 'INSERT' then
    select * into s from agency.demo_shares where id = new.share_id;
    select * into b from agency.site_builds where id = new.site_build_id;
    select * into c from agency.site_configs where id = b.site_config_id;
    if s.id is null or s.site_build_id <> new.site_build_id or s.business_id <> new.business_id then
      raise exception 'Autorisation de partage absente ou incohérente.' using errcode = 'insufficient_privilege';
    end if;
    if s.status <> 'authorized' or s.expires_at <= now() then
      raise exception 'Aucune publication sans autorisation de partage active.' using errcode = 'insufficient_privilege';
    end if;
    if s.scope <> (case new.channel when 'zip' then 'zip_export' else 'hosted_preview' end) then
      raise exception 'L''autorisation ne couvre pas ce canal de publication.' using errcode = 'insufficient_privilege';
    end if;
    if b.review_status <> 'validated' or b.verdict not in ('passed', 'passed_with_warnings') then
      raise exception 'Aucune publication sans validation humaine d''une version vérifiée.' using errcode = 'insufficient_privilege';
    end if;
    if b.version <> (select max(version) from agency.site_builds where business_id = b.business_id) then
      raise exception 'Version obsolète : une version plus récente existe.' using errcode = 'insufficient_privilege';
    end if;
    if c.status = 'purged' or (c.expires_at is not null and c.expires_at <= now()) then
      raise exception 'La démonstration a expiré.' using errcode = 'insufficient_privilege';
    end if;
    if new.expires_at <= now() or new.expires_at > s.expires_at or (c.expires_at is not null and new.expires_at > c.expires_at) then
      raise exception 'Expiration de publication hors de l''autorisation ou de la démonstration.' using errcode = 'insufficient_privilege';
    end if;
    if new.status <> 'active' then
      raise exception 'Une publication naît active.' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  if (new.site_build_id, new.business_id, new.share_id, new.channel, new.package_sha256, new.package_bytes, new.file_count, new.url, new.job_id, new.expires_at, new.created_at)
     is distinct from
     (old.site_build_id, old.business_id, old.share_id, old.channel, old.package_sha256, old.package_bytes, old.file_count, old.url, old.job_id, old.expires_at, old.created_at) then
    raise exception 'Une publication est immuable : seuls son état et sa désactivation évoluent.' using errcode = 'insufficient_privilege';
  end if;
  if old.status <> 'active' and new.status is distinct from old.status then
    raise exception 'Une publication désactivée ou expirée ne se réactive pas.' using errcode = 'insufficient_privilege';
  end if;
  if new.status = 'deactivated' and old.status = 'active' and (not agency.is_admin() or new.deactivated_by is distinct from admin_id) then
    raise exception 'La désactivation est un acte humain.' using errcode = 'insufficient_privilege';
  end if;
  if new.status = 'expired' and old.status = 'active' and old.expires_at > now() then
    raise exception 'Une publication n''expire pas avant son échéance.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger demo_publications_guard before insert or update on agency.demo_publications
  for each row execute function agency.demo_publications_guard();

-- Privilèges. Prospection (l'agent) : lire, enregistrer une publication (sous garde), la faire expirer, consigner l'historique.
-- Tableau de bord : tout, sous identité humaine déclarée. Production : rien.
alter table agency.demo_shares enable row level security;
alter table agency.demo_publications enable row level security;
alter table agency.demo_publication_events enable row level security;

grant select on agency.demo_shares to app_prospecting;
create policy prospecting_select on agency.demo_shares for select to app_prospecting using (true);
grant select, insert, update on agency.demo_shares to app_admin;
create policy admin_all on agency.demo_shares for all to app_admin using (agency.is_admin()) with check (agency.is_admin());

grant select, insert, update on agency.demo_publications to app_prospecting;
create policy prospecting_select on agency.demo_publications for select to app_prospecting using (true);
create policy prospecting_insert on agency.demo_publications for insert to app_prospecting with check (status = 'active');
create policy prospecting_expire on agency.demo_publications for update to app_prospecting using (status = 'active') with check (status in ('active', 'expired'));
grant select, insert, update on agency.demo_publications to app_admin;
create policy admin_all on agency.demo_publications for all to app_admin using (agency.is_admin()) with check (agency.is_admin());

grant select, insert on agency.demo_publication_events to app_prospecting;
create policy prospecting_select on agency.demo_publication_events for select to app_prospecting using (true);
create policy prospecting_insert on agency.demo_publication_events for insert to app_prospecting with check (actor_kind in ('agent', 'system'));
grant select, insert on agency.demo_publication_events to app_admin;
create policy admin_all on agency.demo_publication_events for all to app_admin using (agency.is_admin()) with check (agency.is_admin());

revoke all on agency.demo_shares, agency.demo_publications, agency.demo_publication_events from public;
