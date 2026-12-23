-- ============================================================
-- 077_meta_muse_provider.sql — Meta Muse (Meta Model API) preset
--
-- 'meta_muse' is an OpenAI-compatible preset pinned to
-- https://api.meta.ai/v1 in app code; base_url stays NULL.
-- ============================================================

ALTER TABLE ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_provider_check;

ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'openai_compatible', 'meta_muse'));

ALTER TABLE ai_usage_log
  DROP CONSTRAINT IF EXISTS ai_usage_log_provider_check;

ALTER TABLE ai_usage_log
  ADD CONSTRAINT ai_usage_log_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'openai_compatible', 'meta_muse'));
