import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  assertTemplateApproved,
  buildBroadcastReportCsv,
  claimDueCampaign,
  createScheduledCampaign,
  filterByOptIn,
  findEmptyVariableValues,
  assertVariableValuesComplete,
  parseScheduleInput,
  phoneLast4,
  zonedLocalTimeToUtc,
} from './scheduled-campaign';

type Row = Record<string, unknown>;

/**
 * Minimal in-memory PostgREST fake covering the query shapes
 * scheduled-campaign uses. Updates mutate the backing rows so claim
 * races can be asserted against real state transitions.
 */
function fakeDb(
  tables: Record<string, Row[]>,
  rpcImpl?: (fn: string, args: Row) => unknown
) {
  const rpcCalls: { fn: string; args: Row }[] = [];
  const db = {
    rpc(fn: string, args: Row) {
      rpcCalls.push({ fn, args });
      return Promise.resolve(
        rpcImpl
          ? rpcImpl(fn, args)
          : { data: null, error: { message: 'no rpc fake' } }
      );
    },
    from(table: string) {
      const filters: ((row: Row) => boolean)[] = [];
      let orderBy: string | null = null;
      let window: [number, number] | null = null;
      let limitN: number | null = null;
      let updatePatch: Row | null = null;
      let insertRows: Row[] | null = null;
      let head = false;
      let countExact = false;

      const matching = () =>
        (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));

      const builder = {
        select(_cols?: string, opts?: { count?: string; head?: boolean }) {
          head = Boolean(opts?.head);
          countExact = opts?.count === 'exact';
          return builder;
        },
        eq(col: string, value: unknown) {
          filters.push((row) => row[col] === value);
          return builder;
        },
        in(col: string, values: readonly unknown[]) {
          const allowed = new Set(values);
          filters.push((row) => allowed.has(row[col]));
          return builder;
        },
        or() {
          return builder;
        },
        order(col: string) {
          orderBy = col;
          return builder;
        },
        range(from: number, to: number) {
          window = [from, to];
          return builder;
        },
        limit(n: number) {
          limitN = n;
          return builder;
        },
        update(patch: Row) {
          updatePatch = patch;
          return builder;
        },
        insert(rows: Row | Row[]) {
          insertRows = Array.isArray(rows) ? rows : [rows];
          return builder;
        },
        maybeSingle() {
          const rows = matching();
          return Promise.resolve({ data: rows[0] ?? null, error: null });
        },
        single() {
          const rows = matching();
          return Promise.resolve({
            data: rows[0] ?? null,
            error: rows[0] ? null : { message: 'not found' },
          });
        },
        then<R>(resolve: (result: unknown) => R) {
          if (insertRows) {
            const inserted = insertRows.map((row, i) => ({
              id: `${table}-${(tables[table]?.length ?? 0) + i + 1}`,
              ...row,
            }));
            tables[table] = [...(tables[table] ?? []), ...inserted];
            return Promise.resolve(resolve({ data: inserted, error: null }));
          }
          let rows = matching();
          if (updatePatch) {
            for (const row of rows) Object.assign(row, updatePatch);
          }
          const total = rows.length;
          if (head) {
            return Promise.resolve(
              resolve({
                data: null,
                count: countExact ? total : null,
                error: null,
              })
            );
          }
          if (orderBy) {
            const key = orderBy;
            rows = [...rows].sort((a, b) =>
              String(a[key]).localeCompare(String(b[key]))
            );
          }
          if (window) rows = rows.slice(window[0], window[1] + 1);
          if (limitN !== null) rows = rows.slice(0, limitN);
          return Promise.resolve(
            resolve({
              data: rows,
              count: countExact ? total : null,
              error: null,
            })
          );
        },
      };
      return builder;
    },
  };
  return { db: db as unknown as SupabaseClient, rpcCalls, tables };
}

describe('zonedLocalTimeToUtc', () => {
  it('converts Asia/Jakarta wall time to UTC (UTC+7, no DST)', () => {
    expect(
      zonedLocalTimeToUtc('2026-12-24T09:00', 'Asia/Jakarta').toISOString()
    ).toBe('2026-12-24T02:00:00.000Z');
  });

  it('crosses midnight correctly', () => {
    expect(
      zonedLocalTimeToUtc('2026-12-24T00:30', 'Asia/Jakarta').toISOString()
    ).toBe('2026-12-23T17:30:00.000Z');
  });

  it('rejects malformed local time and unknown timezone', () => {
    expect(() =>
      zonedLocalTimeToUtc('24/12/2026 09:00', 'Asia/Jakarta')
    ).toThrow();
    expect(() =>
      zonedLocalTimeToUtc('2026-12-24T09:00', 'Mars/Olympus')
    ).toThrow();
  });
});

