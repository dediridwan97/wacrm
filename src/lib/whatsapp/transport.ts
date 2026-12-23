// ============================================================
// Pilihan transport WhatsApp per account.
//
// 'meta'   — Cloud API resmi Meta (default, perilaku lama utuh).
// 'openwa' — gateway OpenWA tidak resmi (whatsapp-web.js/Baileys).
//            Risiko restriksi/blokir nomor; hanya nomor khusus.
//
// Kolom di whatsapp_config (migrasi 080): transport,
// openwa_base_url, openwa_session_id, openwa_api_key (terenkripsi),
// openwa_webhook_secret (terenkripsi). Baris lama tanpa kolom ini
// (sebelum migrasi) terbaca sebagai transport 'meta'.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';
import type { OpenWaConfig } from '@/lib/whatsapp/openwa';

export type WaTransport = 'meta' | 'openwa';

export interface WhatsAppConfigRow {
  id: string;
  account_id: string;
  user_id: string;
  phone_number_id: string | null;
  access_token: string | null;
  transport?: string | null;
  openwa_base_url?: string | null;
  openwa_session_id?: string | null;
  openwa_api_key?: string | null;
  openwa_webhook_secret?: string | null;
  [key: string]: unknown;
}

export function configTransport(
  config: Pick<WhatsAppConfigRow, 'transport'> | null | undefined
): WaTransport {
  return config?.transport === 'openwa' ? 'openwa' : 'meta';
}

/** Konfigurasi OpenWA terdekripsi, atau null bila belum lengkap. */
export function openWaConfigFromRow(
  config: WhatsAppConfigRow | null | undefined
): OpenWaConfig | null {
  if (!config?.openwa_base_url || !config.openwa_session_id || !config.openwa_api_key) {
    return null;
  }
  try {
    return {
      baseUrl: config.openwa_base_url,
      sessionId: config.openwa_session_id,
      apiKey: decrypt(config.openwa_api_key),
    };
  } catch {
    return null;
  }
}

export async function loadWhatsAppConfig(
  db: SupabaseClient,
  accountId: string
): Promise<WhatsAppConfigRow | null> {
  const { data, error } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle();
  if (error || !data) return null;
  return data as WhatsAppConfigRow;
}

export const OPENWA_CAMPAIGN_DISABLED_MESSAGE =
  'Kampanye template dinonaktifkan saat transport OpenWA aktif: OpenWA tidak punya template Meta, dan broadcast teks biasa berisiko tinggi membuat nomor dibatasi/diblokir. Gunakan transport Cloud API resmi untuk kampanye, atau kirim balasan personal dari inbox.';
