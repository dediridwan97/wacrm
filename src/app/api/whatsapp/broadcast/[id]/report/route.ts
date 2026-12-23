import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import {
  buildBroadcastReportCsv,
  phoneLast4,
  type ReportRecipientRow,
} from '@/lib/whatsapp/scheduled-campaign';
import { fetchAllPages } from '@/lib/supabase/paged-query';
import { getT } from '@/lib/i18n/translate';

const t = getT('Api');

interface RecipientJoinRow {
  status: string;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  replied_at: string | null;
  error_message: string | null;
  contact:
    | { name: string | null; phone: string | null }
    | { name: string | null; phone: string | null }[]
    | null;
}

// GET /api/whatsapp/broadcast/[id]/report — per-recipient CSV,
// account-scoped, phone numbers masked to the last 4 digits.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, accountId } = await getCurrentAccount();
    const { id } = await params;

    const { data: broadcast } = await supabase
      .from('broadcasts')
      .select('id, name')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!broadcast) {
      return NextResponse.json(
        { error: t('broadcast.notFound') },
        { status: 404 }
      );
    }

    const rows = await fetchAllPages<RecipientJoinRow>((from, to) =>
      supabase
        .from('broadcast_recipients')
        .select(
          'status, sent_at, delivered_at, read_at, replied_at, error_message, contact:contacts(name, phone)'
        )
        .eq('broadcast_id', id)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    );

    const reportRows: ReportRecipientRow[] = rows.map((row) => {
      const contact = Array.isArray(row.contact) ? row.contact[0] : row.contact;
      return {
        contact_name: contact?.name ?? null,
        phone_last4: phoneLast4(contact?.phone),
        status: row.status,
        sent_at: row.sent_at,
        delivered_at: row.delivered_at,
        read_at: row.read_at,
        replied_at: row.replied_at,
        error_message: row.error_message,
      };
    });

    const csv = buildBroadcastReportCsv(reportRows);
    const safeName = String(broadcast.name ?? 'broadcast')
      .replace(/[^a-zA-Z0-9-_]+/g, '-')
      .slice(0, 60);
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="broadcast-${safeName}-report.csv"`,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
