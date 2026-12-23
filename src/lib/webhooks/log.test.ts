import { describe, expect, it } from 'vitest';
import { hashPayload, logWebhookDelivery } from './log';

describe('logWebhookDelivery', () => {
  it('stores metadata and a hash, never the payload itself', async () => {
    let inserted: Record<string, unknown> | null = null;
    const db = {
      from: () => ({
        insert: async (row: Record<string, unknown>) => {
          inserted = row;
          return { error: null };
        },
      }),
    };
    await logWebhookDelivery(db as never, {
      accountId: 'acct-1',
      direction: 'inbound',
      source: 'meta',
      eventType: 'messages',
      status: 'received',
      payload: '{"secret":"isi pesan"}',
    });
    expect(inserted).toMatchObject({
      account_id: 'acct-1',
      direction: 'inbound',
      event_type: 'messages',
      payload_hash: hashPayload('{"secret":"isi pesan"}'),
    });
    expect(JSON.stringify(inserted)).not.toContain('isi pesan');
  });

  it('never throws when the insert fails', async () => {
    const db = {
      from: () => ({
        insert: async () => {
          throw new Error('table missing pre-migration');
        },
      }),
    };
    await expect(
      logWebhookDelivery(db as never, {
        accountId: null,
        direction: 'outbound',
        source: 'wacrm',
        eventType: 'message.received',
        status: 'failed',
        errorMessage: 'x'.repeat(900),
      }),
    ).resolves.toBeUndefined();
  });
});
