import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

const OPT_IN_STATUSES = ['unknown', 'opted_in', 'opted_out'] as const;

/**
 * Record a contact's WhatsApp opt-in state. This is the evidence a
 * marketing campaign checks before sending, so the source is required
 * when marking someone opted in — "someone on the team said so" is not
 * a source a quality-rating appeal can use.
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body)
      return NextResponse.json(
        { error: t('common.invalidJson') },
        { status: 400 }
      );

    const status = body.whatsapp_opt_in_status;
    if (!OPT_IN_STATUSES.includes(status)) {
      return NextResponse.json(
        { error: t('contacts.optInStatusInvalid') },
        { status: 400 }
      );
    }
    const source =
      typeof body.whatsapp_opt_in_source === 'string'
        ? body.whatsapp_opt_in_source.trim()
        : '';
    if (status === 'opted_in' && !source) {
      return NextResponse.json(
        { error: t('contacts.optInSourceRequired') },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      whatsapp_opt_in_status: status,
      updated_at: now,
    };
    if (status === 'opted_in') {
      patch.whatsapp_opt_in_source = source;
      patch.whatsapp_opt_in_at = now;
      patch.whatsapp_opt_out_at = null;
    } else if (status === 'opted_out') {
      patch.whatsapp_opt_out_at = now;
      if (source) patch.whatsapp_opt_in_source = source;
    } else {
      patch.whatsapp_opt_in_source = source || null;
      patch.whatsapp_opt_in_at = null;
      patch.whatsapp_opt_out_at = null;
    }

    const { data, error } = await supabaseAdmin()
      .from('contacts')
      .update(patch)
      .eq('id', id)
      .eq('account_id', accountId)
      .select(
        'id, name, phone, whatsapp_opt_in_status, whatsapp_opt_in_source, whatsapp_opt_in_at, whatsapp_opt_out_at'
      )
      .maybeSingle();
    if (error)
      return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) {
      return NextResponse.json(
        { error: t('contacts.notFound') },
        { status: 404 }
      );
    }
    return NextResponse.json({ contact: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
