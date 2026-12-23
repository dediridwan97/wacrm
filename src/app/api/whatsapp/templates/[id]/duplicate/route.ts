import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { buildDuplicateDraft } from '@/lib/whatsapp/template-workspace';
import type { MessageTemplate } from '@/types';

/**
 * POST /api/whatsapp/templates/[id]/duplicate
 *
 * Copies a template into a new LOCAL draft (status DRAFT, no Meta id).
 * Nothing is sent to Meta: the copy only goes for approval when the
 * user explicitly submits it from the builder. Admin-only, matching
 * the other template write routes.
 */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const { supabase, accountId, userId } = await requireRole('admin');

    const { data: source, error: loadError } = await supabase
      .from('message_templates')
      .select('*')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (loadError) {
      return NextResponse.json({ error: loadError.message }, { status: 500 });
    }
    if (!source) {
      return NextResponse.json({ error: 'Template not found' }, { status: 404 });
    }

    const { data: siblings } = await supabase
      .from('message_templates')
      .select('name')
      .eq('account_id', accountId)
      .eq('language', source.language ?? 'id');

    const draft = buildDuplicateDraft(source as MessageTemplate, [
      ...(siblings ?? []).map((row: { name: string }) => row.name),
    ]);

    const { data: created, error: insertError } = await supabase
      .from('message_templates')
      .insert({
        ...draft,
        account_id: accountId,
        user_id: userId,
      })
      .select('*')
      .single();
    if (insertError) {
      return NextResponse.json({ error: insertError.message }, { status: 500 });
    }

    return NextResponse.json({ template: created });
  } catch (err) {
    return toErrorResponse(err);
  }
}
