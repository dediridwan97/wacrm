import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { decrypt } from '@/lib/whatsapp/encryption';
import { getDevice, getDeviceQr, logoutDevice, deleteDevice, startDevice, registerWebhook, isConnected, loadGateway } from '@/lib/whatsapp/openwa-devices';
import { OpenWaError } from '@/lib/whatsapp/openwa';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _a: any = null;
const admin = () => (_a ??= createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!));
const fail = (e: unknown) => e instanceof OpenWaError
  ? NextResponse.json({ error: e.message }, { status: e.status >= 400 && e.status < 600 ? e.status : 502 })
  : toErrorResponse(e);

export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    const { cfg } = await loadGateway(accountId);
    const { id } = await params;
    const device = await getDevice(cfg, id);
    const qr = isConnected(device.status) ? null : await getDeviceQr(cfg, id);
    return NextResponse.json({ device, qr });
  } catch (e) { return fail(e); }
}
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    const { data, cfg } = await loadGateway(accountId);
    const { id } = await params;
    const { action } = await request.json().catch(() => ({}));
    if (action === 'start') { await startDevice(cfg, id); return NextResponse.json({ ok: true }); }
    if (action === 'logout') { await logoutDevice(cfg, id); return NextResponse.json({ ok: true }); }
    if (action === 'activate' || action === 'deactivate') {
      const turnOn = action === 'activate';
      let webhook: string | undefined;
      if (turnOn) {
        if (!data.openwa_webhook_secret) return NextResponse.json({ error: 'Webhook secret belum diisi di Pengaturan > WhatsApp.' }, { status: 400 });
        const origin = process.env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin;
        webhook = await registerWebhook(cfg, id, `${origin.replace(/\/+$/, '')}/api/openwa/webhook`, decrypt(data.openwa_webhook_secret));
      }
      const dev = await getDevice(cfg, id).catch(() => null);
      const { error } = await admin().from('whatsapp_devices').upsert(
        { account_id: accountId, session_id: id, name: dev?.name ?? null, phone: dev?.phone ?? null, active: turnOn, updated_at: new Date().toISOString() },
        { onConflict: 'account_id,session_id' }
      );
      if (error) return NextResponse.json({ error: 'Gagal menyimpan status perangkat' }, { status: 500 });
      // Session default legacy: perangkat aktif pertama jadi default
      // bila belum ada; mematikan default memindahkan ke aktif lain.
      if (turnOn && !data.openwa_session_id) {
        await admin().from('whatsapp_config').update({ transport: 'openwa', openwa_session_id: id }).eq('account_id', accountId);
      } else if (turnOn && data.transport !== 'openwa') {
        await admin().from('whatsapp_config').update({ transport: 'openwa' }).eq('account_id', accountId);
      }
      if (!turnOn && data.openwa_session_id === id) {
        const { data: other } = await admin().from('whatsapp_devices').select('session_id').eq('account_id', accountId).eq('active', true).neq('session_id', id).limit(1).maybeSingle();
        await admin().from('whatsapp_config').update({ openwa_session_id: other?.session_id ?? null }).eq('account_id', accountId);
      }
      return NextResponse.json({ ok: true, webhook, active: turnOn });
    }
    return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
  } catch (e) { return fail(e); }
}
export async function DELETE(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    const { data, cfg } = await loadGateway(accountId);
    const { id } = await params;
    const { data: row } = await admin().from('whatsapp_devices').select('active').eq('account_id', accountId).eq('session_id', id).maybeSingle();
    if (row?.active || data.openwa_session_id === id)
      return NextResponse.json({ error: 'Perangkat ini sedang aktif. Matikan dulu sebelum menghapus.' }, { status: 400 });
    await deleteDevice(cfg, id);
    await admin().from('whatsapp_devices').delete().eq('account_id', accountId).eq('session_id', id);
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}
