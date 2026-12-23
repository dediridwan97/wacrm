'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/**
 * Pilihan transport WhatsApp: Cloud API resmi Meta (default) atau
 * OpenWA tidak resmi. Secret tidak pernah ditampilkan kembali;
 * kolom kosong berarti pertahankan yang tersimpan.
 */
export function OpenWaConfigCard() {
  const t = useTranslations('Settings.whatsapp.openwa');
  const [transport, setTransport] = useState<'meta' | 'openwa'>('meta');
  const [baseUrl, setBaseUrl] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [apiKeySet, setApiKeySet] = useState(false);
  const [secretSet, setSecretSet] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/whatsapp/openwa-config')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setTransport(d.transport === 'openwa' ? 'openwa' : 'meta');
        setBaseUrl(d.openwa_base_url ?? '');
        setSessionId(d.openwa_session_id ?? '');
        setApiKeySet(Boolean(d.openwa_api_key_set));
        setSecretSet(Boolean(d.openwa_webhook_secret_set));
      })
      .catch(() => undefined);
  }, []);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/whatsapp/openwa-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transport,
          openwa_base_url: baseUrl,
          openwa_session_id: sessionId,
          openwa_api_key: apiKey,
          openwa_webhook_secret: webhookSecret,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || t('saveFailed'));
      toast.success(t('saved'));
      if (apiKey) setApiKeySet(true);
      if (webhookSecret) setSecretSet(true);
      setApiKey('');
      setWebhookSecret('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/openwa/webhook`
      : '/api/openwa/webhook';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('desc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={transport === 'meta' ? 'default' : 'outline'}
            onClick={() => setTransport('meta')}
          >
            {t('metaLabel')}
          </Button>
          <Button
            type="button"
            variant={transport === 'openwa' ? 'default' : 'outline'}
            onClick={() => setTransport('openwa')}
          >
            {t('openwaLabel')}
          </Button>
        </div>

        {transport === 'openwa' && (
          <>
            <Alert variant="destructive">
              <AlertTriangle className="size-4" />
              <AlertTitle>{t('riskTitle')}</AlertTitle>
              <AlertDescription>{t('risk')}</AlertDescription>
            </Alert>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="openwa-base-url">{t('baseUrl')}</Label>
                <Input
                  id="openwa-base-url"
                  placeholder="http://localhost:2785"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="openwa-session-id">{t('sessionId')}</Label>
                <Input
                  id="openwa-session-id"
                  placeholder="labbaikwa"
                  value={sessionId}
                  onChange={(e) => setSessionId(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="openwa-api-key">{t('apiKey')}</Label>
                <Input
                  id="openwa-api-key"
                  type="password"
                  autoComplete="off"
                  placeholder={apiKeySet ? t('secretSet') : 'owa_...'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="openwa-webhook-secret">
                  {t('webhookSecret')}
                </Label>
                <Input
                  id="openwa-webhook-secret"
                  type="password"
                  autoComplete="off"
                  placeholder={secretSet ? t('secretSet') : ''}
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                />
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              {t('webhookHint')}{' '}
              <code className="break-all">{webhookUrl}</code>
            </p>
          </>
        )}

        <Button type="button" onClick={save} disabled={saving}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          {t('save')}
        </Button>
      </CardContent>
    </Card>
  );
}
