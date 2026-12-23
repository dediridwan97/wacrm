import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');
const MAX_MEMBERS_PER_CALL = 1000;

function parseContactIds(body: unknown): string[] | null {
  if (!body || typeof body !== 'object') return null;
  const raw = (body as { contact_ids?: unknown }).contact_ids;
  if (!Array.isArray(raw)) return null;
  const ids = raw.filter(
    (v): v is string => typeof v === 'string' && v.length > 0
  );
  return [...new Set(ids)].slice(0, MAX_MEMBERS_PER_CALL);
}

async function requireList(
  accountId: string,
  listId: string
): Promise<boolean> {
  const { data } = await supabaseAdmin()
    .from('contact_lists')
    .select('id')
    .eq('id', listId)
    .eq('account_id', accountId)
    .maybeSingle();
  return Boolean(data);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId, userId } = await requireRole('agent');
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const contactIds = parseContactIds(body);
    if (!contactIds || contactIds.length === 0) {
      return NextResponse.json(
        { error: t('contactLists.contactIdsRequired') },
        { status: 400 }
      );
    }
    if (!(await requireList(accountId, id))) {
      return NextResponse.json(
        { error: t('contactLists.notFound') },
        { status: 404 }
      );
    }

    // Only contacts of this account can join; ids from another account
    // are reported back as skipped rather than silently accepted. The
    // composite foreign key in migration 079 backstops this.
    const { data: contacts, error: contactsError } = await supabaseAdmin()
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .in('id', contactIds);
    if (contactsError) {
      return NextResponse.json(
        { error: contactsError.message },
        { status: 500 }
      );
    }
    const validIds = new Set((contacts ?? []).map((c) => c.id));
    const rows = contactIds
      .filter((contactId) => validIds.has(contactId))
      .map((contactId) => ({
        account_id: accountId,
        list_id: id,
        contact_id: contactId,
        added_by: userId,
      }));

    let added = 0;
    if (rows.length > 0) {
      const { data, error } = await supabaseAdmin()
        .from('contact_list_members')
        .upsert(rows, {
          onConflict: 'list_id,contact_id',
          ignoreDuplicates: true,
        })
        .select('contact_id');
      if (error)
        return NextResponse.json({ error: error.message }, { status: 500 });
      added = data?.length ?? 0;
    }

    return NextResponse.json({
      success: true,
      added,
      already_member: rows.length - added,
      skipped_not_in_account: contactIds.length - rows.length,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { accountId } = await requireRole('agent');
    const { id } = await params;
    const body = await request.json().catch(() => null);
    const contactIds = parseContactIds(body);
    if (!contactIds || contactIds.length === 0) {
      return NextResponse.json(
        { error: t('contactLists.contactIdsRequired') },
        { status: 400 }
      );
    }
    if (!(await requireList(accountId, id))) {
      return NextResponse.json(
        { error: t('contactLists.notFound') },
        { status: 404 }
      );
    }

    const { data, error } = await supabaseAdmin()
      .from('contact_list_members')
      .delete()
      .eq('account_id', accountId)
      .eq('list_id', id)
      .in('contact_id', contactIds)
      .select('contact_id');
    if (error)
      return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ success: true, removed: data?.length ?? 0 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
