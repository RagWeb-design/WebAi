-- Migration 6/7 : garde-fous métier portés par la base.
--
-- Ils reproduisent côté base ce que `src/core/status.ts` et `src/runners/production.ts` décrivent
-- côté code. Les tests comparent les deux (matrice complète des transitions) : le code seul n'est
-- jamais la dernière ligne de défense pour une barrière de paiement.
--
-- « Humain » = agency.is_admin() (connexion du tableau de bord + utilisateur déclaré).

-- ---------- Assistants ----------

create function agency.actor_name() returns text
language sql stable
as $$
  select case when agency.is_admin()
              then 'human:' || current_setting('app.admin_user_id', true)
              else 'role:' || current_user end
$$;

create function agency.log_event(_type text, _business uuid, _data jsonb) returns void
language sql
as $$
  insert into agency.events (actor, type, business_id, data)
  values (agency.actor_name(), _type, _business, coalesce(_data, '{}'::jsonb))
$$;

create function agency.hash_value(_v text) returns text
language sql immutable
as $$
  select encode(sha256(convert_to(lower(btrim(_v)), 'UTF8')), 'hex')
$$;

-- Vrai si le prospect (lieu, domaine, téléphone ou email) figure sur la liste d'exclusion.
create function agency.is_suppressed(_business uuid) returns boolean
language sql stable
as $$
  select exists (
    select 1
    from agency.suppression_list s
    join agency.businesses b on b.id = _business
    where (s.kind = 'place' and s.value_hash = agency.hash_value(b.source_id))
       or (s.kind = 'domain' and b.website_domain is not null and s.value_hash = agency.hash_value(b.website_domain))
       or (s.kind = 'phone' and b.phone_e164 is not null and s.value_hash = agency.hash_value(b.phone_e164))
       or (s.kind = 'phone' and exists (
             select 1 from agency.contacts c
             where c.business_id = b.id and c.channel in ('phone', 'whatsapp') and s.value_hash = agency.hash_value(c.value)))
       or (s.kind = 'email' and exists (
             select 1 from agency.contacts c
             where c.business_id = b.id and c.channel = 'email' and s.value_hash = agency.hash_value(c.value)))
  )
$$;

-- ---------- Paiement ----------

create function agency.paid_gnf(_deal uuid) returns bigint
language sql stable
as $$
  select coalesce(sum(amount_gnf), 0)::bigint
  from agency.payments
  where deal_id = _deal and status = 'confirmed' and kind in ('deposit', 'balance')
$$;

-- Acompte confirmé : un accord accepté dont les paiements confirmés atteignent le ratio d'acompte (≥ 50 %).
create function agency.deposit_paid(_business uuid) returns boolean
language sql stable
as $$
  select exists (
    select 1 from agency.deals d
    where d.business_id = _business and d.status = 'accepted'
      and agency.paid_gnf(d.id) >= ceil(d.price_gnf::numeric * d.deposit_ratio)
  )
$$;

create function agency.fully_paid(_business uuid) returns boolean
language sql stable
as $$
  select exists (
    select 1 from agency.deals d
    where d.business_id = _business and d.status = 'accepted' and agency.paid_gnf(d.id) >= d.price_gnf
  )
$$;

create function agency.has_accepted_deal(_business uuid) returns boolean
language sql stable
as $$
  select exists (select 1 from agency.deals where business_id = _business and status = 'accepted')
$$;

-- ---------- Statuts d'un prospect ----------

create function agency.pipeline() returns text[]
language sql immutable
as $$
  select array[
    'detected', 'analyzed', 'demo_created', 'proposal_presented', 'interested', 'accepted',
    'package_ready', 'deposit_confirmed', 'client_accounts_ready', 'domain_purchased', 'vercel_ready',
    'supabase_ready', 'staging_deployed', 'staging_validated', 'balance_confirmed', 'live', 'delivered'
  ]
$$;

-- Miroir exact de canTransition() (src/core/status.ts).
create function agency.transition_allowed(_from text, _to text, _human boolean, _prev text) returns boolean
language plpgsql immutable
as $$
declare
  pipe         text[] := agency.pipeline();
  stop_targets text[] := array['refused', 'excluded', 'errored', 'suspended', 'dormant', 'demo_expired'];
  human_only   text[] := array['proposal_presented', 'interested', 'accepted', 'deposit_confirmed',
                               'staging_validated', 'balance_confirmed', 'delivered'];
  i_from       integer := array_position(pipe, _from);
  i_to         integer := array_position(pipe, _to);
