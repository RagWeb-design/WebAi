-- Planification GRATUITE du worker : pg_cron (Supabase) appelle toutes les 5 minutes la route POST /api/worker/tick de l'application sur Vercel.
-- NE PAS EXÉCUTER sans autorisation explicite : ce n'est pas une migration (hors supabase/migrations, non suivi par le registre).
-- Aucun secret dans ce fichier : les valeurs entre chevrons se saisissent dans le SQL Editor de Supabase, jamais dans git.
--
-- Authentification : signature HMAC-SHA256 horodatée avec un secret TECHNIQUE dédié (WORKER_TICK_SECRET côté Vercel, 'webai_tick_secret' dans Vault).
-- Ce n'est PAS le mot de passe d'accès de l'application. La signature couvre horodatage + méthode + chemin (fenêtre de 120 s, anti-rejeu) :
-- elle n'ouvre que cette route. Vérifié : pgcrypto (extensions.hmac) calcule exactement la même signature que le code de l'application.

-- 1. Extensions (gratuites, disponibles sur le projet). Le coffre Vault et pgcrypto sont déjà installés.
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 2. Secrets dans Vault (chiffrés). Le secret du tick : au moins 32 caractères aléatoires, identique à WORKER_TICK_SECRET sur Vercel.
-- select vault.create_secret('<secret technique de 64 caractères hexadécimaux>', 'webai_tick_secret');
-- Si la protection « Vercel Authentication » est active sur le déploiement : secret de contournement pour automatisation (gratuit).
-- select vault.create_secret('<secret de contournement Vercel>', 'webai_tick_bypass');

-- 3. Planification : toutes les 5 minutes (la route rend la main aussitôt si la file est vide).
select cron.schedule(
  'webai-worker-tick',
  '*/5 * * * *',
  $job$
  with s as (select decrypted_secret as secret from vault.decrypted_secrets where name = 'webai_tick_secret'),
       t as (select floor(extract(epoch from now()))::bigint::text as ts)
  select net.http_post(
    url     := 'https://webai-git-deployment-vercel-production-ai-web9.vercel.app/api/worker/tick',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'x-tick-timestamp', t.ts,
      'x-tick-signature', encode(extensions.hmac(t.ts || '.POST./api/worker/tick', s.secret, 'sha256'), 'hex'),
      'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'webai_tick_bypass')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 290000
  )
  from s, t;
  $job$
);

-- Surveillance (lecture seule) :
--   select jobid, jobname, schedule, active from cron.job;
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
--   select status_code, left(content::text, 200) from net._http_response order by created desc limit 10;
-- Arrêt : select cron.unschedule('webai-worker-tick');
-- Droits à contrôler après activation des extensions : aucun rôle applicatif (app_web, app_prospecting, app_admin, app_production, anon,
-- authenticated) ne doit pouvoir lire vault.decrypted_secrets, cron.job ni appeler net.http_post.
