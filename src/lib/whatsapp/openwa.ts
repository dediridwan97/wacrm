// ============================================================
// OpenWA transport (alternatif TIDAK resmi).
//
// OpenWA (github.com/rmyndharis/OpenWA) adalah gateway WhatsApp
// open source yang terhubung lewat klien reverse-engineered
// (whatsapp-web.js / Baileys), BUKAN Meta Cloud API. Risiko
// restriksi/blokir nomor selalu ada; hanya pakai nomor khusus
// yang siap hilang. Transport resmi Meta tetap default dan
// tidak diubah oleh modul ini.
//
// API OpenWA (docs/06-api-specification.md di repo OpenWA):
//   - Base URL: http://<host>:2785/api
//   - Auth: header X-API-Key (role operator untuk kirim)
//   - Kirim teks:  POST /sessions/:sessionId/messages/send-text
//       { chatId: "<phone>@c.us", text } -> 201 { messageId, timestamp }
//   - Kirim media: POST /sessions/:sessionId/messages/send-image|
//       send-video|send-audio|send-document
//       { chatId, url | base64+mimetype, caption?, filename? }
//   - Webhook: POST JSON { event, timestamp, sessionId,
//       idempotencyKey, deliveryId, data } dengan header
//       X-OpenWA-Signature: sha256=<hex HMAC-SHA256 raw body>
//       bila webhook di OpenWA diberi secret (>= 16 karakter).
//   - Event: message.received (data: id, from, to, body, type,
//       timestamp epoch detik, isGroup, chatId, contact{pushName}),
//       message.ack / message.failed (data: { id, messageId,
//       status: pending|sent|delivered|read|failed, ack, chatId? }).
// ============================================================

import { createHmac, timingSafeEqual } from 'crypto';

export interface OpenWaConfig {
  /** Origin OpenWA, mis. http://localhost:2785 (tanpa /api). */
  baseUrl: string;
  /** API key OpenWA (role operator), sudah terdekripsi. */
  apiKey: string;
  sessionId: string;
}

export class OpenWaError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'OpenWaError';
    this.status = status;
    this.code = code;
  }
}

/** Normalisasi base URL: buang trailing slash dan suffix /api. */
export function normalizeOpenWaBaseUrl(raw: string): string {
  let url = raw.trim().replace(/\/+$/, '');
  if (url.endsWith('/api')) url = url.slice(0, -4).replace(/\/+$/, '');
  return url;
}

/** Nomor E.164/digits -> chatId OpenWA "<digits>@c.us". */
export function phoneToChatId(phone: string): string {
  const digits = phone.replace(/[^\d]/g, '');
  return `${digits}@c.us`;
}

/** chatId/from OpenWA -> digits nomor, atau null (grup/lid/status). */
export function chatIdToPhone(chatId: string | undefined | null): string | null {
  if (!chatId) return null;
  const m = /^(\d{5,20})@c\.us$/.exec(chatId.trim());
  return m ? m[1] : null;
}

type FetchFn = typeof fetch;

