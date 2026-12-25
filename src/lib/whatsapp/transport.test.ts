import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `dec:${v}` }));
import { openWaConfigForSession, resolveOpenWaForConversation, type WhatsAppConfigRow } from './transport';

const config = {
  id: 'c1', account_id: 'a1', user_id: 'u1', phone_number_id: null, access_token: null,
  transport: 'openwa', openwa_base_url: 'https://gw.example', openwa_session_id: 'sess-default',
  openwa_api_key: 'key', openwa_webhook_secret: 'sec',
} as WhatsAppConfigRow;

function fakeDb(convSession: string | null, deviceActive: boolean | null) {
  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () =>
              table === 'conversations'
                ? { data: convSession ? { openwa_session_id: convSession } : null }
                : { data: deviceActive === null ? null : { active: deviceActive } },
          }),
        }),
      }),
    }),
  } as never;
}

describe('multi-device routing', () => {
  it('session override keeps base/key', () => {
    expect(openWaConfigForSession(config, 'sess-2')).toEqual({
      baseUrl: 'https://gw.example', sessionId: 'sess-2', apiKey: 'dec:key',
    });
  });
  it('replies via conversation session when device active', async () => {
    const cfg = await resolveOpenWaForConversation(fakeDb('sess-2', true), config, 'conv1');
    expect(cfg?.sessionId).toBe('sess-2');
  });
  it('falls back to default when device deactivated', async () => {
    const cfg = await resolveOpenWaForConversation(fakeDb('sess-2', false), config, 'conv1');
    expect(cfg?.sessionId).toBe('sess-default');
  });
  it('falls back to default without conversation session', async () => {
    const cfg = await resolveOpenWaForConversation(fakeDb(null, null), config, 'conv1');
    expect(cfg?.sessionId).toBe('sess-default');
  });
});
