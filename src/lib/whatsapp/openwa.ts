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
export function mapOpenWaInbound(
  evt: OpenWaWebhookEvent
): MappedInbound | null {
  if (evt.event !== 'message.received') return null;
  const d = evt.data ?? {};
  if (d.fromMe === true || d.isGroup === true) return null;
  if (d.kind && d.kind !== 'individual') return null;

  const senderPhone =
    typeof d.senderPhone === 'string' ? d.senderPhone.replace(/[^\d]/g, '') : null;
  const phone =
    chatIdToPhone(typeof d.from === 'string' ? d.from : null) ??
    chatIdToPhone(typeof d.chatId === 'string' ? d.chatId : null) ??
    (senderPhone && senderPhone.length >= 5 ? senderPhone : null);
  if (!phone) return null;

  const messageId = typeof d.id === 'string' ? d.id : '';
  if (!messageId) return null;

  const type = typeof d.type === 'string' ? d.type : 'text';
  const body = typeof d.body === 'string' ? d.body : '';
  const media = (d.media ?? null) as {
    mimetype?: string;
    data?: string;
    base64?: string;
  } | null;
  const contact = (d.contact ?? null) as {
    name?: string;
    pushName?: string;
  } | null;

  const contentType: MappedInbound['contentType'] =
    type === 'image' || type === 'sticker'
      ? 'image'
      : type === 'video'
        ? 'video'
        : type === 'audio' || type === 'voice'
          ? 'audio'
          : type === 'document'
            ? 'document'
            : type === 'location'
              ? 'location'
              : 'text';

  const text =
    body ||
    (contentType === 'text' ? '' : `[${type}]`);
  if (!text) return null;

  return {
    phone,
    messageId,
    text,
    contentType,
    pushName: contact?.pushName ?? contact?.name ?? null,
    timestampSeconds:
      typeof d.timestamp === 'number' ? d.timestamp : Math.floor(Date.now() / 1000),
    mediaMimeType: media?.mimetype ?? null,
    mediaBase64:
      type === 'image' || type === 'sticker'
        ? (typeof media?.data === 'string' && media.data
            ? media.data
            : typeof media?.base64 === 'string' && media.base64
              ? media.base64
              : null)
        : null,
    mediaKind:
      type === 'sticker' ? 'sticker' : type === 'image' ? 'image' : null,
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
