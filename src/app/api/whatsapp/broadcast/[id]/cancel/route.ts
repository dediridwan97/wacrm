import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import { cancelCampaign } from '@/lib/whatsapp/campaign-control';

// POST /api/whatsapp/broadcast/[id]/cancel
// Cancel a draft, scheduled, or paused campaign. A sending campaign
// must be paused first, so a cancel never races a running pass.
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const result = await cancelCampaign(supabaseAdmin(), accountId, id);
    return NextResponse.json({ success: true, broadcast_id: id, ...result });
  } catch (error) {
    if (error instanceof BroadcastError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error('Error cancelling broadcast:', error);
    return toErrorResponse(error);
  }
}
