-- Phase 10 : Client Onboarding & Deployment (agent 8).
--
-- Gestion du cycle de vie d'un projet client, de l'acceptation commerciale à la livraison : dossier (projet) client, collecte d'informations, cahier des charges
-- versionné, plan de réalisation (tâches, dépendances, jalons), validations du client, contrats d'infrastructure (comptes DU CLIENT, aucun secret), rapports de tests,
-- livraison (procès-verbal). Chaque projet est cloisonné : toutes les lignes portent `project_id`, et les gardes refusent toute référence vers un autre projet.
--
-- CE QUE CETTE MIGRATION NE FAIT PAS : aucun compte, aucun projet Vercel ou Supabase, aucun domaine, aucun déploiement. Ce sont des contrats et des journaux.
-- Elle ne s'applique JAMAIS à un Supabase distant (locale uniquement, PGlite / base de développement).
set local check_function_bodies = off;

-- ============================================================ Journal (ajout seul) ============================================================

create sequence agency.onb_project_seq;

create table agency.onb_events (
  id          bigint generated always as identity primary key,
  project_id  uuid,                                    -- pas de clé étrangère : l'historique survit à tout (et consigne aussi les refus d'accueil)
  business_id uuid,
  entity      text not null,
  entity_id   uuid,
  action      text not null,
  actor_kind  text not null check (actor_kind in ('human', 'agent', 'system')),
  actor       text not null,
  data        jsonb not null default '{}'::jsonb,
  dedupe_key  text,
  created_at  timestamptz not null default now()
);
create index onb_events_project_idx on agency.onb_events (project_id, id);
create index onb_events_business_idx on agency.onb_events (business_id, id);
create unique index onb_events_dedupe_idx on agency.onb_events (dedupe_key) where dedupe_key is not null;

create function agency.onb_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'Cet historique est en ajout seul.' using errcode = 'insufficient_privilege';
end
$$;
create function agency.onb_events_stamp() returns trigger
language plpgsql
as $$
begin
  new.actor_kind := case when agency.is_admin() then 'human' when current_user = 'app_prospecting' then 'agent' else 'system' end;
  new.actor := agency.actor_name();
  return new;
end
$$;
create trigger onb_events_stamp before insert on agency.onb_events for each row execute function agency.onb_events_stamp();
create trigger onb_events_no_update before update or delete on agency.onb_events for each row execute function agency.onb_append_only();

create function agency.onb_log(_project uuid, _entity text, _entity_id uuid, _action text, _data jsonb, _dedupe text default null) returns void
language plpgsql
as $$
declare _business uuid;
begin
  if _project is not null then select business_id into _business from agency.onb_projects where id = _project; end if;
  insert into agency.onb_events (project_id, business_id, entity, entity_id, action, data, dedupe_key)
    values (_project, _business, _entity, _entity_id, _action, coalesce(_data, '{}'::jsonb), _dedupe)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
end
$$;

-- Journal générique : qui a changé quoi (noms de colonnes, jamais les contenus), et les changements de statut.
create function agency.onb_audit() returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  p uuid := case when tg_table_name = 'onb_projects' then (j->>'id')::uuid else (j->>'project_id')::uuid end;
  changed text[];
begin
  select coalesce(array_agg(k order by k), '{}') into changed from jsonb_object_keys(j) k where (j->k) is distinct from (o->k) and k not in ('updated_at', 'content');
  if tg_op = 'UPDATE' and cardinality(changed) = 0 then return new; end if;
  perform agency.onb_log(p, substr(tg_table_name, 5), (j->>'id')::uuid, case when tg_op = 'INSERT' then 'created' else 'updated' end,
    jsonb_build_object('status', j->>'status', 'from', o->>'status', 'changed', to_jsonb(changed)));
  return new;
end
$$;

-- ============================================================ Détection de secrets ============================================================
-- Aucune configuration technique ne contient de mot de passe, de jeton ou de clé : ni en clé, ni en valeur.
create function agency.onb_json_has_secret(_j jsonb) returns boolean
language sql immutable
as $$
  select _j is not null and (
    _j::text ~* $re$"(pass(word|wd|phrase)?|secret|token|api[_-]?key|private[_-]?key|service[_-]?role|access[_-]?key|client[_-]?secret|credentials?)"\s*:$re$
    or _j::text ~ $re$eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}$re$
    or _j::text ~ $re$-----BEGIN [A-Z ]*PRIVATE KEY-----$re$
    or _j::text ~* $re$\y(sk|rk)_(live|test)_[A-Za-z0-9]{8,}$re$
    or _j::text ~ $re$\y(sb_secret_|ghp_|gho_|github_pat_|xox[bap]-|AKIA[0-9A-Z]{12})$re$
    or _j::text ~* $re$postgres(ql)?://[^"\s/]+:[^"\s@]+@$re$
  )
$$;

