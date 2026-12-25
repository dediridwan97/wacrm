import { NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { listDevices, createDevice, loadGateway } from '@/lib/whatsapp/openwa-devices';
import { OpenWaError } from '@/lib/whatsapp/openwa';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _a: any = null;
const admin = () => (_a ??= createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!));

const fail = (e: unknown) => e instanceof OpenWaError
  ? NextResponse.json({ error: e.message }, { status: e.status >= 400 && e.status < 600 ? e.status : 502 })
  : toErrorResponse(e);

export async function GET() {
  try {
    const { accountId } = await requireRole('admin');
    const { data, cfg } = await loadGateway(accountId);
    const devices = await listDevices(cfg);
    const { data: rows } = await admin().from('whatsapp_devices').select('session_id, active').eq('account_id', accountId);
    const flags = new Map((rows ?? []).map((r: any) => [r.session_id, r.active]));
    return NextResponse.json({
      devices: devices.map((d) => ({ ...d, active: flags.get(d.id) ?? d.id === data.openwa_session_id })),
      activeSessionId: data.openwa_session_id ?? null,
      transport: data.transport ?? 'meta',
    });
  } catch (e) { return fail(e); }
}
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin');
    const { cfg } = await loadGateway(accountId);
    const body = await request.json().catch(() => ({}));
    const name = typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : `labbaikwa-${Date.now().toString(36)}`;
    return NextResponse.json({ device: await createDevice(cfg, name) }, { status: 201 });
  } catch (e) { return fail(e); }
}
