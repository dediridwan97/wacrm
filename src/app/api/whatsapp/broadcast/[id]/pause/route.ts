import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import { pauseCampaign } from '@/lib/whatsapp/campaign-control';

// POST /api/whatsapp/broadcast/[id]/pause
// Pause a scheduled or sending campaign. A running pass stops at the
// next recipient boundary; the delivery lease is left for it to release.
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const result = await pauseCampaign(supabaseAdmin(), accountId, id);
    return NextResponse.json({ success: true, broadcast_id: id, ...result });
  } catch (error) {
    if (error instanceof BroadcastError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error('Error pausing broadcast:', error);
    return toErrorResponse(error);
  }
}
