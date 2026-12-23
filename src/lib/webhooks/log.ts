// Ringkas webhook delivery history (migration 079
// `webhook_delivery_logs`). Only metadata is stored — never the payload
// or message contents; `payload_hash` lets an operator correlate a log
// row with a payload they already hold. Best-effort: logging must never
// break webhook processing or delivery.

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface WebhookLogEntry {
  accountId: string | null;
  endpointId?: string | null;
  direction: 'inbound' | 'outbound';
  source: 'meta' | 'wacrm';
  eventType: string;
  status: 'received' | 'delivered' | 'failed' | 'ignored';
  httpStatus?: number | null;
  payload?: string | null;
  errorMessage?: string | null;
}

export function hashPayload(payload: string): string {
  return createHash('sha256').update(payload).digest('hex');
}

export async function logWebhookDelivery(
  db: SupabaseClient,
  entry: WebhookLogEntry,
): Promise<void> {
  try {
    await db.from('webhook_delivery_logs').insert({
      account_id: entry.accountId,
      endpoint_id: entry.endpointId ?? null,
      direction: entry.direction,
      source: entry.source,
      event_type: entry.eventType,
      status: entry.status,
      http_status: entry.httpStatus ?? null,
      attempt: 1,
      payload_hash: entry.payload ? hashPayload(entry.payload) : null,
      // Cap the error text; it can echo a remote response body.
      error_message: entry.errorMessage
        ? entry.errorMessage.slice(0, 500)
        : null,
    });
  } catch {
    // History is observability, not part of the delivery contract.
  }
}
