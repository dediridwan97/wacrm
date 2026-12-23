import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { encrypt } from '@/lib/whatsapp/encryption';
import { normalizeOpenWaBaseUrl } from '@/lib/whatsapp/openwa';
import { configTransport } from '@/lib/whatsapp/transport';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null;
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _adminClient;
}

/**
 * GET /api/whatsapp/openwa-config — status transport + konfigurasi
 * OpenWA tanpa secret (api key/secret tidak pernah dikembalikan).
 */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin');
    const { data: config } = await supabaseAdmin()
      .from('whatsapp_config')
      .select(
        'transport, openwa_base_url, openwa_session_id, openwa_api_key, openwa_webhook_secret, phone_number_id'
      )
      .eq('account_id', accountId)
      .maybeSingle();
    return NextResponse.json({
      transport: configTransport(config),
      openwa_base_url: config?.openwa_base_url ?? null,
      openwa_session_id: config?.openwa_session_id ?? null,
      openwa_api_key_set: Boolean(config?.openwa_api_key),
      openwa_webhook_secret_set: Boolean(config?.openwa_webhook_secret),
      meta_configured: Boolean(config?.phone_number_id),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/whatsapp/openwa-config — simpan pilihan transport dan
 * konfigurasi OpenWA. Body:
 *   { transport: 'meta'|'openwa', openwa_base_url?, openwa_session_id?,
 *     openwa_api_key?, openwa_webhook_secret? }
 * Secret kosong = pertahankan yang tersimpan. Beralih ke 'openwa'
 * mewajibkan base URL + session ID + API key + webhook secret
 * (>= 16 karakter, syarat OpenWA) sudah lengkap.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(
      `whatsapp-admin:${userId}`,
      RATE_LIMITS.whatsappAdmin
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = await request.json().catch(() => null);
    if (!body || (body.transport !== 'meta' && body.transport !== 'openwa')) {
      return NextResponse.json(
        { error: "transport harus 'meta' atau 'openwa'" },
        { status: 400 }
      );
    }

    const { data: existing } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('*')
      .eq('account_id', accountId)
      .maybeSingle();

    const baseUrl =
      typeof body.openwa_base_url === 'string' && body.openwa_base_url.trim()
        ? normalizeOpenWaBaseUrl(body.openwa_base_url)
        : (existing?.openwa_base_url ?? null);
    if (baseUrl && !/^https?:\/\/[^\s]+$/.test(baseUrl)) {
      return NextResponse.json(
        { error: 'Base URL OpenWA harus URL http(s) yang valid' },
        { status: 400 }
      );
    }
    const sessionId =
      typeof body.openwa_session_id === 'string' && body.openwa_session_id.trim()
        ? body.openwa_session_id.trim()
        : (existing?.openwa_session_id ?? null);
    const apiKey =
      typeof body.openwa_api_key === 'string' && body.openwa_api_key.trim()
        ? encrypt(body.openwa_api_key.trim())
        : (existing?.openwa_api_key ?? null);
    const webhookSecretRaw =
      typeof body.openwa_webhook_secret === 'string'
        ? body.openwa_webhook_secret.trim()
        : '';
    if (webhookSecretRaw && webhookSecretRaw.length < 16) {
      return NextResponse.json(
        { error: 'Webhook secret OpenWA minimal 16 karakter' },
        { status: 400 }
      );
    }
    const webhookSecret = webhookSecretRaw
      ? encrypt(webhookSecretRaw)
      : (existing?.openwa_webhook_secret ?? null);

    if (body.transport === 'openwa') {
      if (!baseUrl || !sessionId || !apiKey || !webhookSecret) {
        return NextResponse.json(
          {
            error:
              'Untuk transport OpenWA, isi base URL, session ID, API key, dan webhook secret (min. 16 karakter) terlebih dahulu.',
          },
          { status: 400 }
        );
      }
      const { data: claimed } = await supabaseAdmin()
        .from('whatsapp_config')
        .select('account_id')
        .eq('openwa_session_id', sessionId)
        .neq('account_id', accountId)
        .maybeSingle();
      if (claimed) {
        return NextResponse.json(
          { error: 'Session OpenWA itu sudah dipakai account lain.' },
          { status: 400 }
        );
      }
    }

    const row = {
      account_id: accountId,
      user_id: existing?.user_id ?? userId,
      transport: body.transport,
      openwa_base_url: baseUrl,
      openwa_session_id: sessionId,
      openwa_api_key: apiKey,
      openwa_webhook_secret: webhookSecret,
      updated_at: new Date().toISOString(),
    };
    const { error } = existing
      ? await supabaseAdmin()
          .from('whatsapp_config')
          .update(row)
          .eq('account_id', accountId)
      : await supabaseAdmin().from('whatsapp_config').insert(row);
    if (error) {
      console.error('[openwa-config] save failed:', error);
      return NextResponse.json(
        { error: 'Gagal menyimpan konfigurasi OpenWA' },
        { status: 500 }
      );
    }
    return NextResponse.json({ ok: true, transport: body.transport });
  } catch (err) {
    return toErrorResponse(err);
  }
}
