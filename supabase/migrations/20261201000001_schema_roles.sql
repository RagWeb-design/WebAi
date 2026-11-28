-- AI Web Agency Agent · migration 1/7 : schéma isolé, rôles applicatifs, assistants.
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite : voir docs/SETUP.md.
--
-- Choix :
--  * Tout vit dans le schéma `agency`, absent des schémas exposés par l'API Data de Supabase :
--    aucune table n'est joignable depuis un navigateur via PostgREST.
--  * Trois rôles applicatifs, créés NOLOGIN. Le mot de passe et LOGIN sont ajoutés hors migration
--    (jamais de secret dans git). Ils portent la séparation prospection / production / humain.
--  * Compatible PostgreSQL 15+ (versions utilisées par Supabase).

create schema if not exists agency;
revoke all on schema agency from public;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'app_prospecting') then
    create role app_prospecting nologin; -- runner A : prospection (P1) et préparation locale (P2)
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_production') then
    create role app_production nologin;  -- runner B : production (P3), seulement après acompte
  end if;
  if not exists (select 1 from pg_roles where rolname = 'app_admin') then
    create role app_admin nologin;       -- tableau de bord (actions humaines)
  end if;
end
$$;

grant usage on schema agency to app_prospecting, app_production, app_admin;

-- Humains autorisés à confirmer acceptations, paiements et envois.
create table agency.admins (
  user_id    uuid primary key,            -- identifiant de l'utilisateur Supabase Auth
  created_at timestamptz not null default now()
);

-- Un « humain » est : la connexion du tableau de bord (rôle app_admin) ET un utilisateur
-- déclaré dans agency.admins, annoncé par le serveur du tableau de bord après vérification
-- de sa session. Aucun autre rôle ne peut se faire passer pour un humain.
create function agency.is_admin() returns boolean
language sql stable
as $$
  select current_user = 'app_admin'
     and exists (
       select 1 from agency.admins a
       where a.user_id = nullif(current_setting('app.admin_user_id', true), '')::uuid
     )
$$;

create function agency.touch_updated_at() returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end
$$;
