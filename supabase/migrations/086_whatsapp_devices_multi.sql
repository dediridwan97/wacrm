-- 086_whatsapp_devices_multi.sql — banyak perangkat OpenWA aktif
-- bersamaan per account. Sebelumnya satu openwa_session_id di
-- whatsapp_config; sekarang tiap session terdaftar di
-- whatsapp_devices dengan flag active sendiri-sendiri. Webhook
-- menerima session aktif mana pun milik account; percakapan
-- mencatat session terakhir yang dipakai kontak itu, dan balasan
-- (AI/manual/otomasi) keluar lewat session yang sama.
-- whatsapp_config.openwa_session_id dipertahankan sebagai session
-- default/legacy (backfill + fallback). Jalur Meta tidak berubah.
-- Idempotent.

CREATE TABLE IF NOT EXISTS whatsapp_devices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  session_id  text NOT NULL,
  name        text,
  phone       text,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, session_id)
);

-- Satu session gateway hanya boleh milik satu account, agar webhook
-- masuk tidak ambigu rutenya (pengganti peran index 080).
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_devices_session_key
  ON whatsapp_devices (session_id);
CREATE INDEX IF NOT EXISTS whatsapp_devices_account_idx
  ON whatsapp_devices (account_id, active);

ALTER TABLE whatsapp_devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_devices_select ON whatsapp_devices;
CREATE POLICY whatsapp_devices_select ON whatsapp_devices FOR SELECT
  USING (is_account_member(account_id));

DROP POLICY IF EXISTS whatsapp_devices_insert ON whatsapp_devices;
CREATE POLICY whatsapp_devices_insert ON whatsapp_devices FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS whatsapp_devices_update ON whatsapp_devices;
CREATE POLICY whatsapp_devices_update ON whatsapp_devices FOR UPDATE
  USING (is_account_member(account_id, 'admin'));

DROP POLICY IF EXISTS whatsapp_devices_delete ON whatsapp_devices;
CREATE POLICY whatsapp_devices_delete ON whatsapp_devices FOR DELETE
  USING (is_account_member(account_id, 'admin'));

CREATE OR REPLACE FUNCTION public.update_whatsapp_devices_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS whatsapp_devices_updated_at ON whatsapp_devices;
CREATE TRIGGER whatsapp_devices_updated_at
  BEFORE UPDATE ON whatsapp_devices
  FOR EACH ROW
  EXECUTE FUNCTION public.update_whatsapp_devices_updated_at();

-- Percakapan mengingat perangkat/session terakhir kontak itu
-- menghubungi, supaya balasan keluar dari nomor yang sama.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS whatsapp_device_id uuid
    REFERENCES whatsapp_devices(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS openwa_session_id text;

CREATE INDEX IF NOT EXISTS conversations_openwa_session_idx
  ON conversations (account_id, openwa_session_id)
  WHERE openwa_session_id IS NOT NULL;

-- Backfill: session aktif lama jadi perangkat aktif pertama.
INSERT INTO whatsapp_devices (account_id, session_id, active)
SELECT account_id, openwa_session_id, true
FROM whatsapp_config
WHERE openwa_session_id IS NOT NULL
ON CONFLICT (session_id) DO NOTHING;
