// Tautan dashboard OpenWA untuk menu sidebar LabbaikWA.
//
// Dashboard OpenWA dilayani dari origin yang sama dengan API-nya
// (port 2785), jadi alamatnya cukup Base URL tersimpan di
// pengaturan transport (whatsapp_config.openwa_base_url) tanpa
// suffix /api. Tidak ada API key/secret yang ditempel ke URL dan
// tidak ada login otomatis: dashboard tetap meminta API key admin
// saat dibuka.
//
// File ini sengaja terpisah dari openwa.ts (yang mengimpor crypto
// Node) agar aman dipakai komponen client seperti sidebar.

/**
 * URL dashboard OpenWA dari Base URL tersimpan, atau null bila
 * belum tersimpan / bukan URL http(s) yang valid. Menu sidebar
 * memakai null untuk mengarahkan pengguna ke Pengaturan WhatsApp
 * agar Base URL diisi dulu.
 */
export function openWaDashboardUrl(
  baseUrl: string | null | undefined,
): string | null {
  if (!baseUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  // Buang kredensial, query, dan fragment: dashboard tidak
  // membutuhkannya dan URL menu tidak boleh membawa secret.
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  parsed.hash = "";
  // Base URL boleh tersimpan dengan suffix /api; dashboard ada di
  // root origin-nya.
  parsed.pathname = parsed.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  return parsed.toString().replace(/\/+$/, "");
}
