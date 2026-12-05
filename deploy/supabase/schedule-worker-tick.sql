-- Planification GRATUITE du worker : pg_cron (Supabase) appelle toutes les 5 minutes la route /api/worker/tick de l'application sur Vercel.
-- NE PAS EXÉCUTER sans autorisation explicite : ce n'est pas une migration (hors supabase/migrations, non suivi par le registre).
-- Aucun secret dans ce fichier : les valeurs entre chevrons se saisissent dans le tableau de bord Supabase (SQL Editor), jamais dans git ni dans une conversation.

-- 1. Extensions (gratuites, disponibles sur le projet) ; le coffre Vault est déjà installé.
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- 2. Secrets dans Vault (chiffrés) : l'en-tête HTTP Basic de l'application (base64 de « utilisateur:mot de passe »)
--    et, si la protection Vercel Authentication est active sur le déploiement, le secret de contournement pour automatisation.
-- select vault.create_secret('<base64 de utilisateur:mot-de-passe>', 'webai_tick_basic');
-- select vault.create_secret('<secret de contournement Vercel>',     'webai_tick_bypass');

-- 3. Planification : toutes les 5 minutes (la route rend la main aussitôt si la file est vide).
select cron.schedule(
  'webai-worker-tick',
  '*/5 * * * *',
  $job$
  select net.http_post(
    url     := 'https://webai-git-deployment-vercel-production-ai-web9.vercel.app/api/worker/tick',
    headers := jsonb_build_object(
      'content-type', 'application/json',
      'authorization', 'Basic ' || (select decrypted_secret from vault.decrypted_secrets where name = 'webai_tick_basic'),
      'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'webai_tick_bypass')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 290000
  );
  $job$
);

-- Surveillance (lecture seule) :
--   select jobid, jobname, schedule, active from cron.job;
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 10;
--   select status_code, left(content::text, 200) from net._http_response order by created desc limit 10;
-- Arrêt : select cron.unschedule('webai-worker-tick');
