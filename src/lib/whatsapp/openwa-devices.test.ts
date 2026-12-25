import { describe, it, expect, vi, afterEach } from 'vitest';
import { registerWebhook } from './openwa-devices';
const cfg = { baseUrl: 'https://gw.example', apiKey: 'k' };
afterEach(() => vi.restoreAllMocks());
const res = (ok: boolean, body: unknown, status = ok ? 200 : 400) =>
  ({ ok, status, json: async () => body }) as Response;

describe('registerWebhook', () => {
  it('reuses existing webhook', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => res(true, [{ url: 'https://app/hook' }])));
    await expect(registerWebhook(cfg, 's1', 'https://app/hook', 'x')).resolves.toBe('sudah terdaftar');
  });
  it('posts without unknown active field', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST' ? res(true, {}) : res(true, []));
    vi.stubGlobal('fetch', f);
    await registerWebhook(cfg, 's1', 'https://app/hook', 'x');
    const body = JSON.parse(String(f.mock.calls.find(c => c[1]?.method === 'POST')?.[1]?.body));
    expect(body).not.toHaveProperty('active');
    expect(body.events).toContain('message.received');
  });
  it('tolerates duplicate after 400', async () => {
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === 'POST') return res(false, { message: 'Bad Request' });
      return res(true, ++n > 1 ? [{ url: 'https://app/hook' }] : []);
    }));
    await expect(registerWebhook(cfg, 's1', 'https://app/hook', 'x')).resolves.toBe('sudah terdaftar');
  });
});
