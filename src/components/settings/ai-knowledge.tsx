'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, Trash2, Pencil, RefreshCw, BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card';
import { useTranslations } from 'next-intl';
import { parseKnowledgeImport, KNOWLEDGE_CATEGORIES } from '@/lib/ai/knowledge-import';
import { AiCatalogSection } from './ai-catalog';

interface DocSummary {
  id: string; title: string; updated_at: string;
  category?: string; is_active?: boolean; valid_until?: string | null;
  source_type?: string; source_name?: string | null;
}

/** Editor target: 'new' when creating, a doc id when editing, null when closed. */
type EditTarget = 'new' | string | null;

export function AiKnowledgeCard({
  accountId,
  canEdit,
  hasEmbeddingsKey,
}: {
  accountId: string | null;
  canEdit: boolean;
  hasEmbeddingsKey: boolean;
}) {
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<EditTarget>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('general');
  const [isActive, setIsActive] = useState(true);
  const [validFrom, setValidFrom] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [sourceName, setSourceName] = useState<string | null>(null);
  const [sourceType, setSourceType] = useState<'manual' | 'file' | 'pdf' | 'website'>('manual');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [importing, setImporting] = useState<'pdf' | 'website' | null>(null);
  const [saving, setSaving] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const loadedAccountIdRef = useRef<string | null>(null);
  const t = useTranslations('Settings.aiKnowledge');

  const fetchDocs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/ai/knowledge');
      const data = await res.json();
      if (res.ok) setDocs(data.documents ?? []);
      else toast.error(data.error ?? t('loadFailed'));
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!accountId || loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void fetchDocs();
  }, [accountId, fetchDocs]);

  const resetMeta = () => { setCategory('general'); setIsActive(true); setValidFrom(''); setValidUntil(''); setSourceName(null); setSourceType('manual'); };
  const openNew = () => { setEditing('new'); setTitle(''); setContent(''); resetMeta(); };
  const importFile = async (file: File) => {
    try {
      if (file.size > 2_000_000) throw new Error('too_large');
      const parsed = parseKnowledgeImport(file.name, await file.text());
      setEditing('new'); setTitle(parsed.title); setContent(parsed.content);
      resetMeta(); setCategory('product'); setSourceType('file'); setSourceName(file.name);
    } catch { toast.error(t('importFailed')); }
  };

  const applyImportPreview = (data: { title?: string; content?: string; source_type?: string; source_name?: string; duplicate?: { title?: string } | null }) => {
    setEditing('new'); setTitle(data.title ?? ''); setContent(data.content ?? '');
    resetMeta(); setCategory('product');
    setSourceType(data.source_type === 'pdf' ? 'pdf' : 'website');
    setSourceName(data.source_name ?? null);
    toast.success(t('importPreviewReady'));
    if (data.duplicate) toast.warning(t('importDuplicate', { title: data.duplicate.title ?? '' }));
  };
  const importPdf = async (file: File) => {
    if (file.size > 10_000_000) { toast.error(t('importPdfFailed')); return; }
    setImporting('pdf');
    try {
      const form = new FormData(); form.append('file', file);
      const res = await fetch('/api/ai/knowledge/import', { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(data.error ?? t('importPdfFailed')); return; }
      applyImportPreview(data);
    } catch { toast.error(t('importPdfFailed')); } finally { setImporting(null); }
  };
  const importWebsite = async () => {
    if (!websiteUrl.trim()) return;
    setImporting('website');
    try {
      const res = await fetch('/api/ai/knowledge/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: websiteUrl.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(data.error ?? t('importWebsiteFailed')); return; }
      setWebsiteUrl('');
      applyImportPreview(data);
    } catch { toast.error(t('importWebsiteFailed')); } finally { setImporting(null); }
  };

  const openEdit = async (id: string) => {
    try {
      const res = await fetch(`/api/ai/knowledge/${id}`);
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? t('openFailed'));
        return;
      }
      setEditing(id);
      setTitle(data.title ?? '');
      setContent(data.content ?? '');
      setCategory(data.category ?? 'general');
      setIsActive(data.is_active !== false);
      setValidFrom(data.valid_from ? String(data.valid_from).slice(0, 10) : '');
      setValidUntil(data.valid_until ? String(data.valid_until).slice(0, 10) : '');
      setSourceName(data.source_name ?? null);
      setSourceType(['file','pdf','website'].includes(data.source_type) ? data.source_type : 'manual');
    } catch {
      toast.error(t('openFailed'));
    }
  };

  const cancelEdit = () => { setEditing(null); setTitle(''); setContent(''); resetMeta(); };

  const save = async () => {
    if (!title.trim() || !content.trim()) {
      toast.error(t('titleContentRequired'));
      return;
    }
    setSaving(true);
    try {
      const isNew = editing === 'new';
      const res = await fetch(
        isNew ? '/api/ai/knowledge' : `/api/ai/knowledge/${editing}`,
        {
          method: isNew ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim(), content: content.trim(), category,
            is_active: isActive,
            valid_from: validFrom ? new Date(validFrom).toISOString() : null,
            valid_until: validUntil ? new Date(validUntil).toISOString() : null,
            source_type: sourceType, source_name: sourceName,
          }),
        },
      );
      const data = await res.json();
      if (res.ok) {
        // A 200 with `warning` means saved but indexing degraded.
        if (data.warning) toast.warning(data.warning);
        else toast.success(isNew ? t('saveSuccessNew') : t('saveSuccessUpdate'));
        cancelEdit();
        await fetchDocs();
      } else {
        toast.error(data.error ?? t('saveFailed'));
      }
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    try {
      const res = await fetch(`/api/ai/knowledge/${id}`, { method: 'DELETE' });
      if (res.ok) {
        toast.success(t('removeSuccess'));
        setDocs((d) => d.filter((x) => x.id !== id));
      } else {
        const data = await res.json();
        toast.error(data.error ?? t('removeFailed'));
      }
    } catch {
      toast.error(t('removeFailed'));
    }
  };

  const reindex = async () => {
    setReindexing(true);
    try {
      const res = await fetch('/api/ai/knowledge/reindex', { method: 'POST' });
      const data = await res.json();
      const failed: string[] = Array.isArray(data.failed) ? data.failed : [];
      const keywordOnly: string[] = Array.isArray(data.keyword_only) ? data.keyword_only : [];
      if (res.ok && failed.length > 0) {
        const titleById = new Map(docs.map((d) => [d.id, d.title]));
        toast.error(
          t('reindexWithFailures', {
            reindexed: data.reindexed,
            total: data.total,
            failedCount: failed.length,
            titles: failed.map((id) => titleById.get(id) ?? id).join(', '),
          }),
        );
      } else if (res.ok && data.success && keywordOnly.length > 0) {
        toast.warning(
          t('reindexKeywordOnly', {
            count: data.reindexed,
            keywordOnlyCount: keywordOnly.length,
          }),
        );
      } else if (res.ok && data.success) {
        toast.success(t('reindexSuccess', { count: data.reindexed }));
      } else {
        toast.error(data.error ?? t('reindexFailed'));
      }
    } catch {
      toast.error(t('reindexFailed'));
    } finally {
      setReindexing(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BookOpen className="h-4 w-4 text-primary" /> {t('title')}
        </CardTitle>
        <CardDescription>
          {t('description', {
            searchType: hasEmbeddingsKey ? t('semanticSearchOn') : t('keywordSearchOn')
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex items-center py-4 text-sm text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t('loading')}
          </div>
        ) : (
          <>
            {docs.length === 0 && editing === null && (
              <p className="text-sm text-muted-foreground">
                {t('noDocs')}
              </p>
            )}

            {docs.length > 0 && (
              <ul className="divide-y divide-border rounded-md border border-border">
                {docs.map((doc) => (
                  <li
                    key={doc.id}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <span className="min-w-0 truncate text-sm text-foreground">
                      {doc.title}
                      <span className="ml-2 text-xs text-muted-foreground">
                        {doc.category ?? 'general'}{doc.is_active === false ? ` · ${t('inactive')}` : ''}{doc.source_name ? ` · ${doc.source_name}` : ''}
                      </span>
                    </span>
                    {canEdit && (
                      <span className="flex shrink-0 gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0"
                          onClick={() => void openEdit(doc.id)}
                          title={t('editDoc')}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                          onClick={() => void remove(doc.id)}
                          title={t('deleteDoc')}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {editing !== null ? (
              <div className="space-y-3 rounded-md border border-border p-3">
                <div className="space-y-2">
                  <Label htmlFor="kb-title">{t('editDocTitle')}</Label>
                  <Input
                    id="kb-title"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={t('editDocTitlePlaceholder')}
                    disabled={saving}
                  />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <Label htmlFor="kb-category">{t('category')}</Label>
                    <select id="kb-category" className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm" value={category} onChange={(e) => setCategory(e.target.value)} disabled={saving}>
                      {KNOWLEDGE_CATEGORIES.map((c) => <option key={c} value={c}>{t(`category_${c}`)}</option>)}
                    </select>
                  </div>
                  <label className="flex items-end gap-2 pb-2 text-sm">
                    <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} disabled={saving} /> {t('active')}
                  </label>
                  <div className="space-y-2"><Label htmlFor="kb-valid-from">{t('validFrom')}</Label><Input id="kb-valid-from" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} disabled={saving} /></div>
                  <div className="space-y-2"><Label htmlFor="kb-valid-until">{t('validUntil')}</Label><Input id="kb-valid-until" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} disabled={saving} /></div>
                </div>
                {sourceName && <p className="text-xs text-muted-foreground">{t('source')}: {sourceName}</p>}
                <div className="space-y-2">
                  <Label htmlFor="kb-content">{t('editDocContent')}</Label>
                  <Textarea
                    id="kb-content"
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    placeholder={t('editDocContentPlaceholder')}
                    rows={8}
                    disabled={saving}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={cancelEdit} disabled={saving}>
                    {t('cancel')}
                  </Button>
                  <Button onClick={save} disabled={saving}>
                    {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {t('saveDoc')}
                  </Button>
                </div>
              </div>
            ) : (
              canEdit && (
                <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={openNew}>
                      <Plus className="mr-2 h-4 w-4" /> {t('addDoc')}
                    </Button>
                    <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-border px-3 text-sm hover:bg-muted">
                      {t('importFile')}
                      <input type="file" accept=".txt,.md,.csv,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
                    </label>
                    <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-border px-3 text-sm hover:bg-muted">
                      {importing === 'pdf' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      {t('importPdf')}
                      <input type="file" accept=".pdf,application/pdf" className="hidden" disabled={importing !== null} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importPdf(f); e.target.value = ''; }} />
                    </label>
                  </span>
                  {hasEmbeddingsKey && docs.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={reindex}
                      disabled={reindexing}
                      title={t('reindexTooltip')}
                    >
                      {reindexing ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <RefreshCw className="mr-2 h-4 w-4" />
                      )}
                      {t('reindex')}
                    </Button>
                  )}
                </div>
                <div className="flex gap-2">
                  <Input value={websiteUrl} onChange={(e) => setWebsiteUrl(e.target.value)} placeholder={t('websiteUrlPlaceholder')} disabled={importing !== null} onKeyDown={(e) => { if (e.key === 'Enter') void importWebsite(); }} />
                  <Button variant="outline" size="sm" className="h-9 shrink-0" onClick={() => void importWebsite()} disabled={importing !== null || !websiteUrl.trim()}>
                    {importing === 'website' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {t('importWebsite')}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('importWebsiteHint')}</p>
                </div>
              )
            )}
          </>
        )}
        <AiCatalogSection accountId={accountId} canEdit={canEdit} />
      </CardContent>
    </Card>
  );
}
