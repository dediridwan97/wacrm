import { describe, expect, it } from 'vitest';
import type { MessageTemplate } from '@/types';
import { validateTemplatePayload } from './template-validators';
import { buildSendComponents } from './template-send-builder';
import {
  ALMAZ_TEMPLATE_PRESETS,
  buildDuplicateDraft,
  duplicateTemplateName,
  filterTemplates,
  renderTemplatePreview,
} from './template-workspace';

const base: MessageTemplate = {
  id: 't1',
  user_id: 'u1',
  name: 'promo_umroh',
  category: 'Marketing',
  language: 'id',
  header_type: 'image',
  header_media_url: 'https://example.com/paket.jpg',
  body_text: 'Assalamualaikum {{1}}, paket {{2}} tersedia.',
  footer_text: 'Almaz Tour',
  buttons: [
    { type: 'QUICK_REPLY', text: 'Cek seat' },
    { type: 'URL', text: 'Lihat paket', url: 'https://example.com/paket' },
  ],
  sample_values: { body: ['Bapak Ahmad', 'Februari'] },
  status: 'APPROVED',
  meta_template_id: 'meta-1',
  quality_score: 'GREEN',
  created_at: '2026-12-23T00:00:00Z',
};

describe('filterTemplates', () => {
  const rows = [
    base,
    { ...base, id: 't2', name: 'pengingat_visa', category: 'Utility' as const, status: 'DRAFT' as const, body_text: 'Dokumen visa' },
  ];
  it('filters by query, status and category together', () => {
    expect(filterTemplates(rows, { query: 'visa' }).map((r) => r.id)).toEqual(['t2']);
    expect(filterTemplates(rows, { status: 'APPROVED' }).map((r) => r.id)).toEqual(['t1']);
    expect(filterTemplates(rows, { category: 'Utility' }).map((r) => r.id)).toEqual(['t2']);
    expect(filterTemplates(rows, { query: 'umroh', status: 'DRAFT' })).toEqual([]);
    expect(filterTemplates(rows, { status: 'all', category: 'all' })).toHaveLength(2);
  });
});

describe('duplicate draft', () => {
  it('picks a unique salinan name', () => {
    expect(duplicateTemplateName('promo_umroh', ['promo_umroh'])).toBe('promo_umroh_salinan');
    expect(
      duplicateTemplateName('promo_umroh', ['promo_umroh', 'promo_umroh_salinan']),
    ).toBe('promo_umroh_salinan_2');
  });

  it('copies content but never Meta identity or status', () => {
    const draft = buildDuplicateDraft(base, ['promo_umroh']);
    expect(draft.name).toBe('promo_umroh_salinan');
    expect(draft.status).toBe('DRAFT');
    expect(draft.meta_template_id).toBeUndefined();
    expect(draft.quality_score).toBeUndefined();
    expect(draft.body_text).toBe(base.body_text);
    expect(draft.buttons).toEqual(base.buttons);
    draft.buttons![0].text = 'Berubah';
    expect(base.buttons![0].text).toBe('Cek seat');
  });
});

describe('renderTemplatePreview', () => {
  it('fills header, body, footer and buttons with samples', () => {
    const preview = renderTemplatePreview({
      header_type: 'text',
      header_content: 'Info untuk {{1}}',
      headerValue: 'Jamaah Almaz',
      body_text: base.body_text,
      bodyValues: ['Bapak Ahmad', 'Februari'],
      footer_text: base.footer_text,
      buttons: base.buttons,
    });
    expect(preview.headerText).toBe('Info untuk Jamaah Almaz');
    expect(preview.bodyText).toContain('Bapak Ahmad');
    expect(preview.bodyText).toContain('Februari');
    expect(preview.footerText).toBe('Almaz Tour');
    expect(preview.buttons.map((b) => b.label)).toEqual(['Cek seat', 'Lihat paket']);
  });

  it('keeps placeholders visible when samples are empty and reports media', () => {
    const preview = renderTemplatePreview({
      header_type: 'image',
      header_media_url: 'https://example.com/paket.jpg',
      body_text: base.body_text,
      bodyValues: ['', ''],
    });
    expect(preview.mediaKind).toBe('image');
    expect(preview.bodyText).toContain('{{1}}');
  });
});

describe('Almaz presets', () => {
  it('are valid local drafts in Indonesian with fitting categories', () => {
    expect(ALMAZ_TEMPLATE_PRESETS).toHaveLength(3);
    for (const preset of ALMAZ_TEMPLATE_PRESETS) {
      expect(preset.payload.language).toBe('id');
      expect(() => validateTemplatePayload(preset.payload)).not.toThrow();
    }
    expect(ALMAZ_TEMPLATE_PRESETS.map((p) => p.payload.category)).toEqual([
      'Utility',
      'Utility',
      'Marketing',
    ]);
  });
});

describe('campaign button template send components', () => {
  it('keeps quick-reply and CTA buttons on the official template path', () => {
    const components = buildSendComponents(base, {
      body: ['Bapak Ahmad', 'Februari'],
    });
    expect(components.map((c) => c.type)).toEqual(['header', 'body']);
    // Static quick-reply/URL buttons ride inside the approved template
    // itself; no per-send button component is needed or emitted.
    expect(components.some((c) => c.type === 'button')).toBe(false);
  });
});
