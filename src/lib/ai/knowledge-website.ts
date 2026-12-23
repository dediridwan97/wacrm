// ============================================================
// Website -> knowledge-base import (single public page).
//
// SSRF posture: the URL is admin-supplied, but our server fetches it,
// so it is treated as attacker-influenced. Defence in depth:
//   1. Only http/https, no credentials, standard ports only,
//      no localhost/internal hostnames.
//   2. `isDeliverableUrl` resolves DNS and rejects any host that
//      resolves to a private/loopback/link-local/reserved address
//      (IPv4 + IPv6, including mapped/transition encodings).
//   3. `pinnedFetch` re-validates at connect time inside the DNS
//      lookup undici actually uses, so a DNS-rebinding flip between
//      check and connect still cannot reach a private address, and
//      caps the streamed response size.
//   4. Redirects are manual (max 5) and every hop repeats 1-3.
//   5. Timeout, content-type allowlist (HTML/text only), size cap,
//      extracted-text cap. Page JavaScript is never executed.
// ============================================================

import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import {
  pinnedFetch,
  isBlockedDestinationError,
  ResponseTooLargeError,
} from '@/lib/webhooks/pinned-fetch'

export const WEBSITE_IMPORT_MAX_BYTES = 3_000_000
export const WEBSITE_IMPORT_MAX_CHARS = 100_000
export const WEBSITE_IMPORT_MAX_REDIRECTS = 5
export const WEBSITE_IMPORT_TIMEOUT_MS = 10_000
const MIN_CONTENT_CHARS = 80

export type WebsiteImportErrorCode =
  | 'invalid_url'
  | 'blocked_url'
  | 'fetch_failed'
  | 'too_large'
  | 'unsupported_content'
  | 'empty_content'

export class WebsiteImportError extends Error {
  constructor(readonly code: WebsiteImportErrorCode) {
    super(code)
    this.name = 'WebsiteImportError'
  }
}

/**
 * Validate the shape of an import URL before any network access.
 * Returns the normalized URL or throws WebsiteImportError('invalid_url'
 * | 'blocked_url').
 */
export function validateWebsiteUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) {
    throw new WebsiteImportError('invalid_url')
  }
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new WebsiteImportError('invalid_url')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebsiteImportError('invalid_url')
  }
  if (url.username || url.password) throw new WebsiteImportError('invalid_url')
  // Standard ports only: a public page import never needs :8080-style
  // targets, and non-standard ports are how SSRF reaches admin panels.
  const port = url.port
  if (
    port &&
    !(
      (url.protocol === 'http:' && port === '80') ||
      (url.protocol === 'https:' && port === '443')
    )
  ) {
    throw new WebsiteImportError('blocked_url')
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host.endsWith('.lan') ||
    host.endsWith('.corp')
  ) {
    throw new WebsiteImportError('blocked_url')
  }
  url.hash = ''
  return url
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™',
  eacute: 'é', agrave: 'à', ccedil: 'ç', ouml: 'ö', uuml: 'ü',
}

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const n = parseInt(body.slice(2), 16)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole
    }
    if (body.startsWith('#')) {
      const n = parseInt(body.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<\/(p|div|section|article|main|h[1-6]|li|ul|ol|tr|table|blockquote|pre)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export interface ExtractedWebsite {
  title: string
  content: string
  truncated: boolean
}

/**
 * Extract a page title + readable main text from raw HTML without
 * executing anything. Boilerplate elements are dropped; <main>/<article>
 * is preferred when it carries substantial text.
 */
export function extractWebsiteText(html: string, pageUrl: string): ExtractedWebsite {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|nav|footer|header|aside|form|iframe|svg|button|select|textarea|input|img|video|audio|canvas|map|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(script|style|link|meta|input|img|br|hr|source)\b[^>]*\/?>/gi, ' ')

  const titleMatch =
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ??
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ??
    withoutNoise.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
  let title = titleMatch ? stripTags(titleMatch[1]).replace(/\s+/g, ' ').slice(0, 200) : ''
  if (!title) {
    try {
      title = new URL(pageUrl).hostname
    } catch {
      title = pageUrl
    }
  }

  const mainMatch =
    withoutNoise.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) ??
    withoutNoise.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)
  const mainText = mainMatch ? stripTags(mainMatch[1]) : ''
  const bodyMatch = withoutNoise.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)
  const fullText = stripTags(bodyMatch ? bodyMatch[1] : withoutNoise)
  // Prefer main/article only when it holds a real share of the page;
  // otherwise a stub <main> would hide the actual content.
  let content = mainText.length >= Math.max(MIN_CONTENT_CHARS, fullText.length * 0.3)
    ? mainText
    : fullText

  // The <title> text itself often survives in body extraction via <h1>;
  // that is fine — it is genuine page content.
  let truncated = false
  if (content.length > WEBSITE_IMPORT_MAX_CHARS) {
    content = content.slice(0, WEBSITE_IMPORT_MAX_CHARS).trimEnd()
    truncated = true
  }
  if (content.length < MIN_CONTENT_CHARS) {
    throw new WebsiteImportError('empty_content')
  }
  return { title, content, truncated }
}

