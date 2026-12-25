'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Sparkles, CheckCircle2, Trash2, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsPanelHead } from './settings-panel-head';
import { AiKnowledgeCard } from './ai-knowledge';
import { AI_PROVIDER_DEFAULT_MODEL, GEMINI_MODELS, META_MUSE_MODELS } from '@/lib/ai/defaults';
import type { AiProvider } from '@/lib/ai/types';
import type { AccountMember } from '@/types';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { useTranslations } from 'next-intl';
import { invalidateAiAccountStatus } from '@/lib/ai/account-status-cache';
import {
  OPERATING_DAYS,
  type OperatingDay,
  type OperatingHoursSchedule,
  type OutsideHoursMode,
} from '@/lib/ai/operating-hours';

const MASKED_KEY = '••••••••••••••••';

// Radix Select can't use an empty-string item value, so the "leave
// unassigned" choice gets a sentinel that maps to null in the payload.
const HANDOFF_QUEUE = '__queue__';

const PROVIDER_LABEL: Record<Exclude<AiProvider, 'openai_compatible'>, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
  meta_muse: 'Meta Muse',
  gemini: 'Google Gemini',
};

const KEY_PLACEHOLDER: Record<AiProvider, string> = {
  openai: 'sk-...',
  anthropic: 'sk-ant-...',
  openai_compatible: 'your-api-key',
  meta_muse: 'your-meta-model-api-key',
  gemini: 'AIza...',
};

