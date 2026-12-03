-- Migration 12/12 : Outreach (agent 6 du registre, phase 8).
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite.
--
-- AUCUN message n'est envoyé par la plateforme, AUCUN compte externe n'est connecté : cette migration ne porte que la PRÉPARATION des
-- communications et leur validation humaine. « Envoyé manuellement » est une déclaration d'un humain qui a envoyé le message lui-même, ailleurs.
-- Principes portés par la base (le code seul n'est jamais la dernière ligne de défense) :
--  * un message naît « en attente de validation », écrit par l'agent ; valider, rejeter, éditer et déclarer « envoyé » sont des actes HUMAINS ;
--  * une validation est liée à l'empreinte EXACTE du texte : toute modification invalide la validation ;
--  * aucun message (brouillon, validation, envoi) pour un prospect de la liste de suppression, exclu, ayant demandé à ne plus être contacté ou ayant
--    refusé (sauf UNE réponse de courtoisie à un refus) ; une coordonnée désinscrite n'est jamais ciblée ;
--  * une relance suppose un premier message réellement envoyé (par un humain), respecte le nombre maximal de relances et s'annule d'elle-même
--    dès qu'une réponse, un refus, une opposition ou une conversion est enregistré ;
--  * historiques (révisions, validations, communications, journal d'audit) en AJOUT SEUL ;
--  * aucun accès pour le rôle de production ; aucun paiement, déploiement ni message de l'ancienne table `agency.messages` n'est touché.

create function agency.hash_text(_v text) returns text
language sql immutable
as $$
  select encode(sha256(convert_to(_v, 'UTF8')), 'hex')
$$;

-- ---------- Canaux : catalogue et règles ----------
create table agency.outreach_channels (
  channel           text primary key check (channel in ('whatsapp', 'email', 'sms', 'custom')),
  label             text not null,
  max_chars         integer not null check (max_chars between 100 and 20000),
  requires_subject  boolean not null default false,
  contact_channels  text[] not null default '{}',             -- types de coordonnées utilisables (agency.contacts.channel)
  enabled           boolean not null default true,
  account_connected boolean not null default false check (account_connected = false)   -- AUCUN compte externe connecté, jamais
);
insert into agency.outreach_channels (channel, label, max_chars, requires_subject, contact_channels) values
  ('whatsapp', 'WhatsApp', 1000, false, array['whatsapp', 'phone']),
  ('email', 'E-mail', 4000, true, array['email']),
  ('sms', 'SMS', 320, false, array['phone']),
  ('custom', 'Message commercial personnalisé', 6000, false, array[]::text[]);

-- ---------- Campagnes d'approche (distinctes des campagnes de prospection) ----------
create table agency.outreach_campaigns (
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null unique check (length(btrim(name)) > 0),
  language             char(2) not null default 'fr',
  followup_delays_days integer[] not null default array[3, 7, 14]
    check (cardinality(followup_delays_days) between 1 and 5 and 1 <= all (followup_delays_days) and 90 >= all (followup_delays_days)),
  max_followups        smallint not null default 3 check (max_followups between 0 and 5),
  status               text not null default 'active' check (status in ('active', 'paused', 'archived')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create trigger outreach_campaigns_touch before update on agency.outreach_campaigns
  for each row execute function agency.touch_updated_at();
insert into agency.outreach_campaigns (name) values ('Approche par défaut');

-- ---------- Statut d'approche d'un prospect ----------
create table agency.outreach_prospects (
  business_id        uuid primary key references agency.businesses(id) on delete cascade,
  campaign_id        uuid not null references agency.outreach_campaigns(id) on delete restrict,
  status             text not null default 'new' check (status in (
    'new', 'message_prepared', 'awaiting_validation', 'validated', 'sent_manually', 'reply_received', 'interested', 'to_follow_up', 'refused', 'do_not_contact', 'converted')),
  previous_status    text,
  status_changed_at  timestamptz not null default now(),
  status_changed_by  uuid,                                   -- humain, le cas échéant
  last_sent_at       timestamptz,
  last_inbound_at    timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index outreach_prospects_campaign_idx on agency.outreach_prospects (campaign_id);
create index outreach_prospects_status_idx on agency.outreach_prospects (status);
create trigger outreach_prospects_touch before update on agency.outreach_prospects
  for each row execute function agency.touch_updated_at();

-- Matrice des transitions (miroir de src/agents/outreach/rules.ts, comparée par les tests). `_human` = agency.is_admin().
create function agency.outreach_transition_allowed(_from text, _to text, _human boolean) returns boolean
language plpgsql immutable
as $$
declare
  human_only text[] := array['validated', 'sent_manually', 'reply_received', 'interested', 'refused', 'do_not_contact', 'converted'];
begin
  if _from = _to then return false; end if;
  if _from in ('do_not_contact', 'converted') then return false; end if;
  if _to = any (human_only) and not _human then return false; end if;
  -- refus ou opposition : décision humaine, possible depuis tout état non final
  if _to in ('refused', 'do_not_contact') then return true; end if;
  case _from
    when 'new' then return _to in ('message_prepared', 'awaiting_validation');
    when 'message_prepared' then return _to in ('awaiting_validation', 'new');
    when 'awaiting_validation' then return _to in ('validated', 'new', 'message_prepared');
    when 'validated' then return _to in ('sent_manually', 'awaiting_validation', 'new');
    when 'sent_manually' then return _to in ('reply_received', 'to_follow_up', 'interested', 'converted');
    when 'to_follow_up' then return _to in ('awaiting_validation', 'message_prepared', 'reply_received', 'interested', 'converted');
    when 'reply_received' then return _to in ('interested', 'converted', 'to_follow_up', 'awaiting_validation');
    when 'interested' then return _to in ('converted', 'awaiting_validation', 'to_follow_up', 'reply_received');
    when 'refused' then return _to in ('interested', 'reply_received');
    else return false;
  end case;
end
$$;

-- ---------- Relances ----------
create table agency.outreach_followups (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references agency.businesses(id) on delete cascade,
  campaign_id       uuid not null references agency.outreach_campaigns(id) on delete restrict,
  sequence_no       smallint not null check (sequence_no between 1 and 5),
  based_on_message  uuid,                                    -- le message réellement envoyé qui motive la relance (clé étrangère ajoutée plus bas)
  due_at            timestamptz not null,
  status            text not null default 'scheduled' check (status in ('scheduled', 'proposed', 'drafted', 'done', 'cancelled')),
  message_id        uuid,                                    -- brouillon de relance préparé (clé étrangère ajoutée plus bas)
  cancel_reason     text check (cancel_reason is null or length(cancel_reason) <= 1000),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (business_id, sequence_no),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index outreach_followups_campaign_idx on agency.outreach_followups (campaign_id);
create index outreach_followups_based_idx on agency.outreach_followups (based_on_message);
create index outreach_followups_message_idx on agency.outreach_followups (message_id);
create index outreach_followups_due_idx on agency.outreach_followups (due_at) where status in ('scheduled', 'proposed');
create trigger outreach_followups_touch before update on agency.outreach_followups
  for each row execute function agency.touch_updated_at();

-- ---------- Messages préparés (et leurs variantes) ----------
create table agency.outreach_messages (
  id                   uuid primary key default gen_random_uuid(),
  business_id          uuid not null references agency.businesses(id) on delete cascade,
  campaign_id          uuid not null references agency.outreach_campaigns(id) on delete restrict,
  channel              text not null references agency.outreach_channels(channel),
  kind                 text not null check (kind in ('first_approach', 'demo_presentation', 'follow_up', 'info_reply', 'refusal_reply')),
  variant              text not null check (variant in ('short', 'professional', 'detailed')),
  variant_group        uuid not null,                        -- variantes générées ensemble pour un même objectif
  followup_id          uuid references agency.outreach_followups(id) on delete set null,
  recipient_kind       text not null default 'none' check (recipient_kind in ('contact', 'business_phone', 'none')),
  recipient_contact_id uuid references agency.contacts(id) on delete set null,
  subject              text check (subject is null or length(subject) <= 200),
  body                 text not null check (length(btrim(body)) > 0 and length(body) <= 20000),
  body_hash            char(64) not null check (body_hash ~ '^[0-9a-f]{64}$'),
  language             char(2) not null default 'fr',
  status               text not null default 'pending_validation' check (status in ('pending_validation', 'validated', 'rejected', 'sent_manually', 'superseded')),
  grounding            jsonb not null check (jsonb_typeof(grounding) = 'object'),   -- faits, constats, démonstration : d'où vient chaque affirmation
  checks               jsonb not null check (jsonb_typeof(checks) = 'object'),      -- rapport des règles de validation
  generator_version    text not null,
  source_hash          char(64) not null check (source_hash ~ '^[0-9a-f]{64}$'),    -- empreinte des entrées : mêmes entrées = même brouillon (idempotence)
  job_id               uuid,
  edited_by_human      boolean not null default false,
  review_note          text check (review_note is null or length(review_note) <= 1000),
  validated_by         uuid,
  validated_at         timestamptz,
  validated_body_hash  char(64),
  rejected_by          uuid,
  rejected_at          timestamptz,
  sent_by              uuid,
  sent_at              timestamptz,
  sent_note            text check (sent_note is null or length(sent_note) <= 1000),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check ((channel = 'email') = (subject is not null)),
  check ((status = 'validated') = (validated_at is not null and validated_by is not null and validated_body_hash is not null)
         or status in ('sent_manually', 'superseded', 'rejected')),
  check (status <> 'rejected' or (rejected_by is not null and rejected_at is not null)),
  check (status <> 'sent_manually' or (sent_by is not null and sent_at is not null and validated_by is not null and validated_body_hash is not null))
);
create index outreach_messages_business_idx on agency.outreach_messages (business_id, created_at desc);
create index outreach_messages_campaign_idx on agency.outreach_messages (campaign_id);
create index outreach_messages_channel_idx on agency.outreach_messages (channel);
create index outreach_messages_followup_idx on agency.outreach_messages (followup_id);
create index outreach_messages_contact_idx on agency.outreach_messages (recipient_contact_id);
create index outreach_messages_status_idx on agency.outreach_messages (status);
-- Idempotence : mêmes entrées (prospect, canal, objet, variante, empreinte) = un seul brouillon actif ou traité.
create unique index outreach_messages_source_idx on agency.outreach_messages (business_id, channel, kind, variant, source_hash);
create trigger outreach_messages_touch before update on agency.outreach_messages
  for each row execute function agency.touch_updated_at();

alter table agency.outreach_followups add constraint outreach_followups_based_fk foreign key (based_on_message) references agency.outreach_messages(id) on delete set null;
alter table agency.outreach_followups add constraint outreach_followups_message_fk foreign key (message_id) references agency.outreach_messages(id) on delete set null;

-- ---------- Historiques en ajout seul ----------
create table agency.outreach_message_revisions (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references agency.outreach_messages(id) on delete cascade,
  revision    integer not null check (revision >= 1),
  subject     text,
  body        text not null,
  body_hash   char(64) not null,
  author_kind text not null check (author_kind in ('agent', 'human')),
  author_id   uuid,
  created_at  timestamptz not null default now(),
  unique (message_id, revision),
  check ((author_kind = 'human') = (author_id is not null))
);

create table agency.outreach_validations (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references agency.outreach_messages(id) on delete cascade,
  decision    text not null check (decision in ('validated', 'rejected')),
  decided_by  uuid not null,
  decided_at  timestamptz not null default now(),
  note        text,
  body_hash   char(64) not null,                             -- l'empreinte du texte exact qui a été validé ou rejeté
  checks      jsonb not null
);
create index outreach_validations_message_idx on agency.outreach_validations (message_id, decided_at);

create table agency.outreach_communications (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references agency.businesses(id) on delete cascade,
  message_id  uuid references agency.outreach_messages(id) on delete set null,
  direction   text not null check (direction in ('outbound', 'inbound')),
  channel     text not null references agency.outreach_channels(channel),
  summary     text not null check (length(btrim(summary)) > 0 and length(summary) <= 4000),   -- texte envoyé, ou réponse reçue saisie par l'humain
  occurred_at timestamptz not null default now(),
  recorded_by uuid,
  created_at  timestamptz not null default now()
);
create index outreach_communications_business_idx on agency.outreach_communications (business_id, occurred_at desc);
create index outreach_communications_message_idx on agency.outreach_communications (message_id);
create index outreach_communications_channel_idx on agency.outreach_communications (channel);

create table agency.outreach_audit (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid references agency.businesses(id) on delete cascade,
  message_id  uuid references agency.outreach_messages(id) on delete cascade,
  followup_id uuid references agency.outreach_followups(id) on delete cascade,
  actor_kind  text not null check (actor_kind in ('human', 'agent', 'system')),
  actor_id    uuid,
  action      text not null check (length(action) between 1 and 80),
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  check ((actor_kind = 'human') = (actor_id is not null))
);
create index outreach_audit_business_idx on agency.outreach_audit (business_id, created_at, id);
create index outreach_audit_message_idx on agency.outreach_audit (message_id);
create index outreach_audit_followup_idx on agency.outreach_audit (followup_id);

create function agency.outreach_append_only() returns trigger
language plpgsql
as $$
begin
  raise exception 'Cet historique est en ajout seul.' using errcode = 'insufficient_privilege';
end
$$;
create trigger outreach_message_revisions_no_update before update on agency.outreach_message_revisions for each row execute function agency.outreach_append_only();
create trigger outreach_validations_no_update before update on agency.outreach_validations for each row execute function agency.outreach_append_only();
create trigger outreach_communications_no_update before update on agency.outreach_communications for each row execute function agency.outreach_append_only();
create trigger outreach_audit_no_update before update on agency.outreach_audit for each row execute function agency.outreach_append_only();

-- ---------- Qui peut-on contacter ? ----------
-- Renvoie le motif du blocage, ou NULL si un message de cet objet peut exister pour ce prospect.
create function agency.outreach_contact_blocked(_business uuid, _kind text) returns text
language plpgsql stable
as $$
declare
  b_status text;
  o_status text;
  max_f smallint;
begin
  select status into b_status from agency.businesses where id = _business;
  if b_status is null then return 'unknown_prospect'; end if;
  if agency.is_suppressed(_business) then return 'suppressed'; end if;
  if b_status = 'excluded' then return 'excluded'; end if;
  select p.status, c.max_followups into o_status, max_f
    from agency.outreach_prospects p join agency.outreach_campaigns c on c.id = p.campaign_id where p.business_id = _business;
  -- sans fiche d'approche encore : la campagne active par défaut fixe le maximum
  if max_f is null then
    select max_followups into max_f from agency.outreach_campaigns where status = 'active' order by created_at limit 1;
  end if;
  if o_status = 'do_not_contact' then return 'do_not_contact'; end if;
  if o_status = 'converted' then return 'converted'; end if;
  if _kind = 'refusal_reply' then
    if coalesce(o_status, '') <> 'refused' then return 'no_refusal_to_answer'; end if;
    if exists (select 1 from agency.outreach_messages where business_id = _business and kind = 'refusal_reply' and status = 'sent_manually') then return 'refusal_reply_already_sent'; end if;
    return null;
  end if;
  if o_status = 'refused' or b_status = 'refused' then return 'refused'; end if;
  if _kind = 'follow_up' then
    if not exists (select 1 from agency.outreach_messages where business_id = _business and status = 'sent_manually' and kind in ('first_approach', 'demo_presentation', 'follow_up')) then
      return 'no_prior_contact';
    end if;
    if (select count(*) from agency.outreach_messages where business_id = _business and kind = 'follow_up' and status = 'sent_manually') >= coalesce(max_f, 0) then
      return 'max_followups_reached';
    end if;
  end if;
  return null;
end
$$;

-- ---------- Garde des messages ----------
create function agency.outreach_messages_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  human boolean := agency.is_admin();
  ch record;
  blocked text;
  opted timestamptz;
begin
  if tg_op = 'INSERT' then
    select * into ch from agency.outreach_channels where channel = new.channel;
    if not ch.enabled then raise exception 'Canal désactivé : %.', new.channel using errcode = 'check_violation'; end if;
    if new.status <> 'pending_validation' then
      raise exception 'Un message naît « en attente de validation ».' using errcode = 'insufficient_privilege';
    end if;
    blocked := agency.outreach_contact_blocked(new.business_id, new.kind);
    if blocked is not null then
      raise exception 'Aucun message possible pour ce prospect (motif : %).', blocked using errcode = 'insufficient_privilege';
    end if;
    if new.recipient_contact_id is not null then
      select opted_out_at into opted from agency.contacts where id = new.recipient_contact_id;
      if opted is not null then raise exception 'Cette coordonnée s''est désinscrite : aucun message.' using errcode = 'insufficient_privilege'; end if;
    end if;
    if length(new.body) > ch.max_chars then raise exception 'Message trop long pour le canal % (% > %).', new.channel, length(new.body), ch.max_chars using errcode = 'check_violation'; end if;
    if coalesce(new.checks ->> 'ok', '') <> 'true' then raise exception 'Un brouillon ne peut être enregistré que si les règles de validation sont satisfaites.' using errcode = 'check_violation'; end if;
    new.body_hash := agency.hash_text(coalesce(new.subject, '') || E'\n' || new.body);
    new.edited_by_human := false;
    return new;
  end if;

  -- mise à jour : le contenu généré est figé
  if (new.business_id, new.campaign_id, new.channel, new.kind, new.variant, new.variant_group, new.recipient_kind, new.recipient_contact_id, new.grounding,
      new.generator_version, new.source_hash, new.job_id, new.language, new.created_at)
     is distinct from
     (old.business_id, old.campaign_id, old.channel, old.kind, old.variant, old.variant_group, old.recipient_kind, old.recipient_contact_id, old.grounding,
      old.generator_version, old.source_hash, old.job_id, old.language, old.created_at) then
    raise exception 'Le contenu généré d''un message est immuable : seule une modification humaine du texte est possible.' using errcode = 'insufficient_privilege';
  end if;
  if old.status in ('sent_manually', 'superseded') then
    raise exception 'Un message envoyé ou remplacé ne change plus.' using errcode = 'insufficient_privilege';
  end if;

  -- modification du texte : humain seulement ; elle invalide toute validation et remet le message en attente
  if (new.subject, new.body) is distinct from (old.subject, old.body) then
    if not human then raise exception 'Seul un humain peut modifier le texte d''un message.' using errcode = 'insufficient_privilege'; end if;
    if old.status not in ('pending_validation', 'validated', 'rejected') then raise exception 'Ce message ne peut plus être modifié.' using errcode = 'insufficient_privilege'; end if;
    new.body_hash := agency.hash_text(coalesce(new.subject, '') || E'\n' || new.body);
    new.status := 'pending_validation';
    new.edited_by_human := true;
    new.validated_by := null; new.validated_at := null; new.validated_body_hash := null; new.rejected_by := null; new.rejected_at := null;
  elsif new.body_hash is distinct from old.body_hash then
    raise exception 'L''empreinte du texte ne se modifie pas directement.' using errcode = 'insufficient_privilege';
  end if;

  if new.status is distinct from old.status and not ((new.subject, new.body) is distinct from (old.subject, old.body)) then
    if new.status = 'validated' then
      if old.status <> 'pending_validation' or not human or new.validated_by is distinct from admin_id then
        raise exception 'La validation est un acte humain, sur un message en attente.' using errcode = 'insufficient_privilege';
      end if;
      blocked := agency.outreach_contact_blocked(new.business_id, new.kind);
      if blocked is not null then raise exception 'Validation impossible pour ce prospect (motif : %).', blocked using errcode = 'insufficient_privilege'; end if;
      if coalesce(new.checks ->> 'ok', '') <> 'true' then raise exception 'Les règles de validation ne sont pas satisfaites.' using errcode = 'check_violation'; end if;
      if new.body ~ '\{\{' or coalesce(new.subject, '') ~ '\{\{' then raise exception 'Le message contient un emplacement non renseigné ({{…}}) : complétez-le avant validation.' using errcode = 'check_violation'; end if;
      new.validated_at := now();
      new.validated_body_hash := new.body_hash;
    elsif new.status = 'sent_manually' then
      if old.status <> 'validated' or not human or new.sent_by is distinct from admin_id then
        raise exception 'Seul un humain peut déclarer un message envoyé, et seulement s''il est validé.' using errcode = 'insufficient_privilege';
      end if;
      if new.validated_body_hash is distinct from new.body_hash then raise exception 'Le texte a changé depuis sa validation.' using errcode = 'insufficient_privilege'; end if;
      blocked := agency.outreach_contact_blocked(new.business_id, new.kind);
      if blocked is not null then raise exception 'Envoi impossible pour ce prospect (motif : %).', blocked using errcode = 'insufficient_privilege'; end if;
      new.sent_at := coalesce(new.sent_at, now());
    elsif new.status = 'rejected' then
      if not human or new.rejected_by is distinct from admin_id then raise exception 'Le rejet est un acte humain.' using errcode = 'insufficient_privilege'; end if;
      new.rejected_at := now();
    elsif new.status = 'superseded' then
      if old.status not in ('pending_validation', 'validated', 'rejected') then raise exception 'Transition interdite.' using errcode = 'insufficient_privilege'; end if;
    elsif new.status = 'pending_validation' then
      raise exception 'Transition interdite.' using errcode = 'insufficient_privilege';
    end if;
  elsif new.status = old.status and (new.validated_by, new.validated_at, new.validated_body_hash, new.rejected_by, new.rejected_at, new.sent_by, new.sent_at)
        is distinct from (old.validated_by, old.validated_at, old.validated_body_hash, old.rejected_by, old.rejected_at, old.sent_by, old.sent_at)
        and not ((new.subject, new.body) is distinct from (old.subject, old.body)) then
    raise exception 'Les champs de décision ne se modifient pas hors changement de statut.' using errcode = 'insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger outreach_messages_guard before insert or update on agency.outreach_messages
  for each row execute function agency.outreach_messages_guard();

-- Historiques automatiques (impossibles à contourner) : révision de texte, décision de validation, communication sortante, relance suivante.
create function agency.outreach_messages_after() returns trigger
language plpgsql
security definer
set search_path = agency, public
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
  rev integer;
  camp record;
  seq integer;
  delay integer;
begin
  if tg_op = 'INSERT' then
    insert into agency.outreach_message_revisions (message_id, revision, subject, body, body_hash, author_kind) values (new.id, 1, new.subject, new.body, new.body_hash, 'agent');
    return new;
  end if;
  if (new.subject, new.body) is distinct from (old.subject, old.body) then
    select coalesce(max(revision), 0) + 1 into rev from agency.outreach_message_revisions where message_id = new.id;
    insert into agency.outreach_message_revisions (message_id, revision, subject, body, body_hash, author_kind, author_id) values (new.id, rev, new.subject, new.body, new.body_hash, 'human', admin_id);
  end if;
  if new.status is distinct from old.status then
    if new.status = 'validated' then
      insert into agency.outreach_validations (message_id, decision, decided_by, note, body_hash, checks) values (new.id, 'validated', new.validated_by, new.review_note, new.body_hash, new.checks);
    elsif new.status = 'rejected' then
      insert into agency.outreach_validations (message_id, decision, decided_by, note, body_hash, checks) values (new.id, 'rejected', new.rejected_by, new.review_note, new.body_hash, new.checks);
    elsif new.status = 'sent_manually' then
      insert into agency.outreach_communications (business_id, message_id, direction, channel, summary, occurred_at, recorded_by)
        values (new.business_id, new.id, 'outbound', new.channel, left(coalesce(new.subject || E'\n\n', '') || new.body, 4000), new.sent_at, new.sent_by);
      -- relance suivante : seulement après un message de prospection réellement envoyé, selon les délais de la campagne
      if new.kind in ('first_approach', 'demo_presentation', 'follow_up') then
        select * into camp from agency.outreach_campaigns where id = new.campaign_id;
        -- numéro de la prochaine relance = relances déjà envoyées (celle-ci comprise, si c'en est une) + 1
        select count(*) + 1 into seq from agency.outreach_messages where business_id = new.business_id and kind = 'follow_up' and status = 'sent_manually';
        if seq <= camp.max_followups and seq <= cardinality(camp.followup_delays_days) and camp.status = 'active' then
          delay := camp.followup_delays_days[seq];
          insert into agency.outreach_followups (business_id, campaign_id, sequence_no, based_on_message, due_at)
            values (new.business_id, new.campaign_id, seq, new.id, new.sent_at + make_interval(days => delay))
            on conflict (business_id, sequence_no) do update set based_on_message = excluded.based_on_message, due_at = excluded.due_at, status = 'scheduled', cancel_reason = null, message_id = null
            where agency.outreach_followups.status in ('cancelled', 'scheduled');
        end if;
      end if;
      -- la relance qui vient d'être envoyée est terminée
      update agency.outreach_followups set status = 'done' where message_id = new.id and status = 'drafted';
    end if;
  end if;
  return new;
end
$$;
create trigger outreach_messages_after after insert or update on agency.outreach_messages
  for each row execute function agency.outreach_messages_after();

-- ---------- Garde du statut d'approche ----------
create function agency.outreach_prospects_guard() returns trigger
language plpgsql
as $$
declare
  admin_id uuid := nullif(current_setting('app.admin_user_id', true), '')::uuid;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'new' then raise exception 'Un prospect entre en approche au statut « new ».' using errcode = 'check_violation'; end if;
    return new;
  end if;
  if new.status is distinct from old.status then
    if not agency.outreach_transition_allowed(old.status, new.status, agency.is_admin()) then
      raise exception 'Transition d''approche interdite : % → % (acteur : %).', old.status, new.status, agency.actor_name() using errcode = 'check_violation';
    end if;
    if agency.is_admin() then new.status_changed_by := admin_id; else new.status_changed_by := null; end if;
    new.previous_status := old.status;
    new.status_changed_at := now();
    if new.status = 'sent_manually' then new.last_sent_at := now(); end if;
    if new.status = 'reply_received' then new.last_inbound_at := now(); end if;
  end if;
  return new;
end
$$;
create trigger outreach_prospects_guard before insert or update on agency.outreach_prospects
  for each row execute function agency.outreach_prospects_guard();

-- Un refus, une opposition, une conversion ou une réponse arrête les relances ; refus et opposition retirent aussi les brouillons de prospection.
create function agency.outreach_prospects_after() returns trigger
language plpgsql
security definer
set search_path = agency, public
as $$
begin
  if new.status is distinct from old.status then
    if new.status in ('refused', 'do_not_contact', 'converted', 'reply_received', 'interested') then
      update agency.outreach_followups set status = 'cancelled', cancel_reason = 'Statut du prospect : ' || new.status
        where business_id = new.business_id and status in ('scheduled', 'proposed', 'drafted');
      update agency.outreach_messages set status = 'superseded'
        where business_id = new.business_id and kind = 'follow_up' and status in ('pending_validation', 'validated', 'rejected');
    end if;
    if new.status in ('refused', 'do_not_contact', 'converted') then
      update agency.outreach_messages set status = 'superseded'
        where business_id = new.business_id and status in ('pending_validation', 'validated', 'rejected')
          and (kind in ('first_approach', 'demo_presentation', 'info_reply') or (new.status = 'do_not_contact'));
    end if;
  end if;
  return new;
end
$$;
create trigger outreach_prospects_after after update on agency.outreach_prospects
  for each row execute function agency.outreach_prospects_after();

-- ---------- Privilèges ----------
-- Prospection (l'agent) : lire tout ; écrire des brouillons « en attente » ; remplacer les siens ; proposer et préparer les relances ; consigner l'audit.
-- Tableau de bord : tout, sous identité humaine déclarée. Production : rien.
alter table agency.outreach_channels enable row level security;
alter table agency.outreach_campaigns enable row level security;
alter table agency.outreach_prospects enable row level security;
alter table agency.outreach_followups enable row level security;
alter table agency.outreach_messages enable row level security;
alter table agency.outreach_message_revisions enable row level security;
alter table agency.outreach_validations enable row level security;
alter table agency.outreach_communications enable row level security;
alter table agency.outreach_audit enable row level security;

do $$
declare t text;
begin
  for t in select unnest(array['outreach_channels', 'outreach_campaigns', 'outreach_prospects', 'outreach_followups', 'outreach_messages',
                              'outreach_message_revisions', 'outreach_validations', 'outreach_communications', 'outreach_audit']) loop
    execute format('grant select on agency.%I to app_prospecting', t);
    execute format('create policy prospecting_select on agency.%I for select to app_prospecting using (true)', t);
    execute format('grant select, insert, update on agency.%I to app_admin', t);
    execute format('create policy admin_all on agency.%I for all to app_admin using (agency.is_admin()) with check (agency.is_admin())', t);
    execute format('revoke all on agency.%I from public', t);
  end loop;
end
$$;
-- Les historiques n'ont ni mise à jour ni suppression pour personne (déclencheurs) ; aucun rôle n'a le droit de supprimer.
grant insert, update on agency.outreach_prospects to app_prospecting;
create policy prospecting_insert on agency.outreach_prospects for insert to app_prospecting with check (status = 'new');
create policy prospecting_update on agency.outreach_prospects for update to app_prospecting using (true) with check (status not in ('validated', 'sent_manually', 'reply_received', 'interested', 'refused', 'do_not_contact', 'converted'));
grant insert, update on agency.outreach_messages to app_prospecting;
create policy prospecting_insert on agency.outreach_messages for insert to app_prospecting with check (status = 'pending_validation');
create policy prospecting_update on agency.outreach_messages for update to app_prospecting using (status = 'pending_validation') with check (status in ('pending_validation', 'superseded'));
grant update on agency.outreach_followups to app_prospecting;
create policy prospecting_update on agency.outreach_followups for update to app_prospecting using (status in ('scheduled', 'proposed')) with check (status in ('proposed', 'drafted'));
grant insert on agency.outreach_audit to app_prospecting;
create policy prospecting_insert on agency.outreach_audit for insert to app_prospecting with check (actor_kind in ('agent', 'system'));
