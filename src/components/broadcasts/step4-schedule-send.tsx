'use client';

import { useEffect, useState } from 'react';
import { countAudience, type AudienceConfig } from '@/lib/broadcast-audience';
import { phoneCountryOptions } from '@/lib/contacts/phone-country';
import { createClient } from '@/lib/supabase/client';
import { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  ArrowLeft,
  Send,
  Loader2,
  Users,
  Save,
  CalendarClock,
  FlaskConical,
} from 'lucide-react';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';

export type BroadcastSendMode = 'now' | 'scheduled';

interface Step4Props {
  name: string;
  onNameChange: (name: string) => void;
  template: MessageTemplate;
  audience: AudienceConfig;
  onSend: () => void;
  onSaveDraft?: () => void;
  onTest?: (phone: string) => Promise<void>;
  sendMode: BroadcastSendMode;
  onSendModeChange: (mode: BroadcastSendMode) => void;
  scheduledLocal: string;
  onScheduledLocalChange: (value: string) => void;
  onBack: () => void;
  isProcessing: boolean;
  progress: number;
}

export function Step4ScheduleSend({
  name,
  onNameChange,
  template,
  audience,
  onSend,
  onSaveDraft,
  onTest,
  sendMode,
  onSendModeChange,
  scheduledLocal,
  onScheduledLocalChange,
  onBack,
  isProcessing,
  progress,
}: Step4Props) {
  const t = useTranslations('Broadcasts.wizard');
  const locale = useLocale();
  const [showConfirm, setShowConfirm] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const [testing, setTesting] = useState(false);
  const isListAudience = audience.type === 'list';
  const scheduleValid =
    sendMode === 'now' || (isListAudience && scheduledLocal.length > 0);

  async function handleTest() {
    if (!onTest || !testPhone.trim() || testing) return;
    setTesting(true);
    try {
      await onTest(testPhone.trim());
      toast.success(t('scheduleSend.testSent'));
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('scheduleSend.testFailed')
      );
    } finally {
      setTesting(false);
    }
  }
  const [estimatedReach, setEstimatedReach] = useState<number>(0);
  const [loadingReach, setLoadingReach] = useState(true);

  useEffect(() => {
    async function calculateReach() {
      setLoadingReach(true);
      try {
        setEstimatedReach((await countAudience(createClient(), audience)) ?? 0);
      } catch {
        setEstimatedReach(0);
      } finally {
        setLoadingReach(false);
      }
    }

    calculateReach();
  }, [audience]);

  const audienceLabel =
    audience.type === 'all'
      ? t('scheduleSend.audienceAll')
      : audience.type === 'tags'
        ? t('scheduleSend.audienceTags')
        : audience.type === 'csv'
          ? t('scheduleSend.audienceCsv')
          : audience.type === 'list'
            ? t('scheduleSend.audienceList')
            : t('scheduleSend.audienceField');

  const countryLabel = audience.countryCode
    ? phoneCountryOptions(locale).find(
        (option) => option.callingCode === audience.countryCode
      )?.label
    : undefined;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-foreground text-lg font-semibold">
          {t('scheduleSend.title')}
        </h2>
        <p className="text-muted-foreground mt-1 text-sm">
          {t('scheduleSend.subtitle')}
        </p>
      </div>

      {/* Broadcast Name */}
      <div>
        <label className="text-foreground mb-1.5 block text-sm font-medium">
          {t('scheduleSend.broadcastName')}
        </label>
        <Input
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={t('scheduleSend.broadcastNamePlaceholder')}
          className="border-border bg-muted text-foreground placeholder:text-muted-foreground"
        />
      </div>

      {/* Summary Card */}
      <div className="border-border bg-card/50 space-y-3 rounded-xl border p-4">
        <p className="text-foreground text-sm font-medium">
          {t('scheduleSend.summary')}
        </p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-muted-foreground text-xs">
              {t('scheduleSend.template')}
            </p>
            <p className="text-foreground">{template.name}</p>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">
              {t('scheduleSend.audience')}
            </p>
            <p className="text-foreground">{audienceLabel}</p>
            {countryLabel && (
              <p className="text-muted-foreground text-xs">{countryLabel}</p>
            )}
          </div>
          <div>
            <p className="text-muted-foreground text-xs">
              {t('scheduleSend.estimatedReach')}
            </p>
            <div className="flex items-center gap-1.5">
              {loadingReach ? (
                <Loader2 className="text-primary h-3 w-3 animate-spin" />
              ) : (
                <>
                  <Users className="text-primary h-3.5 w-3.5" />
                  <p className="text-foreground font-medium">
                    {estimatedReach.toLocaleString()}
                  </p>
                </>
              )}
            </div>
          </div>
          <div>
            <p className="text-muted-foreground text-xs">
              {t('scheduleSend.language')}
            </p>
            <p className="text-foreground">{template.language ?? 'en_US'}</p>
          </div>
        </div>
      </div>

      {/* Send mode: scheduling runs server-side for list campaigns so
          opt-in enforcement and the cron tick own the send. */}
      <div className="border-border bg-card/50 space-y-3 rounded-xl border p-4">
        <p className="text-foreground text-sm font-medium">
          {t('scheduleSend.sendMode')}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={sendMode === 'now' ? 'default' : 'outline'}
            onClick={() => onSendModeChange('now')}
            className={
              sendMode === 'now'
                ? 'bg-primary text-primary-foreground'
                : 'border-border text-muted-foreground'
            }
          >
            <Send className="h-4 w-4" />
            {t('scheduleSend.sendNowMode')}
          </Button>
          <Button
            type="button"
            variant={sendMode === 'scheduled' ? 'default' : 'outline'}
            onClick={() => onSendModeChange('scheduled')}
            disabled={!isListAudience}
            className={
              sendMode === 'scheduled'
                ? 'bg-primary text-primary-foreground'
                : 'border-border text-muted-foreground'
            }
          >
            <CalendarClock className="h-4 w-4" />
            {t('scheduleSend.scheduleMode')}
          </Button>
        </div>
        {sendMode === 'scheduled' && (
          <div>
            <label className="text-foreground mb-1.5 block text-sm font-medium">
              {t('scheduleSend.scheduleAt')}
            </label>
            <Input
              type="datetime-local"
              value={scheduledLocal}
              onChange={(e) => onScheduledLocalChange(e.target.value)}
              className="border-border bg-muted text-foreground"
            />
          </div>
        )}
        {isListAudience && (
          <p className="text-muted-foreground text-xs">
            {t('scheduleSend.optInNote')}
          </p>
        )}
      </div>

      {/* Testing broadcast to the operator's own number */}
      {onTest && (
        <div className="border-border bg-card/50 space-y-3 rounded-xl border p-4">
          <p className="text-foreground flex items-center gap-2 text-sm font-medium">
            <FlaskConical className="text-primary h-4 w-4" />
            {t('scheduleSend.testTitle')}
          </p>
          <p className="text-muted-foreground text-xs">
            {t('scheduleSend.testDesc')}
          </p>
          <div className="flex gap-2">
            <Input
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
              placeholder={t('scheduleSend.testPhonePlaceholder')}
              className="border-border bg-muted text-foreground placeholder:text-muted-foreground"
            />
            <Button
              type="button"
              variant="outline"
              onClick={handleTest}
              disabled={
                !testPhone.trim() || !name.trim() || testing || isProcessing
              }
              className="border-border text-muted-foreground"
            >
              {testing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {t('scheduleSend.testButton')}
            </Button>
          </div>
        </div>
      )}

      {/* Processing overlay */}
      {isProcessing && (
        <div className="border-primary/20 bg-primary/5 rounded-xl border p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Loader2 className="text-primary h-4 w-4 animate-spin" />
              <p className="text-foreground text-sm font-medium">
                {t('scheduleSend.sending')}
              </p>
            </div>
            <span className="text-primary text-xs font-medium">
              {progress}%
            </span>
          </div>
          <div className="bg-muted h-1.5 w-full rounded-full">
            <div
              className="bg-primary h-1.5 rounded-full transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      <div className="border-border flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <Button
          variant="outline"
          onClick={onBack}
          disabled={isProcessing}
          className="border-border text-muted-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('back')}
        </Button>

        <div className="flex items-center gap-2">
          {onSaveDraft && (
            <Button
              variant="outline"
              onClick={onSaveDraft}
              disabled={!name.trim() || isProcessing}
              className="border-border text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {t('scheduleSend.saveDraft')}
            </Button>
          )}

          <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
            <DialogTrigger
              render={
                <Button
                  disabled={!name.trim() || isProcessing || !scheduleValid}
                  className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                />
              }
            >
              {sendMode === 'scheduled' ? (
                <CalendarClock className="h-4 w-4" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {sendMode === 'scheduled'
                ? t('scheduleSend.scheduleButton')
                : t('scheduleSend.sendNow')}
            </DialogTrigger>
            <DialogContent className="border-border bg-popover sm:max-w-md">
              <DialogHeader>
                <DialogTitle className="text-popover-foreground">
                  {sendMode === 'scheduled'
                    ? t('scheduleSend.confirmScheduleTitle')
                    : t('scheduleSend.confirmTitle')}
                </DialogTitle>
                <DialogDescription className="text-muted-foreground">
                  {sendMode === 'scheduled'
                    ? t('scheduleSend.confirmScheduleDesc')
                    : t.rich('scheduleSend.confirmDesc', {
                        count: estimatedReach,
                        template: template.name,
                        b: (chunks) => (
                          <span className="text-popover-foreground font-medium">
                            {chunks}
                          </span>
                        ),
                      })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setShowConfirm(false)}
                  className="border-border text-muted-foreground"
                >
                  {t('cancel')}
                </Button>
                <Button
                  onClick={() => {
                    setShowConfirm(false);
                    onSend();
                  }}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  {sendMode === 'scheduled' ? (
                    <CalendarClock className="h-4 w-4" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  {sendMode === 'scheduled'
                    ? t('scheduleSend.scheduleButton')
                    : t('scheduleSend.sendNow')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>
    </div>
  );
}
