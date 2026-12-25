-- Media dedupe: package codes whose flyer/itinerary the AI already
-- sent in this conversation, so follow-up answers do not resend the
-- same flyer + PDF every time. A different package code still sends.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_sent_media_codes TEXT[] NOT NULL DEFAULT '{}';

-- Idempotent append (no duplicates), called after a successful send.
CREATE OR REPLACE FUNCTION append_ai_sent_media_code(
  p_conversation_id UUID,
  p_code TEXT
) RETURNS VOID
LANGUAGE sql
AS $$
  UPDATE conversations
  SET ai_sent_media_codes = CASE
        WHEN p_code = ANY(ai_sent_media_codes) THEN ai_sent_media_codes
        ELSE ai_sent_media_codes || p_code
      END
  WHERE id = p_conversation_id;
$$;