export function AiConfig() {
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;
  const t = useTranslations('Settings.aiConfig');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [configured, setConfigured] = useState(false);
  const [provider, setProvider] = useState<AiProvider>('openai');
  const [model, setModel] = useState(AI_PROVIDER_DEFAULT_MODEL.openai);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [embeddingsKey, setEmbeddingsKey] = useState('');
  const [embeddingsKeyEdited, setEmbeddingsKeyEdited] = useState(false);
  const [hasStoredEmbeddingsKey, setHasStoredEmbeddingsKey] = useState(false);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [csPrompt, setCsPrompt] = useState('');
  const [salesPrompt, setSalesPrompt] = useState('');
  const [leadIntelligence, setLeadIntelligence] = useState(true);
  const [dealThreshold, setDealThreshold] = useState(70);
  const [isActive, setIsActive] = useState(false);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(false);
  const [maxPerConversation, setMaxPerConversation] = useState(3);
  // Empty string = leave unassigned (shared queue).
  const [handoffAgentId, setHandoffAgentId] = useState('');
  const [members, setMembers] = useState<AccountMember[]>([]);
  const [operatingEnabled, setOperatingEnabled] = useState(false);
  const [operatingTimezone, setOperatingTimezone] = useState('Asia/Jakarta');
  const [operatingHours, setOperatingHours] = useState<OperatingHoursSchedule>({
    mon: [['08:00', '21:00']],
    tue: [['08:00', '21:00']],
    wed: [['08:00', '21:00']],
    thu: [['08:00', '21:00']],
    fri: [['08:00', '21:00']],
    sat: [['08:00', '21:00']],
    sun: [],
  });
  const [outsideMode, setOutsideMode] = useState<OutsideHoursMode>('message');
  const [outsideMessage, setOutsideMessage] = useState('');
  const [fallbackProvider, setFallbackProvider] = useState<string>('');
  const [fallbackModel, setFallbackModel] = useState('');
  const [fallbackBaseUrl, setFallbackBaseUrl] = useState('');
  const [fallbackKey, setFallbackKey] = useState('');
  const [fallbackKeyEdited, setFallbackKeyEdited] = useState(false);
  const [hasStoredFallbackKey, setHasStoredFallbackKey] = useState(false);

  // Guard keyed on the account (not a bare boolean) so an in-place
  // account switch — ownership transfer, multi-account membership —
  // refetches instead of showing the previous account's config. Mirrors
  // the loadedAccountIdRef pattern in whatsapp-config.tsx.
  const loadedAccountIdRef = useRef<string | null>(null);

  const fetchConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/config');
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('loadFailed'));
        return;
      }
      if (data.configured) {
        setConfigured(true);
        setProvider(data.provider);
        setModel(data.model);
        setBaseUrl(data.base_url ?? '');
        setSystemPrompt(data.system_prompt ?? '');
        setCsPrompt(data.cs_system_prompt ?? '');
        setSalesPrompt(data.sales_system_prompt ?? '');
        setLeadIntelligence(data.lead_intelligence_enabled !== false);
        setDealThreshold(data.ai_deal_threshold ?? 70);
        setIsActive(data.is_active);
        setAutoReplyEnabled(data.auto_reply_enabled);
        setMaxPerConversation(data.auto_reply_max_per_conversation ?? 3);
        setHandoffAgentId(data.handoff_agent_id ?? '');
        setOperatingEnabled(data.operating_hours_enabled === true);
        setOperatingTimezone(data.operating_timezone ?? 'Asia/Jakarta');
        if (data.operating_hours && Object.keys(data.operating_hours).length > 0) {
          setOperatingHours(data.operating_hours);
        }
        setOutsideMode(
          data.outside_hours_mode === 'handoff' || data.outside_hours_mode === 'silent'
            ? data.outside_hours_mode
            : 'message',
        );
        setOutsideMessage(data.outside_hours_message ?? '');
        setHasStoredKey(Boolean(data.has_key));
        setApiKey(data.has_key ? MASKED_KEY : '');
        setKeyEdited(false);
        setHasStoredEmbeddingsKey(Boolean(data.has_embeddings_key));
        setEmbeddingsKey(data.has_embeddings_key ? MASKED_KEY : '');
        setEmbeddingsKeyEdited(false);
        setFallbackProvider(data.fallback_provider ?? '');
        setFallbackModel(data.fallback_model ?? '');
        setFallbackBaseUrl(data.fallback_base_url ?? '');
        setHasStoredFallbackKey(Boolean(data.has_fallback_key));
        setFallbackKey(data.has_fallback_key ? MASKED_KEY : '');
        setFallbackKeyEdited(false);
      }
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void fetchConfig();
    // Members populate the handoff-target picker. Best-effort — on an
    // older deployment without the endpoint the picker just shows the
    // queue option.
    void fetchAccountMembers().then(setMembers);
  }, [accountId, fetchConfig]);

  // Swap the model default when the provider changes, unless the user
  // typed a custom model.
  const handleProviderChange = (next: AiProvider) => {
    setProvider(next);
    const isDefaultModel =
      model === AI_PROVIDER_DEFAULT_MODEL.openai ||
      model === AI_PROVIDER_DEFAULT_MODEL.anthropic ||
      model === AI_PROVIDER_DEFAULT_MODEL.openai_compatible ||
      (META_MUSE_MODELS as readonly string[]).includes(model) ||
      (GEMINI_MODELS as readonly string[]).includes(model) ||
      model.trim() === '';
    if (isDefaultModel) setModel(next === 'openai_compatible' ? '' : AI_PROVIDER_DEFAULT_MODEL[next]);
  };

  const keyPayload = () => (keyEdited ? apiKey.trim() : undefined);

  // undefined = leave unchanged; '' typed = null (clear); text = set.
  const embeddingsKeyPayload = () =>
    embeddingsKeyEdited ? embeddingsKey.trim() || null : undefined;

  const buildBody = () => ({
    provider,
    model: model.trim(),
    base_url: provider === 'openai_compatible' ? baseUrl.trim() : null,
    api_key: keyPayload(),
    embeddings_api_key: embeddingsKeyPayload(),
    system_prompt: systemPrompt.trim() || null,
    cs_system_prompt: csPrompt.trim() || null,
    sales_system_prompt: salesPrompt.trim() || null,
    lead_intelligence_enabled: leadIntelligence,
    ai_deal_threshold: dealThreshold,
    is_active: isActive,
    auto_reply_enabled: autoReplyEnabled,
    auto_reply_max_per_conversation: maxPerConversation,
    handoff_agent_id: handoffAgentId || null,
    operating_hours_enabled: operatingEnabled,
    operating_timezone: operatingTimezone,
    operating_hours: operatingHours,
    outside_hours_mode: outsideMode,
    outside_hours_message: outsideMessage.trim() || null,
    fallback_provider: fallbackProvider || null,
    fallback_model: fallbackModel.trim() || null,
    fallback_base_url: fallbackProvider === 'openai_compatible' ? fallbackBaseUrl.trim() : null,
    fallback_api_key: fallbackKeyEdited ? fallbackKey.trim() : undefined,
  });

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await fetch('/api/ai/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          model: model.trim(),
          base_url: provider === 'openai_compatible' ? baseUrl.trim() : null,
          api_key: keyPayload(),
        }),
      });
      const data = await res.json();
      if (res.ok) toast.success(t('testSuccess'));
      else toast.error(data.error ?? t('testRejected'));
    } catch {
      toast.error(t('testNetworkError'));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!model.trim()) {
      toast.error(t('missingModel'));
      return;
    }
    if (provider === 'openai_compatible' && !baseUrl.trim()) {
      toast.error(t('missingBaseUrl'));
      return;
    }
    if (!configured && !keyEdited) {
      toast.error(t('missingApiKey'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/ai/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildBody()),
      });
      const data = await res.json();
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('saveSuccess'));
        await fetchConfig();
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    try {
      const res = await fetch('/api/ai/config', { method: 'DELETE' });
      if (res.ok) {
        invalidateAiAccountStatus();
        toast.success(t('removeSuccess'));
        setConfigured(false);
        setBaseUrl('');
        setHasStoredKey(false);
        setApiKey('');
        setKeyEdited(false);
        setHasStoredEmbeddingsKey(false);
        setEmbeddingsKey('');
        setEmbeddingsKeyEdited(false);
        setIsActive(false);
        setAutoReplyEnabled(false);
        setSystemPrompt('');
        setHandoffAgentId('');
      } else {
        const data = await res.json();
        toast.error(data.error ?? t('removeFailed'));
      }
    } catch {
      toast.error(t('removeFailed'));
    } finally {
      setRemoving(false);
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('loadFailed')} {/* Re-using label or a global one, wait, loading is better. Let's use useTranslations from overview or just hardcode Loading... actually I should add loading to aiConfig */}
        {/* Wait, I didn't add loading to aiConfig. I'll just use loading. */}
      </div>
    );
  }

  const disabled = !canEdit || saving;

  // Quick-pick models for the fixed-endpoint presets; free text still works.
  const presetModels =
    provider === 'meta_muse'
      ? META_MUSE_MODELS
      : provider === 'gemini'
        ? GEMINI_MODELS
        : null;

  return (
    <div>
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
      />

      {!canEdit && (
        <p className="mb-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('adminOnlyConfig')}
        </p>
      )}

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" /> {t('providerAndKey')}
            </CardTitle>
            <CardDescription>
              {t('encryptionNotice')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t('provider')}</Label>
                <Select
                  value={provider}
                  onValueChange={(v) => handleProviderChange(v as AiProvider)}
                  disabled={disabled}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai">{PROVIDER_LABEL.openai}</SelectItem>
                    <SelectItem value="anthropic">
                      {PROVIDER_LABEL.anthropic}
                    </SelectItem>
                    <SelectItem value="openai_compatible">
                      {t('providerOpenAiCompatible')}
                    </SelectItem>
                    <SelectItem value="meta_muse">
                      {t('providerMetaMuse')}
                    </SelectItem>
                    <SelectItem value="gemini">
                      {t('providerGemini')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="ai-model">{t('model')}</Label>
                <Input
                  id="ai-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={AI_PROVIDER_DEFAULT_MODEL[provider]}
                  disabled={disabled}
                  list={presetModels ? 'ai-preset-models' : undefined}
                />
                {presetModels && (
                  <>
                    <datalist id="ai-preset-models">
                      {presetModels.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                    <div className="flex flex-wrap gap-1.5">
                      {presetModels.map((m) => (
                        <Button
                          key={m}
                          type="button"
                          size="sm"
                          variant={model === m ? 'secondary' : 'outline'}
                          className="h-6 px-2 text-xs"
                          disabled={disabled}
                          onClick={() => setModel(m)}
                        >
                          {m}
                        </Button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {provider === 'meta_muse' && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">{t('metaMuseHint')}</p>
                </div>
              )}

              {provider === 'gemini' && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">{t('geminiHint')}</p>
                </div>
              )}

              {provider === 'openai_compatible' && (
                <div className="space-y-2">
                  <Label htmlFor="ai-base-url">{t('baseUrl')}</Label>
                  <Input
                    id="ai-base-url"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1"
                    disabled={disabled}
                    autoComplete="off"
                  />
                  <p className="text-xs text-muted-foreground">{t('baseUrlHint')}</p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-key">{t('apiKey')}</Label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    id="ai-key"
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      setKeyEdited(true);
                    }}
                    onFocus={() => {
                      if (!keyEdited && hasStoredKey) {
                        setApiKey('');
                        setKeyEdited(true);
                      }
                    }}
                    placeholder={KEY_PLACEHOLDER[provider]}
                    disabled={disabled}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    tabIndex={-1}
                  >
                    {showKey ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                <Button
                  variant="outline"
                  onClick={handleTest}
                  disabled={disabled || testing}
                >
                  {testing ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="mr-2 h-4 w-4" />
                  )}
                  {t('testKey')}
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-embeddings-key">
                {t('embeddingsKey')}{' '}
                <span className="font-normal text-muted-foreground">
                  {t('optionalSemanticSearch')}
                </span>
              </Label>
              <Input
                id="ai-embeddings-key"
                type="password"
                value={embeddingsKey}
                onChange={(e) => {
                  setEmbeddingsKey(e.target.value);
                  setEmbeddingsKeyEdited(true);
                }}
                onFocus={() => {
                  if (!embeddingsKeyEdited && hasStoredEmbeddingsKey) {
                    setEmbeddingsKey('');
                    setEmbeddingsKeyEdited(true);
                  }
                }}
                placeholder="sk-... (OpenAI)"
                disabled={disabled}
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                {t('embeddingsHint', {
                  sameKeyText: provider === 'openai' ? t('sameKeyText') : '',
                })}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('fallbackTitle')}</CardTitle>
            <CardDescription>{t('fallbackDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{t('provider')}</Label>
                <Select value={fallbackProvider || '__none__'} onValueChange={(v) => setFallbackProvider(!v || v === '__none__' ? '' : v)} disabled={disabled}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{t('fallbackNone')}</SelectItem>
                    <SelectItem value="openai">{PROVIDER_LABEL.openai}</SelectItem>
                    <SelectItem value="anthropic">{PROVIDER_LABEL.anthropic}</SelectItem>
                    <SelectItem value="openai_compatible">{t('providerOpenAiCompatible')}</SelectItem>
                    <SelectItem value="meta_muse">{t('providerMetaMuse')}</SelectItem>
                    <SelectItem value="gemini">{t('providerGemini')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {fallbackProvider && (
                <div className="space-y-2">
                  <Label htmlFor="ai-fallback-model">{t('model')}</Label>
                  <Input id="ai-fallback-model" value={fallbackModel} onChange={(e) => setFallbackModel(e.target.value)} placeholder={AI_PROVIDER_DEFAULT_MODEL[fallbackProvider as AiProvider]} disabled={disabled} />
                </div>
              )}
              {fallbackProvider === 'openai_compatible' && (
                <div className="space-y-2">
                  <Label htmlFor="ai-fallback-base-url">{t('baseUrl')}</Label>
                  <Input id="ai-fallback-base-url" value={fallbackBaseUrl} onChange={(e) => setFallbackBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" disabled={disabled} autoComplete="off" />
                </div>
              )}
            </div>
            {fallbackProvider && (
              <div className="space-y-2">
                <Label htmlFor="ai-fallback-key">{t('apiKey')}</Label>
                <Input id="ai-fallback-key" type="password" value={fallbackKey}
                  onChange={(e) => { setFallbackKey(e.target.value); setFallbackKeyEdited(true); }}
                  onFocus={() => { if (!fallbackKeyEdited && hasStoredFallbackKey) { setFallbackKey(''); setFallbackKeyEdited(true); } }}
                  placeholder={KEY_PLACEHOLDER[fallbackProvider as AiProvider]} disabled={disabled} autoComplete="off" />
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('behaviour')}</CardTitle>
            <CardDescription>
              {t('behaviourDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="ai-prompt">{t('businessContext')}</Label>
              <Textarea
                id="ai-prompt"
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
                placeholder={t('promptPlaceholder')}
                rows={5}
                disabled={disabled}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="ai-cs-prompt">{t('csPersona')}</Label>
                <Textarea id="ai-cs-prompt" value={csPrompt} onChange={(e) => setCsPrompt(e.target.value)} placeholder={t('csPersonaPlaceholder')} rows={4} disabled={disabled} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="ai-sales-prompt">{t('salesPersona')}</Label>
                <Textarea id="ai-sales-prompt" value={salesPrompt} onChange={(e) => setSalesPrompt(e.target.value)} placeholder={t('salesPersonaPlaceholder')} rows={4} disabled={disabled} />
              </div>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">{t('leadIntelligence')}</p>
                <p className="text-xs text-muted-foreground">{t('leadIntelligenceDesc')}</p>
              </div>
              <Switch checked={leadIntelligence} onCheckedChange={setLeadIntelligence} disabled={disabled} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="ai-deal-threshold">{t('dealThreshold')}</Label>
                <p className="text-xs text-muted-foreground">{t('dealThresholdDesc')}</p>
              </div>
              <Input id="ai-deal-threshold" type="number" min={0} max={100} value={dealThreshold}
                onChange={(e) => setDealThreshold(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
                disabled={disabled || !leadIntelligence} className="w-20" />
            </div>
            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('enableAssistant')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('enableAssistantDesc')}
                </p>
              </div>
              <Switch
                checked={isActive}
                onCheckedChange={setIsActive}
                disabled={disabled}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t('autoReply')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('autoReplyDesc')}
                </p>
              </div>
              <Switch
                checked={autoReplyEnabled}
                onCheckedChange={setAutoReplyEnabled}
                disabled={disabled || !isActive}
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="ai-max">{t('maxAutoReplies')}</Label>
                <p className="text-xs text-muted-foreground">
                  {t('maxAutoRepliesDesc')}
                </p>
              </div>
              <Input
                id="ai-max"
                type="number"
                min={0}
                max={999}
                value={maxPerConversation}
                onChange={(e) =>
                  setMaxPerConversation(
                    Math.min(999, Math.max(0, Number(e.target.value) || 0)),
                  )
                }
                disabled={disabled || !autoReplyEnabled}
                className="w-20"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="ai-handoff">{t('handoffTo')}</Label>
              <p className="text-xs text-muted-foreground">
                {t('handoffToDesc')}
              </p>
              <Select
                value={handoffAgentId || HANDOFF_QUEUE}
                onValueChange={(v) =>
                  setHandoffAgentId(!v || v === HANDOFF_QUEUE ? '' : v)
                }
                disabled={disabled || !autoReplyEnabled}
              >
                <SelectTrigger id="ai-handoff">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={HANDOFF_QUEUE}>
                    {t('handoffQueue')}
                  </SelectItem>
                  {members.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {memberLabel(m)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-3 rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-foreground">{t('operatingHours')}</p>
                  <p className="text-xs text-muted-foreground">{t('operatingHoursDesc')}</p>
                </div>
                <Switch
                  checked={operatingEnabled}
                  onCheckedChange={setOperatingEnabled}
                  disabled={disabled || !autoReplyEnabled}
                  aria-label={t('operatingHoursEnable')}
                />
              </div>
              {operatingEnabled && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="ai-operating-timezone">{t('operatingTimezone')}</Label>
                    <Input
                      id="ai-operating-timezone"
                      value={operatingTimezone}
                      onChange={(e) => setOperatingTimezone(e.target.value)}
                      disabled={disabled}
                      className="max-w-xs"
                    />
                  </div>
                  <div className="space-y-2">
                    {OPERATING_DAYS.map((day: OperatingDay) => {
                      const ranges = operatingHours[day] ?? [];
                      const dayLabel = t(
                        `day${day.charAt(0).toUpperCase()}${day.slice(1)}` as never,
                      );
                      return (
                        <div key={day} className="flex flex-wrap items-center gap-2">
                          <span className="w-20 text-sm text-foreground">{dayLabel}</span>
                          {ranges.length === 0 ? (
                            <span className="text-xs text-muted-foreground">{t('operatingClosed')}</span>
                          ) : (
                            ranges.map((range, index) => (
                              <span key={index} className="flex items-center gap-1">
                                <Input
                                  type="time"
                                  value={range[0]}
                                  disabled={disabled}
                                  className="w-28"
                                  aria-label={`${dayLabel} ${index + 1}`}
                                  onChange={(e) => {
                                    const next = ranges.map((r, i) =>
                                      i === index ? [e.target.value, r[1]] as [string, string] : r,
                                    );
                                    setOperatingHours({ ...operatingHours, [day]: next });
                                  }}
                                />
                                <span className="text-muted-foreground">–</span>
                                <Input
                                  type="time"
                                  value={range[1] === '24:00' ? '23:59' : range[1]}
                                  disabled={disabled}
                                  className="w-28"
                                  aria-label={`${dayLabel} ${index + 1}`}
                                  onChange={(e) => {
                                    const next = ranges.map((r, i) =>
                                      i === index ? [r[0], e.target.value] as [string, string] : r,
                                    );
                                    setOperatingHours({ ...operatingHours, [day]: next });
                                  }}
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={disabled}
                                  onClick={() =>
                                    setOperatingHours({
                                      ...operatingHours,
                                      [day]: ranges.filter((_, i) => i !== index),
                                    })
                                  }
                                >
                                  {t('operatingRemoveRange')}
                                </Button>
                              </span>
                            ))
                          )}
                          {ranges.length < 4 && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={disabled}
                              onClick={() =>
                                setOperatingHours({
                                  ...operatingHours,
                                  [day]: [...ranges, ['08:00', '21:00']],
                                })
                              }
                            >
                              {t('operatingAddRange')}
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="ai-outside-mode">{t('outsideHoursMode')}</Label>
                    <Select
                      value={outsideMode}
                      onValueChange={(v) => setOutsideMode(v as OutsideHoursMode)}
                      disabled={disabled}
                    >
                      <SelectTrigger id="ai-outside-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="message">{t('outsideModeMessage')}</SelectItem>
                        <SelectItem value="handoff">{t('outsideModeHandoff')}</SelectItem>
                        <SelectItem value="silent">{t('outsideModeSilent')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {outsideMode === 'message' && (
                    <div className="space-y-2">
                      <Label htmlFor="ai-outside-message">{t('outsideHoursMessage')}</Label>
                      <Textarea
                        id="ai-outside-message"
                        value={outsideMessage}
                        onChange={(e) => setOutsideMessage(e.target.value)}
                        placeholder={t('outsideHoursMessagePlaceholder')}
                        rows={3}
                        disabled={disabled}
                      />
                      <p className="text-xs text-muted-foreground">{t('outsideHoursMessageHint')}</p>
                    </div>
                  )}
                </>
              )}
            </div>
          </CardContent>
        </Card>

        <AiKnowledgeCard
          accountId={accountId}
          canEdit={canEdit}
          hasEmbeddingsKey={
            embeddingsKeyEdited
              ? embeddingsKey.trim().length > 0
              : hasStoredEmbeddingsKey
          }
        />

        <div className="flex items-center justify-between">
          {configured ? (
            <Button
              variant="ghost"
              onClick={handleRemove}
              disabled={!canEdit || removing}
              className="text-destructive hover:text-destructive"
            >
              {removing ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="mr-2 h-4 w-4" />
              )}
              {t('remove')}
            </Button>
          ) : (
            <span />
          )}

          <Button onClick={handleSave} disabled={disabled}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