describe('parseScheduleInput', () => {
  const now = new Date('2026-12-23T13:00:00.000Z'); // 20:00 Jakarta

  it('defaults the timezone to Asia/Jakarta', () => {
    const parsed = parseScheduleInput(
      { scheduled_local: '2026-12-24T09:00' },
      now
    );
    expect(parsed.timezone).toBe('Asia/Jakarta');
    expect(parsed.scheduledAtUtc.toISOString()).toBe(
      '2026-12-24T02:00:00.000Z'
    );
  });

  it('rejects a schedule in the past', () => {
    expect(() =>
      parseScheduleInput({ scheduled_local: '2026-12-23T19:00' }, now)
    ).toThrow(/future/);
  });

  it('accepts an ISO instant', () => {
    const parsed = parseScheduleInput(
      { scheduled_at: '2026-12-24T02:00:00.000Z' },
      now
    );
    expect(parsed.scheduledAtUtc.toISOString()).toBe(
      '2026-12-24T02:00:00.000Z'
    );
  });
});

describe('filterByOptIn', () => {
  const contacts = [
    { id: '1', whatsapp_opt_in_status: 'opted_in' },
    { id: '2', whatsapp_opt_in_status: 'unknown' },
    { id: '3', whatsapp_opt_in_status: 'opted_out' },
    { id: '4', whatsapp_opt_in_status: null },
  ];

  it('marketing keeps only opted_in and reports the filtered counts', () => {
    const result = filterByOptIn(contacts, 'Marketing');
    expect(result.eligible.map((c) => c.id)).toEqual(['1']);
    expect(result.filteredUnknown).toBe(2);
    expect(result.filteredOptedOut).toBe(1);
  });

  it('utility templates are not opt-in filtered', () => {
    const result = filterByOptIn(contacts, 'Utility');
    expect(result.eligible).toHaveLength(4);
    expect(result.filteredUnknown).toBe(0);
  });
});

describe('assertTemplateApproved', () => {
  it('accepts APPROVED and rejects everything else', () => {
    expect(() =>
      assertTemplateApproved({ status: 'APPROVED' }, 'promo')
    ).not.toThrow();
    expect(() =>
      assertTemplateApproved({ status: 'PENDING' }, 'promo')
    ).toThrow(/not approved/);
    expect(() => assertTemplateApproved({ status: 'PAUSED' }, 'promo')).toThrow(
      /not approved/
    );
    expect(() => assertTemplateApproved(null, 'promo')).toThrow(/not found/);
  });
});

describe('buildBroadcastReportCsv', () => {
  it('masks phones, quotes fields, and escapes quotes', () => {
    const csv = buildBroadcastReportCsv([
      {
        contact_name: 'Contoh "Satu", Jamaah',
        phone_last4: phoneLast4('+6281200001234'),
        status: 'delivered',
        sent_at: '2026-12-24T02:00:00.000Z',
        delivered_at: '2026-12-24T02:01:00.000Z',
        read_at: null,
        replied_at: null,
        error_message: null,
      },
    ]);
    expect(csv).toContain('"phone_last4"');
    expect(csv).toContain('"1234"');
    expect(csv).not.toContain('6281200001234');
    expect(csv).toContain('"Contoh ""Satu"", Jamaah"');
    expect(csv.endsWith('\n')).toBe(true);
  });
});

describe('claimDueCampaign', () => {
  it('only one of two overlapping ticks wins the claim', async () => {
    const tables: Record<string, Row[]> = {
      broadcasts: [
        {
          id: 'b1',
          account_id: 'a1',
          status: 'scheduled',
          delivery_locked_at: null,
        },
      ],
    };
    const { db } = fakeDb(tables);
    const campaign = { id: 'b1', account_id: 'a1', status: 'scheduled' };
    const now = new Date('2026-12-24T02:00:00.000Z');

    const first = await claimDueCampaign(db, campaign, now);
    const second = await claimDueCampaign(db, campaign, now);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(tables.broadcasts[0].status).toBe('sending');
  });
});

