-- Migration 13/13 : Sales Manager (agent 7 du registre, phase 9).
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite.
--
-- Cette migration porte la GESTION COMMERCIALE : opportunités, qualification, tarifs, devis versionnés, acceptations, paiements DÉCLARÉS puis confirmés
-- par un humain, dossier de transfert vers le futur agent Client Onboarding. AUCUN argent n'est transféré ni prélevé, AUCUN compte bancaire ni service
-- de paiement n'est connecté, aucune infrastructure n'est créée. Principes portés par la base (le code seul n'est jamais la dernière ligne de défense) :
--  * un agent prépare ; accepter, valider, déclarer un paiement, le confirmer ou le rejeter, résoudre un point bloquant, valider un transfert : actes HUMAINS
--    (agency.is_admin()) ;
--  * un devis validé est IMMUABLE (contenu, lignes, prix) : toute modification crée une nouvelle version ;
--  * un prix de ligne égale le tarif du catalogue, sauf dérogation humaine justifiée et consignée ; l'agent n'applique que les remises « autorisées » du catalogue ;
--  * aucun taux de change : un paiement n'est accepté que dans la devise de l'opportunité ;
--  * un paiement confirmé est immuable ; seul un montant VÉRIFIÉ par un humain compte ; jamais plus que le total ;
--  * acompte d'au moins 50 % (contrainte SQL, non réductible par la configuration) ; les barrières de production existantes (migration 6) s'appuient désormais
--    aussi sur ces paiements confirmés (fonctions agency.deposit_paid / fully_paid / has_accepted_deal étendues, sans changer leur contrat) ;
--  * historiques en AJOUT SEUL ; aucun droit de suppression ; aucun accès pour le rôle de production aux tables commerciales.

-- Les fonctions SQL référencent des tables créées plus bas : corps vérifiés à l'exécution (limité à cette transaction).
set local check_function_bodies = off;

-- ============================================================ Configuration ============================================================

create table agency.sales_currencies (
  code        char(3) primary key check (code = upper(code) and code ~ '^[A-Z]{3}$'),
  name        text not null check (length(btrim(name)) > 0),
  symbol      text not null check (length(btrim(symbol)) > 0),
  minor_units smallint not null check (minor_units between 0 and 3),   -- GNF : 0 ; USD, EUR : 2. Aucun taux de change n'existe nulle part.
  active      boolean not null default true
);
insert into agency.sales_currencies (code, name, symbol, minor_units) values
  ('GNF', 'Franc guinéen', 'GNF', 0), ('USD', 'Dollar américain', '$', 2), ('EUR', 'Euro', '€', 2);

create table agency.sales_payment_methods (
  code         text primary key check (code ~ '^[a-z0-9_]{2,40}$'),
  label        text not null check (length(btrim(label)) > 0),
  kind         text not null check (kind in ('bank_transfer', 'mobile_money', 'orange_money', 'other')),
  instructions text,                                 -- consigne de paiement affichée par un humain ; l'agent n'y touche jamais
  active       boolean not null default true
);
insert into agency.sales_payment_methods (code, label, kind) values
  ('bank_transfer', 'Virement bancaire', 'bank_transfer'), ('mobile_money', 'Mobile Money', 'mobile_money'), ('orange_money', 'Orange Money', 'orange_money');

create table agency.sales_settings (
  singleton                   boolean primary key default true check (singleton),
  default_currency            char(3) not null default 'GNF' references agency.sales_currencies(code),
  min_deposit_bps             integer not null default 5000 check (min_deposit_bps between 5000 and 10000),     -- 50 % : plancher NON réductible
  default_deposit_bps         integer not null default 5000 check (default_deposit_bps between 5000 and 10000),
  quote_validity_days         integer not null default 30 check (quote_validity_days between 1 and 180),
  agent_max_discount_bps      integer not null default 0 check (agent_max_discount_bps between 0 and 5000),      -- 0 : l'agent n'accorde AUCUNE remise par défaut
  default_delivery_days       integer check (default_delivery_days between 1 and 365),                           -- NULL : « à convenir » (jamais inventé)
  balance_terms               text not null default 'Le solde est réglé avant la mise en ligne finale et la livraison du site.',
  particular_conditions       text,
  require_distinct_confirmer  boolean not null default false,       -- vrai : celui qui confirme un paiement n'est pas celui qui l'a déclaré
  updated_at                  timestamptz not null default now(),
  check (default_deposit_bps >= min_deposit_bps)
);
insert into agency.sales_settings (singleton) values (true);
create trigger sales_settings_touch before update on agency.sales_settings for each row execute function agency.touch_updated_at();

create table agency.sales_price_items (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique check (code ~ '^[a-z0-9_.-]{2,60}$'),
  label          text not null check (length(btrim(label)) > 0),
  kind           text not null check (kind in ('base', 'extra_page', 'feature', 'custom_design', 'integration', 'maintenance', 'hosting', 'service', 'fee')),
  billing        text not null default 'one_time' check (billing in ('one_time', 'monthly', 'yearly')),
  unit           text not null default 'unité',
  project_types  text[] not null default '{}'
    check (project_types <@ array['showcase', 'ecommerce', 'booking', 'hotel', 'restaurant', 'services', 'professional', 'catalog', 'custom']),
  included_pages integer check (included_pages between 1 and 500),     -- pour une prestation de base : pages comprises dans le prix
  min_qty        integer not null default 1 check (min_qty >= 1),
  max_qty        integer not null default 100 check (max_qty >= min_qty),
  description    text,
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (kind <> 'base' or billing = 'one_time'),
  check (kind in ('base') or included_pages is null)
);
create trigger sales_price_items_touch before update on agency.sales_price_items for each row execute function agency.touch_updated_at();

create table agency.sales_prices (
  item_id     uuid not null references agency.sales_price_items(id) on delete restrict,
  currency    char(3) not null references agency.sales_currencies(code) on delete restrict,
  unit_amount bigint not null check (unit_amount >= 0),             -- unités mineures de la devise
  updated_at  timestamptz not null default now(),
  primary key (item_id, currency)
);
create trigger sales_prices_touch before update on agency.sales_prices for each row execute function agency.touch_updated_at();

create table agency.sales_discounts (
  code             text primary key check (code ~ '^[a-z0-9_.-]{2,60}$'),
  label            text not null check (length(btrim(label)) > 0),
  percent_bps      integer not null check (percent_bps between 1 and 5000),
  agent_applicable boolean not null default false,                  -- faux : seul un humain peut appliquer cette remise
  active           boolean not null default true,
  description      text
);

-- ============================================================ Historique commercial (ajout seul) ============================================================

create table agency.sales_events (
  id             bigint generated always as identity primary key,
  opportunity_id uuid,                                              -- pas de clé étrangère : l'historique survit à tout
  business_id    uuid,
  entity         text not null,
  entity_id      uuid,
  action         text not null,
  actor_kind     text not null check (actor_kind in ('human', 'agent', 'system')),
  actor          text not null,
  data           jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index sales_events_opp_idx on agency.sales_events (opportunity_id, id);
create index sales_events_entity_idx on agency.sales_events (entity, entity_id);

create function agency.sales_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'Cet historique est en ajout seul.' using errcode = 'insufficient_privilege';
end
$$;

-- L'auteur d'un événement est TOUJOURS déduit de la connexion, jamais fourni par l'appelant.
create function agency.sales_events_stamp() returns trigger
language plpgsql
as $$
begin
  new.actor_kind := case when agency.is_admin() then 'human' when current_user = 'app_prospecting' then 'agent' else 'system' end;
  new.actor := agency.actor_name();
  return new;
end
$$;
create trigger sales_events_stamp before insert on agency.sales_events for each row execute function agency.sales_events_stamp();
create trigger sales_events_no_update before update on agency.sales_events for each row execute function agency.sales_append_only();

create function agency.sales_log(_opp uuid, _entity text, _entity_id uuid, _action text, _data jsonb) returns void
language plpgsql
as $$
declare _business uuid;
begin
  if _opp is not null then select business_id into _business from agency.sales_opportunities where id = _opp; end if;
  insert into agency.sales_events (opportunity_id, business_id, entity, entity_id, action, data)
    values (_opp, _business, _entity, _entity_id, _action, coalesce(_data, '{}'::jsonb));
end
$$;

-- Toute modification de la configuration tarifaire est consignée (avant/après).
create function agency.sales_config_audit() returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'sales_prices' then
    perform agency.sales_log(null, 'price', new.item_id, case when tg_op = 'INSERT' then 'price_set' else 'price_changed' end,
      jsonb_build_object('currency', new.currency, 'new', new.unit_amount, 'old', case when tg_op = 'UPDATE' then old.unit_amount else null end));
  elsif tg_table_name = 'sales_discounts' then
    perform agency.sales_log(null, 'discount', null, case when tg_op = 'INSERT' then 'discount_created' else 'discount_changed' end,
      jsonb_build_object('code', new.code, 'percent_bps', new.percent_bps, 'agent_applicable', new.agent_applicable, 'active', new.active));
  elsif tg_table_name = 'sales_settings' then
    perform agency.sales_log(null, 'settings', null, 'settings_changed',
      jsonb_build_object('old', to_jsonb(old) - 'updated_at', 'new', to_jsonb(new) - 'updated_at'));
  elsif tg_table_name = 'sales_price_items' then
    perform agency.sales_log(null, 'price_item', new.id, case when tg_op = 'INSERT' then 'item_created' else 'item_changed' end,
      jsonb_build_object('code', new.code, 'active', new.active, 'kind', new.kind));
  elsif tg_table_name = 'sales_payment_methods' then
    perform agency.sales_log(null, 'payment_method', null, case when tg_op = 'INSERT' then 'method_created' else 'method_changed' end,
      jsonb_build_object('code', new.code, 'active', new.active));
  end if;
  return new;
end
$$;
create trigger sales_prices_audit after insert or update on agency.sales_prices for each row execute function agency.sales_config_audit();
create trigger sales_discounts_audit after insert or update on agency.sales_discounts for each row execute function agency.sales_config_audit();
create trigger sales_settings_audit after update on agency.sales_settings for each row execute function agency.sales_config_audit();
create trigger sales_price_items_audit after insert or update on agency.sales_price_items for each row execute function agency.sales_config_audit();
create trigger sales_payment_methods_audit after insert or update on agency.sales_payment_methods for each row execute function agency.sales_config_audit();

-- ============================================================ Statuts d'une opportunité ============================================================

-- Miroir exact de canSalesTransition() (src/agents/sales-manager/rules.ts) ; un test compare les 512 combinaisons.
create function agency.sales_transition_allowed(_from text, _to text, _human boolean) returns boolean
language plpgsql immutable
as $$
declare
  agent_ok text[] := array['qualifying', 'needs_identified', 'proposal_to_prepare'];
  edges    text[] := array[
    'interested_new>qualifying', 'qualifying>needs_identified', 'needs_identified>qualifying', 'needs_identified>proposal_to_prepare',
    'proposal_to_prepare>needs_identified', 'proposal_to_prepare>proposal_sent', 'proposal_sent>negotiation', 'proposal_sent>accepted',
    'proposal_sent>proposal_to_prepare', 'negotiation>proposal_to_prepare', 'negotiation>proposal_sent', 'negotiation>accepted',
    'accepted>deposit_expected', 'deposit_expected>deposit_partial', 'deposit_expected>deposit_confirmed', 'deposit_partial>deposit_confirmed',
    'deposit_confirmed>ready_for_onboarding', 'ready_for_onboarding>balance_expected', 'ready_for_onboarding>paid_in_full',
    'balance_expected>paid_in_full', 'paid_in_full>sale_done'];
  lose_from text[] := array['interested_new', 'qualifying', 'needs_identified', 'proposal_to_prepare', 'proposal_sent', 'negotiation'];
  cancel_from text[] := array['interested_new', 'qualifying', 'needs_identified', 'proposal_to_prepare', 'proposal_sent', 'negotiation', 'accepted',
    'deposit_expected', 'deposit_partial', 'deposit_confirmed', 'ready_for_onboarding', 'balance_expected', 'paid_in_full'];
begin
  if _from = _to then return false; end if;
  if _from in ('sale_done', 'lost', 'cancelled') then return false; end if;
  if _to = 'lost' then return _human and _from = any (lose_from); end if;
  if _to = 'cancelled' then return _human and _from = any (cancel_from); end if;
  if not (_from || '>' || _to = any (edges)) then return false; end if;
  if not _human and not (_to = any (agent_ok) and _from = any (array['interested_new', 'qualifying', 'needs_identified', 'proposal_to_prepare'])) then return false; end if;
  return true;
end
$$;

create table agency.sales_opportunities (
  id                        uuid primary key default gen_random_uuid(),
  business_id               uuid not null references agency.businesses(id) on delete restrict,
  status                    text not null default 'interested_new' check (status in (
    'interested_new', 'qualifying', 'needs_identified', 'proposal_to_prepare', 'proposal_sent', 'negotiation', 'accepted', 'deposit_expected',
    'deposit_partial', 'deposit_confirmed', 'ready_for_onboarding', 'balance_expected', 'paid_in_full', 'sale_done', 'lost', 'cancelled')),
  previous_status           text,
  currency                  char(3) not null references agency.sales_currencies(code),
  deposit_bps               integer not null check (deposit_bps between 5000 and 10000),     -- acompte d'au moins 50 %, toujours
  accepted_quote_version_id uuid,                                                           -- clé étrangère ajoutée plus bas
  lost_reason               text,
  cancel_reason             text,
  status_changed_at         timestamptz not null default now(),
  status_changed_by         uuid,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  check (status <> 'lost' or length(btrim(coalesce(lost_reason, ''))) > 0),
  check (status <> 'cancelled' or length(btrim(coalesce(cancel_reason, ''))) > 0)
);
create index sales_opportunities_business_idx on agency.sales_opportunities (business_id);
create index sales_opportunities_status_idx on agency.sales_opportunities (status);
create unique index sales_opportunities_one_active_idx on agency.sales_opportunities (business_id) where status not in ('sale_done', 'lost', 'cancelled');
create trigger sales_opportunities_touch before update on agency.sales_opportunities for each row execute function agency.touch_updated_at();

-- ============================================================ Qualification ============================================================

create table agency.sales_requirements (
  id             uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references agency.sales_opportunities(id) on delete restrict,
  field          text not null check (field in (
    'company_name', 'contact_name', 'contact_channels', 'sector', 'project_type', 'site_goal', 'page_count', 'features', 'special_needs',
    'languages', 'deadline', 'budget', 'urgency')),
  value          jsonb,
  status         text not null check (status in ('confirmed', 'inferred', 'unknown')),
  source_kind    text not null check (source_kind in ('client_statement', 'human_entry', 'outreach_reply', 'prospect_record', 'research', 'audit', 'agent_inference')),
  source_ref     text,
  note           text,
  current        boolean not null default true,
  recorded_by    uuid,
  actor          text not null default 'system',
  created_at     timestamptz not null default now(),
  check ((status = 'unknown') = (value is null)),
  check (status <> 'inferred' or (length(btrim(coalesce(note, ''))) > 0)),                       -- une déduction dit sur quoi elle repose
  check (status <> 'confirmed' or source_kind in ('client_statement', 'human_entry')),
  check (field <> 'project_type' or value is null or (value #>> '{}') in ('showcase', 'ecommerce', 'booking', 'hotel', 'restaurant', 'services', 'professional', 'catalog', 'custom')),
  check (field <> 'urgency' or value is null or (value #>> '{}') in ('low', 'normal', 'high')),
  check (field <> 'page_count' or value is null or (jsonb_typeof(value) = 'number' and (value::text) ~ '^[1-9][0-9]{0,2}$'))
);
create index sales_requirements_opp_idx on agency.sales_requirements (opportunity_id, field);
create unique index sales_requirements_current_idx on agency.sales_requirements (opportunity_id, field) where current;

create function agency.sales_requirements_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  prev record;
  st text;
begin
  if tg_op = 'UPDATE' then
    -- seule la mise à l'écart d'une ligne remplacée est possible
    if (new.opportunity_id, new.field, new.value, new.status, new.source_kind, new.source_ref, new.note, new.recorded_by, new.actor, new.created_at)
       is distinct from (old.opportunity_id, old.field, old.value, old.status, old.source_kind, old.source_ref, old.note, old.recorded_by, old.actor, old.created_at)
       or old.current = false or new.current = true then
      raise exception 'Une ligne de qualification ne change pas : une nouvelle ligne la remplace.' using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;
  select status into st from agency.sales_opportunities where id = new.opportunity_id;
  if st in ('sale_done', 'lost', 'cancelled') then raise exception 'Opportunité terminée : la qualification ne change plus.' using errcode = 'check_violation'; end if;
  if new.status = 'confirmed' and not human then
    raise exception 'Seul un humain peut confirmer une information : elle doit venir du client (ou d''une saisie humaine).' using errcode = 'insufficient_privilege';
  end if;
  new.actor := agency.actor_name();
  new.recorded_by := case when human then admin_id else null end;
  new.current := true;
  select * into prev from agency.sales_requirements where opportunity_id = new.opportunity_id and field = new.field and current;
  if found then
    -- une information confirmée par un humain ne peut être remplacée que par un humain
    if prev.status = 'confirmed' and not human then
      raise exception 'Une information confirmée ne peut être remplacée que par un humain.' using errcode = 'insufficient_privilege';
    end if;
    update agency.sales_requirements set current = false where id = prev.id;
  end if;
  return new;
end
$$;
create trigger sales_requirements_guard before insert or update on agency.sales_requirements for each row execute function agency.sales_requirements_guard();
create function agency.sales_requirements_after() returns trigger
language plpgsql
as $$
begin
  perform agency.sales_log(new.opportunity_id, 'requirement', new.id, 'requirement_recorded',
    jsonb_build_object('field', new.field, 'status', new.status, 'source_kind', new.source_kind));
  return new;
end
$$;
create trigger sales_requirements_after after insert on agency.sales_requirements for each row execute function agency.sales_requirements_after();

-- Les informations nécessaires au projet (transfert) : confirmées par un humain, valeur connue.
create function agency.sales_requirements_complete(_opp uuid) returns boolean
language sql stable
as $$
  select (select count(distinct field) from agency.sales_requirements
           where opportunity_id = _opp and current and status = 'confirmed' and value is not null
             and field in ('company_name', 'contact_name', 'contact_channels', 'project_type', 'site_goal', 'page_count', 'languages')) = 7
$$;

-- ============================================================ Devis ============================================================

create sequence agency.sales_quote_seq;

create table agency.sales_quotes (
  id             uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null unique references agency.sales_opportunities(id) on delete restrict,
  number         text not null unique,
  currency       char(3) not null references agency.sales_currencies(code),
  created_at     timestamptz not null default now()
);

create table agency.sales_quote_versions (
  id                    uuid primary key default gen_random_uuid(),
  quote_id              uuid not null references agency.sales_quotes(id) on delete restrict,
  version               integer not null check (version >= 1),
  status                text not null default 'draft' check (status in ('draft', 'validated', 'sent_manually', 'accepted', 'refused', 'superseded', 'withdrawn')),
  currency              char(3) not null references agency.sales_currencies(code),
  deposit_bps           integer not null check (deposit_bps between 5000 and 10000),
  project_description   text not null default '',
  valid_until           date not null,
  payment_terms         text not null default '',
  delivery_days         integer check (delivery_days between 1 and 730),
  particular_conditions text,
  client                jsonb not null default '{}'::jsonb,
  requirements_snapshot jsonb not null default '{}'::jsonb,
  subtotal              bigint not null default 0,           -- prestations ponctuelles
  discount_total        bigint not null default 0 check (discount_total <= 0),
  total                 bigint not null default 0,
  recurring_monthly     bigint not null default 0,
  recurring_yearly      bigint not null default 0,
  source_hash           text not null check (length(source_hash) between 8 and 128),
  generator_version     text not null default 'manual',
  content_hash          char(64) check (content_hash ~ '^[0-9a-f]{64}$'),
  created_by_kind       text not null check (created_by_kind in ('agent', 'human')),
  created_by            uuid,
  validated_by          uuid,
  validated_at          timestamptz,
  sent_by               uuid,
  sent_at               timestamptz,
  decided_at            timestamptz,
  created_at            timestamptz not null default now(),
  unique (quote_id, version),
  check (status not in ('validated', 'sent_manually', 'accepted', 'refused') or (content_hash is not null and validated_by is not null and validated_at is not null)),
  check (status not in ('sent_manually', 'accepted', 'refused') or (sent_by is not null and sent_at is not null))
);
create index sales_quote_versions_quote_idx on agency.sales_quote_versions (quote_id, version);
create unique index sales_quote_versions_source_idx on agency.sales_quote_versions (quote_id, source_hash) where status in ('draft', 'validated', 'sent_manually', 'accepted');

alter table agency.sales_opportunities
  add constraint sales_opportunities_accepted_fk foreign key (accepted_quote_version_id) references agency.sales_quote_versions(id) on delete restrict;
create index sales_opportunities_accepted_idx on agency.sales_opportunities (accepted_quote_version_id) where accepted_quote_version_id is not null;

create table agency.sales_quote_lines (
  id                uuid primary key default gen_random_uuid(),
  version_id        uuid not null references agency.sales_quote_versions(id) on delete restrict,
  position          integer not null check (position >= 1),
  kind              text not null check (kind in ('item', 'discount')),
  item_code         text,
  label             text not null check (length(btrim(label)) > 0),
  description       text,
  quantity          integer not null default 1 check (quantity between 1 and 1000),
  unit_amount       bigint not null,
  billing           text not null default 'one_time' check (billing in ('one_time', 'monthly', 'yearly')),
  line_total        bigint not null,
  catalog_item_id   uuid references agency.sales_price_items(id) on delete restrict,
  discount_code     text references agency.sales_discounts(code) on delete restrict,
  discount_bps      integer check (discount_bps between 1 and 10000),
  price_overridden  boolean not null default false,
  override_reason   text,
  from_requirement  text,
  unique (version_id, position),
  check (kind <> 'item' or (unit_amount >= 0 and line_total = quantity::bigint * unit_amount)),
  check (kind <> 'discount' or (quantity = 1 and unit_amount < 0 and line_total = unit_amount and billing = 'one_time')),
  check (not price_overridden or length(btrim(coalesce(override_reason, ''))) > 0),
  check (kind <> 'discount' or discount_code is not null or price_overridden)    -- une remise hors catalogue est une dérogation humaine justifiée
);
create index sales_quote_lines_item_idx on agency.sales_quote_lines (catalog_item_id) where catalog_item_id is not null;
create index sales_quote_lines_discount_idx on agency.sales_quote_lines (discount_code) where discount_code is not null;

-- Recalcul des totaux : jamais fournis par l'appelant.
create function agency.sales_version_totals(_version uuid) returns table (subtotal bigint, discount_total bigint, recurring_monthly bigint, recurring_yearly bigint)
language sql stable
as $$
  select coalesce(sum(line_total) filter (where kind = 'item' and billing = 'one_time'), 0)::bigint,
         coalesce(sum(line_total) filter (where kind = 'discount'), 0)::bigint,
         coalesce(sum(line_total) filter (where kind = 'item' and billing = 'monthly'), 0)::bigint,
         coalesce(sum(line_total) filter (where kind = 'item' and billing = 'yearly'), 0)::bigint
  from agency.sales_quote_lines where version_id = _version
$$;

create function agency.sales_quotes_guard() returns trigger
language plpgsql
as $$
declare opp record;
begin
  if tg_op = 'UPDATE' then raise exception 'L''en-tête d''un devis ne change pas.' using errcode = 'insufficient_privilege'; end if;
  select * into opp from agency.sales_opportunities where id = new.opportunity_id;
  if opp.status <> 'proposal_to_prepare' then
    raise exception 'Un devis se prépare quand l''opportunité est « proposition à préparer » (statut : %).', opp.status using errcode = 'check_violation';
  end if;
  new.currency := opp.currency;
  new.number := 'DV-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('agency.sales_quote_seq')::text, 5, '0');
  return new;
end
$$;
create trigger sales_quotes_guard before insert or update on agency.sales_quotes for each row execute function agency.sales_quotes_guard();

-- Problèmes empêchant la validation d'une version (vide = valide).
create function agency.sales_version_problems(_version uuid) returns text[]
language plpgsql stable
as $$
declare
  v record;
  out text[] := '{}';
  r record;
  base bigint;
  cat bigint;
  n integer;
begin
  select * into v from agency.sales_quote_versions where id = _version;
  if not found then return array['version introuvable']; end if;
  select count(*) into n from agency.sales_quote_lines where version_id = _version and kind = 'item' and billing = 'one_time';
  if n = 0 then out := out || 'aucune prestation ponctuelle'::text; end if;
  select subtotal + discount_total into base from agency.sales_version_totals(_version);
  if base <= 0 then out := out || 'le total doit être strictement positif'::text; end if;
  if length(btrim(v.project_description)) = 0 then out := out || 'description du projet absente'::text; end if;
  if length(btrim(v.payment_terms)) = 0 then out := out || 'conditions de paiement absentes'::text; end if;
  if length(btrim(coalesce(v.client ->> 'companyName', ''))) = 0 then out := out || 'nom du client absent'::text; end if;
  if v.valid_until < current_date then out := out || 'date d''expiration dépassée'::text; end if;
  if v.valid_until > current_date + 365 then out := out || 'date d''expiration trop lointaine'::text; end if;
  if v.project_description ~ '\{\{' or v.payment_terms ~ '\{\{' or coalesce(v.particular_conditions, '') ~ '\{\{' then out := out || 'emplacement « {{…}} » non renseigné'::text; end if;
  if (select count(*) from agency.sales_quote_lines where version_id = _version and (label ~ '\{\{' or coalesce(description, '') ~ '\{\{')) > 0 then
    out := out || 'emplacement « {{…}} » non renseigné dans une ligne'::text;
  end if;
  -- prix : égaux au catalogue actuel, sauf dérogation justifiée (un tarif modifié depuis la préparation impose de régénérer le devis)
  for r in
    select l.*, p.unit_amount as catalog_amount, i.active as item_active
    from agency.sales_quote_lines l
    left join agency.sales_price_items i on i.id = l.catalog_item_id
    left join agency.sales_prices p on p.item_id = l.catalog_item_id and p.currency = v.currency
    where l.version_id = _version and l.kind = 'item'
  loop
    if r.catalog_item_id is null and not r.price_overridden then out := out || format('ligne %s : prix libre sans dérogation', r.position); end if;
    if r.catalog_item_id is not null and not r.price_overridden then
      if r.catalog_amount is null then out := out || format('ligne %s : aucun tarif en %s', r.position, v.currency);
      elsif r.catalog_amount <> r.unit_amount then out := out || format('ligne %s : le tarif a changé depuis la préparation', r.position);
      end if;
    end if;
  end loop;
  -- prestations « à chiffrer » : tant que le point bloquant est ouvert, le devis est incomplet
  if exists (select 1 from agency.sales_blockers b join agency.sales_quotes q on q.opportunity_id = b.opportunity_id
             where q.id = v.quote_id and b.status = 'open' and b.source_key like 'unpriced:%') then
    out := out || 'des prestations demandées restent à chiffrer (points bloquants ouverts)'::text;
  end if;
  -- remises du catalogue : montant recalculé
  select coalesce(sum(line_total), 0) into cat from agency.sales_quote_lines where version_id = _version and kind = 'item' and billing = 'one_time';
  for r in select * from agency.sales_quote_lines where version_id = _version and kind = 'discount' and discount_code is not null and not price_overridden loop
    if r.unit_amount <> -round(cat::numeric * r.discount_bps / 10000) then out := out || format('ligne %s : montant de remise incohérent', r.position); end if;
  end loop;
  return out;
end
$$;

create function agency.sales_quote_versions_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  q record;
  opp record;
  probs text[];
  t record;
begin
  if tg_op = 'INSERT' then
    select * into q from agency.sales_quotes where id = new.quote_id;
    select * into opp from agency.sales_opportunities where id = q.opportunity_id;
    if opp.status <> 'proposal_to_prepare' then
      raise exception 'Une version de devis se prépare quand l''opportunité est « proposition à préparer » (statut : %).', opp.status using errcode = 'check_violation';
    end if;
    if new.status <> 'draft' then raise exception 'Une version naît « brouillon ».' using errcode = 'insufficient_privilege'; end if;
    new.version := coalesce((select max(version) from agency.sales_quote_versions where quote_id = new.quote_id), 0) + 1;
    new.currency := q.currency;
    new.deposit_bps := opp.deposit_bps;
    new.created_by_kind := case when human then 'human' else 'agent' end;
    new.created_by := case when human then admin_id else null end;
    new.content_hash := null; new.validated_by := null; new.validated_at := null; new.sent_by := null; new.sent_at := null; new.decided_at := null;
    new.subtotal := 0; new.discount_total := 0; new.total := 0; new.recurring_monthly := 0; new.recurring_yearly := 0;
    return new;
  end if;

  -- mise à jour
  if (new.quote_id, new.version, new.currency, new.deposit_bps, new.source_hash, new.generator_version, new.created_by_kind, new.created_by, new.created_at)
     is distinct from
     (old.quote_id, old.version, old.currency, old.deposit_bps, old.source_hash, old.generator_version, old.created_by_kind, old.created_by, old.created_at) then
    raise exception 'L''identité d''une version de devis ne change pas.' using errcode = 'insufficient_privilege';
  end if;
  -- totaux : toujours recalculés depuis les lignes
  select * into t from agency.sales_version_totals(new.id);
  new.subtotal := t.subtotal; new.discount_total := t.discount_total; new.total := t.subtotal + t.discount_total;
  new.recurring_monthly := t.recurring_monthly; new.recurring_yearly := t.recurring_yearly;

  if old.status <> 'draft' then
    -- le contenu d'une version validée est figé, au centime près
    if (new.project_description, new.valid_until, new.payment_terms, new.delivery_days, new.particular_conditions, new.client, new.requirements_snapshot,
        new.subtotal, new.discount_total, new.total, new.recurring_monthly, new.recurring_yearly, new.content_hash, new.validated_by, new.validated_at)
       is distinct from
       (old.project_description, old.valid_until, old.payment_terms, old.delivery_days, old.particular_conditions, old.client, old.requirements_snapshot,
        old.subtotal, old.discount_total, old.total, old.recurring_monthly, old.recurring_yearly, old.content_hash, old.validated_by, old.validated_at) then
      raise exception 'Un devis validé est immuable : créez une nouvelle version.' using errcode = 'check_violation';
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'draft' then raise exception 'Un devis ne redevient pas brouillon.' using errcode = 'check_violation'; end if;
    if old.status = 'draft' and new.status = 'validated' then
      if not human or new.validated_by is distinct from admin_id then raise exception 'La validation d''un devis est un acte humain.' using errcode = 'insufficient_privilege'; end if;
      probs := agency.sales_version_problems(new.id);
      if cardinality(probs) > 0 then raise exception 'Devis non valide : %.', array_to_string(probs, ' ; ') using errcode = 'check_violation'; end if;
      if new.content_hash is null then raise exception 'L''empreinte du contenu est requise à la validation.' using errcode = 'check_violation'; end if;
      new.validated_at := now();
    elsif old.status = 'draft' and new.status = 'superseded' then
      null;                                                                           -- l'agent remplace ses propres brouillons
    elsif old.status = 'draft' and new.status = 'withdrawn' then
      if not human then raise exception 'Seul un humain retire un devis.' using errcode = 'insufficient_privilege'; end if;
    elsif old.status = 'validated' and new.status = 'sent_manually' then
      if not human or new.sent_by is distinct from admin_id then raise exception 'Seul un humain déclare un devis envoyé (il n''est jamais envoyé automatiquement).' using errcode = 'insufficient_privilege'; end if;
      if old.valid_until < current_date then raise exception 'Devis expiré : créez une nouvelle version.' using errcode = 'check_violation'; end if;
      new.sent_at := now();
    elsif old.status in ('validated', 'sent_manually') and new.status in ('superseded', 'withdrawn') then
      if not human then raise exception 'Seul un humain remplace ou retire un devis validé.' using errcode = 'insufficient_privilege'; end if;
    elsif old.status = 'sent_manually' and new.status in ('accepted', 'refused') then
      if not human or not exists (select 1 from agency.sales_quote_decisions d where d.version_id = new.id and d.decision = new.status) then
        raise exception 'L''acceptation ou le refus d''un devis est un acte humain enregistré (décision).' using errcode = 'insufficient_privilege';
      end if;
      new.decided_at := now();
    else
      raise exception 'Transition de devis interdite : % → %.', old.status, new.status using errcode = 'check_violation';
    end if;
  elsif old.status <> 'draft' and (new.validated_by, new.sent_by, new.sent_at, new.decided_at) is distinct from (old.validated_by, old.sent_by, old.sent_at, old.decided_at) then
    raise exception 'Les champs de décision ne se modifient pas.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger sales_quote_versions_guard before insert or update on agency.sales_quote_versions for each row execute function agency.sales_quote_versions_guard();

create function agency.sales_quote_versions_after() returns trigger
language plpgsql
as $$
declare opp uuid;
begin
  select opportunity_id into opp from agency.sales_quotes where id = new.quote_id;
  if tg_op = 'INSERT' then
    perform agency.sales_log(opp, 'quote_version', new.id, 'version_created', jsonb_build_object('version', new.version, 'source_hash', new.source_hash, 'by', new.created_by_kind));
    -- les brouillons précédents sont remplacés
    update agency.sales_quote_versions set status = 'superseded' where quote_id = new.quote_id and id <> new.id and status = 'draft';
    return new;
  end if;
  if new.status is distinct from old.status then
    perform agency.sales_log(opp, 'quote_version', new.id, 'version_' || new.status,
      jsonb_build_object('version', new.version, 'total', new.total, 'currency', new.currency, 'content_hash', new.content_hash));
    -- une nouvelle version validée remplace les versions validées ou envoyées précédentes (elles ne peuvent plus être acceptées)
    if new.status = 'validated' then
      update agency.sales_quote_versions set status = 'superseded'
        where quote_id = new.quote_id and id <> new.id and status in ('validated', 'sent_manually');
    end if;
  end if;
  return new;
end
$$;
create trigger sales_quote_versions_after after insert or update on agency.sales_quote_versions for each row execute function agency.sales_quote_versions_after();

create function agency.sales_quote_lines_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  v record;
  target uuid;
  item record;
  price bigint;
  disc record;
  base bigint;
  used integer;
  cap integer;
  opp uuid;
begin
  target := case when tg_op = 'DELETE' then old.version_id else new.version_id end;
  select * into v from agency.sales_quote_versions where id = target;
  if v.status <> 'draft' then raise exception 'Un devis validé est immuable : créez une nouvelle version.' using errcode = 'check_violation'; end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.version_id <> old.version_id then raise exception 'Une ligne ne change pas de devis.' using errcode = 'insufficient_privilege'; end if;

  if new.kind = 'item' then
    if new.catalog_item_id is not null then
      select * into item from agency.sales_price_items where id = new.catalog_item_id;
      if not item.active then raise exception 'Prestation inactive : %.', item.code using errcode = 'check_violation'; end if;
      select unit_amount into price from agency.sales_prices where item_id = new.catalog_item_id and currency = v.currency;
      if price is null and not (human and new.price_overridden) then
        raise exception 'Aucun tarif en % pour « % » : un humain doit le configurer (aucune conversion n''est faite).', v.currency, item.code using errcode = 'check_violation';
      end if;
      if new.quantity < item.min_qty or new.quantity > item.max_qty then raise exception 'Quantité hors limites pour « % ».', item.code using errcode = 'check_violation'; end if;
      new.item_code := item.code;
      new.billing := item.billing;
      if not new.price_overridden then
        if new.unit_amount <> price then raise exception 'Le prix d''une ligne égale le tarif du catalogue (%) : toute dérogation est humaine et justifiée.', price using errcode = 'insufficient_privilege'; end if;
      end if;
    else
      if not human then raise exception 'Seul un humain peut ajouter une ligne hors catalogue.' using errcode = 'insufficient_privilege'; end if;
      if not new.price_overridden then raise exception 'Une ligne hors catalogue est une dérogation : justification requise.' using errcode = 'check_violation'; end if;
    end if;
    if new.price_overridden and not human then raise exception 'Seul un humain peut déroger à un tarif.' using errcode = 'insufficient_privilege'; end if;
  else
    -- remise
    if new.discount_code is not null then
      select * into disc from agency.sales_discounts where code = new.discount_code;
      if not disc.active then raise exception 'Remise inactive : %.', disc.code using errcode = 'check_violation'; end if;
      if not human then
        if not disc.agent_applicable then raise exception 'La remise « % » est réservée à un humain.', disc.code using errcode = 'insufficient_privilege'; end if;
        select agent_max_discount_bps into cap from agency.sales_settings;
        select coalesce(sum(discount_bps), 0) into used from agency.sales_quote_lines
          where version_id = new.version_id and kind = 'discount' and discount_code is not null and id is distinct from new.id;
        if used + disc.percent_bps > cap then raise exception 'Plafond de remise de l''agent dépassé (% pb > %).', used + disc.percent_bps, cap using errcode = 'insufficient_privilege'; end if;
        if new.price_overridden then raise exception 'Seul un humain peut déroger à une remise.' using errcode = 'insufficient_privilege'; end if;
      end if;
      new.discount_bps := disc.percent_bps;
      if not new.price_overridden then
        select coalesce(sum(line_total), 0) into base from agency.sales_quote_lines
          where version_id = new.version_id and kind = 'item' and billing = 'one_time' and id is distinct from new.id;
        if new.unit_amount <> -round(base::numeric * disc.percent_bps / 10000) then
          raise exception 'Montant de remise incohérent (% pb de % : attendu %).', disc.percent_bps, base, -round(base::numeric * disc.percent_bps / 10000) using errcode = 'check_violation';
        end if;
      end if;
    else
      if not human then raise exception 'Une remise hors catalogue est un acte humain justifié.' using errcode = 'insufficient_privilege'; end if;
    end if;
  end if;
  if tg_op = 'INSERT' then
    select q.opportunity_id into opp from agency.sales_quotes q where q.id = v.quote_id;
    if new.price_overridden then
      perform agency.sales_log(opp, 'quote_line', new.id, 'price_override', jsonb_build_object('version', v.version, 'code', coalesce(new.item_code, new.discount_code), 'amount', new.unit_amount, 'reason', new.override_reason));
    end if;
  end if;
  return new;
end
$$;
create trigger sales_quote_lines_guard before insert or update or delete on agency.sales_quote_lines for each row execute function agency.sales_quote_lines_guard();

-- Une ligne modifiée met à jour les totaux de la version (recalculés par le garde de la version).
create function agency.sales_quote_lines_after() returns trigger
language plpgsql
as $$
begin
  update agency.sales_quote_versions set project_description = project_description where id = case when tg_op = 'DELETE' then old.version_id else new.version_id end;
  return null;
end
$$;
create trigger sales_quote_lines_after after insert or update or delete on agency.sales_quote_lines for each row execute function agency.sales_quote_lines_after();

-- ============================================================ Acceptations et refus ============================================================

create table agency.sales_quote_decisions (
  id             uuid primary key default gen_random_uuid(),
  version_id     uuid not null unique references agency.sales_quote_versions(id) on delete restrict,
  opportunity_id uuid not null references agency.sales_opportunities(id) on delete restrict,
  decision       text not null check (decision in ('accepted', 'refused')),
  decided_by_name text not null check (length(btrim(decided_by_name)) > 1),     -- la personne, côté client, qui a accepté ou refusé
  channel        text not null check (channel in ('whatsapp', 'email', 'phone', 'in_person', 'signed_document', 'other')),
  evidence       text not null check (length(btrim(evidence)) >= 10),          -- référence ou extrait de l'acceptation du client
  content_hash   char(64) not null check (content_hash ~ '^[0-9a-f]{64}$'),    -- empreinte EXACTE de la version acceptée
  occurred_at    timestamptz not null default now(),
  recorded_by    uuid not null,
  created_at     timestamptz not null default now()
);
create index sales_quote_decisions_opp_idx on agency.sales_quote_decisions (opportunity_id);
create trigger sales_quote_decisions_no_update before update on agency.sales_quote_decisions for each row execute function agency.sales_append_only();

create function agency.sales_quote_decisions_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  v record;
  opp uuid;
begin
  if not agency.is_admin() or new.recorded_by is distinct from admin_id then
    raise exception 'Seul un humain peut enregistrer l''acceptation ou le refus d''un devis (jamais l''agent, jamais au nom du client).' using errcode = 'insufficient_privilege';
  end if;
  select * into v from agency.sales_quote_versions where id = new.version_id;
  select opportunity_id into opp from agency.sales_quotes where id = v.quote_id;
  if opp is distinct from new.opportunity_id then raise exception 'Version et opportunité incohérentes.' using errcode = 'check_violation'; end if;
  if v.status <> 'sent_manually' then raise exception 'Seul un devis déclaré envoyé peut être accepté ou refusé (statut : %).', v.status using errcode = 'check_violation'; end if;
  if new.content_hash is distinct from v.content_hash then raise exception 'L''empreinte ne correspond pas à la version : c''est la version exacte qui est acceptée.' using errcode = 'check_violation'; end if;
  if new.decision = 'accepted' and v.valid_until < current_date then raise exception 'Devis expiré : il ne peut plus être accepté.' using errcode = 'check_violation'; end if;
  if new.occurred_at > now() + interval '1 day' then raise exception 'Date de décision dans le futur.' using errcode = 'check_violation'; end if;
  return new;
end
$$;
create trigger sales_quote_decisions_guard before insert on agency.sales_quote_decisions for each row execute function agency.sales_quote_decisions_guard();

create function agency.sales_quote_decisions_after() returns trigger
language plpgsql
as $$
begin
  update agency.sales_quote_versions set status = new.decision where id = new.version_id;
  if new.decision = 'accepted' then
    -- l'opportunité devient « acceptée » et mémorise la version EXACTE acceptée (ses conditions sont ensuite immuables)
    update agency.sales_opportunities set accepted_quote_version_id = new.version_id, status = 'accepted' where id = new.opportunity_id;
  end if;
  perform agency.sales_log(new.opportunity_id, 'quote_decision', new.id, 'quote_' || new.decision,
    jsonb_build_object('version_id', new.version_id, 'by_name', new.decided_by_name, 'channel', new.channel, 'content_hash', new.content_hash));
  return new;
end
$$;
create trigger sales_quote_decisions_after after insert on agency.sales_quote_decisions for each row execute function agency.sales_quote_decisions_after();

-- ============================================================ Paiements ============================================================

create function agency.sales_accepted_total(_opp uuid) returns bigint
language sql stable
as $$
  select v.total from agency.sales_opportunities o join agency.sales_quote_versions v on v.id = o.accepted_quote_version_id where o.id = _opp
$$;
create function agency.sales_confirmed_paid(_opp uuid) returns bigint
language sql stable
as $$
  select coalesce(sum(confirmed_amount), 0)::bigint from agency.sales_payments where opportunity_id = _opp and status = 'confirmed'
$$;
create function agency.sales_deposit_required(_opp uuid) returns bigint
language sql stable
as $$
  select ceil(v.total::numeric * o.deposit_bps / 10000)::bigint
  from agency.sales_opportunities o join agency.sales_quote_versions v on v.id = o.accepted_quote_version_id where o.id = _opp
$$;

create table agency.sales_documents (
  id             uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references agency.sales_opportunities(id) on delete restrict,
  kind           text not null check (kind in ('payment_proof', 'quote_pdf', 'contract', 'other')),
  filename       text not null check (length(btrim(filename)) > 0 and filename !~ '[/\\]'),
  mime           text not null check (mime in ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  size_bytes     integer not null check (size_bytes between 1 and 5000000),
  sha256         char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  content        bytea not null,
  uploaded_by    uuid not null,
  created_at     timestamptz not null default now(),
  check (size_bytes = octet_length(content))
);
create index sales_documents_opp_idx on agency.sales_documents (opportunity_id);
create trigger sales_documents_no_update before update on agency.sales_documents for each row execute function agency.sales_append_only();
create function agency.sales_documents_guard() returns trigger
language plpgsql
as $$
begin
  if not agency.is_admin() or new.uploaded_by is distinct from nullif(current_setting('app.admin_user_id', true), '')::uuid then
    raise exception 'Seul un humain dépose un document.' using errcode = 'insufficient_privilege';
  end if;
  if new.sha256 is distinct from encode(sha256(new.content), 'hex') then raise exception 'Empreinte du document incohérente.' using errcode = 'check_violation'; end if;
  perform agency.sales_log(new.opportunity_id, 'document', new.id, 'document_added', jsonb_build_object('kind', new.kind, 'sha256', new.sha256, 'size', new.size_bytes));
  return new;
end
$$;
create trigger sales_documents_guard before insert on agency.sales_documents for each row execute function agency.sales_documents_guard();

create table agency.sales_payments (
  id                    uuid primary key default gen_random_uuid(),
  opportunity_id        uuid not null references agency.sales_opportunities(id) on delete restrict,
  quote_version_id      uuid not null references agency.sales_quote_versions(id) on delete restrict,
  kind                  text not null check (kind in ('deposit', 'balance')),
  method_code           text not null references agency.sales_payment_methods(code) on delete restrict,
  reference             text not null check (length(btrim(reference)) >= 3),
  amount                bigint not null check (amount > 0),                   -- montant DÉCLARÉ (unités mineures)
  currency              char(3) not null references agency.sales_currencies(code),
  payer_name            text,
  occurred_on           date,
  expected_amount       bigint not null check (expected_amount >= 0),          -- ce qui était attendu au moment de la déclaration
  status                text not null default 'declared' check (status in ('declared', 'confirmed', 'rejected')),
  proof_document_id     uuid references agency.sales_documents(id) on delete restrict,
  declared_by           uuid not null,
  declared_at           timestamptz not null default now(),
  confirmed_amount      bigint check (confirmed_amount > 0),                   -- montant VÉRIFIÉ par un humain (peut différer du déclaré)
  verification_method   text check (verification_method in ('bank_statement', 'mobile_money_statement', 'operator_receipt', 'cash_counted')),
  confirmed_by          uuid,
  confirmed_at          timestamptz,
  confirmation_note     text,
  rejected_by           uuid,
  rejected_at           timestamptz,
  rejection_reason      text,
  check (status <> 'confirmed' or (confirmed_amount is not null and verification_method is not null and confirmed_by is not null and confirmed_at is not null)),
  check (status <> 'rejected' or (rejected_by is not null and rejected_at is not null and length(btrim(coalesce(rejection_reason, ''))) > 0))
);
create index sales_payments_opp_idx on agency.sales_payments (opportunity_id, status);
create index sales_payments_version_idx on agency.sales_payments (quote_version_id);
create index sales_payments_method_idx on agency.sales_payments (method_code);
create index sales_payments_proof_idx on agency.sales_payments (proof_document_id) where proof_document_id is not null;
-- Une même référence ne compte jamais deux fois (un paiement rejeté libère sa référence).
create unique index sales_payments_reference_idx on agency.sales_payments (method_code, lower(btrim(reference))) where status <> 'rejected';

create function agency.sales_payments_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  opp record;
  paid bigint;
  total bigint;
  required bigint;
  distinct_conf boolean;
begin
  if tg_op = 'INSERT' then
    if not human or new.declared_by is distinct from admin_id then
      raise exception 'Seul un humain enregistre un paiement déclaré (jamais l''agent).' using errcode = 'insufficient_privilege';
    end if;
    if new.status <> 'declared' then raise exception 'Un paiement naît « déclaré » : seule une confirmation humaine le valide.' using errcode = 'insufficient_privilege'; end if;
    select * into opp from agency.sales_opportunities where id = new.opportunity_id;
    if opp.accepted_quote_version_id is null or new.quote_version_id is distinct from opp.accepted_quote_version_id then
      raise exception 'Un paiement se rattache à la version ACCEPTÉE du devis.' using errcode = 'check_violation';
    end if;
    if new.currency is distinct from opp.currency then
      raise exception 'Devise différente de celle du devis (% ≠ %) : aucune conversion n''est faite.', new.currency, opp.currency using errcode = 'check_violation';
    end if;
    if new.kind = 'deposit' and opp.status not in ('deposit_expected', 'deposit_partial') then
      raise exception 'Un acompte se déclare quand il est attendu (statut : %).', opp.status using errcode = 'check_violation';
    end if;
    if new.kind = 'balance' and opp.status not in ('deposit_confirmed', 'ready_for_onboarding', 'balance_expected') then
      raise exception 'Le solde se déclare après la confirmation de l''acompte (statut : %).', opp.status using errcode = 'check_violation';
    end if;
    paid := agency.sales_confirmed_paid(new.opportunity_id);
    total := agency.sales_accepted_total(new.opportunity_id);
    required := agency.sales_deposit_required(new.opportunity_id);
    new.expected_amount := case when new.kind = 'deposit' then greatest(required - paid, 0) else greatest(total - paid, 0) end;
    new.confirmed_amount := null; new.verification_method := null; new.confirmed_by := null; new.confirmed_at := null; new.confirmation_note := null;
    new.rejected_by := null; new.rejected_at := null; new.rejection_reason := null; new.declared_at := now();
    if new.proof_document_id is not null and not exists (select 1 from agency.sales_documents d where d.id = new.proof_document_id and d.opportunity_id = new.opportunity_id) then
      raise exception 'Preuve de paiement rattachée à une autre opportunité.' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  -- mise à jour
  if old.status in ('confirmed', 'rejected') then
    raise exception 'Un paiement confirmé ou rejeté est immuable.' using errcode = 'check_violation';
  end if;
  if (new.opportunity_id, new.quote_version_id, new.kind, new.method_code, new.reference, new.amount, new.currency, new.expected_amount, new.declared_by, new.declared_at)
     is distinct from
     (old.opportunity_id, old.quote_version_id, old.kind, old.method_code, old.reference, old.amount, old.currency, old.expected_amount, old.declared_by, old.declared_at) then
    raise exception 'Les éléments déclarés d''un paiement ne se modifient pas : rejetez-le et déclarez-le à nouveau.' using errcode = 'check_violation';
  end if;
  if not human then raise exception 'Seul un humain traite un paiement.' using errcode = 'insufficient_privilege'; end if;
  if new.status = 'confirmed' then
    if new.confirmed_by is distinct from admin_id then raise exception 'confirmed_by doit être l''humain connecté.' using errcode = 'insufficient_privilege'; end if;
    select require_distinct_confirmer into distinct_conf from agency.sales_settings;
    if distinct_conf and new.confirmed_by = old.declared_by then
      raise exception 'Réglage actif : le paiement doit être confirmé par un autre humain que celui qui l''a déclaré.' using errcode = 'insufficient_privilege';
    end if;
    paid := agency.sales_confirmed_paid(new.opportunity_id);
    total := agency.sales_accepted_total(new.opportunity_id);
    if paid + new.confirmed_amount > total then
      raise exception 'Le cumul confirmé (% + %) dépasserait le total du devis (%).', paid, new.confirmed_amount, total using errcode = 'check_violation';
    end if;
    new.confirmed_at := now();
    new.rejected_by := null; new.rejected_at := null; new.rejection_reason := null;
  elsif new.status = 'rejected' then
    if new.rejected_by is distinct from admin_id then raise exception 'rejected_by doit être l''humain connecté.' using errcode = 'insufficient_privilege'; end if;
    new.rejected_at := now();
    new.confirmed_amount := null; new.verification_method := null; new.confirmed_by := null; new.confirmed_at := null;
  elsif new.status <> 'declared' then
    raise exception 'Statut de paiement invalide.' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
create trigger sales_payments_guard before insert or update on agency.sales_payments for each row execute function agency.sales_payments_guard();
create trigger sales_payments_no_delete_guard before delete on agency.sales_payments for each row execute function agency.sales_append_only();

-- Avance les statuts financiers de l'opportunité aussi loin que les paiements CONFIRMÉS le justifient (jamais au-delà).
create function agency.sales_settle(_opp uuid) returns void
language plpgsql
as $$
declare
  o record;
  paid bigint;
  total bigint;
  required bigint;
begin
  select * into o from agency.sales_opportunities where id = _opp;
  if o.accepted_quote_version_id is null then return; end if;
  paid := agency.sales_confirmed_paid(_opp);
  total := agency.sales_accepted_total(_opp);
  required := agency.sales_deposit_required(_opp);
  if o.status = 'deposit_expected' then
    if paid >= required then update agency.sales_opportunities set status = 'deposit_confirmed' where id = _opp;
    elsif paid > 0 then update agency.sales_opportunities set status = 'deposit_partial' where id = _opp;
    end if;
  elsif o.status = 'deposit_partial' and paid >= required then
    update agency.sales_opportunities set status = 'deposit_confirmed' where id = _opp;
  elsif o.status in ('ready_for_onboarding', 'balance_expected') and paid >= total then
    update agency.sales_opportunities set status = 'paid_in_full' where id = _opp;
  end if;
end
$$;

create function agency.sales_payments_after() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    perform agency.sales_log(new.opportunity_id, 'payment', new.id, 'payment_declared',
      jsonb_build_object('kind', new.kind, 'amount', new.amount, 'currency', new.currency, 'method', new.method_code, 'reference', new.reference,
                         'expected', new.expected_amount, 'proof', new.proof_document_id is not null));
  elsif new.status is distinct from old.status then
    perform agency.sales_log(new.opportunity_id, 'payment', new.id, 'payment_' || new.status,
      jsonb_build_object('amount', new.amount, 'confirmed_amount', new.confirmed_amount, 'currency', new.currency, 'verification', new.verification_method,
                         'reason', new.rejection_reason));
    if new.status = 'confirmed' then perform agency.sales_settle(new.opportunity_id); end if;
  end if;
  return new;
end
$$;
create trigger sales_payments_after after insert or update on agency.sales_payments for each row execute function agency.sales_payments_after();

-- ============================================================ Points bloquants ============================================================

create table agency.sales_blockers (
  id              uuid primary key default gen_random_uuid(),
  opportunity_id  uuid not null references agency.sales_opportunities(id) on delete restrict,
  label           text not null check (length(btrim(label)) > 0),
  detail          text,
  status          text not null default 'open' check (status in ('open', 'resolved')),
  opened_by_kind  text not null check (opened_by_kind in ('agent', 'human')),
  source_key      text,
  opened_at       timestamptz not null default now(),
  resolved_by     uuid,
  resolved_at     timestamptz,
  resolution_note text,
  check (status <> 'resolved' or (resolved_by is not null and resolved_at is not null and length(btrim(coalesce(resolution_note, ''))) > 0))
);
create index sales_blockers_opp_idx on agency.sales_blockers (opportunity_id, status);
create unique index sales_blockers_source_idx on agency.sales_blockers (opportunity_id, source_key) where source_key is not null and status = 'open';

create function agency.sales_blockers_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'open' then raise exception 'Un point bloquant naît ouvert.' using errcode = 'insufficient_privilege'; end if;
    new.opened_by_kind := case when human then 'human' else 'agent' end;
    new.resolved_by := null; new.resolved_at := null;
    return new;
  end if;
  if old.status = 'resolved' then raise exception 'Un point bloquant résolu ne change plus.' using errcode = 'check_violation'; end if;
  if (new.opportunity_id, new.label, new.detail, new.opened_by_kind, new.source_key, new.opened_at) is distinct from (old.opportunity_id, old.label, old.detail, old.opened_by_kind, old.source_key, old.opened_at) then
    raise exception 'Un point bloquant ne se réécrit pas.' using errcode = 'insufficient_privilege';
  end if;
  if new.status = 'resolved' then
    if not human or new.resolved_by is distinct from admin_id then raise exception 'Seul un humain résout un point bloquant.' using errcode = 'insufficient_privilege'; end if;
    new.resolved_at := now();
  end if;
  return new;
end
$$;
create trigger sales_blockers_guard before insert or update on agency.sales_blockers for each row execute function agency.sales_blockers_guard();
create function agency.sales_blockers_after() returns trigger
language plpgsql
as $$
begin
  perform agency.sales_log(new.opportunity_id, 'blocker', new.id, case when tg_op = 'INSERT' then 'blocker_opened' else 'blocker_' || new.status end,
    jsonb_build_object('label', new.label, 'note', new.resolution_note));
  return new;
end
$$;
create trigger sales_blockers_after after insert or update on agency.sales_blockers for each row execute function agency.sales_blockers_after();

-- ============================================================ Négociation ============================================================

create table agency.sales_negotiation_notes (
  id                    uuid primary key default gen_random_uuid(),
  opportunity_id        uuid not null references agency.sales_opportunities(id) on delete restrict,
  quote_version_id      uuid references agency.sales_quote_versions(id) on delete restrict,
  kind                  text not null check (kind in ('client_request', 'counter_offer', 'concession', 'our_response', 'agent_note')),
  body                  text not null check (length(btrim(body)) > 0 and length(body) <= 4000),
  requested_discount_bps integer check (requested_discount_bps between 1 and 10000),
  requested_amount      bigint check (requested_amount >= 0),
  recorded_by           uuid,
  created_at            timestamptz not null default now()
);
create index sales_negotiation_opp_idx on agency.sales_negotiation_notes (opportunity_id, created_at);
create index sales_negotiation_version_idx on agency.sales_negotiation_notes (quote_version_id) where quote_version_id is not null;
create trigger sales_negotiation_no_update before update on agency.sales_negotiation_notes for each row execute function agency.sales_append_only();
create function agency.sales_negotiation_guard() returns trigger
language plpgsql
as $$
declare human boolean := agency.is_admin();
begin
  if new.kind <> 'agent_note' and not human then
    raise exception 'Seul un humain consigne ce que dit le client ou ce que l''agence concède.' using errcode = 'insufficient_privilege';
  end if;
  new.recorded_by := case when human then nullif(current_setting('app.admin_user_id', true), '')::uuid else null end;
  perform agency.sales_log(new.opportunity_id, 'negotiation', new.id, 'negotiation_' || new.kind, jsonb_build_object('version_id', new.quote_version_id));
  return new;
end
$$;
create trigger sales_negotiation_guard before insert on agency.sales_negotiation_notes for each row execute function agency.sales_negotiation_guard();

-- ============================================================ Transfert vers Client Onboarding ============================================================

create table agency.sales_handoffs (
  id               uuid primary key default gen_random_uuid(),
  opportunity_id   uuid not null references agency.sales_opportunities(id) on delete restrict,
  quote_version_id uuid not null references agency.sales_quote_versions(id) on delete restrict,
  status           text not null default 'draft' check (status in ('draft', 'validated', 'superseded', 'withdrawn')),
  contract_version text not null check (length(btrim(contract_version)) > 0),
  dossier          jsonb not null,
  dossier_hash     char(64) not null check (dossier_hash ~ '^[0-9a-f]{64}$'),
  source_hash      text not null check (length(source_hash) between 8 and 128),
  prepared_by_kind text not null check (prepared_by_kind in ('agent', 'human')),
  validated_by     uuid,
  validated_at     timestamptz,
  created_at       timestamptz not null default now(),
  check (status <> 'validated' or (validated_by is not null and validated_at is not null))
);
create index sales_handoffs_opp_idx on agency.sales_handoffs (opportunity_id, status);
create index sales_handoffs_version_idx on agency.sales_handoffs (quote_version_id);
create unique index sales_handoffs_source_idx on agency.sales_handoffs (opportunity_id, source_hash) where status <> 'withdrawn';
create unique index sales_handoffs_one_validated_idx on agency.sales_handoffs (opportunity_id) where status = 'validated';

create function agency.sales_handoffs_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  opp record;
begin
  select * into opp from agency.sales_opportunities where id = new.opportunity_id;
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'Un transfert naît « brouillon ».' using errcode = 'insufficient_privilege'; end if;
    if opp.accepted_quote_version_id is null or new.quote_version_id is distinct from opp.accepted_quote_version_id then
      raise exception 'Le transfert porte sur le devis ACCEPTÉ.' using errcode = 'check_violation';
    end if;
    if opp.status not in ('deposit_confirmed', 'ready_for_onboarding', 'balance_expected', 'paid_in_full') or agency.sales_confirmed_paid(opp.id) < agency.sales_deposit_required(opp.id) then
      raise exception 'Acompte non confirmé : aucun transfert vers l''onboarding.' using errcode = 'insufficient_privilege';
    end if;
    new.prepared_by_kind := case when human then 'human' else 'agent' end;
    new.validated_by := null; new.validated_at := null;
    return new;
  end if;
  if (new.opportunity_id, new.quote_version_id, new.contract_version, new.dossier, new.dossier_hash, new.source_hash, new.prepared_by_kind, new.created_at)
     is distinct from (old.opportunity_id, old.quote_version_id, old.contract_version, old.dossier, old.dossier_hash, old.source_hash, old.prepared_by_kind, old.created_at) then
    raise exception 'Le contenu d''un transfert est immuable : préparez-en un nouveau.' using errcode = 'check_violation';
  end if;
  if new.status is distinct from old.status then
    if old.status = 'draft' and new.status = 'validated' then
      if not human or new.validated_by is distinct from admin_id then raise exception 'La validation du transfert est un acte humain.' using errcode = 'insufficient_privilege'; end if;
      if opp.accepted_quote_version_id is distinct from new.quote_version_id then raise exception 'Le devis accepté a changé.' using errcode = 'check_violation'; end if;
      if agency.sales_confirmed_paid(opp.id) < agency.sales_deposit_required(opp.id) then raise exception 'Acompte non confirmé : transfert impossible.' using errcode = 'insufficient_privilege'; end if;
      if exists (select 1 from agency.sales_blockers b where b.opportunity_id = opp.id and b.status = 'open') then
        raise exception 'Des points bloquants sont ouverts : résolvez-les avant le transfert.' using errcode = 'check_violation';
      end if;
      if not agency.sales_requirements_complete(opp.id) then
        raise exception 'Les informations nécessaires au projet ne sont pas toutes confirmées.' using errcode = 'check_violation';
      end if;
      new.validated_at := now();
    elsif old.status = 'draft' and new.status = 'superseded' then
      null;
    elsif old.status in ('draft', 'validated') and new.status in ('superseded', 'withdrawn') then
      if not human then raise exception 'Seul un humain retire un transfert validé.' using errcode = 'insufficient_privilege'; end if;
    else
      raise exception 'Transition de transfert interdite : % → %.', old.status, new.status using errcode = 'check_violation';
    end if;
  elsif (new.validated_by, new.validated_at) is distinct from (old.validated_by, old.validated_at) then
    raise exception 'Les champs de décision ne se modifient pas.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger sales_handoffs_guard before insert or update on agency.sales_handoffs for each row execute function agency.sales_handoffs_guard();

create function agency.sales_handoffs_after() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    perform agency.sales_log(new.opportunity_id, 'handoff', new.id, 'handoff_prepared', jsonb_build_object('hash', new.dossier_hash, 'by', new.prepared_by_kind));
    update agency.sales_handoffs set status = 'superseded' where opportunity_id = new.opportunity_id and id <> new.id and status = 'draft';
  elsif new.status is distinct from old.status then
    perform agency.sales_log(new.opportunity_id, 'handoff', new.id, 'handoff_' || new.status, jsonb_build_object('hash', new.dossier_hash));
    if new.status = 'validated' then
      update agency.sales_opportunities set status = 'ready_for_onboarding' where id = new.opportunity_id and status = 'deposit_confirmed';
      perform agency.sales_settle(new.opportunity_id);
    end if;
  end if;
  return new;
end
$$;
create trigger sales_handoffs_after after insert or update on agency.sales_handoffs for each row execute function agency.sales_handoffs_after();

-- ============================================================ Garde des opportunités ============================================================

create function agency.sales_opportunities_guard() returns trigger
language plpgsql
as $$
declare
  human boolean := agency.is_admin();
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  s record;
  outreach text;
  paid bigint;
  total bigint;
  required bigint;
begin
  select * into s from agency.sales_settings;
  if tg_op = 'INSERT' then
    if new.status <> 'interested_new' then raise exception 'Une opportunité naît « nouveau prospect intéressé ».' using errcode = 'check_violation'; end if;
    select status into outreach from agency.outreach_prospects where business_id = new.business_id;
    if outreach is distinct from 'interested' then
      raise exception 'Une opportunité naît d''un prospect « intéressé » (statut d''approche : %).', coalesce(outreach, 'aucun') using errcode = 'check_violation';
    end if;
    if agency.is_suppressed(new.business_id) then raise exception 'Prospect exclu (liste de suppression) : aucune opportunité.' using errcode = 'insufficient_privilege'; end if;
    if not human then new.currency := s.default_currency; new.deposit_bps := s.default_deposit_bps; end if;
    new.currency := coalesce(new.currency, s.default_currency);
    new.deposit_bps := coalesce(new.deposit_bps, s.default_deposit_bps);
    if new.deposit_bps < s.min_deposit_bps then raise exception 'Acompte minimal : % pb.', s.min_deposit_bps using errcode = 'check_violation'; end if;
    new.accepted_quote_version_id := null; new.previous_status := null; new.status_changed_by := null; new.lost_reason := null; new.cancel_reason := null;
    return new;
  end if;

  if new.business_id <> old.business_id then raise exception 'Le prospect d''une opportunité ne change pas.' using errcode = 'insufficient_privilege'; end if;
  if (new.currency, new.deposit_bps) is distinct from (old.currency, old.deposit_bps) then
    if not human then raise exception 'Seul un humain modifie la devise ou l''acompte.' using errcode = 'insufficient_privilege'; end if;
    if exists (select 1 from agency.sales_quotes where opportunity_id = old.id) then
      raise exception 'Un devis existe : la devise et l''acompte ne changent plus (créez une nouvelle opportunité).' using errcode = 'check_violation';
    end if;
    if new.deposit_bps < s.min_deposit_bps then raise exception 'Acompte minimal : % pb.', s.min_deposit_bps using errcode = 'check_violation'; end if;
  end if;
  if new.accepted_quote_version_id is distinct from old.accepted_quote_version_id and old.accepted_quote_version_id is not null then
    raise exception 'Le devis accepté d''une opportunité ne change pas.' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status then
    if not agency.sales_transition_allowed(old.status, new.status, human) then
      raise exception 'Transition commerciale interdite : % → % (acteur : %).', old.status, new.status, agency.actor_name() using errcode = 'check_violation';
    end if;
    -- conditions d'entrée, vérifiées par la base quel que soit l'acteur
    if new.status = 'proposal_sent' and not exists (
         select 1 from agency.sales_quotes q join agency.sales_quote_versions v on v.quote_id = q.id
         where q.opportunity_id = new.id and v.status = 'sent_manually') then
      raise exception 'Aucun devis déclaré envoyé : « proposition envoyée » est impossible.' using errcode = 'check_violation';
    end if;
    if new.status = 'accepted' then
      if new.accepted_quote_version_id is null or not exists (
           select 1 from agency.sales_quote_decisions d where d.version_id = new.accepted_quote_version_id and d.opportunity_id = new.id and d.decision = 'accepted') then
        raise exception 'Aucune acceptation enregistrée : « offre acceptée » est impossible.' using errcode = 'check_violation';
      end if;
    end if;
    if new.status in ('deposit_partial', 'deposit_confirmed', 'ready_for_onboarding', 'balance_expected', 'paid_in_full', 'sale_done') then
      if new.accepted_quote_version_id is null then raise exception 'Aucun devis accepté.' using errcode = 'check_violation'; end if;
      paid := agency.sales_confirmed_paid(new.id);
      total := agency.sales_accepted_total(new.id);
      required := agency.sales_deposit_required(new.id);
      if new.status = 'deposit_partial' and not (paid > 0 and paid < required) then raise exception 'Acompte partiel : aucun paiement confirmé en dessous du seuil.' using errcode = 'check_violation'; end if;
      if new.status in ('deposit_confirmed', 'ready_for_onboarding', 'balance_expected', 'paid_in_full', 'sale_done') and paid < required then
        raise exception 'Acompte non confirmé : le statut % est inaccessible (% < %).', new.status, paid, required using errcode = 'insufficient_privilege';
      end if;
      if new.status in ('paid_in_full', 'sale_done') and paid < total then
        raise exception 'Solde non confirmé : le statut % est inaccessible (% < %).', new.status, paid, total using errcode = 'insufficient_privilege';
      end if;
      if new.status = 'ready_for_onboarding' and not exists (
           select 1 from agency.sales_handoffs h where h.opportunity_id = new.id and h.status = 'validated' and h.quote_version_id = new.accepted_quote_version_id) then
        raise exception 'Aucun transfert validé : « prêt pour l''onboarding » est impossible.' using errcode = 'check_violation';
      end if;
    end if;
    new.previous_status := old.status;
    new.status_changed_at := now();
    new.status_changed_by := case when human then admin_id else null end;
    if new.status in ('lost', 'cancelled') and not human then raise exception 'Seul un humain clôt une opportunité.' using errcode = 'insufficient_privilege'; end if;
  end if;
  return new;
end
$$;
create trigger sales_opportunities_guard before insert or update on agency.sales_opportunities for each row execute function agency.sales_opportunities_guard();
create trigger sales_opportunities_no_delete before delete on agency.sales_opportunities for each row execute function agency.sales_append_only();

create function agency.sales_opportunities_after() returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    perform agency.sales_log(new.id, 'opportunity', new.id, 'opportunity_opened', jsonb_build_object('currency', new.currency, 'deposit_bps', new.deposit_bps));
    return new;
  end if;
  if new.status is distinct from old.status then
    perform agency.sales_log(new.id, 'opportunity', new.id, 'status_changed', jsonb_build_object('from', old.status, 'to', new.status));
    -- une clôture retire les brouillons et les devis non acceptés
    if new.status in ('lost', 'cancelled') then
      update agency.sales_quote_versions set status = 'withdrawn'
        where status in ('draft', 'validated', 'sent_manually') and quote_id in (select id from agency.sales_quotes where opportunity_id = new.id);
      update agency.sales_handoffs set status = 'withdrawn' where opportunity_id = new.id and status = 'draft';
    end if;
  end if;
  return new;
end
$$;
create trigger sales_opportunities_after after insert or update on agency.sales_opportunities for each row execute function agency.sales_opportunities_after();

-- ============================================================ Barrières de production : extension aux ventes ============================================================
-- Les fonctions de la migration 6 gardent leur contrat (prospect → booléen). Elles considèrent désormais AUSSI une vente du Sales Manager : un accord accepté,
-- un acompte CONFIRMÉ par un humain ≥ seuil, un solde confirmé = total. Fonctions « security definer » : le rôle de production n'a aucun accès aux tables commerciales.

create function agency.sales_has_accepted(_business uuid) returns boolean
language sql stable security definer set search_path = agency, public
as $$
  select exists (select 1 from agency.sales_opportunities o
                 where o.business_id = _business and o.accepted_quote_version_id is not null and o.status not in ('lost', 'cancelled'))
$$;
create function agency.sales_deposit_paid(_business uuid) returns boolean
language sql stable security definer set search_path = agency, public
as $$
  select exists (select 1 from agency.sales_opportunities o
                 where o.business_id = _business and o.accepted_quote_version_id is not null and o.status not in ('lost', 'cancelled')
                   and agency.sales_confirmed_paid(o.id) >= agency.sales_deposit_required(o.id))
$$;
create function agency.sales_fully_paid(_business uuid) returns boolean
language sql stable security definer set search_path = agency, public
as $$
  select exists (select 1 from agency.sales_opportunities o
                 where o.business_id = _business and o.accepted_quote_version_id is not null and o.status not in ('lost', 'cancelled')
                   and agency.sales_confirmed_paid(o.id) >= agency.sales_accepted_total(o.id))
$$;
revoke all on function agency.sales_has_accepted(uuid), agency.sales_deposit_paid(uuid), agency.sales_fully_paid(uuid) from public;
grant execute on function agency.sales_has_accepted(uuid), agency.sales_deposit_paid(uuid), agency.sales_fully_paid(uuid) to app_prospecting, app_production, app_admin;

create or replace function agency.deposit_paid(_business uuid) returns boolean
language sql stable
as $$
  select exists (
    select 1 from agency.deals d
    where d.business_id = _business and d.status = 'accepted'
      and agency.paid_gnf(d.id) >= ceil(d.price_gnf::numeric * d.deposit_ratio)
  ) or agency.sales_deposit_paid(_business)
$$;
create or replace function agency.fully_paid(_business uuid) returns boolean
language sql stable
as $$
  select exists (
    select 1 from agency.deals d
    where d.business_id = _business and d.status = 'accepted' and agency.paid_gnf(d.id) >= d.price_gnf
  ) or agency.sales_fully_paid(_business)
$$;
create or replace function agency.has_accepted_deal(_business uuid) returns boolean
language sql stable
as $$
  select exists (select 1 from agency.deals where business_id = _business and status = 'accepted') or agency.sales_has_accepted(_business)
$$;

-- Index côté enfant des clés étrangères vers sales_currencies (exigence de la suite de tests : aucune clé étrangère sans index).
create index sales_settings_currency_idx on agency.sales_settings (default_currency);
create index sales_prices_currency_idx on agency.sales_prices (currency);
create index sales_opportunities_currency_idx on agency.sales_opportunities (currency);
create index sales_quotes_currency_idx on agency.sales_quotes (currency);
create index sales_quote_versions_currency_idx on agency.sales_quote_versions (currency);
create index sales_payments_currency_idx on agency.sales_payments (currency);

-- ============================================================ Privilèges et RLS ============================================================
-- Prospection (l'agent) : lire ; préparer (opportunités aux premiers statuts, qualification « déduite/inconnue », devis brouillons et lignes catalogue,
-- notes d'agent, points bloquants ouverts, transfert brouillon). Il n'écrit ni la configuration, ni les décisions, ni les paiements, ni les documents.
-- Tableau de bord : tout, sous identité humaine déclarée (chaque acte exige agency.is_admin()). Production : rien (les fonctions de barrière sont « definer »).

do $$
declare t text;
begin
  for t in select unnest(array['sales_currencies', 'sales_payment_methods', 'sales_settings', 'sales_price_items', 'sales_prices', 'sales_discounts', 'sales_events',
      'sales_opportunities', 'sales_requirements', 'sales_quotes', 'sales_quote_versions', 'sales_quote_lines', 'sales_quote_decisions', 'sales_documents',
      'sales_payments', 'sales_blockers', 'sales_negotiation_notes', 'sales_handoffs']) loop
    execute format('alter table agency.%I enable row level security', t);
    execute format('revoke all on agency.%I from public', t);
    execute format('grant select on agency.%I to app_prospecting', t);
    execute format('create policy prospecting_select on agency.%I for select to app_prospecting using (true)', t);
    execute format('grant select, insert, update on agency.%I to app_admin', t);
    execute format('create policy admin_all on agency.%I for all to app_admin using (agency.is_admin()) with check (agency.is_admin())', t);
  end loop;
end
$$;
grant delete on agency.sales_quote_lines to app_admin;
grant usage on sequence agency.sales_quote_seq to app_prospecting, app_admin;
grant usage on sequence agency.sales_events_id_seq to app_prospecting, app_admin;

-- journal : l'agent peut y ajouter ; l'auteur est forcé par le déclencheur
grant insert on agency.sales_events to app_prospecting;
create policy prospecting_insert on agency.sales_events for insert to app_prospecting with check (true);

grant insert on agency.sales_opportunities to app_prospecting;
grant update (status) on agency.sales_opportunities to app_prospecting;
create policy prospecting_insert on agency.sales_opportunities for insert to app_prospecting with check (status = 'interested_new');
create policy prospecting_update on agency.sales_opportunities for update to app_prospecting
  using (status in ('interested_new', 'qualifying', 'needs_identified', 'proposal_to_prepare'))
  with check (status in ('qualifying', 'needs_identified', 'proposal_to_prepare'));

grant insert on agency.sales_requirements to app_prospecting;
grant update (current) on agency.sales_requirements to app_prospecting;
create policy prospecting_insert on agency.sales_requirements for insert to app_prospecting with check (status in ('inferred', 'unknown'));
create policy prospecting_update on agency.sales_requirements for update to app_prospecting using (current) with check (not current);

grant insert on agency.sales_quotes to app_prospecting;
create policy prospecting_insert on agency.sales_quotes for insert to app_prospecting with check (true);

grant insert, update on agency.sales_quote_versions to app_prospecting;
create policy prospecting_insert on agency.sales_quote_versions for insert to app_prospecting with check (status = 'draft');
create policy prospecting_update on agency.sales_quote_versions for update to app_prospecting using (status = 'draft') with check (status in ('draft', 'superseded'));

grant insert, update, delete on agency.sales_quote_lines to app_prospecting;
create policy prospecting_write on agency.sales_quote_lines for all to app_prospecting
  using (exists (select 1 from agency.sales_quote_versions v where v.id = version_id and v.status = 'draft'))
  with check (exists (select 1 from agency.sales_quote_versions v where v.id = version_id and v.status = 'draft'));

grant insert on agency.sales_negotiation_notes to app_prospecting;
create policy prospecting_insert on agency.sales_negotiation_notes for insert to app_prospecting with check (kind = 'agent_note');

grant insert on agency.sales_blockers to app_prospecting;
create policy prospecting_insert on agency.sales_blockers for insert to app_prospecting with check (status = 'open');

grant insert, update on agency.sales_handoffs to app_prospecting;
create policy prospecting_insert on agency.sales_handoffs for insert to app_prospecting with check (status = 'draft');
create policy prospecting_update on agency.sales_handoffs for update to app_prospecting using (status = 'draft') with check (status in ('draft', 'superseded'));
