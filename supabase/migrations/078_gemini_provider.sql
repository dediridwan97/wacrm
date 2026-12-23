-- ============================================================
-- 078_gemini_provider.sql — Google Gemini preset
--
-- 'gemini' is an OpenAI-compatible preset pinned to
-- https://generativelanguage.googleapis.com/v1beta/openai in
-- app code; base_url stays NULL.
-- ============================================================

ALTER TABLE ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_provider_check;

ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'openai_compatible', 'meta_muse', 'gemini'));

ALTER TABLE ai_usage_log
  DROP CONSTRAINT IF EXISTS ai_usage_log_provider_check;

ALTER TABLE ai_usage_log
  ADD CONSTRAINT ai_usage_log_provider_check
  CHECK (provider IN ('openai', 'anthropic', 'openai_compatible', 'meta_muse', 'gemini'));