describe('createScheduledCampaign', () => {
  function seed(templateStatus = 'APPROVED', category = 'Marketing') {
    return fakeDb(
      {
        message_templates: [
          {
            id: 't1',
            user_id: 'u1',
            account_id: 'a1',
            name: 'promo_umroh',
            language: 'id',
            category,
            status: templateStatus,
            body_text: 'Assalamualaikum {{1}}',
          },
        ],
        contact_lists: [
          { id: 'list1', account_id: 'a1', name: 'Jamaah contoh' },
        ],
        contact_list_members: [
          { account_id: 'a1', list_id: 'list1', contact_id: 'c1' },
          { account_id: 'a1', list_id: 'list1', contact_id: 'c2' },
          { account_id: 'a1', list_id: 'list1', contact_id: 'c3' },
        ],
        contacts: [
          {
            id: 'c1',
            account_id: 'a1',
            name: 'Contoh Satu',
            phone: '+6281200000001',
            whatsapp_opt_in_status: 'opted_in',
          },
          {
            id: 'c2',
            account_id: 'a1',
            name: 'Contoh Dua',
            phone: '+6281200000002',
            whatsapp_opt_in_status: 'unknown',
          },
          {
            id: 'c3',
            account_id: 'a1',
            name: 'Contoh Tiga',
            phone: '+6281200000003',
            whatsapp_opt_in_status: 'opted_out',
          },
        ],
        contact_custom_values: [],
      },
      (fn, args) => {
        expect(fn).toBe('create_scheduled_broadcast_with_recipients');
        const ids = args.p_contact_ids as string[];
        return {
          data: ids.map((contactId, i) => ({
            broadcast_id: 'b-new',
            recipient_id: `r${i + 1}`,
            contact_id: contactId,
          })),
          error: null,
        };
      }
    );
  }

  it('freezes only opted-in list members and reports filtered counts', async () => {
    const { db, rpcCalls } = seed();
    const created = await createScheduledCampaign(db, 'a1', 'u1', {
      name: 'Promo contoh',
      templateName: 'promo_umroh',
      templateLanguage: 'id',
      contactListId: 'list1',
      variables: { '1': { type: 'field', value: 'name' } },
      schedule: {
        scheduledAtUtc: new Date('2026-12-24T02:00:00.000Z'),
        timezone: 'Asia/Jakarta',
      },
    });

    expect(created.broadcastId).toBe('b-new');
    expect(created.status).toBe('scheduled');
    expect(created.totalRecipients).toBe(1);
    expect(created.filteredUnknown).toBe(1);
    expect(created.filteredOptedOut).toBe(1);
    expect(rpcCalls[0].args.p_contact_ids).toEqual(['c1']);
    expect(rpcCalls[0].args.p_template_params).toEqual([['Contoh Satu']]);
    expect(rpcCalls[0].args.p_scheduled_at).toBe('2026-12-24T02:00:00.000Z');
  });

  it('refuses to schedule a template Meta has not approved', async () => {
    const { db, rpcCalls } = seed('PENDING');
    await expect(
      createScheduledCampaign(db, 'a1', 'u1', {
        name: 'Promo contoh',
        templateName: 'promo_umroh',
        templateLanguage: 'id',
        contactListId: 'list1',
        schedule: {
          scheduledAtUtc: new Date('2026-12-24T02:00:00.000Z'),
          timezone: 'Asia/Jakarta',
        },
      })
    ).rejects.toThrow(/not approved/);
    expect(rpcCalls).toHaveLength(0);
  });

  it('does not call Meta anywhere in campaign creation', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { db } = seed();
    await createScheduledCampaign(db, 'a1', 'u1', {
      name: 'Promo contoh',
      templateName: 'promo_umroh',
      templateLanguage: 'id',
      contactListId: 'list1',
      variables: { '1': { type: 'field', value: 'name' } },
      schedule: null,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

describe('variable mapping completeness', () => {
  it('reports recipients with empty resolved values by count and key only', () => {
    const report = findEmptyVariableValues(
      ['1', '2'],
      new Map([
        ['c1', ['Contoh Satu', 'Februari']],
        ['c2', ['', 'Februari']],
        ['c3', ['Contoh Tiga', ' ']],
      ])
    );
    expect(report).toEqual({ recipients: 2, keys: ['1', '2'] });
  });

  it('rejects unmapped and empty variables before scheduling', () => {
    expect(() =>
      assertVariableValuesComplete('Halo {{1}} {{2}}', { '1': { type: 'static', value: 'x' } }, new Map())
    ).toThrow(/\{\{2\}\}/);
    expect(() =>
      assertVariableValuesComplete(
        'Halo {{1}}',
        { '1': { type: 'field', value: 'name' } },
        new Map([['c1', ['']]])
      )
    ).toThrow(/1 recipient/);
  });

  it('refuses a list campaign when a mapped field is empty for a recipient', async () => {
    const { db, rpcCalls } = seed();
    // No custom value exists, so {{1}} would ship empty.
    await expect(
      createScheduledCampaign(db, 'a1', 'u1', {
        name: 'Promo contoh',
        templateName: 'promo_umroh',
        templateLanguage: 'id',
        contactListId: 'list1',
        variables: { '1': { type: 'custom_field', value: 'field-tanggal' } },
        schedule: null,
      })
    ).rejects.toThrow(/empty value/);
    expect(rpcCalls).toHaveLength(0);
  });
});

});
