import { normalizeOpenWaBaseUrl, OpenWaError } from './openwa';

export interface DeviceSession { id: string; name: string; status: string; phone: string | null; }
type Cfg = { baseUrl: string; apiKey: string };

async function call(cfg: Cfg, method: string, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${normalizeOpenWaBaseUrl(cfg.baseUrl)}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', 'X-API-Key': cfg.apiKey },
      body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store',
    });
  } catch (e) { throw new OpenWaError(`Gateway OpenWA tidak terjangkau: ${e instanceof Error ? e.message : e}`, 502); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new OpenWaError((Array.isArray(data?.message) ? data.message.join('; ') : data?.message) || `OpenWA HTTP ${res.status}`, res.status);
  return data;
}
const rows = (d: any): any[] => Array.isArray(d) ? d : (d?.data ?? d?.sessions ?? d?.items ?? []);
export const mapSession = (s: any): DeviceSession => ({
  id: String(s?.id ?? s?.sessionId ?? ''), name: String(s?.name ?? s?.sessionName ?? 'Perangkat WA'),
  status: String(s?.status ?? s?.state ?? 'unknown').toLowerCase(),
  phone: s?.phoneNumber ?? s?.phone ?? s?.me?.id?.split('@')[0] ?? s?.wid?.user ?? null,
});
export const listDevices = async (c: Cfg) => rows(await call(c, 'GET', '/sessions?limit=100')).map(mapSession).filter(s => s.id);
export async function createDevice(c: Cfg, name: string) {
  const created = await call(c, 'POST', '/sessions', { name });
  const s = mapSession(created?.data ?? created);
  if (s.id) await call(c, 'POST', `/sessions/${encodeURIComponent(s.id)}/start`, {}).catch(() => null);
  return s;
}
export const getDevice = async (c: Cfg, id: string) => { const d = await call(c, 'GET', `/sessions/${encodeURIComponent(id)}`); return mapSession(d?.data ?? d); };
export async function getDeviceQr(c: Cfg, id: string): Promise<string | null> {
  const d = await call(c, 'GET', `/sessions/${encodeURIComponent(id)}/qr`).catch(() => null);
  const raw = d?.qrCode ?? d?.qr ?? d?.data?.qrCode ?? d?.data?.qr ?? d?.image ?? null;
  if (!raw || typeof raw !== 'string') return null;
  return raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;
}
export const logoutDevice = (c: Cfg, id: string) => call(c, 'POST', `/sessions/${encodeURIComponent(id)}/logout`, {});
export const deleteDevice = (c: Cfg, id: string) => call(c, 'DELETE', `/sessions/${encodeURIComponent(id)}`);
export const startDevice = (c: Cfg, id: string) => call(c, 'POST', `/sessions/${encodeURIComponent(id)}/start`, {});
export async function registerWebhook(c: Cfg, id: string, url: string, secret: string) {
  const existing = rows(await call(c, 'GET', `/sessions/${encodeURIComponent(id)}/webhooks`).catch(() => []));
  if (existing.some((w: any) => w?.url === url)) return 'sudah terdaftar';
  await call(c, 'POST', `/sessions/${encodeURIComponent(id)}/webhooks`, {
    url, events: ['message.received', 'message.ack', 'message.failed'], secret, active: true,
  });
  return 'terdaftar';
}
export const isConnected = (s: string) => ['ready','connected','authenticated','open'].includes(s.toLowerCase());

import { createClient as createAdminClient } from '@supabase/supabase-js';
import { decrypt } from './encryption';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _admin: any = null;
export async function loadGateway(accountId: string) {
  _admin ??= createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data } = await _admin.from('whatsapp_config').select('*').eq('account_id', accountId).maybeSingle();
  if (!data?.openwa_base_url || !data?.openwa_api_key)
    throw new OpenWaError('Gateway OpenWA belum dikonfigurasi. Isi Base URL dan API key di Pengaturan > WhatsApp dulu.', 400);
  return { data, cfg: { baseUrl: data.openwa_base_url, apiKey: decrypt(data.openwa_api_key) } };
}
