-- 087_butuh_cs_handoff.sql — menu Butuh CS: antrean pengalihan AI ke
-- manusia + pengaturan pengalihannya.
-- Pengaturan menempel di ai_configs (satu baris per account);
-- state antrean menempel di conversations. Idempotent.

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS handoff_keywords text,
  ADD COLUMN IF NOT EXISTS handoff_answer_first boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS handoff_message text,
  ADD COLUMN IF NOT EXISTS handoff_pause_mode text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS handoff_notify_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS handoff_notify_number text,
  ADD COLUMN IF NOT EXISTS handoff_dashboard_url text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_configs_handoff_pause_mode_check'
  ) THEN
    ALTER TABLE ai_configs ADD CONSTRAINT ai_configs_handoff_pause_mode_check
      CHECK (handoff_pause_mode IN ('manual', '1h', '6h', '24h'));
  END IF;
END $$;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_handoff_at timestamptz,
  ADD COLUMN IF NOT EXISTS ai_handoff_taken_at timestamptz,
  ADD COLUMN IF NOT EXISTS ai_paused_until timestamptz,
  ADD COLUMN IF NOT EXISTS ai_handoff_notified_at timestamptz;

-- Antrean lama (sudah dialihkan sebelum migrasi ini) tetap muncul:
-- tandai waktu pengalihannya dari updated_at, belum diambil CS.
UPDATE conversations
SET ai_handoff_at = updated_at
WHERE ai_autoreply_disabled = true
  AND ai_handoff_summary IS NOT NULL
  AND ai_handoff_at IS NULL;

CREATE INDEX IF NOT EXISTS conversations_butuh_cs_idx
  ON conversations (account_id, ai_handoff_at)
  WHERE ai_autoreply_disabled = true AND ai_handoff_taken_at IS NULL;
