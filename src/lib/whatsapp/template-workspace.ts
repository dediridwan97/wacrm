// Template workspace helpers (LabbaikWA): list filtering, local-draft
// duplication, live-preview rendering, and Almaz draft presets.
// Pure functions — no network, no Meta submission.

import type { MessageTemplate, TemplateButton } from '@/types';
import type { TemplatePayload } from './template-validators';

export interface TemplateFilter {
  query?: string;
  status?: string; // 'all' or a Meta status
  category?: string; // 'all' or Marketing/Utility/Authentication
}

export function filterTemplates<T extends Pick<MessageTemplate, 'name' | 'body_text' | 'status' | 'category'>>(
  templates: readonly T[],
  filter: TemplateFilter,
): T[] {
  const q = (filter.query ?? '').trim().toLowerCase();
  return templates.filter((template) => {
    if (filter.status && filter.status !== 'all' && (template.status ?? 'DRAFT') !== filter.status) return false;
    if (filter.category && filter.category !== 'all' && template.category !== filter.category) return false;
    if (q && !`${template.name} ${template.body_text}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** Unique local name for a duplicate: `x_salinan`, then `x_salinan_2`… */
export function duplicateTemplateName(name: string, existingNames: Iterable<string>): string {
  const taken = new Set([...existingNames].map((n) => n.toLowerCase()));
  const base = name.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 500) || 'template';
  let candidate = `${base}_salinan`;
  let n = 2;
  while (taken.has(candidate)) candidate = `${base}_salinan_${n++}`;
  return candidate;
}

/**
 * Row fields for a duplicated LOCAL draft. Meta identity, status,
 * quality and submission history never carry over: the copy has not
 * been submitted anywhere until the user explicitly submits it.
 */
export function buildDuplicateDraft(
  template: MessageTemplate,
  existingNames: Iterable<string>,
): Omit<MessageTemplate, 'id' | 'created_at' | 'user_id'> {
  return {
    name: duplicateTemplateName(template.name, existingNames),
    category: template.category,
    language: template.language ?? 'id',
    header_type: template.header_type,
    header_content: template.header_content,
    header_media_url: template.header_media_url,
    body_text: template.body_text,
    footer_text: template.footer_text,
    buttons: template.buttons ? structuredClone(template.buttons) : undefined,
    sample_values: template.sample_values ? structuredClone(template.sample_values) : undefined,
    status: 'DRAFT',
    meta_template_id: undefined,
    rejection_reason: undefined,
    quality_score: undefined,
    submission_error: undefined,
    last_submitted_at: undefined,
  };
}

export interface TemplatePreviewInput {
  header_type?: MessageTemplate['header_type'] | 'none';
  header_content?: string;
  header_media_url?: string;
  body_text: string;
  footer_text?: string;
  buttons?: TemplateButton[];
  /** Sample/example values, positional in variable order. */
  bodyValues?: string[];
  headerValue?: string;
}

export interface TemplatePreview {
  headerText: string | null;
  mediaKind: 'image' | 'video' | 'document' | null;
  mediaUrl: string | null;
  bodyText: string;
  footerText: string | null;
  buttons: { type: TemplateButton['type']; label: string }[];
}

function substitute(text: string, values: string[]): string {
  let positional = 0;
  return text.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, key: string) => {
    const index = /^\d+$/.test(key) ? Number(key) - 1 : positional++;
    const value = values[index];
    return value && value.trim() ? value : match;
  });
}

export function renderTemplatePreview(input: TemplatePreviewInput): TemplatePreview {
  const mediaKind =
    input.header_type === 'image' || input.header_type === 'video' || input.header_type === 'document'
      ? input.header_type
      : null;
  return {
    headerText:
      input.header_type === 'text' && input.header_content
        ? substitute(input.header_content, input.headerValue ? [input.headerValue] : [])
        : null,
    mediaKind,
    mediaUrl: mediaKind ? input.header_media_url?.trim() || null : null,
    bodyText: substitute(input.body_text ?? '', input.bodyValues ?? []),
    footerText: input.footer_text?.trim() || null,
    buttons: (input.buttons ?? []).map((b) => ({ type: b.type, label: b.text })),
  };
}

export interface AlmazTemplatePreset {
  id: string;
  label: string;
  description: string;
  payload: TemplatePayload;
}

/**
 * Ready-to-edit LOCAL draft presets for Almaz Tour umroh operations.
 * Opening a preset only pre-fills the builder; nothing is submitted
 * to Meta until the user explicitly chooses submit-for-approval.
 */
export const ALMAZ_TEMPLATE_PRESETS: AlmazTemplatePreset[] = [
  {
    id: 'konfirmasi_pendaftaran',
    label: 'Konfirmasi pendaftaran',
    description: 'Utilitas — untuk jamaah yang sudah mendaftar.',
    payload: {
      name: 'konfirmasi_pendaftaran_umroh',
      category: 'Utility',
      language: 'id',
      body_text:
        'Assalamualaikum {{1}}, pendaftaran umroh Anda untuk keberangkatan {{2}} sudah kami terima. Tim Almaz Tour akan menghubungi Anda untuk langkah berikutnya. Jazakumullahu khairan.',
      footer_text: 'Almaz Tour',
      buttons: [{ type: 'QUICK_REPLY', text: 'Lihat langkah berikutnya' }],
      sample_values: { body: ['Bapak Ahmad', '13 Januari 2027'] },
    },
  },
  {
    id: 'pengingat_dokumen',
    label: 'Pengingat dokumen',
    description: 'Utilitas — pengingat paspor dan dokumen keberangkatan.',
    payload: {
      name: 'pengingat_dokumen_umroh',
      category: 'Utility',
      language: 'id',
      body_text:
        'Assalamualaikum {{1}}, pengingat dari Almaz Tour: mohon lengkapi {{2}} sebelum {{3}} agar proses visa keberangkatan {{4}} berjalan lancar. Balas pesan ini bila perlu bantuan.',
      footer_text: 'Almaz Tour',
      buttons: [{ type: 'QUICK_REPLY', text: 'Saya perlu bantuan' }],
      sample_values: {
        body: ['Ibu Fatimah', 'foto paspor terbaru', '20 Desember 2026', '13 Januari 2027'],
      },
    },
  },
  {
    id: 'follow_up_paket',
    label: 'Follow-up paket umroh',
    description: 'Pemasaran — hanya ke kontak yang opt-in.',
    payload: {
      name: 'follow_up_paket_umroh',
      category: 'Marketing',
      language: 'id',
      body_text:
        'Assalamualaikum {{1}}, terima kasih sudah bertanya tentang paket umroh Almaz Tour keberangkatan {{2}}. Ketersediaan seat dapat berubah; balas pesan ini untuk kami bantu cek jadwal dan rincian paketnya.',
      footer_text: 'Almaz Tour',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Cek ketersediaan' },
        { type: 'QUICK_REPLY', text: 'Lihat rincian paket' },
      ],
      sample_values: { body: ['Bapak Ahmad', 'Februari 2027'] },
    },
  },
];
