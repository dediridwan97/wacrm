import { describe, expect, it } from 'vitest';
import {
  canCampaignAction,
  cancelCampaign,
  duplicateCampaign,
  pauseCampaign,
} from './campaign-control';
import { BroadcastError } from './broadcast-core';

/** Minimal fake: conditional update matches only allowed statuses. */
function fakeDb(initial: Record<string, unknown> | null) {
  const state = { row: initial ? { ...initial } : null, inserted: null as never };
  const db = {
    from: () => {
      let patch: Record<string, unknown> | null = null;
      let allowed: string[] | null = null;
      const chain: Record<string, unknown> = {};
      chain.update = (p: Record<string, unknown>) => {
        patch = p;
        return chain;
      };
      chain.insert = (row: Record<string, unknown>) => {
        state.inserted = row as never;
        return chain;
      };
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.in = (_col: string, values: string[]) => {
        allowed = values;
        return chain;
      };
      chain.maybeSingle = async () => ({ data: state.row, error: null });
      chain.single = async () => ({ data: { id: 'copy-1' }, error: null });
      chain.then = (resolve: (v: unknown) => void) => {
        if (patch && state.row && allowed?.includes(String(state.row.status))) {
          Object.assign(state.row, patch);
          resolve({ data: [{ id: state.row.id, status: state.row.status }], error: null });
        } else {
          resolve({ data: [], error: null });
        }
      };
      return chain;
    },
  };
  return { db: db as never, state };
}

describe('canCampaignAction', () => {
  it('allows only safe transitions', () => {
    expect(canCampaignAction('pause', 'scheduled')).toBe(true);
    expect(canCampaignAction('pause', 'sending')).toBe(true);
    expect(canCampaignAction('pause', 'sent')).toBe(false);
    expect(canCampaignAction('cancel', 'draft')).toBe(true);
    expect(canCampaignAction('cancel', 'paused')).toBe(true);
    expect(canCampaignAction('cancel', 'sending')).toBe(false);
    expect(canCampaignAction('resume', 'paused')).toBe(true);
    expect(canCampaignAction('resume', 'scheduled')).toBe(false);
    expect(canCampaignAction('duplicate', 'cancelled')).toBe(true);
  });
});

describe('pause/cancel transitions', () => {
  it('pauses a scheduled campaign and stamps paused_at', async () => {
    const { db, state } = fakeDb({ id: 'b1', status: 'scheduled' });
    const result = await pauseCampaign(db, 'acct-1', 'b1', new Date('2026-12-23T00:00:00Z'));
    expect(result.status).toBe('paused');
    expect(state.row?.paused_at).toBe('2026-12-23T00:00:00.000Z');
  });

  it('rejects pausing a sent campaign with a conflict', async () => {
    const { db } = fakeDb({ id: 'b1', status: 'sent' });
    await expect(pauseCampaign(db, 'acct-1', 'b1')).rejects.toMatchObject({
      code: 'conflict',
    } satisfies Partial<BroadcastError>);
  });

  it('cancels a paused campaign and clears its schedule', async () => {
    const { db, state } = fakeDb({
      id: 'b1',
      status: 'paused',
      scheduled_at: '2026-12-24T02:00:00Z',
    });
    const result = await cancelCampaign(db, 'acct-1', 'b1');
    expect(result.status).toBe('cancelled');
    expect(state.row?.scheduled_at).toBeNull();
  });

  it('reports not found for another account campaign', async () => {
    const { db } = fakeDb(null);
    await expect(cancelCampaign(db, 'acct-1', 'nope')).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('duplicateCampaign', () => {
  it('creates a draft copy without recipients or schedule', async () => {
    const { db, state } = fakeDb({
      id: 'b1',
      name: 'Promo Januari',
      template_name: 'promo',
      template_language: 'id',
      template_variables: {},
      audience_filter: { contactListId: 'list-1' },
      contact_list_id: 'list-1',
      timezone: 'Asia/Jakarta',
    });
    const result = await duplicateCampaign(db, 'acct-1', 'user-1', 'b1');
    expect(result.broadcastId).toBe('copy-1');
    expect(state.inserted).toMatchObject({
      name: 'Promo Januari (salinan)',
      status: 'draft',
      scheduled_at: null,
      total_recipients: 0,
      duplicated_from_id: 'b1',
      contact_list_id: 'list-1',
    });
  });
});
