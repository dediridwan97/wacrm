-- 083_ai_catalog.sql — product catalog for AI auto-reply media.
-- Each item is a package the AI can send as flyer image + itinerary
-- PDF when its reply ends with [[KIRIM:<code>]]. Managed from
-- Agen AI > Penyiapan > Katalog Paket. Seeded per account on first
-- GET /api/ai/catalog (account id unknown here).
-- RLS mirrors ai_knowledge_documents: members read, admin+ write.
-- Idempotent — safe to run multiple times.

CREATE TABLE IF NOT EXISTS ai_catalog_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code          text NOT NULL,
  title         text NOT NULL,
  flyer_url     text,
  itinerary_url text,
  is_active     boolean NOT NULL DEFAULT true,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, code)
);

CREATE INDEX IF NOT EXISTS ai_catalog_items_account_idx
  ON ai_catalog_items (account_id, is_active, sort_order);

ALTER TABLE ai_catalog_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_catalog_items_select ON ai_catalog_items;
CREATE POLICY ai_catalog_items_select ON ai_catalog_items FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS ai_catalog_items_insert ON ai_catalog_items;
CREATE POLICY ai_catalog_items_insert ON ai_catalog_items FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_catalog_items_update ON ai_catalog_items;
CREATE POLICY ai_catalog_items_update ON ai_catalog_items FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS ai_catalog_items_delete ON ai_catalog_items;
CREATE POLICY ai_catalog_items_delete ON ai_catalog_items FOR DELETE
  USING (is_account_member(account_id, 'admin'));

CREATE OR REPLACE FUNCTION public.update_ai_catalog_items_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ai_catalog_items_updated_at ON ai_catalog_items;
CREATE TRIGGER ai_catalog_items_updated_at
  BEFORE UPDATE ON ai_catalog_items
  FOR EACH ROW
  EXECUTE FUNCTION public.update_ai_catalog_items_updated_at();
