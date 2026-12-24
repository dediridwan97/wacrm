-- Alert owner: AI handoff + lead hot notifications.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'ai_handoff', 'lead_hot'));
CREATE INDEX IF NOT EXISTS idx_notifications_dedupe
  ON notifications(account_id, type, conversation_id, user_id)
  WHERE read_at IS NULL;
