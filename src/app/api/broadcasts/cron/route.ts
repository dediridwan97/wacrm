import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { runDueCampaigns } from '@/lib/whatsapp/scheduled-campaign';

// The fan-out is sequential over up to 1 000 recipients per campaign.
export const maxDuration = 300;

/**
 * Tick for scheduled campaigns. Meant to be hit every minute by Vercel
 * Cron or an external pinger, with the same shared secret pattern as
 * the automations and flows crons (`x-cron-secret` header matching
 * AUTOMATION_CRON_SECRET). Claiming is a conditional UPDATE per
 * campaign, so overlapping ticks cannot send a campaign twice.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 });
  }
  const supplied = request.headers.get('x-cron-secret') ?? '';
  const suppliedBuf = Buffer.from(supplied);
  const expectedBuf = Buffer.from(expected);
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await runDueCampaigns(supabaseAdmin());
    return NextResponse.json(result);
  } catch (err) {
    console.error('[broadcasts-cron] tick failed:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'cron tick failed' },
      { status: 500 }
    );
  }
}
