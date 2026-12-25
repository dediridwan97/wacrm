import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { parseMediaUrl } from '@/lib/storage/media-ref'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'

// ============================================================
// Vision input: a customer-sent image/sticker, normalized to a
// base64 data URL the provider adapters can embed as an
// OpenAI-style `image_url` content part.
//
// Sources, in order of preference:
//   1. OpenWA webhook — media arrives as inline base64.
//   2. Meta webhook — media_url points at the mirrored object in
//      the private `chat-media` bucket (or, rarely, an https URL);
//      bytes are downloaded server-side with the service role.
//
// Everything is best-effort: any failure returns null and the
// caller falls back to a text note, so a broken image never
// costs the customer their reply.
// ============================================================

/** Hard cap on decoded image bytes sent to the model. */
export const VISION_MAX_BYTES = 4 * 1024 * 1024

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export interface InboundImage {
  kind: 'image' | 'sticker'
  mimeType?: string | null
  /** Inline base64 (OpenWA). May carry a data: prefix. */
  base64?: string | null
  /** Stored media_url (Meta mirror proxy path or https URL). */
  mediaUrl?: string | null
  caption?: string | null
}

function normalizeMime(value?: string | null): string | null {
  if (!value) return null
  const base = value.split(';')[0].trim().toLowerCase()
  return ALLOWED_MIME.has(base) ? base : null
}

/** Sniff the real format from magic bytes; sender MIME can lie. */
export function sniffImageMime(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (buf.length >= 6 && ['GIF87a', 'GIF89a'].includes(buf.subarray(0, 6).toString('ascii'))) return 'image/gif'
  return null
}

/**
 * Normalize raw image bytes to a data URL. WebP (every WhatsApp
 * sticker) is converted to PNG via sharp because several
 * OpenAI-compatible vision endpoints reject webp; oversized
 * photos are downscaled to max 1568px JPEG to bound tokens.
 * Returns null when the bytes are not a supported image, exceed
 * the cap even after conversion, or conversion fails.
 */
export async function imageBytesToDataUrl(
  buf: Buffer,
  declaredMime?: string | null,
): Promise<string | null> {
  if (buf.byteLength === 0 || buf.byteLength > VISION_MAX_BYTES * 4) return null
  // Magic bytes are the truth; a declared MIME alone never
  // promotes non-image bytes into the model.
  const mime = sniffImageMime(buf)
  if (!mime) return null
  void declaredMime

  const needsConvert = mime === 'image/webp' || mime === 'image/gif' || buf.byteLength > 1_500_000
  if (!needsConvert) {
    if (buf.byteLength > VISION_MAX_BYTES) return null
    return `data:${mime};base64,${buf.toString('base64')}`
  }

  try {
    const sharp = (await import('sharp')).default
    // `animated: false` (default) takes the first frame of an
    // animated sticker/gif — enough for the model to react to.
    const out = await sharp(buf)
      .rotate()
      .resize({ width: 1568, height: 1568, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer()
    if (out.byteLength > VISION_MAX_BYTES) return null
    return `data:image/png;base64,${out.toString('base64')}`
  } catch (err) {
    console.warn('[ai vision] image conversion failed:', err)
    // Last resort: send the original if it fits and is a format
    // most providers accept.
    if (mime !== 'image/webp' && buf.byteLength <= VISION_MAX_BYTES) {
      return `data:${mime};base64,${buf.toString('base64')}`
    }
    return null
  }
}

export async function base64ToDataUrl(
  base64: string,
  declaredMime?: string | null,
): Promise<string | null> {
  const raw = base64.replace(/^data:[^;,]+;base64,/, '').replace(/\s/g, '')
  // Reject before allocating: base64 expands ~4/3.
  if (!raw || raw.length > VISION_MAX_BYTES * 6) return null
  let buf: Buffer
  try {
    buf = Buffer.from(raw, 'base64')
  } catch {
    return null
  }
  return imageBytesToDataUrl(buf, declaredMime)
}

/** Download a stored Meta media_url (bucket proxy path or https). */
export async function storedMediaToDataUrl(
  db: SupabaseClient,
  mediaUrl: string,
  declaredMime?: string | null,
): Promise<string | null> {
  try {
    const ref = parseMediaUrl(mediaUrl)
    if (ref) {
      const { data, error } = await db.storage.from(ref.bucket).download(ref.path)
      if (error || !data) return null
      if (data.size > VISION_MAX_BYTES * 4) return null
      return imageBytesToDataUrl(Buffer.from(await data.arrayBuffer()), declaredMime)
    }
    if (/^https:\/\//i.test(mediaUrl) && (await isDeliverableUrl(mediaUrl).catch(() => false))) {
      const res = await fetch(mediaUrl, { signal: AbortSignal.timeout(15_000), redirect: 'manual' })
      if (!res.ok) return null
      const len = Number(res.headers.get('content-length') ?? 0)
      if (len > VISION_MAX_BYTES * 4) return null
      const buf = Buffer.from(await res.arrayBuffer())
      return imageBytesToDataUrl(buf, declaredMime ?? res.headers.get('content-type'))
    }
    return null
  } catch (err) {
    console.warn('[ai vision] stored media download failed:', err)
    return null
  }
}

/** Resolve any inbound image source to a provider-ready data URL. */
export async function resolveInboundImageDataUrl(
  db: SupabaseClient,
  image: InboundImage,
): Promise<string | null> {
  if (image.base64) {
    const url = await base64ToDataUrl(image.base64, image.mimeType)
    if (url) return url
  }
  if (image.mediaUrl) {
    return storedMediaToDataUrl(db, image.mediaUrl, image.mimeType)
  }
  return null
}

/**
 * Attach the image to the transcript: it rides on the last user
 * turn (the caption/placeholder turn the context builder made),
 * or a fresh user turn when the thread has no text yet. The text
 * part tells the model what arrived so it can react naturally.
 */
export function attachImageToMessages(
  messages: ChatMessage[],
  dataUrl: string,
  image: InboundImage,
): ChatMessage[] {
  const label = image.kind === 'sticker' ? 'stiker' : 'gambar'
  const caption = image.caption?.trim()
  const note = caption && !/^\[(image|sticker)\]$/i.test(caption)
    ? caption
    : `(Jamaah mengirim ${label} ini. Lihat isinya lalu balas sesuai konteks percakapan.)`

  const out = messages.map((m) => ({ ...m }))
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role !== 'user') continue
    const raw = out[i].content
    const existing = typeof raw === 'string' ? raw.trim() : ''
    const text = existing && !/^\[(image|sticker)\]$/i.test(existing) ? existing : note
    out[i] = {
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    }
    return out
  }
  out.push({
    role: 'user',
    content: [
      { type: 'text', text: note },
      { type: 'image_url', image_url: { url: dataUrl } },
    ],
  })
  return out
}
