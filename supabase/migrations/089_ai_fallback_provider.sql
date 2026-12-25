-- ============================================================
-- 089_ai_fallback_provider.sql — Model cadangan AI
--
-- Optional second provider/model/key used automatically when the
-- primary provider errors (429 / 5xx / timeout / unreachable), so
-- customers still get a reply during provider maintenance.
-- fallback_api_key_encrypted holds AES-256-GCM ciphertext, same
-- scheme as ai_configs.api_key; it is never returned to clients.
-- ============================================================

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS fallback_provider TEXT,
  ADD COLUMN IF NOT EXISTS fallback_model TEXT,
  ADD COLUMN IF NOT EXISTS fallback_base_url TEXT,
  ADD COLUMN IF NOT EXISTS fallback_api_key_encrypted TEXT;

ALTER TABLE ai_configs
  DROP CONSTRAINT IF EXISTS ai_configs_fallback_provider_check;

ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_fallback_provider_check
  CHECK (
    fallback_provider IS NULL
    OR fallback_provider IN ('openai', 'anthropic', 'openai_compatible', 'meta_muse', 'gemini')
  );
