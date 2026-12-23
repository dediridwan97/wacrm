-- 080_openwa_transport.sql — transport WhatsApp alternatif OpenWA
-- (gateway TIDAK resmi whatsapp-web.js/Baileys) di samping Cloud API
-- resmi Meta. Default tetap 'meta'; perilaku lama tidak berubah.
-- FILE SAJA: menjalankan migrasi ini ke Supabase mana pun menunggu
-- persetujuan terpisah pemilik account. Idempotent.

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS transport text NOT NULL DEFAULT 'meta',
  ADD COLUMN IF NOT EXISTS openwa_base_url text,
  ADD COLUMN IF NOT EXISTS openwa_session_id text,
  -- API key & webhook secret OpenWA disimpan terenkripsi (AES-GCM,
  -- pola yang sama dengan access_token/verify_token).
  ADD COLUMN IF NOT EXISTS openwa_api_key text,
  ADD COLUMN IF NOT EXISTS openwa_webhook_secret text;

DO $$ BEGIN
  ALTER TABLE whatsapp_config
    ADD CONSTRAINT whatsapp_config_transport_check
    CHECK (transport IN ('meta', 'openwa'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Account yang hanya memakai OpenWA belum punya phone_number_id /
-- access_token Meta, jadi keduanya tidak lagi wajib. Baris lama
-- tidak terpengaruh (nilainya tetap ada).
ALTER TABLE whatsapp_config ALTER COLUMN phone_number_id DROP NOT NULL;
ALTER TABLE whatsapp_config ALTER COLUMN access_token DROP NOT NULL;

-- Keunikan phone_number_id (migrasi 013) hanya untuk baris yang
-- benar-benar punya nomor Meta; NULL tidak boleh saling bertabrakan.
ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_phone_number_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_config_phone_number_id_key
  ON whatsapp_config (phone_number_id)
  WHERE phone_number_id IS NOT NULL;

-- Satu session OpenWA hanya boleh dipakai satu account, agar webhook
-- masuk tidak ambigu rutenya.
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_config_openwa_session_key
  ON whatsapp_config (openwa_session_id)
  WHERE openwa_session_id IS NOT NULL;