export interface WebsiteImportDeps {
  /** Defaults to the SSRF-guarded pinned fetch. Injectable for tests. */
  fetchPage?: (url: string, signal: AbortSignal) => Promise<Response>
  /** Defaults to DNS-resolving deliverability check. Injectable for tests. */
  isDeliverable?: (url: string) => Promise<boolean>
}

export interface ImportedWebsite extends ExtractedWebsite {
  sourceUrl: string
}

const ALLOWED_CONTENT_TYPES = ['text/html', 'application/xhtml+xml', 'text/plain']

/**
 * Fetch one public web page and extract its text. Follows at most
 * WEBSITE_IMPORT_MAX_REDIRECTS redirects, re-validating every hop.
 */
export async function importWebsiteKnowledge(
  rawUrl: unknown,
  deps: WebsiteImportDeps = {},
): Promise<ImportedWebsite> {
  const fetchPage =
    deps.fetchPage ??
    ((url: string, signal: AbortSignal) =>
      pinnedFetch(
        url,
        {
          method: 'GET',
          redirect: 'manual',
          signal,
          headers: {
            accept: 'text/html,application/xhtml+xml,text/plain;q=0.8',
            'user-agent': 'wacrm-knowledge-import/1.0',
          },
        },
        { maxResponseBytes: WEBSITE_IMPORT_MAX_BYTES },
      ))
  const isDeliverable = deps.isDeliverable ?? ((url: string) => isDeliverableUrl(url))

  let current = validateWebsiteUrl(rawUrl)
  for (let hop = 0; hop <= WEBSITE_IMPORT_MAX_REDIRECTS; hop++) {
    if (!(await isDeliverable(current.toString()))) {
      throw new WebsiteImportError('blocked_url')
    }
    let res: Response
    try {
      res = await fetchPage(current.toString(), AbortSignal.timeout(WEBSITE_IMPORT_TIMEOUT_MS))
    } catch (err) {
      if (isBlockedDestinationError(err)) throw new WebsiteImportError('blocked_url')
      if (err instanceof ResponseTooLargeError) throw new WebsiteImportError('too_large')
      throw new WebsiteImportError('fetch_failed')
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location || hop === WEBSITE_IMPORT_MAX_REDIRECTS) {
        throw new WebsiteImportError('fetch_failed')
      }
      // Resolve relative redirects, then loop: the next hop gets the
      // full shape + DNS validation again.
      current = validateWebsiteUrl(new URL(location, current).toString())
      continue
    }
    if (!res.ok) throw new WebsiteImportError('fetch_failed')

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    const mediaType = contentType.split(';')[0].trim()
    if (!ALLOWED_CONTENT_TYPES.includes(mediaType)) {
      throw new WebsiteImportError('unsupported_content')
    }
    const declared = Number(res.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > WEBSITE_IMPORT_MAX_BYTES) {
      throw new WebsiteImportError('too_large')
    }

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await res.arrayBuffer())
    } catch (err) {
      if (err instanceof ResponseTooLargeError) throw new WebsiteImportError('too_large')
      throw new WebsiteImportError('fetch_failed')
    }
    if (bytes.byteLength > WEBSITE_IMPORT_MAX_BYTES) {
      throw new WebsiteImportError('too_large')
    }

    const charset = contentType.match(/charset=([\w-]+)/)?.[1] ?? 'utf-8'
    let html: string
    try {
      html = new TextDecoder(charset).decode(bytes)
    } catch {
      html = new TextDecoder('utf-8').decode(bytes)
    }

    if (mediaType === 'text/plain') {
      const content = html.replace(/\r\n/g, '\n').trim()
      if (content.length < MIN_CONTENT_CHARS) throw new WebsiteImportError('empty_content')
      const truncated = content.length > WEBSITE_IMPORT_MAX_CHARS
      return {
        title: current.hostname,
        content: truncated ? content.slice(0, WEBSITE_IMPORT_MAX_CHARS).trimEnd() : content,
        truncated,
        sourceUrl: current.toString(),
      }
    }

    const extracted = extractWebsiteText(html, current.toString())
    return { ...extracted, sourceUrl: current.toString() }
  }
  throw new WebsiteImportError('fetch_failed')
}
