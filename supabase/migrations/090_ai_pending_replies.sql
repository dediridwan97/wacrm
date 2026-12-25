-- 090_ai_pending_replies.sql — antrean retry balasan AI saat provider
-- down (429/5xx/timeout): pesan jamaah tidak hilang, dibalas otomatis
-- setelah provider pulih lewat cron. Idempotent.

CREATE TABLE IF NOT EXISTS ai_pending_replies (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id    uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  contact_id         uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  config_owner_user_id uuid,
  inbound_message_id text,
  inbound_text       text,
  attempts           int NOT NULL DEFAULT 0,
  next_retry_at      timestamptz NOT NULL DEFAULT now(),
  status             text NOT NULL DEFAULT 'pending',
  last_error         text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

DO $$ BEGIN
  ALTER TABLE ai_pending_replies
    ADD CONSTRAINT ai_pending_replies_status_check
    CHECK (status IN ('pending', 'processing', 'done', 'skipped', 'failed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Dedupe: satu antrean aktif per pesan masuk yang sama.
CREATE UNIQUE INDEX IF NOT EXISTS ai_pending_replies_dedupe_idx
  ON ai_pending_replies (conversation_id, inbound_message_id)
  WHERE inbound_message_id IS NOT NULL AND status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS ai_pending_replies_due_idx
  ON ai_pending_replies (status, next_retry_at);

ALTER TABLE ai_pending_replies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_pending_replies_select ON ai_pending_replies;
CREATE POLICY ai_pending_replies_select ON ai_pending_replies FOR SELECT
  USING (is_account_member(account_id));
-- Tulis hanya service role (webhook/cron), tanpa policy insert/update.
