-- 088_laporan_ai_lead_hot.sql — lead hot langsung dialihkan ke manusia
-- (sekali per percakapan) + laporan pertanyaan yang tidak dipahami AI
-- untuk ditinjau dan dijadikan pengetahuan (menu Laporan AI).
-- Idempotent.

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_hot_handoff_at timestamptz;

CREATE TABLE IF NOT EXISTS ai_unanswered_reports (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id            uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id       uuid REFERENCES conversations(id) ON DELETE SET NULL,
  contact_id            uuid REFERENCES contacts(id) ON DELETE SET NULL,
  question              text NOT NULL,
  reason                text NOT NULL DEFAULT 'tidak_paham',
  status                text NOT NULL DEFAULT 'baru',
  answer                text,
  knowledge_document_id uuid REFERENCES ai_knowledge_documents(id) ON DELETE SET NULL,
  handled_by            uuid,
  handled_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

DO $$ BEGIN
  ALTER TABLE ai_unanswered_reports
    ADD CONSTRAINT ai_unanswered_reports_reason_check
    CHECK (reason IN ('tidak_paham', 'tanpa_pengetahuan', 'tanpa_jawaban'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE ai_unanswered_reports
    ADD CONSTRAINT ai_unanswered_reports_status_check
    CHECK (status IN ('baru', 'ditangani'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS ai_unanswered_reports_account_idx
  ON ai_unanswered_reports (account_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_unanswered_reports_conversation_idx
  ON ai_unanswered_reports (conversation_id, created_at DESC);

ALTER TABLE ai_unanswered_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_unanswered_reports_select ON ai_unanswered_reports;
CREATE POLICY ai_unanswered_reports_select ON ai_unanswered_reports FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS ai_unanswered_reports_insert ON ai_unanswered_reports;
CREATE POLICY ai_unanswered_reports_insert ON ai_unanswered_reports FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_unanswered_reports_update ON ai_unanswered_reports;
CREATE POLICY ai_unanswered_reports_update ON ai_unanswered_reports FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_unanswered_reports_delete ON ai_unanswered_reports;
CREATE POLICY ai_unanswered_reports_delete ON ai_unanswered_reports FOR DELETE
  USING (is_account_member(account_id, 'admin'));
