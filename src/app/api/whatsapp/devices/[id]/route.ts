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
    if (action === 'activate') {
      if (!data.openwa_webhook_secret) return NextResponse.json({ error: 'Webhook secret belum diisi di Pengaturan > WhatsApp.' }, { status: 400 });
      const origin = process.env.NEXT_PUBLIC_SITE_URL || new URL(request.url).origin;
      const webhook = await registerWebhook(cfg, id, `${origin.replace(/\/+$/, '')}/api/openwa/webhook`, decrypt(data.openwa_webhook_secret));
      const { error } = await admin().from('whatsapp_config')
        .update({ transport: 'openwa', openwa_session_id: id, updated_at: new Date().toISOString() })
        .eq('account_id', accountId);
      if (error) return NextResponse.json({ error: 'Gagal menyimpan perangkat aktif' }, { status: 500 });
      return NextResponse.json({ ok: true, webhook });
    }
    return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
  } catch (e) { return fail(e); }
}
export async function DELETE(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    const { data, cfg } = await loadGateway(accountId);
    const { id } = await params;
    if (data.openwa_session_id === id)
      return NextResponse.json({ error: 'Perangkat ini sedang aktif. Aktifkan perangkat lain dulu sebelum menghapus.' }, { status: 400 });
    await deleteDevice(cfg, id);
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}