begin
  if _from = _to then return false; end if;
  if _from in ('refused', 'excluded', 'demo_expired') then return false; end if;
  if _from = 'delivered' then return _to = 'maintenance'; end if;
  if _to = any (human_only) and not _human then return false; end if;
  -- Reprise après arrêt : uniquement au statut précédent.
  if _from in ('errored', 'suspended', 'dormant') then
    return coalesce(_to = _prev, false) or _to = any (stop_targets);
  end if;
  if _to = any (stop_targets) then
    if i_from is null then return false; end if;
    if _to = 'demo_expired' and i_from >= array_position(pipe, 'accepted') then return false; end if;
    return true;
  end if;
  if _from = 'maintenance' or _to = 'maintenance' then return false; end if;
  if i_from is null or i_to is null then return false; end if;
  return i_to = i_from + 1;
end
$$;

create function agency.businesses_guard() returns trigger
language plpgsql
as $$
declare
  pipe text[] := agency.pipeline();
  idx  integer;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'detected' then
      raise exception 'Un prospect est créé au statut detected (reçu : %).', new.status using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if not agency.transition_allowed(old.status, new.status, agency.is_admin(), old.previous_status) then
      raise exception 'Transition interdite : % → % (acteur : %).', old.status, new.status, agency.actor_name()
        using errcode = 'check_violation';
    end if;

    -- Barrières de paiement : aucune infrastructure de production sans acompte, pas de mise en ligne sans solde.
    idx := array_position(pipe, new.status);
    if idx is not null and idx >= array_position(pipe, 'client_accounts_ready') and not agency.deposit_paid(new.id) then
      raise exception 'Acompte non confirmé : le statut % est inaccessible.', new.status
        using errcode = 'insufficient_privilege';
    end if;
    if idx is not null and idx >= array_position(pipe, 'balance_confirmed') and not agency.fully_paid(new.id) then
      raise exception 'Solde non confirmé : le statut % est inaccessible.', new.status
        using errcode = 'insufficient_privilege';
    end if;

    -- Mémorise d'où l'on vient lors d'un arrêt ; l'efface à la reprise.
    if new.status in ('errored', 'suspended', 'dormant') then
      new.previous_status := case when old.status in ('errored', 'suspended', 'dormant') then old.previous_status else old.status end;
    else
      new.previous_status := null;
    end if;
    new.status_changed_at := now();
    perform agency.log_event('lead.status_changed', new.id, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return new;
end
$$;
create trigger businesses_guard before insert or update on agency.businesses
  for each row execute function agency.businesses_guard();

-- ---------- Accords ----------

create function agency.deals_guard() returns trigger
language plpgsql
as $$
begin
  if new.status = 'accepted' and (tg_op = 'INSERT' or old.status is distinct from 'accepted') and not agency.is_admin() then
    raise exception 'Seul un humain peut enregistrer l''acceptation d''un accord.' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'UPDATE' and old.status = 'accepted' then
    if new.price_gnf <> old.price_gnf or new.deposit_ratio <> old.deposit_ratio or new.package_type <> old.package_type
       or new.business_id <> old.business_id then
      raise exception 'Les conditions d''un accord accepté sont immuables.' using errcode = 'check_violation';
    end if;
    if new.status <> 'accepted' and not agency.is_admin() then
      raise exception 'Seul un humain peut annuler un accord accepté.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    perform agency.log_event('deal.status_changed', new.business_id,
      jsonb_build_object('deal_id', new.id, 'status', new.status));
  end if;
  return new;
end
$$;
create trigger deals_guard before insert or update on agency.deals
  for each row execute function agency.deals_guard();

-- ---------- Paiements ----------

create function agency.payments_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  _business uuid;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' and not agency.is_admin() then
      raise exception 'Un paiement est créé « en attente » ; seule une confirmation humaine le valide.'
        using errcode = 'insufficient_privilege';
    end if;
  else
    if old.status in ('confirmed', 'refunded') and (
         new.deal_id <> old.deal_id or new.amount_gnf <> old.amount_gnf or new.provider <> old.provider
         or new.provider_ref <> old.provider_ref or new.kind <> old.kind) then
      raise exception 'Un paiement confirmé est immuable.' using errcode = 'check_violation';
    end if;
    if new.status is distinct from old.status then
      if not ((old.status = 'pending' and new.status in ('confirmed', 'rejected'))
              or (old.status = 'confirmed' and new.status = 'refunded')) then
        raise exception 'Transition de paiement interdite : % → %.', old.status, new.status using errcode = 'check_violation';
      end if;
      if not agency.is_admin() then
        raise exception 'Seul un humain peut confirmer, rejeter ou rembourser un paiement.' using errcode = 'insufficient_privilege';
      end if;
    end if;
  end if;
  if new.status in ('confirmed', 'refunded') and (tg_op = 'INSERT' or old.status is distinct from new.status)
     and new.confirmed_by is distinct from admin_id then
    raise exception 'confirmed_by doit être l''humain connecté.' using errcode = 'insufficient_privilege';
  end if;
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    select business_id into _business from agency.deals where id = new.deal_id;
    perform agency.log_event('payment.status_changed', _business,
      jsonb_build_object('payment_id', new.id, 'status', new.status, 'amount_gnf', new.amount_gnf, 'kind', new.kind));
  end if;
  return new;
