import {
  AiError,
  type AiConfig,
  type AiUsage,
  type AiProvider,
  type ChatMessage,
  type GenerateResult,
} from './types'
import { GEMINI_BASE_URL, HANDOFF_SENTINEL, META_MUSE_BASE_URL, UNKNOWN_SENTINEL, aiRequestTimeoutMs } from './defaults'
import { generateOpenAi } from './providers/openai'
import { generateOpenAiCompatible } from './providers/openai-compatible'
import { generateAnthropic } from './providers/anthropic'

export interface GenerateArgs {
  config: AiConfig
  /** Fully-built system prompt (see `buildSystemPrompt`). */
  systemPrompt: string
  /** Recent conversation turns, oldest first. */
  messages: ChatMessage[]
  maxOutputTokens?: number
  /** Skip the fallback model (credential validation must test the exact provider). */
  disableFallback?: boolean
}

/** True when a provider failure should retry on the fallback model:
 *  rate limit, upstream 5xx (incl. maintenance), timeout, unreachable. */
export function isRetryableProviderError(err: unknown): boolean {
  if (!(err instanceof AiError)) return false
  if (err.code === 'rate_limited' || err.code === 'timeout' || err.code === 'network_error') return true
  return err.providerStatus === 429 || (err.providerStatus !== null && err.providerStatus >= 500)
}

async function dispatch(args: {
  provider: AiProvider
  model: string
  baseUrl: string | null
  apiKey: string
  systemPrompt: string
  messages: ChatMessage[]
  timeoutMs: number
  maxOutputTokens?: number
}): Promise<{ text: string; usage: AiUsage | null }> {
  const providerArgs = {
    apiKey: args.apiKey,
    model: args.model,
    systemPrompt: args.systemPrompt,
    messages: args.messages,
    timeoutMs: args.timeoutMs,
    baseUrl: args.baseUrl,
    maxOutputTokens: args.maxOutputTokens,
  }
  switch (args.provider) {
    case 'openai':
      return generateOpenAi(providerArgs)
    case 'openai_compatible':
      return generateOpenAiCompatible(providerArgs)
    case 'meta_muse':
      return generateOpenAiCompatible({ ...providerArgs, baseUrl: META_MUSE_BASE_URL })
    case 'gemini':
      return generateOpenAiCompatible({ ...providerArgs, baseUrl: GEMINI_BASE_URL })
    case 'anthropic':
      return generateAnthropic(providerArgs)
    default:
      throw new AiError(`Unsupported AI provider: ${args.provider}`, {
        code: 'unsupported_provider',
        status: 400,
      })
  }
}

/**
 * Generate the next reply from the account's configured provider.
 * Dispatches to the right adapter, then parses the handoff sentinel out
 * of the raw text. Throws `AiError` on any provider/network failure.
 */
export async function generateReply(args: GenerateArgs): Promise<GenerateResult> {
  const { config, systemPrompt, messages } = args
  const timeoutMs = aiRequestTimeoutMs()
  try {
    const result = await dispatch({
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      systemPrompt,
      messages,
      timeoutMs,
      maxOutputTokens: args.maxOutputTokens,
    })
    return parseGeneration(result.text, result.usage)
  } catch (err) {
    const fb = config.fallback
    if (!fb || args.disableFallback || !isRetryableProviderError(err)) throw err
    console.warn(
      `[ai fallback] primary ${config.provider}/${config.model} failed (${err instanceof AiError ? err.code : 'error'}), retrying on ${fb.provider}/${fb.model}`,
    )
    const result = await dispatch({
      provider: fb.provider,
      model: fb.model,
      baseUrl: fb.baseUrl,
      apiKey: fb.apiKey,
      systemPrompt,
      messages,
      timeoutMs,
      maxOutputTokens: args.maxOutputTokens,
    })
    return parseGeneration(result.text, result.usage)
  }
}

/**
 * Split the raw model output into `{ text, handoff, usage }`. The
 * sentinel can appear alone or trailing a partial reply; either way we
 * treat the turn as a handoff and strip the marker from any remaining
 * text. `usage` is passed straight through (null when the provider
 * didn't report it).
 */
export function parseGeneration(
  raw: string,
  usage: AiUsage | null = null,
): GenerateResult {
  const unknown = raw.includes(UNKNOWN_SENTINEL)
  const handoff = unknown || raw.includes(HANDOFF_SENTINEL)
  const text = raw.split(HANDOFF_SENTINEL).join('').split(UNKNOWN_SENTINEL).join('').trim()
  return { text, handoff, unknown, usage }
}
