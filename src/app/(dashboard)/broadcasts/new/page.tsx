'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { toast } from 'sonner';
import { MessageTemplate } from '@/types';
import { Step1ChooseTemplate } from '@/components/broadcasts/step1-choose-template';
import { Step2SelectAudience } from '@/components/broadcasts/step2-select-audience';
import { Step3Personalize } from '@/components/broadcasts/step3-personalize';
import {
  Step4ScheduleSend,
  type BroadcastSendMode,
} from '@/components/broadcasts/step4-schedule-send';
import { useBroadcastSending } from '@/hooks/use-broadcast-sending';
import type { AudienceConfig } from '@/lib/broadcast-audience';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';

const steps = [
  { label: 'template', key: 'template' },
  { label: 'audience', key: 'audience' },
  { label: 'personalize', key: 'personalize' },
  { label: 'send', key: 'send' },
] as const;

export default function NewBroadcastPage() {
  const router = useRouter();
  const t = useTranslations('Broadcasts.new');
  const { accountId } = useAuth();
  const { createAndSendBroadcast, isProcessing, progress } =
    useBroadcastSending();

  const [currentStep, setCurrentStep] = useState(0);
  const [template, setTemplate] = useState<MessageTemplate | null>(null);
  const [audience, setAudience] = useState<AudienceConfig>({ type: 'all' });
  const [variables, setVariables] = useState<
    Record<string, { type: 'static' | 'field' | 'custom_field'; value: string }>
  >({});
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');
  const [name, setName] = useState('');
  const [sendMode, setSendMode] = useState<BroadcastSendMode>('now');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [draftId, setDraftId] = useState<string | null>(null);

  async function handleSend() {
    if (!template) return;

    // List campaigns (and therefore scheduled ones) are created
    // server-side: opt-in is enforced there, recipients are frozen,
    // and the cron tick owns a future send. Other audiences keep the
    // existing browser-driven send-now flow.
    if (audience.type === 'list' && audience.contactListId) {
      try {
        const res = await fetch('/api/whatsapp/broadcast', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            template_name: template.name,
            template_language: template.language ?? 'en_US',
            contact_list_id: audience.contactListId,
            variables,
            header_media_url: headerMediaUrl || undefined,
            ...(sendMode === 'scheduled'
              ? { scheduled_local: scheduledLocal, timezone: 'Asia/Jakarta' }
              : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || t('broadcastFailed'));
        const filtered =
          (data.filtered_unknown_opt_in ?? 0) + (data.filtered_opted_out ?? 0);
        toast.success(
          sendMode === 'scheduled'
            ? t('toastScheduled', {
                count: data.total_recipients ?? 0,
                filtered,
              })
            : t('toastListSent', {
                count: data.total_recipients ?? 0,
                filtered,
              })
        );
        router.push(`/broadcasts/${data.broadcast_id}`);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : t('broadcastFailed');
        console.error('Broadcast failed:', err);
        toast.error(message);
      }
      return;
    }

    try {
      const { broadcastId, interruption } = await createAndSendBroadcast({
        name,
        template,
        audience: {
          type: audience.type,
          tagIds: audience.tagIds,
          customField: audience.customField,
          csvContacts: audience.csvContacts,
          excludeTagIds: audience.excludeTagIds,
          countryCode: audience.countryCode,
        },
        variables,
        headerMediaUrl,
      });
      if (interruption === 'lease_lost') toast.warning(t('toastSendTakenOver'));
      if (interruption === 'lease_error')
        toast.error(t('toastSendInterrupted'));
      router.push(`/broadcasts/${broadcastId}`);
    } catch (err) {
      // Previously swallowed with console.error — the wizard would
      // just no-op, leaving the user confused. Surface the reason.
      const message = err instanceof Error ? err.message : t('broadcastFailed');
      console.error('Broadcast failed:', err);
      toast.error(message);
    }
  }

  /**
   * Writes a draft broadcast row — no recipients, no sending. The user
   * can revisit it via the list page to finish the flow later. We
   * don't persist the in-progress audience/variable config here
   * because the current schema doesn't carry it past `audience_filter`
   * and `template_variables`; those are enough for the user to
   * recognize the draft but not to exactly round-trip into the wizard.
   * A full resume-draft UX is a future polish.
   */
  async function handleSaveDraft() {
    if (!template || !name.trim()) {
      toast.error(t('toastGiveName'));
      return;
    }
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) {
      toast.error(t('toastNotSignedIn'));
      return;
    }
    if (!accountId) {
      toast.error(t('toastNotLinked'));
      return;
    }

    const { data: draft, error } = await supabase
      .from('broadcasts')
      .insert({
        user_id: user.id,
        account_id: accountId,
        name: name.trim(),
        template_name: template.name,
        template_language: template.language ?? 'en_US',
        template_variables: variables,
        contact_list_id: audience.contactListId ?? null,
        audience_filter: {
          type: audience.type,
          contactListId: audience.contactListId,
          tagIds: audience.tagIds,
          countryCode: audience.countryCode,
        },
        status: 'draft',
        total_recipients: 0,
        sent_count: 0,
        delivered_count: 0,
        read_count: 0,
        replied_count: 0,
        failed_count: 0,
      })
      .select('id')
      .single();

    if (error) {
      toast.error(t('toastFailedDraft', { error: error.message }));
      return;
    }
    toast.success(t('toastDraftSaved'));
    router.push('/broadcasts');
    return draft?.id as string | undefined;
  }

  /**
   * Testing broadcast needs a saved campaign row. Reuse the draft if
   * one was already saved from this wizard session; otherwise save
   * one quietly (no navigation) and test against it.
   */
  async function handleTest(phone: string) {
    if (!template) throw new Error(t('broadcastFailed'));
    let broadcastId = draftId;
    if (!broadcastId) {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user || !accountId) throw new Error(t('toastNotSignedIn'));
      const { data: draft, error } = await supabase
        .from('broadcasts')
        .insert({
          user_id: user.id,
          account_id: accountId,
          name: name.trim(),
          template_name: template.name,
          template_language: template.language ?? 'en_US',
          template_variables: variables,
          contact_list_id: audience.contactListId ?? null,
          audience_filter: {
            type: audience.type,
            contactListId: audience.contactListId,
            tagIds: audience.tagIds,
            countryCode: audience.countryCode,
          },
          status: 'draft',
          total_recipients: 0,
          sent_count: 0,
          delivered_count: 0,
          read_count: 0,
          replied_count: 0,
          failed_count: 0,
        })
        .select('id')
        .single();
      if (error || !draft) {
        throw new Error(error?.message ?? t('broadcastFailed'));
      }
      broadcastId = draft.id;
      setDraftId(draft.id);
    }
    const res = await fetch(`/api/whatsapp/broadcast/${broadcastId}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || t('broadcastFailed'));
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-foreground text-2xl font-bold">{t('title')}</h1>
        <p className="text-muted-foreground mt-1 text-sm">{t('subtitle')}</p>
      </div>

      {/* Step Indicator */}
      <div className="flex items-center justify-between">
        {steps.map((step, index) => {
          const isActive = index === currentStep;
          const isCompleted = index < currentStep;

          return (
            <div key={step.key} className="flex flex-1 items-center">
              <div className="flex items-center gap-2">
                <div
                  className={`flex h-8 w-8 items-center justify-center rounded-full text-xs font-medium transition-all ${
                    isCompleted
                      ? 'bg-primary text-primary-foreground'
                      : isActive
                        ? 'border-primary bg-primary/10 text-primary border-2'
                        : 'border-border bg-muted text-muted-foreground border'
                  }`}
                >
                  {isCompleted ? <Check className="h-4 w-4" /> : index + 1}
                </div>
                <span
                  className={`hidden text-sm font-medium sm:block ${
                    isActive
                      ? 'text-foreground'
                      : isCompleted
                        ? 'text-primary'
                        : 'text-muted-foreground'
                  }`}
                >
                  {t(`steps.${step.label}`)}
                </span>
              </div>
              {index < steps.length - 1 && (
                <div
                  className={`mx-3 h-px flex-1 ${
                    index < currentStep ? 'bg-primary' : 'bg-muted'
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Step Content */}
      <div className="relative min-h-[400px]">
        <div
          className="transition-all duration-300 ease-in-out"
          style={{
            opacity: isProcessing ? 0.6 : 1,
            pointerEvents: isProcessing ? 'none' : 'auto',
          }}
        >
          {currentStep === 0 && (
            <Step1ChooseTemplate
              selectedTemplate={template}
              onSelect={setTemplate}
              onNext={() => setCurrentStep(1)}
              onBack={() => router.push('/broadcasts')}
            />
          )}
          {currentStep === 1 && (
            <Step2SelectAudience
              audience={audience}
              onUpdate={setAudience}
              onNext={() => setCurrentStep(2)}
              onBack={() => setCurrentStep(0)}
            />
          )}
          {currentStep === 2 && template && (
            <Step3Personalize
              template={template}
              variables={variables}
              onUpdate={setVariables}
              headerMediaUrl={headerMediaUrl}
              onHeaderMediaUrlChange={setHeaderMediaUrl}
              contactListId={audience.type === 'list' ? audience.contactListId : undefined}
              onNext={() => setCurrentStep(3)}
              onBack={() => setCurrentStep(1)}
            />
          )}
          {currentStep === 3 && template && (
            <Step4ScheduleSend
              name={name}
              onNameChange={setName}
              template={template}
              audience={audience}
              onSend={handleSend}
              onSaveDraft={handleSaveDraft}
              onTest={handleTest}
              sendMode={sendMode}
              onSendModeChange={setSendMode}
              scheduledLocal={scheduledLocal}
              onScheduledLocalChange={setScheduledLocal}
              onBack={() => setCurrentStep(2)}
              isProcessing={isProcessing}
              progress={progress}
            />
          )}
        </div>
      </div>
    </div>
  );
}
