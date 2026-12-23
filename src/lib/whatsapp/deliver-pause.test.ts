import { describe, expect, it, vi } from 'vitest';

const sendTemplateMessage = vi.fn(async (_args: unknown) => ({ messageId: 'wamid-1' }));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: (args: unknown) => sendTemplateMessage(args),
}));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v }));

import { deliverBroadcast, type BroadcastPlan } from './broadcast-core';

function plan(): BroadcastPlan {
  return {
    broadcastId: 'b1',
    phoneNumberId: 'pn-1',
    accessToken: 'token',
    templateName: 'promo',
    templateLanguage: 'id',
    planned: [1, 2, 3].map((n) => ({
      recipientRowId: `r${n}`,
      phone: `628120000000${n}`,
      params: [],
    })),
  } as unknown as BroadcastPlan;
}

/** Status flips to paused after the first recipient is sent. */
function dbWithPauseAfterFirst() {
  let statusReads = 0;
  const updates: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.update = (patch: Record<string, unknown>) => {
        updates.push({ table, ...patch });
        return chain;
      };
      chain.maybeSingle = async () => {
        statusReads += 1;
        return {
          data: { status: statusReads === 1 ? 'sending' : 'paused' },
          error: null,
        };
      };
      chain.then = (resolve: (v: unknown) => void) =>
        resolve({ data: null, error: null, count: 2 });
      return chain;
    },
  };
  return { db: db as never, updates };
}

describe('deliverBroadcast pause boundary', () => {
  it('stops before the next recipient once paused, without finalizing', async () => {
    sendTemplateMessage.mockClear();
    const { db, updates } = dbWithPauseAfterFirst();
    await deliverBroadcast(db, plan());
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1);
    // Recipient 1 stamped sent; the broadcast itself was not settled.
    expect(updates).toContainEqual(
      expect.objectContaining({ table: 'broadcast_recipients', status: 'sent' }),
    );
    expect(
      updates.some(
        (u) => u.table === 'broadcasts' && (u.status === 'sent' || u.status === 'failed'),
      ),
    ).toBe(false);
  });
});
