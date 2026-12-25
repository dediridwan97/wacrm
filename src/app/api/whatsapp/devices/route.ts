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

// GET boleh untuk semua member (viewer ke atas): switcher perangkat di
// Kotak Masuk butuh daftar ini juga untuk agent. Membuat perangkat
// (POST) tetap admin. Bila gateway tidak terjangkau, daftar jatuh ke
// baris whatsapp_devices saja agar switcher tetap berfungsi.
export async function GET() {
  try {
    const { accountId } = await requireRole('viewer');
    const { data: rows } = await admin()
      .from('whatsapp_devices')
      .select('id, session_id, name, phone, active')
      .eq('account_id', accountId);
    type DbRow = { id: string; session_id: string; name: string | null; phone: string | null; active: boolean | null };
    const dbRows: DbRow[] = rows ?? [];
    try {
      const { data, cfg } = await loadGateway(accountId);
      const devices = await listDevices(cfg);
      const bySession = new Map<string, DbRow>(dbRows.map((r) => [r.session_id, r]));
      const merged = devices.map((d) => {
        const row = bySession.get(d.id);
        return {
          ...d,
          deviceId: row?.id ?? null,
          name: d.name || row?.name || d.name,
          phone: d.phone ?? row?.phone ?? null,
          active: row?.active ?? d.id === data.openwa_session_id,
        };
      });
      // Session terdaftar di DB tapi tidak ada di gateway tetap tampil.
      for (const row of dbRows) {
        if (!merged.some((d) => d.id === row.session_id)) {
          merged.push({
            id: row.session_id, deviceId: row.id,
            name: row.name || row.phone || 'Perangkat WA',
            phone: row.phone ?? null, status: 'unknown', active: row.active ?? false,
          });
        }
      }
      return NextResponse.json({
        devices: merged,
        activeSessionId: data.openwa_session_id ?? null,
        transport: data.transport ?? 'meta',
      });
    } catch {
      return NextResponse.json({
        devices: dbRows.map((r) => ({
          id: r.session_id, deviceId: r.id,
          name: r.name || r.phone || 'Perangkat WA',
          phone: r.phone ?? null, status: 'unknown', active: r.active ?? false,
        })),
        activeSessionId: null,
        transport: 'openwa',
      });
    }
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
