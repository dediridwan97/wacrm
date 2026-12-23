import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import { duplicateCampaign } from '@/lib/whatsapp/campaign-control';

// POST /api/whatsapp/broadcast/[id]/duplicate
// Duplicate a campaign into a fresh draft without recipients or schedule.
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const { id } = await params;
    const result = await duplicateCampaign(supabaseAdmin(), accountId, userId, id);
    return NextResponse.json({
      success: true,
      broadcast_id: result.broadcastId,
      status: 'draft',
    });
  } catch (error) {
    if (error instanceof BroadcastError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error('Error duplicating broadcast:', error);
    return toErrorResponse(error);
  }
}
