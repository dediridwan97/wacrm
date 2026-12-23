import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api';
import { decrypt } from '@/lib/whatsapp/encryption';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import {
  assertTemplateApproved,
  phoneLast4,
} from '@/lib/whatsapp/scheduled-campaign';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

// POST /api/whatsapp/broadcast/[id]/test
// Send the campaign's template to one test number (the operator's own
// phone) before the real send, and record the attempt in
// broadcast_test_sends without storing the full number. Body:
// { phone: "+62...", params?: string[] }
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const limit = checkRateLimit(
      `broadcast-test:${userId}`,
      RATE_LIMITS.broadcast
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body)
      return NextResponse.json(
        { error: t('common.invalidJson') },
        { status: 400 }
      );

    const phone = typeof body.phone === 'string' ? body.phone : '';
    const sanitized = sanitizePhoneForMeta(phone);
    if (!isValidE164(sanitized)) {
      return NextResponse.json(
        { error: t('broadcast.invalidPhoneFormat') },
        { status: 400 }
      );
    }
    const testParams = Array.isArray(body.params)
      ? body.params.filter((p: unknown): p is string => typeof p === 'string')
      : [];

    const admin = supabaseAdmin();
    const { data: broadcast } = await admin
      .from('broadcasts')
      .select('id, template_name, template_language')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!broadcast) {
      return NextResponse.json(
        { error: t('broadcast.notFound') },
        { status: 404 }
      );
    }

    const resolvedTemplate = await resolveTemplateRow(
      admin,
      accountId,
      broadcast.template_name,
      broadcast.template_language
    );
    if (resolvedTemplate.malformed) {
      return NextResponse.json(
        { error: t('broadcast.templateMalformed') },
        { status: 500 }
      );
    }
    assertTemplateApproved(resolvedTemplate.row, broadcast.template_name);

    const { data: config, error: configError } = await admin
      .from('whatsapp_config')
      .select('*')
      .eq('account_id', accountId)
      .single();
    if (configError || !config) {
      return NextResponse.json(
        { error: t('common.whatsappNotConfiguredSetup') },
        { status: 400 }
      );
    }

    let messageId: string | null = null;
    let sendError: string | null = null;
    try {
      const result = await sendTemplateMessage({
        phoneNumberId: config.phone_number_id,
        accessToken: decrypt(config.access_token),
        to: sanitized,
        accountId,
        templateName: broadcast.template_name,
        language: resolvedTemplate.language,
        template: resolvedTemplate.row ?? undefined,
        params: testParams,
      });
      messageId = result.messageId;
    } catch (err) {
      sendError = err instanceof Error ? err.message : t('common.unknownError');
    }

    const { data: record } = await admin
      .from('broadcast_test_sends')
      .insert({
        account_id: accountId,
        broadcast_id: id,
        template_name: broadcast.template_name,
        template_language: resolvedTemplate.language,
        recipient_phone_last4: phoneLast4(sanitized),
        whatsapp_message_id: messageId,
        status: messageId ? 'sent' : 'failed',
        error_message: sendError,
        created_by: userId,
      })
      .select('id, status, recipient_phone_last4, created_at')
      .single();

    if (!messageId) {
      return NextResponse.json(
        { error: sendError, test_send: record ?? null },
        { status: 502 }
      );
    }
    return NextResponse.json({ success: true, test_send: record });
  } catch (error) {
    if (error instanceof BroadcastError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error('Error sending broadcast test:', error);
    return toErrorResponse(error);
  }
}