end
$$;
create trigger payments_guard before insert or update on agency.payments
  for each row execute function agency.payments_guard();

-- ---------- Messages : l'envoi est humain, l'exclusion est respectée ----------

create function agency.messages_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if new.status in ('approved', 'sent_manually') then
    if not agency.is_admin() then
      raise exception 'Seul un humain peut approuver ou marquer comme envoyé un message.' using errcode = 'insufficient_privilege';
    end if;
    if new.approved_by is distinct from admin_id then
      raise exception 'approved_by doit être l''humain connecté.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  if new.direction = 'outbound' and agency.is_suppressed(new.business_id) then
    raise exception 'Prospect exclu : aucun message sortant n''est possible.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger messages_guard before insert or update on agency.messages
  for each row execute function agency.messages_guard();

-- ---------- Immutabilité des modèles publiés ----------

create function agency.template_versions_guard() returns trigger
language plpgsql
as $$
begin
  if old.status = 'published' and (new.schema is distinct from old.schema or new.version <> old.version or new.template_id <> old.template_id) then
    raise exception 'Une version de modèle publiée est immuable : créez une nouvelle version.' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger template_versions_guard before update on agency.template_versions
  for each row execute function agency.template_versions_guard();

-- ---------- Barrières de production ----------

-- Une configuration de production n'existe qu'après acceptation.
create function agency.site_configs_guard() returns trigger
language plpgsql
as $$
begin
  if new.kind = 'production' and not agency.has_accepted_deal(new.business_id) then
    raise exception 'Configuration de production refusée : aucun accord accepté.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger site_configs_guard before insert on agency.site_configs
  for each row execute function agency.site_configs_guard();

create function agency.clients_guard() returns trigger
language plpgsql
as $$
begin
  if not agency.has_accepted_deal(new.business_id) then
    raise exception 'Dossier client refusé : aucun accord accepté.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger clients_guard before insert on agency.clients
  for each row execute function agency.clients_guard();

-- Aucun projet de production (donc aucune ressource chez le client) sans acompte ; pas de mise en ligne sans solde.
create function agency.production_projects_guard() returns trigger
language plpgsql
as $$
declare
  _business uuid;
begin
  select business_id into _business from agency.clients where id = new.client_id;
  if not agency.deposit_paid(_business) then
    raise exception 'Acompte non confirmé : aucun projet de production ne peut être créé.' using errcode = 'insufficient_privilege';
  end if;
  if new.status in ('live', 'delivered') and not agency.fully_paid(_business) then
    raise exception 'Solde non confirmé : mise en ligne et livraison interdites.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger production_projects_guard before insert or update on agency.production_projects
  for each row execute function agency.production_projects_guard();

create function agency.deployments_guard() returns trigger
language plpgsql
as $$
declare
  _business uuid;
begin
  if new.kind = 'production' then
    select business_id into _business from agency.site_configs where id = new.site_config_id;
    if not agency.deposit_paid(_business) then
      raise exception 'Acompte non confirmé : aucun déploiement de production.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end
$$;
create trigger deployments_guard before insert on agency.deployments
  for each row execute function agency.deployments_guard();

-- La tâche `provision` n'est mise en file, puis réclamée, qu'avec un acompte confirmé.
create function agency.jobs_guard() returns trigger
language plpgsql
as $$
begin
  if new.step = 'provision' and (tg_op = 'INSERT' or (new.status = 'running' and old.status is distinct from 'running')) then
    if new.business_id is null or not agency.deposit_paid(new.business_id) then
      raise exception 'Acompte non confirmé : la tâche provision est interdite.' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end
$$;
create trigger jobs_guard before insert or update on agency.jobs
  for each row execute function agency.jobs_guard();