-- ============================================================ Conditions d'entrée ============================================================
-- Fonction de LECTURE (security definer : le rôle d'onboarding n'obtient aucun droit d'écriture sur les tables commerciales). Retourne la liste des problèmes.
-- Mêmes règles que le code TypeScript (eligibility.ts) : la base a le dernier mot.
create function agency.onb_entry_problems(_handoff uuid) returns text[]
language plpgsql stable security definer set search_path = agency, public
as $$
declare
  h record; o record; v record; d record;
  problems text[] := '{}';
  paid bigint; required bigint; total bigint;
  unverified integer;
  dossier jsonb;
begin
  select * into h from agency.sales_handoffs where id = _handoff;
  if not found then return array['Dossier commercial introuvable.']; end if;
  dossier := h.dossier;
  if h.status <> 'validated' then problems := problems || 'Le dossier commercial n''est pas validé par un humain.'::text; end if;
  if h.contract_version is distinct from 'onboarding-handoff/1.0' then problems := problems || 'Version de contrat non prise en charge.'::text; end if;
  if jsonb_typeof(dossier) is distinct from 'object'
     or coalesce(dossier #>> '{client,companyName}', '') = '' or coalesce(dossier #>> '{brief,projectType}', '') = '' or coalesce(dossier #>> '{brief,siteGoal}', '') = ''
     or coalesce((dossier #>> '{brief,pageCount}')::integer, 0) < 1 or coalesce(jsonb_array_length(dossier #> '{brief,languages}'), 0) < 1
     or jsonb_array_length(coalesce(dossier #> '{client,channels}', '[]'::jsonb)) < 1 or jsonb_typeof(dossier -> 'services') is distinct from 'array'
     or coalesce(dossier #>> '{quote,contentHash}', '') = '' then
    problems := problems || 'Le dossier commercial est incomplet.'::text;
  end if;
  select * into o from agency.sales_opportunities where id = h.opportunity_id;
  if o.status in ('lost', 'cancelled') then problems := problems || 'L''opportunité commerciale est perdue ou annulée.'::text; end if;
  if o.accepted_quote_version_id is null then
    problems := problems || 'Aucun devis accepté.'::text;
  elsif o.accepted_quote_version_id <> h.quote_version_id then
    problems := problems || 'Le devis accepté ne correspond plus à la version enregistrée dans le dossier.'::text;
  end if;
  select * into v from agency.sales_quote_versions where id = h.quote_version_id;
  if v.status is distinct from 'accepted' then problems := problems || 'Le devis n''est pas au statut accepté.'::text; end if;
  if v.content_hash is distinct from (dossier #>> '{quote,contentHash}') then
    problems := problems || 'Le contenu du devis ne correspond plus à celui du dossier (devis modifié).'::text;
  end if;
  select * into d from agency.sales_quote_decisions where version_id = h.quote_version_id and decision = 'accepted';
  if not found then
    problems := problems || 'L''accord commercial n''est pas enregistré.'::text;
  elsif d.content_hash is distinct from v.content_hash then
    problems := problems || 'L''accord ne porte pas sur la version exacte du devis.'::text;
  end if;
  paid := agency.sales_confirmed_paid(o.id);
  required := agency.sales_deposit_required(o.id);
  total := agency.sales_accepted_total(o.id);
  if required is null or total is null or required < ceil(total::numeric * 0.5) then
    problems := problems || 'L''acompte exigé est inférieur à 50 % du prix.'::text;
  end if;
  if required is null or paid < required then
    problems := problems || format('Acompte confirmé insuffisant : %s sur %s (unités mineures).', paid, coalesce(required, 0))::text;
  end if;
  -- Un paiement n'existe que confirmé par un humain déclaré : on le revérifie à l'entrée.
  select count(*) into unverified from agency.sales_payments p
    where p.opportunity_id = o.id and p.status = 'confirmed' and (p.confirmed_by is null or not exists (select 1 from agency.admins a where a.user_id = p.confirmed_by));
  if unverified > 0 then problems := problems || 'Un paiement n''est pas confirmé par un humain déclaré.'::text; end if;
  return problems;
end
$$;
revoke all on function agency.onb_entry_problems(uuid) from public;
grant execute on function agency.onb_entry_problems(uuid) to app_prospecting, app_admin;

-- ============================================================ Projets clients ============================================================

create table agency.onb_projects (
  id                 uuid primary key default gen_random_uuid(),
  reference          text not null unique,
  business_id        uuid not null references agency.businesses(id) on delete restrict,
  opportunity_id     uuid not null references agency.sales_opportunities(id) on delete restrict,
  handoff_id         uuid not null unique references agency.sales_handoffs(id) on delete restrict,
  quote_version_id   uuid not null references agency.sales_quote_versions(id) on delete restrict,
  status             text not null default 'intake' check (status in (
    'intake', 'collecting', 'specification', 'development', 'testing', 'client_validation', 'launch_ready', 'launched', 'delivered', 'cancelled')),
  blocked_reason     text check (blocked_reason is null or length(btrim(blocked_reason)) > 0),
  company_name       text not null check (length(btrim(company_name)) > 0),
  project_type       text not null,
  currency           char(3) not null,
  total              bigint not null check (total > 0),                         -- copie du devis accepté (la vérité reste côté Sales Manager)
  deposit_required   bigint not null check (deposit_required > 0 and deposit_required <= total),
  needs_database     boolean not null default false,
  manager_user_id    uuid,
  manager_name       text check (manager_name is null or length(btrim(manager_name)) > 0),
  target_launch_on   date,
  target_delivery_on date,
  entry_dossier      jsonb not null,                                            -- copie immuable du dossier validé
  entry_hash         char(64) not null check (entry_hash ~ '^[0-9a-f]{64}$'),
  cancelled_reason   text,
  created_by_kind    text not null check (created_by_kind in ('agent', 'human')),
  status_changed_at  timestamptz not null default now(),
  delivered_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (status <> 'cancelled' or length(btrim(coalesce(cancelled_reason, ''))) > 0),
  check (status <> 'delivered' or delivered_at is not null)
);
create index onb_projects_business_idx on agency.onb_projects (business_id);
create index onb_projects_opportunity_idx on agency.onb_projects (opportunity_id);
create index onb_projects_quote_idx on agency.onb_projects (quote_version_id);
create index onb_projects_status_idx on agency.onb_projects (status);
-- Un seul projet actif par opportunité commerciale.
create unique index onb_projects_one_active_idx on agency.onb_projects (opportunity_id) where status <> 'cancelled';
create trigger onb_projects_touch before update on agency.onb_projects for each row execute function agency.touch_updated_at();

create function agency.onb_status_rank(_s text) returns integer
language sql immutable
as $$ select array_position(array['intake', 'collecting', 'specification', 'development', 'testing', 'client_validation', 'launch_ready', 'launched', 'delivered'], _s) $$;

create function agency.onb_transition_allowed(_from text, _to text, _human boolean) returns boolean
language plpgsql immutable
as $$
declare f integer := agency.onb_status_rank(_from); t integer := agency.onb_status_rank(_to);
begin
  if _from = _to or _from in ('delivered', 'cancelled') then return false; end if;
  if _to = 'cancelled' then return _human; end if;
  if f is null or t is null then return false; end if;
  if t = f + 1 then return _human or _to in ('collecting', 'specification'); end if;   -- l'agent n'avance que l'accueil et la collecte
  if _human and ((_from in ('testing', 'client_validation', 'launch_ready') and _to = 'development') or (_from = 'specification' and _to = 'collecting')
                 or (_from = 'launch_ready' and _to = 'client_validation')) then return true; end if;   -- corrections : retours humains
  return false;
end
$$;

-- ---------- fonctions de lecture partagées par les gardes ----------

-- Dernière décision du client pour un type de validation (et, pour le cahier des charges, une version exacte).
create function agency.onb_latest_decision(_project uuid, _kind text, _spec uuid default null) returns text
language sql stable
as $$
  select v.decision from agency.onb_validations v
  where v.project_id = _project and v.kind = _kind and (_spec is null or v.spec_version_id = _spec)
  order by v.created_at desc, v.id desc limit 1
$$;

create function agency.onb_current_spec(_project uuid) returns uuid
language sql stable
as $$ select id from agency.onb_spec_versions where project_id = _project and status = 'validated' order by version desc limit 1 $$;

-- Cahier des charges prêt : une version validée par un humain, liée au devis accepté, approuvée par le client (version exacte).
create function agency.onb_spec_problems(_project uuid) returns text[]
language plpgsql stable
as $$
declare p record; s record; problems text[] := '{}';
begin
  select * into p from agency.onb_projects where id = _project;
  select * into s from agency.onb_spec_versions where id = agency.onb_current_spec(_project);
  if s.id is null then return array['Aucune version du cahier des charges n''est validée par un humain.']; end if;
  if s.content #>> '{scope,quoteContentHash}' is distinct from (p.entry_dossier #>> '{quote,contentHash}') then
    problems := problems || 'Le cahier des charges ne correspond plus au devis accepté.'::text;
  end if;
  if agency.onb_latest_decision(_project, 'spec', s.id) is distinct from 'approved' then
    problems := problems || format('La version %s du cahier des charges n''est pas approuvée par le client.', s.version)::text;
  end if;
  return problems;
end
$$;

-- Nombre de problèmes BLOQUANTS (échec ou point non vérifié) du dernier rapport de tests définitif (0 si aucun rapport : voir onb_has_final_report).
create function agency.onb_blocking_count(_project uuid) returns integer
language sql stable
as $$
  select coalesce((
    select count(*)::int from agency.onb_test_results r
    where r.report_id = (select id from agency.onb_test_reports where project_id = _project and status = 'final' order by number desc limit 1)
      and r.blocking and r.result in ('fail', 'pending')
  ), 0)
$$;
create function agency.onb_has_final_report(_project uuid) returns boolean
language sql stable
as $$ select exists (select 1 from agency.onb_test_reports where project_id = _project and status = 'final') $$;

create function agency.onb_delivery_problems(_project uuid) returns text[]
language plpgsql stable
as $$
declare p record; problems text[] := '{}'; dv record; n integer;
begin
  select * into p from agency.onb_projects where id = _project;
  if p.blocked_reason is not null then problems := problems || 'Le projet est bloqué.'::text; end if;
  -- Barrière financière : le SOLDE doit être confirmé par un humain (jamais déclaré).
  if not agency.sales_fully_paid(p.business_id) then problems := problems || 'Le solde n''est pas confirmé par un humain : livraison interdite.'::text; end if;
  if agency.onb_latest_decision(_project, 'final') is distinct from 'approved' then problems := problems || 'La validation finale du client est absente.'::text; end if;
  if not agency.onb_has_final_report(_project) then
    problems := problems || 'Aucun rapport de tests définitif.'::text;
  elsif agency.onb_blocking_count(_project) > 0 then
    problems := problems || 'Des problèmes bloquants subsistent dans le rapport de tests.'::text;
  end if;
  select count(*) into n from agency.onb_tasks where project_id = _project and status = 'blocked';
  if n > 0 then problems := problems || format('%s tâche(s) bloquée(s).', n)::text; end if;
  select * into dv from agency.onb_deliveries where project_id = _project and status <> 'void';
  if not found then
    problems := problems || 'Aucun dossier de livraison.'::text;
  else
    select count(*) into n from agency.onb_delivery_items where delivery_id = dv.id and status = 'pending';
    if n > 0 then problems := problems || format('%s document(s) de livraison non prêt(s).', n)::text; end if;
  end if;
  return problems;
end
$$;

-- Conditions propres à chaque étape (avancer). Les retours en arrière et l'annulation n'en ont pas.
create function agency.onb_transition_problems(_project uuid, _to text) returns text[]
language plpgsql stable
as $$
declare
  p record; problems text[] := '{}'; n integer; t integer := agency.onb_status_rank(_to); kind text; cfg text;
begin
  select * into p from agency.onb_projects where id = _project;
  -- Toute étape en avant revérifie le contrat commercial : devis toujours le même, accord enregistré, acompte confirmé par un humain.
  problems := problems || agency.onb_entry_problems(p.handoff_id);
  if _to = 'specification' then
    select count(*) into n from agency.onb_info_items where project_id = _project and required and status = 'missing';
    if n > 0 then problems := problems || format('%s information(s) indispensable(s) manquante(s).', n)::text; end if;
  end if;
  if t >= 4 then problems := problems || agency.onb_spec_problems(_project); end if;   -- aucun développement sans cahier des charges validé par un humain ET approuvé par le client
  if _to = 'testing' then
    select count(*) into n from agency.onb_tasks where project_id = _project and status <> 'cancelled';
    if n = 0 then problems := problems || 'Aucun plan de réalisation.'::text; end if;
    select count(*) into n from agency.onb_tasks where project_id = _project and status = 'blocked';
    if n > 0 then problems := problems || format('%s tâche(s) bloquée(s).', n)::text; end if;
    -- Les tests ne commencent qu'une fois la réalisation terminée (les phases de tests, validation, corrections et livraison viennent après).
    select count(*) into n from agency.onb_tasks
     where project_id = _project and status not in ('done', 'cancelled') and phase in ('preparation', 'architecture', 'design', 'frontend', 'backend', 'integrations', 'content');
    if n > 0 then problems := problems || format('%s tâche(s) de réalisation non terminée(s).', n)::text; end if;
  end if;
  if t >= 6 then   -- validation client, puis mise en ligne : rapport définitif sans problème bloquant
    if not agency.onb_has_final_report(_project) then problems := problems || 'Aucun rapport de tests définitif.'::text;
    elsif agency.onb_blocking_count(_project) > 0 then problems := problems || 'Des problèmes bloquants subsistent dans le rapport de tests.'::text; end if;
  end if;
  if t between 7 and 8 then   -- mise en ligne : validations du client et configurations techniques
    foreach kind in array array['preview', 'content'] loop
      if agency.onb_latest_decision(_project, kind) is distinct from 'approved' then problems := problems || format('La validation « %s » du client est absente.', kind)::text; end if;
    end loop;
    foreach cfg in array array['vercel', 'domain'] || case when p.needs_database then array['supabase'] else array[]::text[] end loop
      if not exists (select 1 from agency.onb_tech_configs c where c.project_id = _project and c.kind = cfg
                       and c.status = any (case when _to = 'launched' then array['ready'] else array['validated', 'access_pending', 'ready'] end)) then
        problems := problems || format('Configuration « %s » non prête.', cfg)::text;
      end if;
    end loop;
  end if;
  if _to = 'delivered' then
    problems := problems || agency.onb_delivery_problems(_project);
    if not exists (select 1 from agency.onb_deliveries where project_id = _project and status = 'signed') then problems := problems || 'Le procès-verbal de livraison n''est pas signé.'::text; end if;
  end if;
  return problems;
end
$$;

create function agency.onb_projects_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  h record; o record; problems text[];
begin
  if tg_op = 'INSERT' then
    select * into h from agency.sales_handoffs where id = new.handoff_id;
    if not found then raise exception 'Dossier commercial introuvable : aucun projet.' using errcode = 'check_violation'; end if;
    problems := agency.onb_entry_problems(new.handoff_id);
    if cardinality(problems) > 0 then
      raise exception 'Accueil refusé : %', array_to_string(problems, ' ; ') using errcode = 'check_violation';
    end if;
    select * into o from agency.sales_opportunities where id = h.opportunity_id;
    if new.status <> 'intake' then raise exception 'Un projet naît à l''accueil.' using errcode = 'insufficient_privilege'; end if;
    -- Tout ce qui décrit le contrat vient de la base commerciale, jamais de l'appelant.
    new.business_id := o.business_id; new.opportunity_id := o.id; new.quote_version_id := h.quote_version_id;
    new.entry_dossier := h.dossier; new.entry_hash := h.dossier_hash;
    new.company_name := h.dossier #>> '{client,companyName}'; new.project_type := h.dossier #>> '{brief,projectType}';
    new.currency := o.currency; new.total := agency.sales_accepted_total(o.id); new.deposit_required := agency.sales_deposit_required(o.id);
    new.needs_database := coalesce((h.dossier #>> '{technicalRequirements,packageHint}') = 'dynamic', false);
    new.reference := 'ONB-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('agency.onb_project_seq')::text, 4, '0');
    new.manager_user_id := h.validated_by;
    new.created_by_kind := case when human then 'human' else 'agent' end;
    new.blocked_reason := null; new.cancelled_reason := null; new.delivered_at := null; new.status_changed_at := now();
    return new;
  end if;

  if (new.business_id, new.opportunity_id, new.handoff_id, new.quote_version_id, new.entry_dossier, new.entry_hash, new.reference, new.company_name, new.project_type,
      new.currency, new.total, new.deposit_required, new.created_by_kind, new.created_at)
     is distinct from (old.business_id, old.opportunity_id, old.handoff_id, old.quote_version_id, old.entry_dossier, old.entry_hash, old.reference, old.company_name, old.project_type,
      old.currency, old.total, old.deposit_required, old.created_by_kind, old.created_at) then
    raise exception 'Le contrat commercial d''un projet est immuable.' using errcode = 'check_violation';
  end if;
  if not human and (new.manager_user_id, new.manager_name, new.target_launch_on, new.target_delivery_on, new.needs_database, new.cancelled_reason, new.delivered_at)
     is distinct from (old.manager_user_id, old.manager_name, old.target_launch_on, old.target_delivery_on, old.needs_database, old.cancelled_reason, old.delivered_at) then
    raise exception 'Seul un humain modifie le responsable, les échéances ou le besoin de base de données.' using errcode = 'insufficient_privilege';
  end if;
  if new.needs_database is distinct from old.needs_database and agency.onb_status_rank(old.status) > 3 then
    raise exception 'Le besoin de base de données ne change plus après le démarrage du développement.' using errcode = 'check_violation';
  end if;
  if new.blocked_reason is distinct from old.blocked_reason and old.blocked_reason is not null and not human then
    raise exception 'Seul un humain lève ou modifie un blocage.' using errcode = 'insufficient_privilege';
  end if;
  if old.status in ('delivered', 'cancelled') and (new.blocked_reason is distinct from old.blocked_reason) then
    raise exception 'Un projet terminé ne change plus.' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status then
    if not agency.onb_transition_allowed(old.status, new.status, human) then
      raise exception 'Transition interdite : % → % (acteur : %).', old.status, new.status, agency.actor_name() using errcode = 'check_violation';
    end if;
    if new.status <> 'cancelled' and agency.onb_status_rank(new.status) > agency.onb_status_rank(old.status) then
      if old.blocked_reason is not null and new.blocked_reason is not distinct from old.blocked_reason then
        raise exception 'Le projet est bloqué (%) : levez le blocage avant d''avancer.', old.blocked_reason using errcode = 'check_violation';
      end if;
      problems := agency.onb_transition_problems(new.id, new.status);
      if cardinality(problems) > 0 then
        raise exception 'Étape refusée (% → %) : %', old.status, new.status, array_to_string(problems, ' ; ') using errcode = 'check_violation';
      end if;
    end if;
    if new.status = 'cancelled' and length(btrim(coalesce(new.cancelled_reason, ''))) = 0 then raise exception 'Un motif d''annulation est exigé.' using errcode = 'check_violation'; end if;
    if new.status = 'delivered' then new.delivered_at := now(); end if;
    new.status_changed_at := now();
  end if;
  return new;
end
$$;
create trigger onb_projects_guard before insert or update on agency.onb_projects for each row execute function agency.onb_projects_guard();
create trigger onb_projects_audit after insert or update on agency.onb_projects for each row execute function agency.onb_audit();

-- Seuls les projets actifs acceptent de nouvelles données.
create function agency.onb_project_open(_project uuid) returns boolean
language sql stable
as $$ select exists (select 1 from agency.onb_projects where id = _project and status not in ('delivered', 'cancelled')) $$;

-- ============================================================ Contacts ============================================================

create table agency.onb_contacts (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references agency.onb_projects(id) on delete restrict,
  name        text not null check (length(btrim(name)) > 0),
  role        text,
  channel     text not null check (channel in ('whatsapp', 'email', 'phone', 'in_person', 'other')),
  value       text not null check (length(btrim(value)) > 0),
  is_primary  boolean not null default false,
  source      text not null check (source in ('sales_handoff', 'human_entry')),
  created_at  timestamptz not null default now(),
  unique (project_id, channel, value)
);
create index onb_contacts_project_idx on agency.onb_contacts (project_id);
create function agency.onb_contacts_guard() returns trigger language plpgsql as $$
begin
  if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if not agency.is_admin() and new.source <> 'sales_handoff' then raise exception 'Un contact saisi est un acte humain.' using errcode = 'insufficient_privilege'; end if;
  return new;
end $$;
create trigger onb_contacts_guard before insert or update on agency.onb_contacts for each row execute function agency.onb_contacts_guard();
create trigger onb_contacts_audit after insert or update on agency.onb_contacts for each row execute function agency.onb_audit();

-- ============================================================ Documents du client ============================================================

create table agency.onb_documents (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references agency.onb_projects(id) on delete restrict,
  info_item_id uuid,                                                      -- clé étrangère ajoutée plus bas
  kind         text not null check (kind in ('logo', 'photo', 'brand', 'content', 'legal', 'contract', 'documentation', 'report', 'delivery', 'other')),
  filename     text not null check (length(btrim(filename)) > 0 and length(filename) <= 200 and filename !~ '[/\\[:cntrl:]]'),
  mime         text not null check (mime in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain', 'text/markdown')),
  size_bytes   integer not null check (size_bytes between 1 and 5000000),
  sha256       char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  content      bytea not null,
  status       text not null default 'received' check (status in ('received', 'verified', 'rejected')),
  uploaded_by  uuid not null,
  verified_by  uuid,
  verified_at  timestamptz,
  note         text,
  created_at   timestamptz not null default now(),
  check (size_bytes = octet_length(content)),
  check (status <> 'verified' or (verified_by is not null and verified_at is not null))
);
create index onb_documents_project_idx on agency.onb_documents (project_id);
create index onb_documents_item_idx on agency.onb_documents (info_item_id) where info_item_id is not null;
create function agency.onb_documents_guard() returns trigger language plpgsql as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if not agency.is_admin() then raise exception 'Seul un humain dépose ou vérifie un document.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'INSERT' then
    if new.uploaded_by is distinct from admin_id then raise exception 'Auteur du dépôt incohérent.' using errcode = 'insufficient_privilege'; end if;
    if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
    if new.sha256 is distinct from encode(sha256(new.content), 'hex') then raise exception 'Empreinte du document incohérente.' using errcode = 'check_violation'; end if;
    if new.status <> 'received' then raise exception 'Un document naît « reçu ».' using errcode = 'check_violation'; end if;
    new.verified_by := null; new.verified_at := null;
  else
    if (new.project_id, new.info_item_id, new.kind, new.filename, new.mime, new.size_bytes, new.sha256, new.content, new.uploaded_by, new.created_at)
       is distinct from (old.project_id, old.info_item_id, old.kind, old.filename, old.mime, old.size_bytes, old.sha256, old.content, old.uploaded_by, old.created_at) then
      raise exception 'Un document déposé est immuable : déposez-en un nouveau.' using errcode = 'check_violation';
    end if;
    if new.status is distinct from old.status then
      if old.status <> 'received' then raise exception 'La vérification d''un document est définitive.' using errcode = 'check_violation'; end if;
      if new.status = 'verified' then new.verified_by := admin_id; new.verified_at := now(); end if;
    end if;
  end if;
  if new.info_item_id is not null and not exists (select 1 from agency.onb_info_items i where i.id = new.info_item_id and i.project_id = new.project_id) then
    raise exception 'Isolation : le document et l''information appartiennent à des projets différents.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger onb_documents_guard before insert or update on agency.onb_documents for each row execute function agency.onb_documents_guard();
create trigger onb_documents_audit after insert or update on agency.onb_documents for each row execute function agency.onb_audit();

-- ============================================================ Collecte des informations ============================================================
-- « Reçu et vérifié » / « Reçu, à vérifier » / « Manquant » / « Non applicable ». Aucune information n'est inventée : une information reçue porte sa source.

create table agency.onb_info_items (
  id                    uuid primary key default gen_random_uuid(),
  project_id            uuid not null references agency.onb_projects(id) on delete restrict,
  key                   text not null check (key in (
    'commercial_name', 'logo', 'brand_identity', 'company_presentation', 'products_services', 'prices', 'media', 'contacts', 'address', 'opening_hours',
    'social_networks', 'booking_order_info', 'wanted_pages', 'languages', 'legal_mentions')),
  label                 text not null check (length(btrim(label)) > 0),
  required              boolean not null default true,
  status                text not null default 'missing' check (status in ('verified', 'to_verify', 'missing', 'not_applicable')),
  value                 jsonb,
  source_kind           text check (source_kind in ('sales_handoff', 'client_statement', 'client_document', 'human_entry')),
  source_ref            text,
  document_id           uuid references agency.onb_documents(id) on delete restrict,
  note                  text,
  applicability_reason  text,
  verified_by           uuid,
  verified_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (project_id, key),
  check (status <> 'missing' or (value is null and document_id is null)),
  check (status not in ('verified', 'to_verify') or ((value is not null or document_id is not null) and source_kind is not null and length(btrim(coalesce(source_ref, ''))) > 0)),
  check (status <> 'verified' or (verified_by is not null and verified_at is not null)),
  check (status <> 'not_applicable' or length(btrim(coalesce(applicability_reason, ''))) > 0)
);
create index onb_info_items_project_idx on agency.onb_info_items (project_id, status);
create index onb_info_items_document_idx on agency.onb_info_items (document_id) where document_id is not null;
alter table agency.onb_documents add constraint onb_documents_item_fk foreign key (info_item_id) references agency.onb_info_items(id) on delete restrict;
create trigger onb_info_items_touch before update on agency.onb_info_items for each row execute function agency.touch_updated_at();

create function agency.onb_info_items_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if tg_op = 'UPDATE' and (new.project_id, new.key) is distinct from (old.project_id, old.key) then raise exception 'Une information ne change pas de projet.' using errcode = 'check_violation'; end if;
  if new.document_id is not null and not exists (select 1 from agency.onb_documents d where d.id = new.document_id and d.project_id = new.project_id) then
    raise exception 'Isolation : le document appartient à un autre projet.' using errcode = 'check_violation';
  end if;
  if new.status = 'verified' then
    if not human then raise exception 'Seul un humain vérifie une information.' using errcode = 'insufficient_privilege'; end if;
    -- Toute modification du contenu d'une information vérifiée la ramène « à vérifier » (la vérification porte sur UN contenu).
    if tg_op = 'UPDATE' and old.status = 'verified' and (new.value is distinct from old.value or new.document_id is distinct from old.document_id) then new.status := 'to_verify'; new.verified_by := null; new.verified_at := null;
    elsif tg_op = 'INSERT' or old.status <> 'verified' then new.verified_by := admin_id; new.verified_at := now(); end if;
  else
    new.verified_by := null; new.verified_at := null;
  end if;
  if new.status = 'not_applicable' and not human and tg_op = 'UPDATE' and old.status in ('to_verify', 'verified') then raise exception 'Seul un humain écarte une information reçue.' using errcode = 'insufficient_privilege'; end if;
  return new;
end $$;
create trigger onb_info_items_guard before insert or update on agency.onb_info_items for each row execute function agency.onb_info_items_guard();
create trigger onb_info_items_audit after insert or update on agency.onb_info_items for each row execute function agency.onb_audit();

-- ============================================================ Cahier des charges (versions) ============================================================

create table agency.onb_spec_versions (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references agency.onb_projects(id) on delete restrict,
  version           integer not null check (version >= 1),
  status            text not null default 'draft' check (status in ('draft', 'validated', 'superseded', 'rejected')),
  content           jsonb not null,
  content_hash      char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),
  source_hash       text not null check (length(source_hash) between 8 and 128),
  generator_version text not null check (length(btrim(generator_version)) > 0),
  created_by_kind   text not null check (created_by_kind in ('agent', 'human')),
  validated_by      uuid,
  validated_at      timestamptz,
  rejection_reason  text,
  created_at        timestamptz not null default now(),
  unique (project_id, version),
  unique (project_id, source_hash),
  check (status <> 'validated' or (validated_by is not null and validated_at is not null)),
  check (status <> 'rejected' or length(btrim(coalesce(rejection_reason, ''))) > 0)
);
create index onb_spec_versions_status_idx on agency.onb_spec_versions (project_id, status);

create function agency.onb_spec_content_ok(_c jsonb) returns boolean
language sql immutable
as $$
  select jsonb_typeof(_c) = 'object'
     and _c ?& array['presentation', 'objectives', 'audience', 'siteTree', 'pages', 'features', 'design', 'contents', 'technologies', 'integrations', 'constraints',
                     'deliverables', 'acceptanceCriteria', 'schedule', 'scope']
     and jsonb_typeof(_c -> 'features') = 'array' and jsonb_typeof(_c -> 'pages') = 'array' and jsonb_typeof(_c -> 'acceptanceCriteria') = 'array'
     and jsonb_array_length(_c -> 'acceptanceCriteria') > 0 and coalesce(_c #>> '{scope,quoteContentHash}', '') <> ''
$$;

create function agency.onb_spec_versions_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; p record; n integer;
begin
  select * into p from agency.onb_projects where id = new.project_id;
  if tg_op = 'INSERT' then
    if p.status in ('delivered', 'cancelled') then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
    if new.status <> 'draft' then raise exception 'Une version naît « brouillon ».' using errcode = 'insufficient_privilege'; end if;
    if not agency.onb_spec_content_ok(new.content) then raise exception 'Cahier des charges incomplet : toutes les sections sont exigées.' using errcode = 'check_violation'; end if;
    -- Le cahier est lié au devis ACCEPTÉ : toute autre version du devis est refusée.
    if new.content #>> '{scope,quoteContentHash}' is distinct from (p.entry_dossier #>> '{quote,contentHash}') then
      raise exception 'Le cahier des charges doit porter sur le devis accepté.' using errcode = 'check_violation';
    end if;
    select coalesce(max(version), 0) + 1 into new.version from agency.onb_spec_versions where project_id = new.project_id;
    new.content_hash := encode(sha256(convert_to(new.content::text, 'UTF8')), 'hex');
    new.created_by_kind := case when human then 'human' else 'agent' end;
    new.validated_by := null; new.validated_at := null; new.rejection_reason := null;
    return new;
  end if;
  if (new.project_id, new.version, new.content, new.content_hash, new.source_hash, new.generator_version, new.created_by_kind, new.created_at)
     is distinct from (old.project_id, old.version, old.content, old.content_hash, old.source_hash, old.generator_version, old.created_by_kind, old.created_at) then
    raise exception 'Le contenu d''une version est immuable : générez-en une nouvelle.' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'draft' and new.status = 'validated' then
      if not human or new.validated_by is distinct from admin_id then raise exception 'Valider le cahier des charges est un acte humain.' using errcode = 'insufficient_privilege'; end if;
      -- Respect strict du périmètre vendu : aucune fonctionnalité hors périmètre dans une version validée.
      if jsonb_path_exists(new.content, '$.features[*] ? (!(@.inScope == true))') then
        raise exception 'Le cahier des charges contient une fonctionnalité hors périmètre commercial.' using errcode = 'check_violation';
      end if;
      select count(*) into n from agency.onb_info_items where project_id = new.project_id and required and status = 'missing';
      if n > 0 then raise exception '% information(s) indispensable(s) manquante(s) : validation impossible.', n using errcode = 'check_violation'; end if;
      if cardinality(agency.onb_entry_problems(p.handoff_id)) > 0 then raise exception 'Le contrat commercial n''est plus valide : %', array_to_string(agency.onb_entry_problems(p.handoff_id), ' ; ') using errcode = 'check_violation'; end if;
      new.validated_at := now();
    elsif old.status = 'draft' and new.status = 'rejected' then
      if not human then raise exception 'Seul un humain rejette une version.' using errcode = 'insufficient_privilege'; end if;
    elsif old.status in ('draft', 'validated') and new.status = 'superseded' then
      null;
    else
      raise exception 'Transition de version interdite : % → %.', old.status, new.status using errcode = 'check_violation';
    end if;
  elsif (new.validated_by, new.validated_at, new.rejection_reason) is distinct from (old.validated_by, old.validated_at, old.rejection_reason) then
    raise exception 'Les champs de décision ne se modifient pas.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger onb_spec_versions_guard before insert or update on agency.onb_spec_versions for each row execute function agency.onb_spec_versions_guard();

create function agency.onb_spec_versions_after() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    update agency.onb_spec_versions set status = 'superseded' where project_id = new.project_id and id <> new.id and status = 'draft';
  elsif new.status = 'validated' and old.status <> 'validated' then
    update agency.onb_spec_versions set status = 'superseded' where project_id = new.project_id and id <> new.id and status = 'validated';
  end if;
  return new;
end $$;
create trigger onb_spec_versions_after after insert or update on agency.onb_spec_versions for each row execute function agency.onb_spec_versions_after();
create trigger onb_spec_versions_audit after insert or update on agency.onb_spec_versions for each row execute function agency.onb_audit();

-- ============================================================ Demandes de modification (périmètre) ============================================================
-- Toute demande hors périmètre est transmise au Sales Manager pour devis : l'onboarding ne chiffre, ne promet et ne réalise rien.

create table agency.onb_change_requests (
  id                    uuid primary key default gen_random_uuid(),
  project_id            uuid not null references agency.onb_projects(id) on delete restrict,
  description           text not null check (length(btrim(description)) between 3 and 2000),
  requested_by_name     text not null check (length(btrim(requested_by_name)) > 1),
  channel               text not null check (channel in ('whatsapp', 'email', 'phone', 'in_person', 'signed_document', 'other')),
  status                text not null default 'open' check (status in ('open', 'in_scope', 'out_of_scope', 'forwarded', 'closed')),
  classification_reason text,
  matched_ref           text,                                                  -- service vendu / fonctionnalité du cahier qui couvre la demande
  sales_note_id         uuid references agency.sales_negotiation_notes(id) on delete restrict,
  forwarded_at          timestamptz,
  recorded_by           uuid,
  decided_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (status not in ('in_scope', 'out_of_scope', 'forwarded') or length(btrim(coalesce(classification_reason, ''))) > 0),
  check (status <> 'in_scope' or (length(btrim(coalesce(matched_ref, ''))) > 0 and decided_by is not null)),
  check (status <> 'forwarded' or (sales_note_id is not null and forwarded_at is not null))
);
create index onb_change_requests_project_idx on agency.onb_change_requests (project_id, status);
create index onb_change_requests_note_idx on agency.onb_change_requests (sales_note_id) where sales_note_id is not null;
create trigger onb_change_requests_touch before update on agency.onb_change_requests for each row execute function agency.touch_updated_at();

create function agency.onb_change_requests_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; opp uuid;
begin
  if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'open' then raise exception 'Une demande naît « à qualifier ».' using errcode = 'insufficient_privilege'; end if;
    if not human then raise exception 'Seul un humain consigne ce que demande le client.' using errcode = 'insufficient_privilege'; end if;
    new.recorded_by := admin_id; new.decided_by := null; new.forwarded_at := null; new.sales_note_id := null;
    return new;
  end if;
  if (new.project_id, new.description, new.requested_by_name, new.channel, new.recorded_by, new.created_at) is distinct from (old.project_id, old.description, old.requested_by_name, old.channel, old.recorded_by, old.created_at) then
    raise exception 'Une demande ne se réécrit pas.' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'closed' then raise exception 'Une demande close ne change plus.' using errcode = 'check_violation'; end if;
    if new.status = 'in_scope' then
      -- Conclure qu'une demande est « incluse » engage l'agence : acte humain, avec la référence du service vendu.
      if not human then raise exception 'Seul un humain conclut qu''une demande est dans le périmètre vendu.' using errcode = 'insufficient_privilege'; end if;
      new.decided_by := admin_id;
    elsif new.status = 'forwarded' then
      if old.status <> 'out_of_scope' then raise exception 'Seule une demande hors périmètre est transmise au Sales Manager.' using errcode = 'check_violation'; end if;
      select opportunity_id into opp from agency.onb_projects where id = new.project_id;
      if new.sales_note_id is null or not exists (select 1 from agency.sales_negotiation_notes n where n.id = new.sales_note_id and n.opportunity_id = opp) then
        raise exception 'La transmission au Sales Manager n''est pas consignée.' using errcode = 'check_violation';
      end if;
      new.forwarded_at := now();
    elsif new.status = 'closed' and not human then
      raise exception 'Seul un humain clôt une demande.' using errcode = 'insufficient_privilege';
    elsif new.status = 'out_of_scope' and old.status <> 'open' and not human then
      raise exception 'Seul un humain reclasse une demande.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
create trigger onb_change_requests_guard before insert or update on agency.onb_change_requests for each row execute function agency.onb_change_requests_guard();
create trigger onb_change_requests_audit after insert or update on agency.onb_change_requests for each row execute function agency.onb_audit();

-- ============================================================ Jalons, tâches, dépendances ============================================================

create table agency.onb_milestones (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references agency.onb_projects(id) on delete restrict,
  code        text not null check (code in ('preparation', 'architecture', 'design', 'frontend', 'backend', 'integrations', 'content', 'tests', 'client_validation', 'corrections', 'delivery_prep')),
  label       text not null check (length(btrim(label)) > 0),
  position    integer not null check (position >= 0),
  due_on      date,
  reached_at  timestamptz,
  created_at  timestamptz not null default now(),
  unique (project_id, code)
);
create function agency.onb_milestones_guard() returns trigger language plpgsql as $$
begin
  if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if tg_op = 'UPDATE' and (new.project_id, new.code) is distinct from (old.project_id, old.code) then raise exception 'Un jalon ne change pas de projet.' using errcode = 'check_violation'; end if;
  if tg_op = 'UPDATE' and not agency.is_admin() then raise exception 'Seul un humain fixe une échéance ou atteint un jalon.' using errcode = 'insufficient_privilege'; end if;
  if new.reached_at is not null and exists (select 1 from agency.onb_tasks t where t.milestone_id = new.id and t.status not in ('done', 'cancelled')) then
    raise exception 'Des tâches du jalon ne sont pas terminées.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger onb_milestones_guard before insert or update on agency.onb_milestones for each row execute function agency.onb_milestones_guard();
create trigger onb_milestones_audit after insert or update on agency.onb_milestones for each row execute function agency.onb_audit();

create table agency.onb_tasks (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references agency.onb_projects(id) on delete restrict,
  code                text not null,
  title               text not null check (length(btrim(title)) between 3 and 200),
  description         text check (description is null or length(description) <= 4000),
  phase               text not null check (phase in ('preparation', 'architecture', 'design', 'frontend', 'backend', 'integrations', 'content', 'tests', 'client_validation', 'corrections', 'delivery_prep')),
  priority            text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status              text not null default 'todo' check (status in ('todo', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled')),
  owner_name          text check (owner_name is null or length(btrim(owner_name)) > 0),
  owner_user_id       uuid,
  due_on              date,
  acceptance_criteria jsonb not null check (jsonb_typeof(acceptance_criteria) = 'array' and jsonb_array_length(acceptance_criteria) >= 1),
  blocked_reason      text,
  milestone_id        uuid references agency.onb_milestones(id) on delete restrict,
  spec_ref            text,                                                  -- fonctionnalité / page du cahier des charges à laquelle la tâche répond
  change_request_id   uuid references agency.onb_change_requests(id) on delete restrict,
  position            integer not null default 0,
  created_by_kind     text not null check (created_by_kind in ('agent', 'human')),
  completed_at        timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (project_id, code),
  check (status <> 'blocked' or length(btrim(coalesce(blocked_reason, ''))) > 0),
  check (status <> 'done' or completed_at is not null)
);
create index onb_tasks_project_idx on agency.onb_tasks (project_id, status);
create index onb_tasks_milestone_idx on agency.onb_tasks (milestone_id) where milestone_id is not null;
create index onb_tasks_change_request_idx on agency.onb_tasks (change_request_id) where change_request_id is not null;
create trigger onb_tasks_touch before update on agency.onb_tasks for each row execute function agency.touch_updated_at();

create table agency.onb_task_deps (
  task_id            uuid not null references agency.onb_tasks(id) on delete cascade,
  depends_on_task_id uuid not null references agency.onb_tasks(id) on delete cascade,
  project_id         uuid not null references agency.onb_projects(id) on delete restrict,
  created_at         timestamptz not null default now(),
  primary key (task_id, depends_on_task_id),
  check (task_id <> depends_on_task_id)
);
create index onb_task_deps_depends_idx on agency.onb_task_deps (depends_on_task_id);
create index onb_task_deps_project_idx on agency.onb_task_deps (project_id);

create function agency.onb_tasks_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); p record; cr record; n integer;
begin
  select * into p from agency.onb_projects where id = new.project_id;
  if p.status in ('delivered', 'cancelled') then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'todo' then raise exception 'Une tâche naît « à faire ».' using errcode = 'insufficient_privilege'; end if;
    select 'T-' || lpad((coalesce(max(substr(code, 3)::integer), 0) + 1)::text, 3, '0') into new.code from agency.onb_tasks where project_id = new.project_id;
    new.created_by_kind := case when human then 'human' else 'agent' end;
    new.completed_at := null;
  else
    if not human then raise exception 'Seul un humain modifie une tâche.' using errcode = 'insufficient_privilege'; end if;
    if (new.project_id, new.code, new.created_by_kind, new.created_at) is distinct from (old.project_id, old.code, old.created_by_kind, old.created_at) then
      raise exception 'Une tâche ne change pas de projet ni de code.' using errcode = 'check_violation';
    end if;
  end if;
  if new.milestone_id is not null and not exists (select 1 from agency.onb_milestones m where m.id = new.milestone_id and m.project_id = new.project_id) then
    raise exception 'Isolation : le jalon appartient à un autre projet.' using errcode = 'check_violation';
  end if;
  if new.change_request_id is not null then
    select project_id, status into cr from agency.onb_change_requests where id = new.change_request_id;
    if cr.project_id is distinct from new.project_id then raise exception 'Isolation : la demande appartient à un autre projet.' using errcode = 'check_violation'; end if;
    if cr.status <> 'in_scope' then raise exception 'Une demande hors périmètre ne devient pas une tâche : elle passe d''abord par un devis accepté.' using errcode = 'check_violation'; end if;
  end if;
  if new.status <> 'blocked' then new.blocked_reason := null; end if;
  if new.status in ('in_progress', 'in_review', 'done') then
    if agency.onb_status_rank(p.status) < 4 then raise exception 'Aucune tâche ne démarre avant le démarrage du développement (cahier des charges validé).' using errcode = 'check_violation'; end if;
    select count(*) into n from agency.onb_task_deps d join agency.onb_tasks t on t.id = d.depends_on_task_id where d.task_id = new.id and t.status not in ('done', 'cancelled');
    if n > 0 then raise exception '% dépendance(s) non terminée(s).', n using errcode = 'check_violation'; end if;
  end if;
  if tg_op = 'UPDATE' and old.status = 'done' and new.status <> 'done' and
     exists (select 1 from agency.onb_task_deps d join agency.onb_tasks t on t.id = d.task_id where d.depends_on_task_id = new.id and t.status in ('in_progress', 'in_review', 'done')) then
    raise exception 'Des tâches dépendantes ont déjà démarré : on ne rouvre pas cette tâche.' using errcode = 'check_violation';
  end if;
  new.completed_at := case when new.status = 'done' then coalesce(case when tg_op = 'UPDATE' then old.completed_at end, now()) else null end;
  return new;
end $$;
create trigger onb_tasks_guard before insert or update on agency.onb_tasks for each row execute function agency.onb_tasks_guard();
create trigger onb_tasks_audit after insert or update on agency.onb_tasks for each row execute function agency.onb_audit();

create function agency.onb_task_deps_guard() returns trigger language plpgsql as $$
declare a record; b record; cyc boolean;
begin
  select project_id, status into a from agency.onb_tasks where id = new.task_id;
  select project_id, status into b from agency.onb_tasks where id = new.depends_on_task_id;
  if a.project_id is null or b.project_id is null or a.project_id <> b.project_id or new.project_id <> a.project_id then
    raise exception 'Isolation : une dépendance relie des tâches d''un même projet.' using errcode = 'check_violation';
  end if;
  if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  with recursive reach(id) as (
    select depends_on_task_id from agency.onb_task_deps where task_id = new.depends_on_task_id
    union select d.depends_on_task_id from agency.onb_task_deps d join reach r on d.task_id = r.id)
  select exists (select 1 from reach where id = new.task_id) into cyc;
  if cyc then raise exception 'Dépendance circulaire refusée.' using errcode = 'check_violation'; end if;
  if a.status in ('in_progress', 'in_review', 'done') and b.status not in ('done', 'cancelled') then
    raise exception 'La tâche a déjà démarré : la dépendance n''est pas terminée.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger onb_task_deps_guard before insert on agency.onb_task_deps for each row execute function agency.onb_task_deps_guard();
create trigger onb_task_deps_audit after insert on agency.onb_task_deps for each row execute function agency.onb_audit();

-- ============================================================ Validations du client ============================================================
-- Le silence n'est JAMAIS une validation : seule une décision explicite, de la personne nommée, avec sa preuve, enregistrée par un humain, existe.

create table agency.onb_validations (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references agency.onb_projects(id) on delete restrict,
  kind            text not null check (kind in ('spec', 'mockup', 'preview', 'content', 'final')),
  item_label      text not null check (length(btrim(item_label)) > 0),         -- ce qui a été validé
  version_ref     text not null check (length(btrim(version_ref)) > 0),        -- version EXACTE validée
  spec_version_id uuid references agency.onb_spec_versions(id) on delete restrict,
  decision        text not null check (decision in ('approved', 'changes_requested', 'rejected')),
  author_name     text not null check (length(btrim(author_name)) > 1),        -- la personne, côté client
  channel         text not null check (channel in ('whatsapp', 'email', 'phone', 'in_person', 'signed_document', 'other')),
  evidence        text not null check (length(btrim(evidence)) >= 10),
  comment         text check (comment is null or length(comment) <= 2000),
  occurred_at     timestamptz not null default now(),
  recorded_by     uuid not null,
  created_at      timestamptz not null default now(),
  check (kind <> 'spec' or spec_version_id is not null)
);
create index onb_validations_project_idx on agency.onb_validations (project_id, kind, created_at);
create index onb_validations_spec_idx on agency.onb_validations (spec_version_id) where spec_version_id is not null;
create trigger onb_validations_no_update before update or delete on agency.onb_validations for each row execute function agency.onb_append_only();

create function agency.onb_validations_guard() returns trigger language plpgsql as $$
declare admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; p record; s record;
begin
  if not agency.is_admin() or new.recorded_by is distinct from admin_id then raise exception 'Seul un humain enregistre la décision du client.' using errcode = 'insufficient_privilege'; end if;
  select * into p from agency.onb_projects where id = new.project_id;
  if p.status in ('delivered', 'cancelled') then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if new.occurred_at > now() + interval '5 minutes' then raise exception 'La date de la décision est dans le futur.' using errcode = 'check_violation'; end if;
  if new.spec_version_id is not null then
    select * into s from agency.onb_spec_versions where id = new.spec_version_id;
    if s.project_id is distinct from new.project_id then raise exception 'Isolation : la version appartient à un autre projet.' using errcode = 'check_violation'; end if;
    if new.decision = 'approved' and s.status <> 'validated' then raise exception 'Le client approuve une version validée par l''agence, pas un brouillon.' using errcode = 'check_violation'; end if;
  end if;
  if new.kind <> 'spec' and agency.onb_status_rank(p.status) < 4 then raise exception 'Cette validation n''existe qu''une fois le développement démarré.' using errcode = 'check_violation'; end if;
  if new.kind = 'final' and agency.onb_status_rank(p.status) < 7 then raise exception 'La validation finale se donne sur le site prêt à être mis en ligne.' using errcode = 'check_violation'; end if;
  return new;
end $$;
create trigger onb_validations_guard before insert on agency.onb_validations for each row execute function agency.onb_validations_guard();
create trigger onb_validations_audit after insert on agency.onb_validations for each row execute function agency.onb_audit();

-- ============================================================ Configurations techniques (contrats, jamais de secret) ============================================================

create table agency.onb_protected_refs (
  ref        text primary key check (length(btrim(ref)) > 0),
  reason     text not null,
  created_at timestamptz not null default now()
);

create table agency.onb_tech_configs (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references agency.onb_projects(id) on delete restrict,
  kind               text not null check (kind in ('vercel', 'supabase', 'domain')),
  status             text not null default 'draft' check (status in ('draft', 'validated', 'access_pending', 'ready', 'revoked')),
  config             jsonb not null check (jsonb_typeof(config) = 'object' and not agency.onb_json_has_secret(config)),
  account_owner      text not null default 'client' check (account_owner = 'client'),       -- les comptes sont ceux du CLIENT
  access_mode        text not null default 'none' check (access_mode in ('none', 'official_invitation', 'client_operated')),   -- jamais « mot de passe »
  agency_role        text not null default 'none' check (agency_role in ('none', 'viewer', 'collaborator')),
  access_expires_on  date,
  access_revoked_at  timestamptz,
  ownership_status   text check (ownership_status in ('unverified', 'verified', 'authorized')),
  ownership_evidence text,
  external_ref       text check (external_ref is null or external_ref ~ '^[A-Za-z0-9._:/-]{1,200}$'),
  validated_by       uuid,
  validated_at       timestamptz,
  created_by_kind    text not null check (created_by_kind in ('agent', 'human')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (project_id, kind),
  check (status not in ('validated', 'access_pending', 'ready', 'revoked') or (validated_by is not null and validated_at is not null)),
  check (status not in ('access_pending', 'ready') or (access_mode <> 'none' and agency_role <> 'none' and access_expires_on is not null)),   -- accès limité ET temporaire
  check (status <> 'revoked' or access_revoked_at is not null),
  check (kind <> 'domain' or status not in ('ready') or (ownership_status in ('verified', 'authorized') and length(btrim(coalesce(ownership_evidence, ''))) > 0)),
  check (kind = 'domain' or ownership_status is null)
);
create index onb_tech_configs_project_idx on agency.onb_tech_configs (project_id);
create trigger onb_tech_configs_touch before update on agency.onb_tech_configs for each row execute function agency.touch_updated_at();

create function agency.onb_tech_configs_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; p record;
begin
  select * into p from agency.onb_projects where id = new.project_id;
  if p.status in ('delivered', 'cancelled') then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if tg_op = 'UPDATE' and (new.project_id, new.kind, new.created_by_kind, new.created_at) is distinct from (old.project_id, old.kind, old.created_by_kind, old.created_at) then
    raise exception 'Une configuration ne change pas de projet.' using errcode = 'check_violation';
  end if;
  if new.kind = 'supabase' then
    -- Une base de données n'est prévue QUE si le projet en a besoin, et toujours dédiée au client (aucune donnée partagée).
    if not p.needs_database then raise exception 'Ce projet n''a pas besoin de base de données : aucune configuration Supabase.' using errcode = 'check_violation'; end if;
    if new.config ->> 'isolation' is distinct from 'dedicated_client_project' then raise exception 'Le projet Supabase doit être dédié au client (isolation complète).' using errcode = 'check_violation'; end if;
  end if;
  if new.external_ref is not null and exists (select 1 from agency.onb_protected_refs r where lower(r.ref) = lower(new.external_ref)) then
    raise exception 'Ce projet externe est protégé : il ne peut être lié à un client.' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'INSERT' and new.status <> 'draft' then raise exception 'Une configuration naît en brouillon.' using errcode = 'insufficient_privilege'; end if;
  if tg_op = 'INSERT' then new.created_by_kind := case when human then 'human' else 'agent' end; end if;
  if tg_op = 'UPDATE' and not human and (new.status <> 'draft' or old.status <> 'draft') then raise exception 'Seul un humain valide une configuration ou gère l''accès.' using errcode = 'insufficient_privilege'; end if;
  if not human and (new.access_mode <> 'none' or new.agency_role <> 'none' or new.ownership_status is not null or new.external_ref is not null) then
    raise exception 'Seul un humain déclare un accès, une propriété de domaine ou un projet externe.' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if old.status = 'revoked' then raise exception 'Une configuration révoquée ne revit pas.' using errcode = 'check_violation'; end if;
    if new.status in ('validated', 'access_pending', 'ready', 'revoked') then
      new.validated_by := coalesce(old.validated_by, admin_id); new.validated_at := coalesce(old.validated_at, now());
    end if;
    if new.status = 'revoked' then new.access_revoked_at := coalesce(new.access_revoked_at, now()); end if;
  end if;
  return new;
end $$;
create trigger onb_tech_configs_guard before insert or update on agency.onb_tech_configs for each row execute function agency.onb_tech_configs_guard();
create trigger onb_tech_configs_audit after insert or update on agency.onb_tech_configs for each row execute function agency.onb_audit();

-- ============================================================ Rapports de tests ============================================================

create table agency.onb_test_reports (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references agency.onb_projects(id) on delete restrict,
  number          integer not null check (number >= 1),
  status          text not null default 'draft' check (status in ('draft', 'final')),
  target_url      text check (target_url is null or target_url ~ '^https://[^\s]+$'),
  summary         jsonb not null default '{}'::jsonb,
  created_by_kind text not null check (created_by_kind in ('agent', 'human')),
  finalized_by    uuid,
  finalized_at    timestamptz,
  created_at      timestamptz not null default now(),
  unique (project_id, number),
  check (status <> 'final' or (finalized_by is not null and finalized_at is not null))
);
create table agency.onb_test_results (
  id          uuid primary key default gen_random_uuid(),
  report_id   uuid not null references agency.onb_test_reports(id) on delete restrict,
  project_id  uuid not null references agency.onb_projects(id) on delete restrict,
  code        text not null check (code ~ '^[a-z0-9_]{2,40}$'),
  category    text not null check (category in ('responsive', 'navigation', 'content', 'functional', 'quality', 'security', 'integration')),
  label       text not null check (length(btrim(label)) > 0),
  blocking    boolean not null,
  result      text not null default 'pending' check (result in ('pending', 'pass', 'fail', 'not_applicable', 'waived')),
  source      text check (source in ('automated', 'human')),
  evidence    text,
  recorded_by uuid,
  recorded_at timestamptz,
  created_at  timestamptz not null default now(),
  unique (report_id, code),
  check (result = 'pending' or (source is not null and recorded_at is not null)),
  check (result not in ('pass', 'fail', 'not_applicable', 'waived') or length(btrim(coalesce(evidence, ''))) >= 5),   -- tout résultat est motivé
  check (result <> 'waived' or not blocking)
);
create index onb_test_reports_project_idx on agency.onb_test_reports (project_id, status);
create index onb_test_results_report_idx on agency.onb_test_results (report_id, result);
create index onb_test_results_project_idx on agency.onb_test_results (project_id);

create function agency.onb_test_reports_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; n integer;
begin
  if not agency.onb_project_open(new.project_id) then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'Un rapport naît « brouillon ».' using errcode = 'insufficient_privilege'; end if;
    select coalesce(max(number), 0) + 1 into new.number from agency.onb_test_reports where project_id = new.project_id;
    new.created_by_kind := case when human then 'human' else 'agent' end; new.finalized_by := null; new.finalized_at := null;
    return new;
  end if;
  if old.status = 'final' then raise exception 'Un rapport définitif est immuable.' using errcode = 'check_violation'; end if;
  if (new.project_id, new.number, new.created_by_kind, new.created_at) is distinct from (old.project_id, old.number, old.created_by_kind, old.created_at) then
    raise exception 'Un rapport ne change ni de projet ni de numéro.' using errcode = 'check_violation';
  end if;
  if new.status = 'final' then
    if not human then raise exception 'Seul un humain rend un rapport définitif.' using errcode = 'insufficient_privilege'; end if;
    select count(*) into n from agency.onb_test_results where report_id = new.id and result = 'pending';
    if n > 0 then raise exception '% point(s) de contrôle non vérifié(s) : rapport non définitif.', n using errcode = 'check_violation'; end if;
    new.finalized_by := admin_id; new.finalized_at := now();
  end if;
  return new;
end $$;
create trigger onb_test_reports_guard before insert or update on agency.onb_test_reports for each row execute function agency.onb_test_reports_guard();
create trigger onb_test_reports_audit after insert or update on agency.onb_test_reports for each row execute function agency.onb_audit();

create function agency.onb_test_results_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; r record;
begin
  select * into r from agency.onb_test_reports where id = new.report_id;
  if r.project_id is distinct from new.project_id then raise exception 'Isolation : le résultat appartient à un autre projet.' using errcode = 'check_violation'; end if;
  if r.status = 'final' then raise exception 'Un rapport définitif est immuable.' using errcode = 'check_violation'; end if;
  -- Les contrôles qui protègent la livraison sont toujours bloquants.
  if new.code in ('mobile', 'desktop', 'navigation', 'links', 'forms', 'images', 'security', 'https', 'dynamic_features', 'integrations', 'no_demo_data', 'no_secrets') and not new.blocking then
    raise exception 'Le contrôle « % » est toujours bloquant.', new.code using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' then
    if new.result <> 'pending' and not human then raise exception 'Un contrôle naît « à vérifier ».' using errcode = 'insufficient_privilege'; end if;
  else
    if (new.report_id, new.project_id, new.code, new.category, new.label, new.blocking) is distinct from (old.report_id, old.project_id, old.code, old.category, old.label, old.blocking) then
      raise exception 'La définition d''un contrôle ne change pas.' using errcode = 'check_violation';
    end if;
  end if;
  if new.result <> 'pending' and (tg_op = 'INSERT' or new.result is distinct from old.result or new.evidence is distinct from old.evidence) then
    if not human then
      -- Un agent n'enregistre que le résultat d'une vérification automatique, et jamais une dérogation ni un « non applicable ».
      if new.result not in ('pass', 'fail') then raise exception 'Seul un humain écarte ou déroge à un contrôle.' using errcode = 'insufficient_privilege'; end if;
      new.source := 'automated'; new.recorded_by := null;
    else
      new.source := 'human'; new.recorded_by := admin_id;
    end if;
    new.recorded_at := now();
  end if;
  return new;
end $$;
create trigger onb_test_results_guard before insert or update on agency.onb_test_results for each row execute function agency.onb_test_results_guard();
create trigger onb_test_results_audit after insert or update on agency.onb_test_results for each row execute function agency.onb_audit();

-- ============================================================ Livraison ============================================================

create table agency.onb_deliveries (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references agency.onb_projects(id) on delete restrict,
  status             text not null default 'draft' check (status in ('draft', 'signed', 'void')),
  pv                 jsonb,
  pv_hash            char(64) check (pv_hash is null or pv_hash ~ '^[0-9a-f]{64}$'),
  client_signatory   text check (client_signatory is null or length(btrim(client_signatory)) > 1),
  signature_evidence text check (signature_evidence is null or length(btrim(signature_evidence)) >= 10),
  delivered_on       date,
  signed_by          uuid,
  signed_at          timestamptz,
  created_at         timestamptz not null default now(),
  check (status <> 'signed' or (pv is not null and pv_hash is not null and client_signatory is not null and signature_evidence is not null and delivered_on is not null and signed_by is not null and signed_at is not null))
);
create unique index onb_deliveries_one_idx on agency.onb_deliveries (project_id) where status <> 'void';
create table agency.onb_delivery_items (
  id          uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references agency.onb_deliveries(id) on delete restrict,
  project_id  uuid not null references agency.onb_projects(id) on delete restrict,
  code        text not null check (code in ('final_site', 'domain_configured', 'access_transfer', 'documentation', 'maintenance_info', 'backup_procedure', 'test_report', 'support_procedure')),
  label       text not null check (length(btrim(label)) > 0),
  status      text not null default 'pending' check (status in ('pending', 'ready', 'not_applicable')),
  document_id uuid references agency.onb_documents(id) on delete restrict,
  note        text,
  updated_by  uuid,
  updated_at  timestamptz not null default now(),
  unique (delivery_id, code),
  check (status <> 'not_applicable' or length(btrim(coalesce(note, ''))) > 0),
  check (status <> 'ready' or document_id is not null or length(btrim(coalesce(note, ''))) > 0 and code in ('final_site', 'domain_configured', 'access_transfer'))
);
create index onb_deliveries_project_idx on agency.onb_deliveries (project_id);
create index onb_delivery_items_delivery_idx on agency.onb_delivery_items (delivery_id);
create index onb_delivery_items_project_idx on agency.onb_delivery_items (project_id);
create index onb_delivery_items_document_idx on agency.onb_delivery_items (document_id) where document_id is not null;

create function agency.onb_deliveries_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; p record; problems text[];
begin
  select * into p from agency.onb_projects where id = new.project_id;
  if tg_op = 'INSERT' then
    if p.status in ('delivered', 'cancelled') then raise exception 'Projet terminé ou annulé.' using errcode = 'check_violation'; end if;
    if new.status <> 'draft' then raise exception 'Un dossier de livraison naît brouillon.' using errcode = 'insufficient_privilege'; end if;
    new.pv := null; new.pv_hash := null; new.signed_by := null; new.signed_at := null;
    return new;
  end if;
  if old.status in ('signed', 'void') then raise exception 'Un procès-verbal signé ou annulé ne change plus.' using errcode = 'check_violation'; end if;
  if new.project_id <> old.project_id then raise exception 'Un dossier de livraison ne change pas de projet.' using errcode = 'check_violation'; end if;
  if new.status = 'signed' then
    if not human then raise exception 'Seul un humain signe le procès-verbal de livraison.' using errcode = 'insufficient_privilege'; end if;
    if p.status <> 'launched' then raise exception 'La livraison suit la mise en production (statut actuel : %).', p.status using errcode = 'check_violation'; end if;
    problems := agency.onb_delivery_problems(new.project_id);
    -- L'état du dossier de livraison se juge sur la copie en cours de signature : tous les éléments prêts ou sans objet.
    if cardinality(problems) > 0 then raise exception 'Livraison refusée : %', array_to_string(problems, ' ; ') using errcode = 'check_violation'; end if;
    new.pv_hash := encode(sha256(convert_to(coalesce(new.pv::text, ''), 'UTF8')), 'hex');
    new.signed_by := admin_id; new.signed_at := now();
  elsif new.status = 'void' then
    if not human then raise exception 'Seul un humain annule un dossier de livraison.' using errcode = 'insufficient_privilege'; end if;
  elsif new.status <> 'draft' then raise exception 'Transition interdite.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger onb_deliveries_guard before insert or update on agency.onb_deliveries for each row execute function agency.onb_deliveries_guard();
create function agency.onb_deliveries_after() returns trigger language plpgsql as $$
begin
  if new.status = 'signed' and old.status <> 'signed' then
    update agency.onb_projects set status = 'delivered' where id = new.project_id and status = 'launched';
  end if;
  return new;
end $$;
create trigger onb_deliveries_after after update on agency.onb_deliveries for each row execute function agency.onb_deliveries_after();
create trigger onb_deliveries_audit after insert or update on agency.onb_deliveries for each row execute function agency.onb_audit();

create function agency.onb_delivery_items_guard() returns trigger language plpgsql as $$
declare human boolean := agency.is_admin(); admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid; dv record; p record;
begin
  select * into dv from agency.onb_deliveries where id = new.delivery_id;
  if dv.project_id is distinct from new.project_id then raise exception 'Isolation : l''élément appartient à un autre projet.' using errcode = 'check_violation'; end if;
  if dv.status <> 'draft' then raise exception 'Le dossier de livraison est figé.' using errcode = 'check_violation'; end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' and not human then raise exception 'Un élément naît « à préparer ».' using errcode = 'insufficient_privilege'; end if;
  else
    if (new.delivery_id, new.project_id, new.code, new.label) is distinct from (old.delivery_id, old.project_id, old.code, old.label) then raise exception 'La définition d''un élément ne change pas.' using errcode = 'check_violation'; end if;
    if not human then raise exception 'Seul un humain déclare un élément de livraison prêt.' using errcode = 'insufficient_privilege'; end if;
  end if;
  if new.document_id is not null and not exists (select 1 from agency.onb_documents d where d.id = new.document_id and d.project_id = new.project_id) then
    raise exception 'Isolation : le document appartient à un autre projet.' using errcode = 'check_violation';
  end if;
  if new.status = 'not_applicable' and new.code = 'backup_procedure' then
    select * into p from agency.onb_projects where id = new.project_id;
    if p.needs_database then raise exception 'Un projet avec base de données exige une procédure de sauvegarde.' using errcode = 'check_violation'; end if;
  end if;
  if new.status = 'not_applicable' and new.code in ('final_site', 'test_report', 'support_procedure') then raise exception 'Cet élément de livraison est obligatoire.' using errcode = 'check_violation'; end if;
  new.updated_by := case when human then admin_id else null end; new.updated_at := now();
  return new;
end $$;
create trigger onb_delivery_items_guard before insert or update on agency.onb_delivery_items for each row execute function agency.onb_delivery_items_guard();
create trigger onb_delivery_items_audit after insert or update on agency.onb_delivery_items for each row execute function agency.onb_audit();

-- ============================================================ Privilèges et RLS ============================================================
-- Prospection/préparation (l'AGENT) : lire ; ouvrir un projet (les conditions d'entrée sont vérifiées par la base) ; collecter (jamais « vérifié ») ; brouillons de cahier,
-- plan, configurations, rapports, livraison ; classer une demande hors périmètre. Il ne valide rien, n'approuve rien au nom du client, ne confirme aucun paiement.
-- Tableau de bord : tout, sous identité humaine déclarée. Production : rien (aucun accès aux projets clients).

do $$
declare t text;
begin
  for t in select unnest(array['onb_events', 'onb_projects', 'onb_contacts', 'onb_documents', 'onb_info_items', 'onb_spec_versions', 'onb_change_requests', 'onb_milestones', 'onb_tasks',
      'onb_task_deps', 'onb_validations', 'onb_protected_refs', 'onb_tech_configs', 'onb_test_reports', 'onb_test_results', 'onb_deliveries', 'onb_delivery_items']) loop
    execute format('alter table agency.%I enable row level security', t);
    execute format('revoke all on agency.%I from public', t);
    execute format('grant select on agency.%I to app_prospecting', t);
    execute format('create policy prospecting_select on agency.%I for select to app_prospecting using (true)', t);
    execute format('grant select, insert, update on agency.%I to app_admin', t);
    execute format('create policy admin_all on agency.%I for all to app_admin using (agency.is_admin()) with check (agency.is_admin())', t);
  end loop;
end
$$;
grant delete on agency.onb_task_deps to app_admin;
grant usage on sequence agency.onb_project_seq to app_prospecting, app_admin;
grant usage on sequence agency.onb_events_id_seq to app_prospecting, app_admin;

grant insert on agency.onb_events to app_prospecting;
create policy prospecting_insert on agency.onb_events for insert to app_prospecting with check (true);

grant insert on agency.onb_projects to app_prospecting;
grant update (status, blocked_reason) on agency.onb_projects to app_prospecting;
create policy prospecting_insert on agency.onb_projects for insert to app_prospecting with check (status = 'intake');
create policy prospecting_update on agency.onb_projects for update to app_prospecting
  using (status not in ('delivered', 'cancelled')) with check (status in ('intake', 'collecting', 'specification', 'development', 'testing', 'client_validation', 'launch_ready', 'launched'));

grant insert on agency.onb_contacts to app_prospecting;
create policy prospecting_insert on agency.onb_contacts for insert to app_prospecting with check (source = 'sales_handoff');

grant insert, update on agency.onb_info_items to app_prospecting;
create policy prospecting_insert on agency.onb_info_items for insert to app_prospecting with check (status in ('missing', 'to_verify', 'not_applicable'));
create policy prospecting_update on agency.onb_info_items for update to app_prospecting using (status <> 'verified') with check (status in ('missing', 'to_verify', 'not_applicable'));

grant insert, update on agency.onb_spec_versions to app_prospecting;
create policy prospecting_insert on agency.onb_spec_versions for insert to app_prospecting with check (status = 'draft');
create policy prospecting_update on agency.onb_spec_versions for update to app_prospecting using (status = 'draft') with check (status in ('draft', 'superseded'));

grant insert, update on agency.onb_change_requests to app_prospecting;
create policy prospecting_insert on agency.onb_change_requests for insert to app_prospecting with check (status = 'open');
create policy prospecting_update on agency.onb_change_requests for update to app_prospecting using (status in ('open', 'out_of_scope')) with check (status in ('out_of_scope', 'forwarded'));

grant insert on agency.onb_milestones to app_prospecting;
create policy prospecting_insert on agency.onb_milestones for insert to app_prospecting with check (reached_at is null);
grant insert on agency.onb_tasks to app_prospecting;
create policy prospecting_insert on agency.onb_tasks for insert to app_prospecting with check (status = 'todo');
grant insert on agency.onb_task_deps to app_prospecting;
create policy prospecting_insert on agency.onb_task_deps for insert to app_prospecting with check (true);

grant insert, update on agency.onb_tech_configs to app_prospecting;
create policy prospecting_insert on agency.onb_tech_configs for insert to app_prospecting with check (status = 'draft');
create policy prospecting_update on agency.onb_tech_configs for update to app_prospecting using (status = 'draft') with check (status = 'draft');

grant insert on agency.onb_test_reports to app_prospecting;
create policy prospecting_insert on agency.onb_test_reports for insert to app_prospecting with check (status = 'draft');
grant insert, update on agency.onb_test_results to app_prospecting;
create policy prospecting_insert on agency.onb_test_results for insert to app_prospecting with check (result = 'pending');
create policy prospecting_update on agency.onb_test_results for update to app_prospecting using (result in ('pending', 'pass', 'fail')) with check (result in ('pending', 'pass', 'fail'));

grant insert on agency.onb_deliveries to app_prospecting;
create policy prospecting_insert on agency.onb_deliveries for insert to app_prospecting with check (status = 'draft');
grant insert on agency.onb_delivery_items to app_prospecting;
create policy prospecting_insert on agency.onb_delivery_items for insert to app_prospecting with check (status = 'pending');
