'use client';

// Classic chatbot (LabbaikWA): a simple keyword-trigger page on top of
// the existing automations engine (trigger_type 'keyword_match'), not a
// second bot engine. A matching classic trigger wins over the AI
// auto-reply; a non-matching one no longer blocks it.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Loader2, MessageSquareText, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import type { Automation, KeywordMatchTriggerConfig } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  InteractiveBuilder,
  blankListPayload,
} from '@/components/interactive/interactive-builder';
import {
  validateInteractivePayload,
  type InteractiveMessagePayload,
} from '@/lib/whatsapp/interactive';

type MatchMode = KeywordMatchTriggerConfig['match_type'];
type ReplyType = 'text' | 'template' | 'list';

interface TriggerForm {
  id: string | null;
  name: string;
  keywords: string;
  matchMode: MatchMode;
  replyType: ReplyType;
  replyText: string;
  templateName: string;
  templateLanguage: string;
  listPayload: InteractiveMessagePayload;
  isActive: boolean;
}

const EMPTY_FORM: TriggerForm = {
  id: null,
  name: '',
  keywords: '',
  matchMode: 'contains',
  replyType: 'text',
  replyText: '',
  templateName: '',
  templateLanguage: 'id',
  listPayload: blankListPayload(),
  isActive: true,
};

interface StepLike {
  step_type: string;
  step_config: Record<string, unknown>;
  branches?: { yes?: StepLike[]; no?: StepLike[] };
}

function isSimpleStep(steps: StepLike[]): boolean {
  if (steps.length !== 1) return false;
  const step = steps[0];
  const hasBranches =
    (step.branches?.yes?.length ?? 0) > 0 ||
    (step.branches?.no?.length ?? 0) > 0;
  return (
    !hasBranches &&
    (step.step_type === 'send_message' ||
      step.step_type === 'send_template' ||
      step.step_type === 'send_list' ||
      step.step_type === 'send_buttons')
  );
}

