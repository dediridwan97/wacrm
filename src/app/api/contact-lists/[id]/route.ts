import { NextResponse } from 'next/server';
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { id } = await params;
    const { data: list, error } = await supabase
      .from('contact_lists')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (error)
      return NextResponse.json({ error: error.message }, { status: 500 });
    if (!list) {
      return NextResponse.json(
        { error: t('contactLists.notFound') },
        { status: 404 }
      );
    }

    const { data: members, error: membersError } = await supabase
      .from('contact_list_members')
      .select(
        'contact_id, added_at, contact:contacts(id, name, phone, whatsapp_opt_in_status)'
      )
      .eq('account_id', accountId)
      .eq('list_id', id)
      .order('added_at');
    if (membersError) {
      return NextResponse.json(
        { error: membersError.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      contact_list: { ...list, member_count: members?.length ?? 0 },
      members: members ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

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

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof body.name === 'string') {
      const name = body.name.trim();
      if (!name) {
        return NextResponse.json(
          { error: t('contactLists.nameRequired') },
          { status: 400 }
        );
      }
      patch.name = name;
    }
    if ('description' in body) {
      patch.description =
        typeof body.description === 'string' && body.description.trim()
          ? body.description.trim()
          : null;
    }

    const { data, error } = await supabaseAdmin()
      .from('contact_lists')
      .update(patch)
      .eq('id', id)
      .eq('account_id', accountId)
      .select()
      .maybeSingle();
    if (error) {
      const status = error.code === '23505' ? 409 : 500;
      return NextResponse.json(
        {
          error: status === 409 ? t('contactLists.nameExists') : error.message,
        },
        { status }
      );
    }
    if (!data) {
      return NextResponse.json(
        { error: t('contactLists.notFound') },
        { status: 404 }
      );
    }
    return NextResponse.json({ contact_list: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const { data, error } = await supabaseAdmin()
      .from('contact_lists')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id');
    if (error)
      return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data || data.length === 0) {
      return NextResponse.json(
        { error: t('contactLists.notFound') },
        { status: 404 }
      );
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