async function openWaRequest(
  config: OpenWaConfig,
  path: string,
  body: Record<string, unknown>,
  fetchFn: FetchFn = fetch
): Promise<{ messageId: string; timestamp?: number }> {
  const base = normalizeOpenWaBaseUrl(config.baseUrl);
  let res: Response;
  try {
    res = await fetchFn(
      `${base}/api/sessions/${encodeURIComponent(config.sessionId)}${path}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': config.apiKey,
        },
        body: JSON.stringify(body),
      }
    );
  } catch (err) {
    throw new OpenWaError(
      `OpenWA tidak terjangkau di ${base}: ${err instanceof Error ? err.message : String(err)}`,
      502
    );
  }
  const data = (await res.json().catch(() => null)) as {
    messageId?: string;
    timestamp?: number;
    message?: string | string[];
    code?: string;
  } | null;
  if (!res.ok) {
    const msg = Array.isArray(data?.message)
      ? data.message.join('; ')
      : data?.message || `OpenWA HTTP ${res.status}`;
    throw new OpenWaError(msg, res.status, data?.code);
  }
  if (!data?.messageId) {
    throw new OpenWaError('OpenWA tidak mengembalikan messageId', 502);
  }
  return { messageId: data.messageId, timestamp: data.timestamp };
}

export async function openWaSendText(
  config: OpenWaConfig,
  args: { to: string; text: string; quotedMessageId?: string },
  fetchFn?: FetchFn
): Promise<{ messageId: string }> {
  if (args.text.length > 4096) {
    throw new OpenWaError('Teks melebihi batas 4096 karakter OpenWA', 400);
  }
  return openWaRequest(
    config,
    '/messages/send-text',
    {
      chatId: phoneToChatId(args.to),
      text: args.text,
      ...(args.quotedMessageId
        ? { quotedMessageId: args.quotedMessageId }
        : {}),
    },
    fetchFn
  );
}

const MEDIA_ROUTE: Record<string, string> = {
  image: '/messages/send-image',
  video: '/messages/send-video',
  audio: '/messages/send-audio',
  document: '/messages/send-document',
};

export async function openWaSendMedia(
  config: OpenWaConfig,
  args: {
    to: string;
    kind: string;
    url: string;
    caption?: string;
    filename?: string;
  },
  fetchFn?: FetchFn
): Promise<{ messageId: string }> {
  const route = MEDIA_ROUTE[args.kind];
  if (!route) throw new OpenWaError(`Media ${args.kind} tidak didukung OpenWA`, 400);
  return openWaRequest(
    config,
    route,
    {
      chatId: phoneToChatId(args.to),
      url: args.url,
      ...(args.caption ? { caption: args.caption.slice(0, 1024) } : {}),
      ...(args.filename ? { filename: args.filename } : {}),
    },
    fetchFn
  );
}

/**
 * Render pesan interaktif (tombol/list) sebagai teks bernomor.
 * OpenWA tidak punya tombol Cloud API yang setara dan andal di
 * semua engine, jadi pilihan ditulis sebagai daftar teks; balasan
 * pelanggan berupa teks biasa dan tetap masuk pipeline keyword/AI.
 */
export function renderInteractiveAsText(args: {
  bodyText: string;
  headerText?: string;
  footerText?: string;
  options: string[];
}): string {
  const lines: string[] = [];
  if (args.headerText) lines.push(args.headerText);
  lines.push(args.bodyText);
  if (args.options.length) {
    lines.push('');
    args.options.forEach((opt, i) => lines.push(`${i + 1}. ${opt}`));
    lines.push('');
    lines.push('Balas dengan nomor atau nama pilihan di atas.');
  }
  if (args.footerText) lines.push(args.footerText);
  return lines.join('\n');
}

/** Verifikasi X-OpenWA-Signature: sha256=<hex HMAC-SHA256>. */
export function verifyOpenWaSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const expected =
    'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader.trim());
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface OpenWaWebhookEvent {
  event: string;
  timestamp?: string;
  sessionId: string;
  idempotencyKey?: string;
  data: Record<string, unknown>;
}

export interface MappedInbound {
  phone: string;
  messageId: string;
  text: string;
  contentType: 'text' | 'image' | 'video' | 'audio' | 'document' | 'location';
  pushName: string | null;
  timestampSeconds: number;
  mediaMimeType: string | null;
  /** Inline base64 for image/sticker, for AI vision. Not stored. */
  mediaBase64: string | null;
  mediaKind: 'image' | 'sticker' | null;
  /** Chat JID as sent by gateway (@c.us/@lid), for media fetch. */
  chatId: string;
  hasMedia: boolean;
  /** Inline media was shed by gateway ({ omitted: true }); fetch it. */
  mediaOmitted: boolean;
  /** Payload key paths only (never values), for shape debugging. */
  mediaShape: string[];
}

/**
 * Petakan event message.received OpenWA ke bentuk inbound LabbaikWA.
 * Mengembalikan null untuk yang sengaja diabaikan: pesan dari diri
 * sendiri (fromMe), grup, status/channel, pengirim @lid tanpa nomor
 * (kecuali senderPhone tersedia), dan tipe tanpa isi yang bisa
 * ditampilkan. Media masuk tidak disimpan (OpenWA mengirim base64
 * inline yang besar); caption/teksnya dicatat dan base64 gambar/
 * stiker diteruskan sekali ke AI vision, tidak ke database.
 */
type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : null;

/**
 * OpenWA v0.41.x nests inbound media under metadata.media (stored
 * rows) and may shed it from oversized webhooks as
 * { omitted: true, sizeBytes }; other engines/builds put it at
 * data.media or inside a nested message object. Collect every
 * plausible container so vision does not silently fall back to a
 * generic "[sticker]" text reply.
 */
function mediaContainers(d: Obj): { path: string; obj: Obj }[] {
  const out: { path: string; obj: Obj }[] = [];
  const seen = new Set<Obj>();
  const push = (path: string, v: unknown) => {
    const o = asObj(v);
    if (o && !seen.has(o)) { seen.add(o); out.push({ path, obj: o }); }
  };
  push('data', d);
  push('data.metadata', d.metadata);
  push('data.message', d.message);
  const meta = asObj(d.metadata);
  const msg = asObj(d.message);
  if (meta) push('data.metadata.message', meta.message);
  if (msg) push('data.message.metadata', msg.metadata);
  return out;
}

function findMedia(d: Obj): {
  media: Obj | null;
  mediaPath: string | null;
  containers: { path: string; obj: Obj }[];
} {
  const containers = mediaContainers(d);
  for (const c of containers) {
    for (const key of ['media', 'attachment', 'file']) {
      const m = asObj(c.obj[key]);
      if (m) return { media: m, mediaPath: `${c.path}.${key}`, containers };
    }
  }
  return { media: null, mediaPath: null, containers };
}

const BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;
function pickBase64(media: Obj | null, containers: { obj: Obj }[]): string | null {
  const candidates: unknown[] = [];
  if (media) candidates.push(media.data, media.base64, media.body, media.content, media.buffer, media.file);
  for (const c of containers) candidates.push(c.obj.mediaData, c.obj.base64);
  for (const v of candidates) {
    const t = str(v);
    if (!t) continue;
    if (t.startsWith('data:')) return t;
    // Inline media is long; a short string is a caption/filename.
    if (t.length >= 100 && BASE64_RE.test(t)) return t;
  }
  return null;
}

export function mapOpenWaInbound(
  evt: OpenWaWebhookEvent
): MappedInbound | null {
  if (evt.event !== 'message.received') return null;
  const d = (evt.data ?? {}) as Obj;
  const { media, mediaPath, containers } = findMedia(d);
  const field = (...keys: string[]): unknown => {
    for (const c of containers) for (const k of keys) if (c.obj[k] !== undefined) return c.obj[k];
    return undefined;
  };
  if (field('fromMe') === true || field('isGroup') === true) return null;
  const kindField = field('kind');
  if (kindField && kindField !== 'individual') return null;

  const senderPhoneRaw = str(field('senderPhone'));
  const senderPhone = senderPhoneRaw ? senderPhoneRaw.replace(/[^\d]/g, '') : null;
  const from = str(field('from'));
  const chatIdRaw = str(field('chatId'));
  const phone =
    chatIdToPhone(from) ??
    chatIdToPhone(chatIdRaw) ??
    (senderPhone && senderPhone.length >= 5 ? senderPhone : null);
  if (!phone) return null;
  const chatId = chatIdRaw ?? from ?? phoneToChatId(phone);

  const idField = field('id', 'messageId');
  const messageId =
    str(idField) ?? str(asObj(idField)?._serialized) ?? '';
  if (!messageId) return null;

  const type = (str(field('type', 'messageType')) ?? 'text').toLowerCase();
  const mime =
    str(media?.mimetype) ?? str(media?.mimeType) ?? str(media?.mime) ??
    str(media?.contentType) ?? str(field('mimetype', 'mimeType', 'mime', 'mediaMimeType'));
  const hasMedia =
    containers.some((c) => c.obj.hasMedia === true) || media !== null;
  const mediaOmitted =
    media?.omitted === true ||
    containers.some((c) => c.obj.omitted === true || asObj(c.obj.media)?.omitted === true);
  const mediaBase64 = pickBase64(media, containers);

  // Kind: explicit type wins; otherwise infer from MIME. WhatsApp
  // stickers are webp and some builds label them type 'chat'.
  const mediaKind: MappedInbound['mediaKind'] =
    type === 'sticker'
      ? 'sticker'
      : type === 'image' || type === 'photo'
        ? 'image'
        : hasMedia && mime?.startsWith('image/webp')
          ? 'sticker'
          : hasMedia && mime?.startsWith('image/')
            ? 'image'
            : null;

  const contentType: MappedInbound['contentType'] =
    mediaKind
      ? 'image'
      : type === 'video'
        ? 'video'
        : type === 'audio' || type === 'voice' || type === 'ptt'
          ? 'audio'
          : type === 'document'
            ? 'document'
            : type === 'location'
              ? 'location'
              : 'text';

  const caption =
    str(field('caption')) ??
    (str(field('body')) && str(field('body')) !== mediaBase64 ? str(field('body')) : null);
  const text = caption || (contentType === 'text' ? '' : `[${mediaKind ?? type}]`);
  if (!text) return null;

  const contact = asObj(field('contact'));
  const ts = field('timestamp');
  const mediaShape = [
    ...containers.map((c) => `${c.path}:[${Object.keys(c.obj).join(',')}]`),
    ...(media && mediaPath ? [`${mediaPath}:[${Object.keys(media).join(',')}]`] : []),
  ];

  return {
    phone,
    messageId,
    text,
    contentType,
    pushName: str(contact?.pushName) ?? str(contact?.name),
    timestampSeconds:
      typeof ts === 'number' ? ts : Math.floor(Date.now() / 1000),
    mediaMimeType: mime,
    mediaBase64: mediaKind ? mediaBase64 : null,
    mediaKind,
    chatId,
    hasMedia,
    mediaOmitted,
    mediaShape,
  };
}

/**
 * Fetch shed/omitted inbound media from the gateway:
 * GET /api/sessions/:sessionId/messages/:chatId/:messageId/media
 * Answers binary bytes or JSON { data|base64, mimetype } depending
 * on build. Best-effort: returns null on any failure.
 */
export async function openWaFetchMessageMedia(
  config: OpenWaConfig,
  args: { chatId: string; messageId: string },
  fetchFn: FetchFn = fetch
): Promise<{ base64: string; mimeType: string | null } | null> {
  const base = normalizeOpenWaBaseUrl(config.baseUrl);
  const url =
    `${base}/api/sessions/${encodeURIComponent(config.sessionId)}` +
    `/messages/${encodeURIComponent(args.chatId)}` +
    `/${encodeURIComponent(args.messageId)}/media`;
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: 'GET',
      headers: { 'X-API-Key': config.apiKey, Accept: 'image/*,application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const ctype = res.headers.get('content-type') ?? '';
  if (ctype.includes('application/json')) {
    const data = (await res.json().catch(() => null)) as Obj | null;
    if (!data) return null;
    const inner = asObj(data.data) ?? asObj(data.media) ?? data;
    const b64 = pickBase64(inner, [{ obj: data }]);
    if (!b64) return null;
    return {
      base64: b64,
      mimeType:
        str(inner.mimetype) ?? str(inner.mimeType) ?? str(inner.mime) ?? null,
    };
  }
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > 16 * 1024 * 1024) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.byteLength || buf.byteLength > 16 * 1024 * 1024) return null;
  return {
    base64: buf.toString('base64'),
    mimeType: ctype.split(';')[0].trim() || null,
  };
}

/** Status ack OpenWA -> status messages LabbaikWA. */
export function mapOpenWaAckStatus(
  status: unknown
): 'sent' | 'delivered' | 'read' | 'failed' | null {
  switch (status) {
    case 'pending':
    case 'sent':
      return 'sent';
    case 'delivered':
      return 'delivered';
    case 'read':
      return 'read';
    case 'failed':
      return 'failed';
    default:
      return null;
  }
}
