'use client';

// LabbaikWA overview extras: WhatsApp number quality/limit status
// (served from the migration-079 cache by /api/whatsapp/health) and
// quick actions into the campaign/contact/template/chatbot flows.
// A disconnected number is shown honestly — no invented numbers.

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  FileText,
  MessageSquareText,
  Radio,
  Signal,
  Users,
} from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import type { PhoneHealth } from '@/lib/whatsapp/phone-health';
import { buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { cn } from '@/lib/utils';

const DOT_CLASS = {
  GREEN: 'bg-status-good',
  YELLOW: 'bg-status-warning',
  RED: 'bg-status-critical',
  UNKNOWN: 'bg-muted-foreground/60',
} as const;

export function NumberStatusCard() {
  const t = useTranslations('Dashboard.overview.numberStatus');
  const tHealth = useTranslations('Dashboard.overview.health');
  const format = useFormatter();
  const [health, setHealth] = useState<PhoneHealth | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/whatsapp/health')
      .then((res) => (res.ok ? (res.json() as Promise<PhoneHealth>) : null))
      .then((body) => {
        if (!cancelled) {
          setHealth(body);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const limit =
    health?.limit?.kind === 'unlimited'
      ? tHealth('unlimited')
      : health?.limit
        ? tHealth('perDay', {
            count: format.number(health.limit.perDay, { notation: 'compact' }),
          })
        : null;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <Signal className="h-4 w-4" />
          {t('title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {!loaded ? (
          <p className="text-muted-foreground">…</p>
        ) : !health || health.state === 'disconnected' ? (
          <>
            <p className="text-muted-foreground">{t('notConnected')}</p>
            <Link
              href="/settings?tab=whatsapp"
              className={buttonVariants({ size: 'sm', variant: 'outline' })}
            >
              {t('connect')}
            </Link>
          </>
        ) : health.state === 'unavailable' ? (
          <p className="text-muted-foreground">{t('unavailable')}</p>
        ) : (
          <>
            {health.displayPhoneNumber && (
              <p className="font-medium text-foreground">
                {health.displayPhoneNumber}
              </p>
            )}
            <p className="flex items-center gap-2 text-muted-foreground">
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  DOT_CLASS[health.quality],
                )}
                aria-hidden
              />
              {t('quality')}: {tHealth(`quality.${health.quality}`)}
            </p>
            {limit && (
              <p className="text-muted-foreground">
                {t('limit')}: {limit}
              </p>
            )}
            {health.checkedAt && (
              <p className="text-xs text-muted-foreground">
                {t('checkedAt', {
                  time: format.dateTime(new Date(health.checkedAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function QuickActionsCard() {
  const t = useTranslations('Dashboard.overview.quickActions');
  const actions = [
    { href: '/broadcasts/new', label: t('newCampaign'), icon: Radio },
    { href: '/contacts', label: t('contacts'), icon: Users },
    { href: '/settings?tab=templates', label: t('templates'), icon: FileText },
    { href: '/chatbot', label: t('chatbot'), icon: MessageSquareText },
  ];
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-2">
        {actions.map((action) => (
          <Link
            key={action.href}
            href={action.href}
            className={cn(
              buttonVariants({ variant: 'outline' }),
              'justify-start',
            )}
          >
            <action.icon className="mr-2 h-4 w-4" />
            {action.label}
          </Link>
        ))}
      </CardContent>
    </Card>
  );
}
