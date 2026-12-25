import type { Message } from "@/types";

/**
 * Per-device message preferences (star / pin / delete-for-me).
 *
 * WhatsApp keeps these on the handset; the Cloud API has no star, pin,
 * or delete-for-me concept at all, so LabbaikWA mirrors the handset
 * model: state lives in localStorage on this browser, keyed by message
 * id. It does not sync across devices or teammates and never touches
 * the customer's copy — the UI labels say so ("di perangkat ini").
 */
export interface MessagePrefs {
  /** Message ids the agent starred. */
  starred: string[];
  /** Message ids hidden locally ("hapus untuk saya"). */
  hidden: string[];
  /** conversationId -> pinned message id (one pin per chat, like WA). */
  pinned: Record<string, string>;
}

export const MESSAGE_PREFS_KEY = "labbaikwa:message-prefs:v1";

export const EMPTY_PREFS: MessagePrefs = { starred: [], hidden: [], pinned: {} };

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

export function parseMessagePrefs(raw: string | null): MessagePrefs {
  if (!raw) return EMPTY_PREFS;
  try {
    const parsed = JSON.parse(raw) as Partial<MessagePrefs>;
    const pinned: Record<string, string> = {};
    if (parsed.pinned && typeof parsed.pinned === "object") {
      for (const [k, v] of Object.entries(parsed.pinned)) {
        if (typeof v === "string") pinned[k] = v;
      }
    }
    return {
      starred: stringArray(parsed.starred),
      hidden: stringArray(parsed.hidden),
      pinned,
    };
  } catch {
    return EMPTY_PREFS;
  }
}

function toggle(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export function toggleStarred(prefs: MessagePrefs, id: string): MessagePrefs {
  return { ...prefs, starred: toggle(prefs.starred, id) };
}

export function hideMessage(prefs: MessagePrefs, id: string): MessagePrefs {
  return prefs.hidden.includes(id)
    ? prefs
    : { ...prefs, hidden: [...prefs.hidden, id] };
}

export function unhideMessage(prefs: MessagePrefs, id: string): MessagePrefs {
  return { ...prefs, hidden: prefs.hidden.filter((x) => x !== id) };
}

/** Pin `messageId` in `conversationId`, or unpin when it already is. */
export function togglePinned(
  prefs: MessagePrefs,
  conversationId: string,
  messageId: string,
): MessagePrefs {
  const pinned = { ...prefs.pinned };
  if (pinned[conversationId] === messageId) delete pinned[conversationId];
  else pinned[conversationId] = messageId;
  return { ...prefs, pinned };
}

export interface ForwardPayload {
  message_type: "text" | "image" | "video" | "audio" | "document";
  content_text?: string;
  media_url?: string;
  filename?: string;
}

const MEDIA_TYPES = new Set(["image", "video", "audio", "document"]);

/**
 * Map a stored message onto a fresh send through /api/whatsapp/send.
 * Media forwards re-send the same media reference (public/storage URL,
 * or the inbound proxy path which the Meta sender converts back to a
 * media id). Template/interactive/location messages have no faithful
 * re-send, so they forward as their rendered text; a message with
 * neither media nor text cannot be forwarded (null).
 */
export function forwardPayload(message: Message): ForwardPayload | null {
  if (MEDIA_TYPES.has(message.content_type) && message.media_url) {
    return {
      message_type: message.content_type as ForwardPayload["message_type"],
      media_url: message.media_url,
      content_text:
        message.content_type === "audio"
          ? undefined
          : message.content_text || undefined,
      filename:
        message.content_type === "document"
          ? message.content_text || undefined
          : undefined,
    };
  }
  const text = message.content_text?.trim();
  if (text) return { message_type: "text", content_text: message.content_text };
  return null;
}

/** Best-effort download filename for a media message. */
export function downloadFilename(message: Message): string {
  if (message.content_type === "document" && message.content_text) {
    return message.content_text;
  }
  const ext =
    message.content_type === "image"
      ? "jpg"
      : message.content_type === "video"
        ? "mp4"
        : message.content_type === "audio"
          ? "ogg"
          : "bin";
  return `labbaikwa-${message.id.slice(0, 8)}.${ext}`;
}
