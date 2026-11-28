-- Migration 8/8 : résultats détaillés de l'audit de site web (agent 2, Website Auditor).
--
-- NE PAS APPLIQUER À DISTANCE sans approbation explicite.
--
-- On RÉUTILISE agency.audits (une ligne par audit, historique par prospect) et agency.scores (priorité commerciale)
-- au lieu de créer de nouvelles tables. Changements additifs uniquement :
--  * les colonnes existantes (http_status, https, perf_score, seo_score, tech, problems, rubric_version) gardent leur sens ;
--  * obsolescence_score devient nullable : « non évalué » n'est PAS une mauvaise note ;
--  * job_id unique : une tâche d'audit produit AU PLUS un audit (idempotence, reprise après panne) ;
--  * des contraintes empêchent les combinaisons incohérentes (ex. un site « NO_WEBSITE » avec une URL ou une note).
-- Les privilèges et la RLS de la migration 7 s'appliquent déjà (app_prospecting : lecture, écriture ; production : aucun accès).

alter table agency.audits
  alter column obsolescence_score drop not null,
  add column job_id           uuid,
  add column classification   text check (classification in ('EXCELLENT', 'GOOD', 'NEEDS_IMPROVEMENT', 'POOR', 'NO_WEBSITE', 'UNREACHABLE')),
  add column commercial_priority text check (commercial_priority in ('low', 'medium', 'high', 'very_high')),
  add column overall_score    smallint check (overall_score between 0 and 100),   -- NULL : non évaluable (jamais 0 par défaut)
  add column category_scores  jsonb not null default '{}'::jsonb,                 -- note, couverture et confiance par catégorie
  add column screenshots      jsonb not null default '[]'::jsonb,                 -- [{viewport, path, bytes}]
  add column confidence       text check (confidence in ('high', 'medium', 'low')),
  add column duration_ms      integer check (duration_ms >= 0);

-- Une tâche d'audit ne produit qu'un audit : rejouer une tâche après une panne ne crée aucun doublon.
create unique index audits_job_idx on agency.audits (job_id) where job_id is not null;
create index audits_priority_idx on agency.audits (commercial_priority, classification);

alter table agency.audits
  add constraint audits_score_consistency check (
    classification is null
    or (classification in ('NO_WEBSITE', 'UNREACHABLE') and overall_score is null)
    or (classification in ('EXCELLENT', 'GOOD', 'NEEDS_IMPROVEMENT', 'POOR') and overall_score is not null)
  ),
  add constraint audits_no_website_has_no_url check (classification is distinct from 'NO_WEBSITE' or url is null),
  add constraint audits_priority_required check (classification is null or commercial_priority is not null);
