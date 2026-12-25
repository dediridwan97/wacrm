import { NextResponse, after } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  verifyOpenWaSignature,
  type OpenWaWebhookEvent,
} from '@/lib/whatsapp/openwa';
import { processOpenWaEvent } from '@/lib/whatsapp/openwa-inbound';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';

export const maxDuration = 60;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null;
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _adminClient;
}

/**
 * POST /api/openwa/webhook — receiver event OpenWA.
 *
 * Daftarkan URL ini sebagai webhook di OpenWA untuk session yang
 * dipakai, event message.received + message.ack + message.failed,
 * dengan secret yang sama seperti openwa_webhook_secret di
 * Pengaturan WhatsApp LabbaikWA. Signature HMAC-SHA256
 * (X-OpenWA-Signature: sha256=<hex>) wajib valid; tanpa secret
 * tersimpan, event ditolak.
 */
export async function POST(request: Request) {
  const rawBody = await readCappedBody(request);
  if (rawBody === null) {
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  }
  let evt: OpenWaWebhookEvent;
  try {
    evt = JSON.parse(rawBody) as OpenWaWebhookEvent;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  if (!evt.sessionId || !evt.event) {
    return NextResponse.json({ error: 'Missing sessionId/event' }, { status: 400 });
  }

  // Multi-perangkat: session mana pun yang terdaftar aktif di
  // whatsapp_devices milik sebuah account diterima. Fallback lama:
  // session default di whatsapp_config (sebelum migrasi 086).
  const { data: device } = await supabaseAdmin()
    .from('whatsapp_devices')
    .select('id, account_id, active')
    .eq('session_id', evt.sessionId)
    .maybeSingle();
  let config = null;
  let deviceId: string | null = null;
  if (device) {
    if (!device.active) {
      return NextResponse.json({ error: 'Device inactive' }, { status: 404 });
    }
    deviceId = device.id;
    const { data } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('*')
      .eq('account_id', device.account_id)
      .maybeSingle();
    config = data;
  } else {
    const { data: configs } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('*')
      .eq('openwa_session_id', evt.sessionId);
    if (configs && configs.length === 1) config = configs[0];
  }
  if (!config) {
    console.warn('[openwa webhook] session tidak dikenal:', evt.sessionId);
    return NextResponse.json({ error: 'Unknown session' }, { status: 404 });
  }
  if (!config.openwa_webhook_secret) {
    return NextResponse.json(
      { error: 'Webhook secret OpenWA belum diatur' },
      { status: 401 }
    );
  }
  let secret: string;
  try {
    secret = decrypt(config.openwa_webhook_secret);
  } catch {
    return NextResponse.json({ error: 'Webhook secret rusak' }, { status: 500 });
  }
  const signature = request.headers.get('x-openwa-signature');
  if (!verifyOpenWaSignature(rawBody, signature, secret)) {
    console.warn('[openwa webhook] signature tidak valid');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  after(async () => {
    try {
      let gateway = null;
      if (config.openwa_base_url && config.openwa_api_key) {
        try {
          gateway = {
            baseUrl: config.openwa_base_url,
            apiKey: decrypt(config.openwa_api_key),
            sessionId: evt.sessionId,
          };
        } catch {
          gateway = null;
        }
      }
      await processOpenWaEvent(
        supabaseAdmin(),
        config.account_id,
        config.user_id,
        evt,
        gateway,
        deviceId
      );
    } catch (err) {
      console.error('[openwa webhook] processing failed:', err);
    }
  });

  return NextResponse.json({ status: 'received' }, { status: 200 });
}
