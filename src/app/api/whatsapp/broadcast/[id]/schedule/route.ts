import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import {
  parseScheduleInput,
  scheduleExistingCampaign,
} from '@/lib/whatsapp/scheduled-campaign';

// POST /api/whatsapp/broadcast/[id]/schedule
// Schedule a draft (freezing its contact-list audience, opt-in
// enforced) or move an already-scheduled campaign. Body:
// { scheduled_local: "2026-12-24T09:00", timezone: "Asia/Jakarta",
//   contact_list_id?, variables? } or { scheduled_at: "<ISO>" }.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body)
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });

    const schedule = parseScheduleInput(body);
    const result = await scheduleExistingCampaign(
      supabaseAdmin(),
      accountId,
      id,
      schedule,
      {
        contactListId:
          typeof body.contact_list_id === 'string'
            ? body.contact_list_id
            : null,
        variables:
          body.variables && typeof body.variables === 'object'
            ? body.variables
            : undefined,
      }
    );

    return NextResponse.json({
      success: true,
      broadcast_id: result.broadcastId,
      status: 'scheduled',
      scheduled_at: result.scheduledAt,
      timezone: result.timezone,
      total_recipients: result.totalRecipients,
      filtered_unknown_opt_in: result.filteredUnknown,
      filtered_opted_out: result.filteredOptedOut,
    });
  } catch (error) {
    if (error instanceof BroadcastError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error('Error scheduling broadcast:', error);
    return toErrorResponse(error);
  }
}
