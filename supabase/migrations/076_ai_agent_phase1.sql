-- 076_ai_agent_phase1.sql — AI Agent CS/Sales foundation (ChatbotX-style gaps)
-- Product-knowledge metadata + validity, CS/Sales personas, persistent lead
-- intelligence on conversations, and an idempotency guard for AI-created deals.
-- Idempotent / backward compatible: all new columns have safe defaults.

ALTER TABLE ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS valid_from timestamptz,
  ADD COLUMN IF NOT EXISTS valid_until timestamptz,
  ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS source_name text;

DO $$ BEGIN
  ALTER TABLE ai_knowledge_documents
    ADD CONSTRAINT ai_knowledge_documents_category_check
    CHECK (category IN ('product','faq','policy','general'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Drop-then-add so re-running after the pdf/website values were added
-- widens an earlier ('manual','file') constraint instead of keeping it.
ALTER TABLE ai_knowledge_documents
  DROP CONSTRAINT IF EXISTS ai_knowledge_documents_source_type_check;
ALTER TABLE ai_knowledge_documents
  ADD CONSTRAINT ai_knowledge_documents_source_type_check
  CHECK (source_type IN ('manual','file','pdf','website'));

DO $$ BEGIN
  ALTER TABLE ai_knowledge_documents
    ADD CONSTRAINT ai_knowledge_documents_validity_check
    CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_until > valid_from);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS ai_knowledge_documents_active_idx
  ON ai_knowledge_documents (account_id, is_active, category);

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS cs_system_prompt text,
  ADD COLUMN IF NOT EXISTS sales_system_prompt text,
  ADD COLUMN IF NOT EXISTS lead_intelligence_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ai_deal_threshold integer NOT NULL DEFAULT 70;

DO $$ BEGIN
  ALTER TABLE ai_configs
    ADD CONSTRAINT ai_configs_ai_deal_threshold_check
    CHECK (ai_deal_threshold BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_persona text,
  ADD COLUMN IF NOT EXISTS ai_intent text,
  ADD COLUMN IF NOT EXISTS ai_lead_score integer,
  ADD COLUMN IF NOT EXISTS ai_lead_summary text,
  ADD COLUMN IF NOT EXISTS ai_qualification jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS ai_next_action text,
  ADD COLUMN IF NOT EXISTS ai_handoff_reason text,
  ADD COLUMN IF NOT EXISTS ai_last_analyzed_at timestamptz;

DO $$ BEGIN
  ALTER TABLE conversations
    ADD CONSTRAINT conversations_ai_persona_check
    CHECK (ai_persona IS NULL OR ai_persona IN ('cs','sales'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE conversations
    ADD CONSTRAINT conversations_ai_lead_score_check
    CHECK (ai_lead_score IS NULL OR ai_lead_score BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS conversations_ai_lead_idx
  ON conversations (account_id, ai_lead_score DESC NULLS LAST);

ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS ai_managed boolean NOT NULL DEFAULT false;

-- One open AI-managed deal per conversation. Partial + ai_managed-only, so
-- pre-existing manually/automation-created deals can never block migration.
CREATE UNIQUE INDEX IF NOT EXISTS deals_ai_managed_open_conversation_uidx
  ON deals (account_id, conversation_id)
  WHERE ai_managed AND status = 'open' AND conversation_id IS NOT NULL;

-- Retrieval RPCs: only active, currently-valid documents; return source
-- metadata so prompts can cite title/category. Return type changes, so drop.
DROP FUNCTION IF EXISTS public.match_ai_knowledge_fts(uuid, text, integer);
CREATE FUNCTION public.match_ai_knowledge_fts(
  p_account_id uuid, p_query text, p_match_count integer
)
RETURNS TABLE (id uuid, content text, rank real, title text, category text, source_name text) AS $$
  SELECT c.id, c.content,
         ts_rank(c.fts, plainto_tsquery('simple', p_query)) AS rank,
         d.title, d.category, d.source_name
  FROM ai_knowledge_chunks c
  JOIN ai_knowledge_documents d ON d.id = c.document_id
  WHERE c.account_id = p_account_id
    AND d.account_id = p_account_id
    AND d.is_active
    AND (d.valid_from IS NULL OR d.valid_from <= now())
    AND (d.valid_until IS NULL OR d.valid_until > now())
    AND c.fts @@ plainto_tsquery('simple', p_query)
  ORDER BY rank DESC
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

DROP FUNCTION IF EXISTS public.match_ai_knowledge_semantic(uuid, text, integer);
CREATE FUNCTION public.match_ai_knowledge_semantic(
  p_account_id uuid, p_query_embedding text, p_match_count integer
)
RETURNS TABLE (id uuid, content text, distance real, title text, category text, source_name text) AS $$
  SELECT c.id, c.content,
         (c.embedding <=> p_query_embedding::vector(1536)) AS distance,
         d.title, d.category, d.source_name
  FROM ai_knowledge_chunks c
  JOIN ai_knowledge_documents d ON d.id = c.document_id
  WHERE c.account_id = p_account_id
    AND d.account_id = p_account_id
    AND d.is_active
    AND (d.valid_from IS NULL OR d.valid_from <= now())
    AND (d.valid_until IS NULL OR d.valid_until > now())
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> p_query_embedding::vector(1536)
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

REVOKE ALL ON FUNCTION public.match_ai_knowledge_fts(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_fts(uuid, text, integer) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.match_ai_knowledge_semantic(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_semantic(uuid, text, integer) TO authenticated, service_role;

ALTER TABLE ai_usage_log DROP CONSTRAINT IF EXISTS ai_usage_log_mode_check;
ALTER TABLE ai_usage_log ADD CONSTRAINT ai_usage_log_mode_check
  CHECK (mode IN ('auto_reply','draft','lead_analysis'));
