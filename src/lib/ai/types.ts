// ============================================================
// Shared types for the AI reply assistant (bring-your-own-key).
//
// One small provider-agnostic surface so the inbox draft route and the
// inbound auto-reply bot both talk to `generateReply` without caring
// whether the account is on OpenAI or Anthropic.
// ============================================================

import type { HandoffSettings } from './handoff-settings'
import type {
  OperatingHoursSchedule,
  OutsideHoursMode,
} from './operating-hours'

export type AiProvider = 'openai' | 'anthropic' | 'openai_compatible' | 'meta_muse' | 'gemini'

/**
 * Account AI setup, decrypted and ready to use. Produced by
 * `loadAiConfig` — `apiKey` is the plaintext BYO provider key
 * (stored AES-256-GCM-encrypted at rest).
 */
export interface AiFallbackConfig {
  provider: AiProvider
  model: string
  baseUrl: string | null
  apiKey: string
}

export interface AiConfig {
  provider: AiProvider
  model: string
  /** Base URL for OpenAI-compatible providers; null for native/preset providers (meta_muse/gemini always use their fixed preset endpoints). */
  baseUrl: string | null
  apiKey: string
  systemPrompt: string | null
  isActive: boolean
  autoReplyEnabled: boolean
  autoReplyMaxPerConversation: number
  /** Where auto-reply hands a conversation off when the model bails: an
   *  agent's `auth.users.id`, or null to leave it unassigned (drop into
   *  the shared queue). */
  handoffAgentId: string | null
  /** Optional OpenAI-compatible key for embeddings. When set, the
   *  knowledge base is embedded and semantic retrieval turns on; when
   *  null, retrieval falls back to lexical full-text search. */
  embeddingsApiKey: string | null
  csSystemPrompt: string | null
  salesSystemPrompt: string | null
  leadIntelligenceEnabled: boolean
  aiDealThreshold: number
  /** Operating-hours gate for auto-reply (migration 079). Optional so
   *  older fixtures/callers keep working; absent means disabled. */
  operatingHoursEnabled?: boolean
  operatingTimezone?: string
  operatingHours?: OperatingHoursSchedule
  outsideHoursMode?: OutsideHoursMode
  outsideHoursMessage?: string | null
  /** Pengalihan ke CS (menu Butuh CS, migrasi 087). */
  handoffSettings?: HandoffSettings
  /** Model cadangan (migrasi 089): dipakai otomatis saat provider utama error 429/5xx/timeout. */
  fallback?: AiFallbackConfig | null
}

/** A single conversation turn in the shape both providers accept. */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatMessage {
  role: 'user' | 'assistant'
  /** Plain text, or content parts when the turn carries an image. */
  content: string | ChatContentPart[]
}

/** Text of a turn, ignoring any image parts. */
export function chatMessageText(m: ChatMessage): string {
  if (typeof m.content === 'string') return m.content
  return m.content
    .filter((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

/** True when any turn carries an image part. */
export function messagesHaveImage(messages: ChatMessage[]): boolean {
  return messages.some(
    (m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url'),
  )
}

/** Same transcript with image parts dropped (provider fallback). */
export function stripImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) =>
    Array.isArray(m.content) ? { role: m.role, content: chatMessageText(m) } : m,
  )
}

/**
 * Token counts for one provider call, normalized across OpenAI
 * (`prompt`/`completion`) and Anthropic (`input`/`output`). Null when
 * the provider didn't return usage. Logged to `ai_usage_log`.
 */
export interface AiUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

/** Raw text + usage a provider adapter returns before handoff parsing. */
export interface ProviderResult {
  text: string
  usage: AiUsage | null
}

/** Outcome of a generation call. */
export interface GenerateResult {
  /** The reply text, with any handoff sentinel stripped. */
  text: string
  /** True when the model asked to hand off to a human (auto-reply mode). */
  handoff: boolean
  /** True when the model emitted [[TIDAK_PAHAM]] (unknown question). */
  unknown?: boolean
  /** Provider token usage for this call, or null when unavailable. */
  usage: AiUsage | null
}

/**
 * Typed error for every AI failure mode. `status` maps cleanly to an
 * HTTP response in the draft route; `code` lets the UI/tests branch
 * (invalid_key vs rate_limited vs timeout, etc.).
 */
export class AiError extends Error {
  readonly code: string
  readonly status: number
  /** Raw upstream HTTP status (429/503/…), when the provider answered. */
  readonly providerStatus: number | null
  constructor(
    message: string,
    opts: { code?: string; status?: number; providerStatus?: number } = {},
  ) {
    super(message)
    this.name = 'AiError'
    this.code = opts.code ?? 'ai_error'
    this.status = opts.status ?? 502
    this.providerStatus = opts.providerStatus ?? null
  }
}
