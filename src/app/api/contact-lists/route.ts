import { NextResponse } from 'next/server';
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

// Contact lists — explicit campaign audiences, separate from free-form
// tags. Reads are RLS-scoped through the user client; writes go through
// the service-role client after an explicit agent role check, the same
// pattern as quick replies and automations.

export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { data: lists, error } = await supabase
      .from('contact_lists')
      .select('*')
      .eq('account_id', accountId)
      .order('name');
    if (error)
      return NextResponse.json({ error: error.message }, { status: 500 });

    // Member counts in one extra query, tallied here — list counts are
    // small (one account's lists), so no aggregate RPC is warranted.
    const { data: members, error: membersError } = await supabase
      .from('contact_list_members')
      .select('list_id')
      .eq('account_id', accountId);
    if (membersError) {
      return NextResponse.json(
        { error: membersError.message },
        { status: 500 }
      );
    }
    const counts = new Map<string, number>();
    for (const row of members ?? []) {
      counts.set(row.list_id, (counts.get(row.list_id) ?? 0) + 1);
    }

    return NextResponse.json({
      contact_lists: (lists ?? []).map((list) => ({
        ...list,
        member_count: counts.get(list.id) ?? 0,
      })),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const body = await request.json().catch(() => null);
    if (!body)
      return NextResponse.json(
        { error: t('common.invalidJson') },
        { status: 400 }
      );

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return NextResponse.json(
        { error: t('contactLists.nameRequired') },
        { status: 400 }
      );
    }
    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : null;

    const { data, error } = await supabaseAdmin()
      .from('contact_lists')
      .insert({ account_id: accountId, name, description, created_by: userId })
      .select()
      .single();
    if (error) {
      const status = error.code === '23505' ? 409 : 500;
      return NextResponse.json(
        {
          error: status === 409 ? t('contactLists.nameExists') : error.message,
        },
        { status }
      );
    }
    return NextResponse.json(
      { contact_list: { ...data, member_count: 0 } },
      { status: 201 }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
