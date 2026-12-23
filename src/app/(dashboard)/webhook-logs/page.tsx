'use client';

// LabbaikWA webhook history: summary rows from webhook_delivery_logs
// (migration 079), read through RLS. Payload contents are never stored,
// so there is nothing sensitive to show here.

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface WebhookLogRow {
  id: string;
  direction: 'inbound' | 'outbound';
  source: string;
  event_type: string;
  status: 'received' | 'delivered' | 'failed' | 'ignored';
  http_status: number | null;
  error_message: string | null;
  created_at: string;
}

export default function WebhookLogsPage() {
  const t = useTranslations('WebhookLogs');
  const format = useFormatter();
  const [rows, setRows] = useState<WebhookLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [direction, setDirection] = useState<'all' | 'inbound' | 'outbound'>('all');
  const [status, setStatus] = useState<'all' | WebhookLogRow['status']>('all');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = createClient();
      let query = supabase
        .from('webhook_delivery_logs')
        .select('id, direction, source, event_type, status, http_status, error_message, created_at')
        .order('created_at', { ascending: false })
        .limit(100);
      if (direction !== 'all') query = query.eq('direction', direction);
      if (status !== 'all') query = query.eq('status', status);
      const { data } = await query;
      if (cancelled) return;
      setRows((data as WebhookLogRow[] | null) ?? []);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [direction, status]);

  const selectClass =
    'rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:outline-none';

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-foreground text-2xl font-bold">{t('title')}</h1>
        <p className="text-muted-foreground mt-1 text-sm">{t('subtitle')}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label={t('direction')}
          className={selectClass}
          value={direction}
          onChange={(e) => { setLoading(true); setDirection(e.target.value as typeof direction); }}
        >
          <option value="all">{t('all')}</option>
          <option value="inbound">{t('inbound')}</option>
          <option value="outbound">{t('outbound')}</option>
        </select>
        <select
          aria-label={t('status')}
          className={selectClass}
          value={status}
          onChange={(e) => { setLoading(true); setStatus(e.target.value as typeof status); }}
        >
          <option value="all">{t('all')}</option>
          <option value="received">{t('received')}</option>
          <option value="delivered">{t('delivered')}</option>
          <option value="failed">{t('failed')}</option>
          <option value="ignored">{t('ignored')}</option>
        </select>
      </div>

      {loading ? (
        <div className="flex h-40 items-center justify-center">
          <Loader2 className="text-primary h-6 w-6 animate-spin" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground rounded-xl border border-border bg-card p-4 text-sm">
          {t('empty')}
        </p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('time')}</TableHead>
              <TableHead>{t('direction')}</TableHead>
              <TableHead>{t('event')}</TableHead>
              <TableHead>{t('status')}</TableHead>
              <TableHead>{t('http')}</TableHead>
              <TableHead>{t('error')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="whitespace-nowrap">
                  {format.dateTime(new Date(row.created_at), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </TableCell>
                <TableCell>{t(row.direction)}</TableCell>
                <TableCell>{row.event_type}</TableCell>
                <TableCell>
                  <Badge variant={row.status === 'failed' ? 'destructive' : 'secondary'}>
                    {t(row.status)}
                  </Badge>
                </TableCell>
                <TableCell>{row.http_status ?? '—'}</TableCell>
                <TableCell className="max-w-xs truncate text-muted-foreground">
                  {row.error_message ?? '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
