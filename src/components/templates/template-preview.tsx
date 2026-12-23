'use client';

import { FileText, ImageIcon, Video } from 'lucide-react';
import {
  renderTemplatePreview,
  type TemplatePreviewInput,
} from '@/lib/whatsapp/template-workspace';

/**
 * WhatsApp-style bubble preview shared by the template builder and the
 * broadcast wizard, so what the user sees while composing is what the
 * recipient gets: header (text or media), body with values filled in,
 * footer, and quick-reply / CTA buttons.
 */
export function TemplatePreview({ input }: { input: TemplatePreviewInput }) {
  const preview = renderTemplatePreview(input);
  return (
    <div className="rounded-lg bg-[#0e1a12] p-3">
      <div className="ml-auto max-w-[92%] overflow-hidden rounded-lg bg-primary/30 shadow-sm">
        {preview.mediaKind === 'image' && preview.mediaUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview.mediaUrl}
            alt=""
            className="max-h-40 w-full object-cover"
          />
        ) : preview.mediaKind ? (
          <div className="flex items-center gap-2 bg-black/25 px-3 py-4 text-xs text-primary">
            {preview.mediaKind === 'video' ? (
              <Video className="h-4 w-4" />
            ) : preview.mediaKind === 'document' ? (
              <FileText className="h-4 w-4" />
            ) : (
              <ImageIcon className="h-4 w-4" />
            )}
            <span className="uppercase">{preview.mediaKind}</span>
          </div>
        ) : null}
        <div className="px-3 py-2">
          {preview.headerText && (
            <p className="mb-1 text-sm font-semibold text-primary">
              {preview.headerText}
            </p>
          )}
          <p className="whitespace-pre-wrap text-sm text-primary">
            {preview.bodyText}
          </p>
          {preview.footerText && (
            <p className="mt-1 text-xs text-primary/70">{preview.footerText}</p>
          )}
        </div>
        {preview.buttons.length > 0 && (
          <div className="divide-y divide-black/20 border-t border-black/20">
            {preview.buttons.map((button, i) => (
              <p
                key={i}
                className="px-3 py-2 text-center text-sm font-medium text-primary"
              >
                {button.label || '—'}
              </p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