export default function ChatbotClassicPage() {
  const t = useTranslations('ChatbotClassic');
  const [triggers, setTriggers] = useState<Automation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<TriggerForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Automation | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/automations');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? t('loadFailed'));
      const all = (body.automations ?? []) as Automation[];
      setTriggers(all.filter((a) => a.trigger_type === 'keyword_match'));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openEdit(trigger: Automation) {
    const cfg = trigger.trigger_config as KeywordMatchTriggerConfig;
    try {
      const res = await fetch(`/api/automations/${trigger.id}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? t('loadFailed'));
      const steps = (body.steps ?? []) as StepLike[];
      if (!isSimpleStep(steps)) {
        toast.error(t('complexAutomation'));
        return;
      }
      const step = steps[0];
      setForm({
        id: trigger.id,
        name: trigger.name,
        keywords: (cfg.keywords ?? []).join(', '),
        matchMode: cfg.match_type ?? 'contains',
        replyType:
          step.step_type === 'send_template'
            ? 'template'
            : step.step_type === 'send_list' || step.step_type === 'send_buttons'
              ? 'list'
              : 'text',
        replyText:
          typeof step.step_config.text === 'string' ? step.step_config.text : '',
        templateName:
          typeof step.step_config.template_name === 'string'
            ? step.step_config.template_name
            : '',
        templateLanguage:
          typeof step.step_config.language === 'string'
            ? step.step_config.language
            : 'id',
        listPayload:
          step.step_type === 'send_list' || step.step_type === 'send_buttons'
            ? (step.step_config as unknown as InteractiveMessagePayload)
            : blankListPayload(),
        isActive: trigger.is_active,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('loadFailed'));
    }
  }

  async function save() {
    if (!form) return;
    const keywords = form.keywords
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (!form.name.trim() || keywords.length === 0) {
      toast.error(t('toastError'));
      return;
    }
    if (form.replyType === 'text' && !form.replyText.trim()) {
      toast.error(t('toastError'));
      return;
    }
    if (form.replyType === 'template' && !form.templateName.trim()) {
      toast.error(t('toastError'));
      return;
    }
    if (form.replyType === 'list') {
      const check = validateInteractivePayload(form.listPayload);
      if (!check.ok) {
        toast.error(check.error);
        return;
      }
    }
    const payload = {
      name: form.name.trim(),
      trigger_type: 'keyword_match',
      trigger_config: {
        keywords,
        match_type: form.matchMode,
        classic_chatbot: true,
      },
      is_active: form.isActive,
      steps: [
        form.replyType === 'list'
          ? {
              step_type:
                form.listPayload.kind === 'list' ? 'send_list' : 'send_buttons',
              step_config: form.listPayload,
            }
          : form.replyType === 'template'
          ? {
              step_type: 'send_template',
              step_config: {
                template_name: form.templateName.trim(),
                language: form.templateLanguage.trim() || 'id',
              },
            }
          : {
              step_type: 'send_message',
              step_config: { text: form.replyText.trim() },
            },
      ],
    };
    setSaving(true);
    try {
      const res = await fetch(
        form.id ? `/api/automations/${form.id}` : '/api/automations',
        {
          method: form.id ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error ?? t('toastError'));
      toast.success(t('toastSaved'));
      setForm(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('toastError'));
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(trigger: Automation, next: boolean) {
    setTriggers((prev) =>
      prev?.map((x) => (x.id === trigger.id ? { ...x, is_active: next } : x)) ??
      prev,
    );
    const res = await fetch(`/api/automations/${trigger.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ is_active: next }),
    });
    if (!res.ok) {
      setTriggers((prev) =>
        prev?.map((x) =>
          x.id === trigger.id ? { ...x, is_active: !next } : x,
        ) ?? prev,
      );
      const body = await res.json().catch(() => ({}));
      toast.error(body?.error ?? t('toastError'));
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    setDeleting(true);
    const res = await fetch(`/api/automations/${pendingDelete.id}`, {
      method: 'DELETE',
    });
    setDeleting(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast.error(body?.error ?? t('toastError'));
      return;
    }
    toast.success(t('toastDeleted'));
    setPendingDelete(null);
    await load();
  }

  const matchLabel = (mode: MatchMode) =>
    mode === 'exact'
      ? t('matchExact')
      : mode === 'starts_with'
        ? t('matchStartsWith')
        : mode === 'word'
          ? t('matchWord')
          : t('matchContains');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold text-foreground">
            <MessageSquareText className="h-5 w-5" />
            {t('title')}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t('description')}
          </p>
        </div>
        <Button onClick={() => setForm({ ...EMPTY_FORM })}>
          <Plus className="mr-2 h-4 w-4" />
          {t('addTrigger')}
        </Button>
      </div>

      {error && (
        <p className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {triggers === null && !error ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : triggers && triggers.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {t('empty')}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {(triggers ?? []).map((trigger) => {
            const cfg = trigger.trigger_config as KeywordMatchTriggerConfig;
            return (
              <Card key={trigger.id}>
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between gap-2 text-base">
                    <span className="truncate">{trigger.name}</span>
                    <Badge variant={trigger.is_active ? 'default' : 'secondary'}>
                      {trigger.is_active ? t('active') : t('inactive')}
                    </Badge>
                  </CardTitle>
                  <CardDescription>
                    {matchLabel(cfg.match_type ?? 'contains')} ·{' '}
                    {t('executions', { count: trigger.execution_count ?? 0 })}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {(cfg.keywords ?? []).map((keyword) => (
                      <Badge key={keyword} variant="outline">
                        {keyword}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <Switch
                      checked={trigger.is_active}
                      onCheckedChange={(next) => void toggleActive(trigger, next)}
                      aria-label={trigger.name}
                    />
                    <div className="flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void openEdit(trigger)}
                      >
                        <Pencil className="mr-1 h-4 w-4" />
                        {t('edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setPendingDelete(trigger)}
                      >
                        <Trash2 className="mr-1 h-4 w-4" />
                        {t('delete')}
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={form !== null} onOpenChange={(open) => !open && setForm(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{form?.id ? t('edit') : t('addTrigger')}</DialogTitle>
            <DialogDescription>{t('description')}</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="classic-name">{t('name')}</Label>
                <Input
                  id="classic-name"
                  value={form.name}
                  placeholder={t('namePlaceholder')}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="classic-keywords">{t('keywords')}</Label>
                <Input
                  id="classic-keywords"
                  value={form.keywords}
                  onChange={(e) => setForm({ ...form, keywords: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">{t('keywordsHint')}</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>{t('matchMode')}</Label>
                  <Select
                    value={form.matchMode}
                    onValueChange={(v) => setForm({ ...form, matchMode: v as MatchMode })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="exact">{t('matchExact')}</SelectItem>
                      <SelectItem value="contains">{t('matchContains')}</SelectItem>
                      <SelectItem value="starts_with">{t('matchStartsWith')}</SelectItem>
                      <SelectItem value="word">{t('matchWord')}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>{t('replyType')}</Label>
                  <Select
                    value={form.replyType}
                    onValueChange={(v) => setForm({ ...form, replyType: v as ReplyType })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="text">{t('replyText')}</SelectItem>
                      <SelectItem value="template">{t('replyTemplate')}</SelectItem>
                      <SelectItem value="list">{t('replyList')}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {form.replyType === 'list' ? (
                <InteractiveBuilder
                  value={form.listPayload}
                  onChange={(listPayload) => setForm({ ...form, listPayload })}
                />
              ) : form.replyType === 'text' ? (
                <div className="space-y-2">
                  <Label htmlFor="classic-reply">{t('replyTextLabel')}</Label>
                  <Textarea
                    id="classic-reply"
                    value={form.replyText}
                    placeholder={t('replyTextPlaceholder')}
                    rows={4}
                    onChange={(e) => setForm({ ...form, replyText: e.target.value })}
                  />
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="classic-template">{t('templateName')}</Label>
                    <Input
                      id="classic-template"
                      value={form.templateName}
                      onChange={(e) =>
                        setForm({ ...form, templateName: e.target.value })
                      }
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="classic-template-lang">{t('templateLanguage')}</Label>
                    <Input
                      id="classic-template-lang"
                      value={form.templateLanguage}
                      onChange={(e) =>
                        setForm({ ...form, templateLanguage: e.target.value })
                      }
                    />
                  </div>
                </div>
              )}
              <div className="flex items-center justify-between gap-4">
                <Label>{t('active')}</Label>
                <Switch
                  checked={form.isActive}
                  onCheckedChange={(next) => setForm({ ...form, isActive: next })}
                />
              </div>
              {form.id && (
                <p className="text-xs text-muted-foreground">
                  <Link
                    href={`/automations/${form.id}`}
                    className="underline underline-offset-2"
                  >
                    {t('openBuilder')}
                  </Link>
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>
              {t('cancel')}
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {saving ? t('saving') : t('save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('deleteTitle')}</DialogTitle>
            <DialogDescription>{t('deleteDesc')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => void confirmDelete()}
              disabled={deleting}
            >
              {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
