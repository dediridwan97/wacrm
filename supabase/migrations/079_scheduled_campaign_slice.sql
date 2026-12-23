-- 079_scheduled_campaign_slice.sql — vertical slice kampanye terjadwal:
-- list kontak eksplisit, opt-in WhatsApp, jadwal/jeda/batal kampanye,
-- testing broadcast, jam operasional AI, log webhook, cache kesehatan
-- nomor. Idempotent, RLS per account dengan is_account_member(), waktu
-- timestamptz UTC. Dibangun lokal 2026-12-23; menjalankan migrasi ini ke
-- Supabase live menunggu persetujuan terpisah pemilik account.

-- ============================================================
-- 1. Kontak: opt-in WhatsApp yang eksplisit
-- ============================================================
-- Broadcast template marketing hanya boleh ke opted_in. Kontak lama
-- mulai sebagai unknown dan tidak ikut kampanye marketing sampai
-- opt-in-nya tercatat. Template utility transaksional (konfirmasi
-- booking ke jamaah yang sudah terdaftar) mengikuti kebijakan Meta
-- dan persetujuan yang melekat pada transaksi itu.
ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_source text,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_at timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_out_at timestamptz;

DO $$ BEGIN
  ALTER TABLE contacts
    ADD CONSTRAINT contacts_whatsapp_opt_in_status_check
    CHECK (whatsapp_opt_in_status IN ('unknown', 'opted_in', 'opted_out'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS contacts_account_opt_in_idx
  ON contacts (account_id, whatsapp_opt_in_status);

-- Kunci komposit agar relasi antar tabel tidak bisa menyeberang account.
CREATE UNIQUE INDEX IF NOT EXISTS contacts_account_id_id_key
  ON contacts (account_id, id);

-- ============================================================
-- 2. List kontak eksplisit (banyak-ke-banyak)
-- ============================================================
-- Tag tetap ada untuk label bebas. List adalah target kampanye yang
-- disengaja, jadi dipisah agar audience kampanye tidak berubah hanya
-- karena seseorang memberi tag.
CREATE TABLE IF NOT EXISTS contact_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS contact_lists_account_name_key
  ON contact_lists (account_id, lower(name));

CREATE TABLE IF NOT EXISTS contact_list_members (
  account_id uuid NOT NULL,
  list_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  added_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list_id, contact_id),
  FOREIGN KEY (account_id, list_id)
    REFERENCES contact_lists (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, contact_id)
    REFERENCES contacts (account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS contact_list_members_contact_idx
  ON contact_list_members (contact_id);
CREATE INDEX IF NOT EXISTS contact_list_members_account_idx
  ON contact_list_members (account_id, list_id);

ALTER TABLE contact_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_list_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contact_lists_select ON contact_lists;
CREATE POLICY contact_lists_select ON contact_lists FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS contact_lists_insert ON contact_lists;
CREATE POLICY contact_lists_insert ON contact_lists FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS contact_lists_update ON contact_lists;
CREATE POLICY contact_lists_update ON contact_lists FOR UPDATE
  USING (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS contact_lists_delete ON contact_lists;
CREATE POLICY contact_lists_delete ON contact_lists FOR DELETE
  USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS contact_list_members_select ON contact_list_members;
CREATE POLICY contact_list_members_select ON contact_list_members FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS contact_list_members_insert ON contact_list_members;
CREATE POLICY contact_list_members_insert ON contact_list_members FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS contact_list_members_delete ON contact_list_members;
CREATE POLICY contact_list_members_delete ON contact_list_members FOR DELETE
  USING (is_account_member(account_id, 'agent'));

-- ============================================================
-- 3. Kampanye: jadwal, jeda, batal, duplikat, target list
-- ============================================================
-- broadcasts.scheduled_at dan status 'scheduled' sudah ada sejak
-- migrasi 001, dan delivery lease untuk resume sudah ada sejak 038
-- dan 058. Yang ditambah hanya status paused/cancelled dan kolom
-- pendukungnya. Pengiriman terjadwal diklaim worker cron dengan
-- UPDATE bersyarat status, jadi dua tick cron tidak mengirim dobel.
ALTER TABLE broadcasts
  ADD COLUMN IF NOT EXISTS contact_list_id uuid,
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Jakarta',
  ADD COLUMN IF NOT EXISTS paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS duplicated_from_id uuid REFERENCES broadcasts(id) ON DELETE SET NULL;

DO $$ BEGIN
  ALTER TABLE broadcasts
    ADD CONSTRAINT broadcasts_contact_list_account_fk
    FOREIGN KEY (account_id, contact_list_id)
    REFERENCES contact_lists (account_id, id) ON DELETE SET NULL (contact_list_id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE broadcasts DROP CONSTRAINT IF EXISTS broadcasts_status_check;
ALTER TABLE broadcasts
  ADD CONSTRAINT broadcasts_status_check
  CHECK (status IN ('draft', 'scheduled', 'sending', 'paused', 'sent', 'failed', 'cancelled'));

CREATE INDEX IF NOT EXISTS broadcasts_due_idx
  ON broadcasts (scheduled_at)
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS broadcasts_account_status_idx
  ON broadcasts (account_id, status, created_at DESC);

-- Testing broadcast ke nomor sendiri. Dipisah dari
-- broadcast_recipients agar statistik kampanye tidak tercemar.
-- Nomor tujuan tidak disimpan utuh, cukup kontak dan 4 digit akhir.
CREATE TABLE IF NOT EXISTS broadcast_test_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  broadcast_id uuid REFERENCES broadcasts(id) ON DELETE SET NULL,
  template_name text NOT NULL,
  template_language text NOT NULL DEFAULT 'id',
  recipient_contact_id uuid REFERENCES contacts(id) ON DELETE SET NULL,
  recipient_phone_last4 text,
  whatsapp_message_id text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'delivered', 'read', 'failed')),
  error_message text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS broadcast_test_sends_account_idx
  ON broadcast_test_sends (account_id, created_at DESC);

ALTER TABLE broadcast_test_sends ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS broadcast_test_sends_select ON broadcast_test_sends;
CREATE POLICY broadcast_test_sends_select ON broadcast_test_sends FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS broadcast_test_sends_insert ON broadcast_test_sends;
CREATE POLICY broadcast_test_sends_insert ON broadcast_test_sends FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));

-- ============================================================
-- 4. Chatbot AI: jam operasional
-- ============================================================
-- operating_hours contoh bentuknya:
-- {"mon":[["08:00","21:00"]],"tue":[["08:00","21:00"]],"sun":[]}
-- Hari tanpa entri berarti tutup. Zona waktu disimpan eksplisit
-- karena jam operasional adalah jam dinding Asia/Jakarta, bukan UTC.
ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS operating_hours_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS operating_timezone text NOT NULL DEFAULT 'Asia/Jakarta',
  ADD COLUMN IF NOT EXISTS operating_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS outside_hours_mode text NOT NULL DEFAULT 'message',
  ADD COLUMN IF NOT EXISTS outside_hours_message text;

DO $$ BEGIN
  ALTER TABLE ai_configs
    ADD CONSTRAINT ai_configs_outside_hours_mode_check
    CHECK (outside_hours_mode IN ('message', 'handoff', 'silent'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================
-- 5. Log webhook masuk dan keluar untuk debugging
-- ============================================================
-- Payload utuh tidak disimpan karena bisa berisi isi pesan dan data
-- pribadi. Cukup event, status, dan hash untuk mencocokkan kiriman
-- ganda. Baris hanya ditulis server (service role), anggota account
-- hanya membaca.
CREATE TABLE IF NOT EXISTS webhook_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  endpoint_id uuid REFERENCES webhook_endpoints(id) ON DELETE SET NULL,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  source text NOT NULL CHECK (source IN ('meta', 'wacrm')),
  event_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('received', 'delivered', 'failed', 'ignored')),
  http_status integer,
  attempt integer NOT NULL DEFAULT 1,
  payload_hash text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_delivery_logs_account_idx
  ON webhook_delivery_logs (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_delivery_logs_event_idx
  ON webhook_delivery_logs (event_type, created_at DESC);

ALTER TABLE webhook_delivery_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS webhook_delivery_logs_select ON webhook_delivery_logs;
CREATE POLICY webhook_delivery_logs_select ON webhook_delivery_logs FOR SELECT
  USING (account_id IS NOT NULL AND is_account_member(account_id));

-- ============================================================
-- 6. Kesehatan nomor WABA untuk overview
-- ============================================================
-- Endpoint health yang ada sudah mengambil quality rating dan limit
-- tier dari Meta. Kolom ini cache-nya agar overview tidak memanggil
-- Meta setiap halaman dibuka.
ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS quality_rating text,
  ADD COLUMN IF NOT EXISTS messaging_limit_tier text,
  ADD COLUMN IF NOT EXISTS last_health_check_at timestamptz;


-- ============================================================
-- 7. Buat kampanye terjadwal + penerima dalam satu transaksi
-- ============================================================
-- Pola yang sama dengan create_broadcast_with_recipients (037/049),
-- tetapi status awal dan jadwalnya eksplisit. Penerima dibekukan di
-- sini: perubahan list sesudahnya tidak mengubah kampanye terjadwal.
CREATE OR REPLACE FUNCTION public.create_scheduled_broadcast_with_recipients(
  p_account_id        UUID,
  p_user_id           UUID,
  p_name              TEXT,
  p_template_name     TEXT,
  p_template_language TEXT,
  p_contact_list_id   UUID,
  p_scheduled_at      TIMESTAMPTZ,
  p_timezone          TEXT,
  p_status            TEXT,
  p_template_variables JSONB,
  p_audience_filter   JSONB,
  p_contact_ids       UUID[],
  p_template_params   JSONB
)
RETURNS TABLE(broadcast_id UUID, recipient_id UUID, contact_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_broadcast_id UUID;
BEGIN
  IF p_status NOT IN ('scheduled', 'sending') THEN
    RAISE EXCEPTION 'p_status must be scheduled or sending'
      USING ERRCODE = '22023';
  END IF;
  IF p_template_params IS NULL OR jsonb_typeof(p_template_params) <> 'array' THEN
    RAISE EXCEPTION 'p_template_params must be a JSON array with one params array per contact'
      USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_template_params) <> COALESCE(cardinality(p_contact_ids), 0) THEN
    RAISE EXCEPTION 'p_template_params has % entries but p_contact_ids has %',
      jsonb_array_length(p_template_params), COALESCE(cardinality(p_contact_ids), 0)
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_template_params) AS params(value)
    WHERE jsonb_typeof(params.value) <> 'array'
  ) THEN
    RAISE EXCEPTION 'every p_template_params entry must be a JSON array'
      USING ERRCODE = '22023';
  END IF;
  -- Semua kontak harus milik account yang sama dengan kampanyenya.
  IF EXISTS (
    SELECT 1 FROM unnest(p_contact_ids) AS cid
    WHERE NOT EXISTS (
      SELECT 1 FROM contacts c WHERE c.id = cid AND c.account_id = p_account_id
    )
  ) THEN
    RAISE EXCEPTION 'every contact must belong to the broadcast account'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO broadcasts (
    account_id, user_id, name, template_name, template_language,
    template_variables, audience_filter, contact_list_id,
    scheduled_at, timezone, status, total_recipients
  )
  VALUES (
    p_account_id, p_user_id, p_name, p_template_name, p_template_language,
    p_template_variables, p_audience_filter, p_contact_list_id,
    p_scheduled_at, COALESCE(p_timezone, 'Asia/Jakarta'), p_status,
    COALESCE(cardinality(p_contact_ids), 0)
  )
  RETURNING id INTO v_broadcast_id;

  RETURN QUERY
  WITH ins AS (
    INSERT INTO broadcast_recipients (
      broadcast_id, contact_id, status, template_params
    )
    SELECT v_broadcast_id, contacts_in.cid, 'pending', params_in.prm
    FROM unnest(p_contact_ids) WITH ORDINALITY AS contacts_in(cid, ordinal)
    JOIN jsonb_array_elements(p_template_params) WITH ORDINALITY AS params_in(prm, ordinal)
      ON params_in.ordinal = contacts_in.ordinal
    ORDER BY contacts_in.ordinal
    RETURNING id, broadcast_recipients.contact_id
  )
  SELECT v_broadcast_id, ins.id, ins.contact_id
  FROM ins;
END;
$$;

REVOKE ALL ON FUNCTION public.create_scheduled_broadcast_with_recipients(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT, JSONB, JSONB, UUID[], JSONB
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_scheduled_broadcast_with_recipients(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT, JSONB, JSONB, UUID[], JSONB
) FROM anon;
REVOKE ALL ON FUNCTION public.create_scheduled_broadcast_with_recipients(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT, JSONB, JSONB, UUID[], JSONB
) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.create_scheduled_broadcast_with_recipients(
  UUID, UUID, TEXT, TEXT, TEXT, UUID, TIMESTAMPTZ, TEXT, TEXT, JSONB, JSONB, UUID[], JSONB
) TO service_role;


-- ============================================================
-- 8. redeem_invitation: tabel baru ikut dijaga
-- ============================================================
-- Fungsi yang sama dengan migrasi 047, ditambah pemeriksaan tabel
-- slice ini agar account lama yang berisi list kampanye, catatan
-- testing, atau log webhook tidak ikut terhapus saat pemiliknya
-- menerima undangan ke account lain.
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_lists WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_list_members WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcast_test_sends WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_delivery_logs WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
