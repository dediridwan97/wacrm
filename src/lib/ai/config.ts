import { decrypt } from '@/lib/whatsapp/encryption'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import type { AiConfig } from './types'

interface AiConfigRow {
  provider: 'openai' | 'anthropic' | 'openai_compatible' | 'meta_muse' | 'gemini'
  model: string
  base_url: string | null
  api_key: string
  system_prompt: string | null
  is_active: boolean
  auto_reply_enabled: boolean
  auto_reply_max_per_conversation: number
  handoff_agent_id: string | null
  embeddings_api_key: string | null
  cs_system_prompt: string | null
  sales_system_prompt: string | null
  lead_intelligence_enabled: boolean | null
  ai_deal_threshold: number | null
  operating_hours_enabled: boolean | null
  operating_timezone: string | null
  operating_hours: Record<string, [string, string][]> | null
  outside_hours_mode: string | null
  outside_hours_message: string | null
  handoff_keywords: string | null
  handoff_answer_first: boolean | null
  handoff_message: string | null
  handoff_pause_mode: string | null
  handoff_notify_enabled: boolean | null
  handoff_notify_number: string | null
  handoff_dashboard_url: string | null
  fallback_provider: AiConfigRow['provider'] | null
  fallback_model: string | null
  fallback_base_url: string | null
  fallback_api_key_encrypted: string | null
}

const CONFIG_COLUMNS =
  'provider, model, base_url, api_key, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id, embeddings_api_key, cs_system_prompt, sales_system_prompt, lead_intelligence_enabled, ai_deal_threshold, operating_hours_enabled, operating_timezone, operating_hours, outside_hours_mode, outside_hours_message, handoff_keywords, handoff_answer_first, handoff_message, handoff_pause_mode, handoff_notify_enabled, handoff_notify_number, handoff_dashboard_url, fallback_provider, fallback_model, fallback_base_url, fallback_api_key_encrypted'

/**
 * Load and decrypt the account's AI config for *use* (draft or
 * auto-reply). Returns `null` when there's no row or the master switch
 * (`is_active`) is off — both mean "AI is not available", which callers
 * treat identically. Throws only if the stored key can't be decrypted
 * (mismatched `ENCRYPTION_KEY`), so that distinct failure surfaces
 * rather than looking like "not configured".
 */
export async function loadAiConfig(
  accountId: string,
  opts: { requireActive?: boolean } = {},
): Promise<AiConfig | null> {
  const { requireActive = true } = opts
  const { data, error } = await supabaseAdmin()
    .from('ai_configs')
    .select(CONFIG_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  const row = data as AiConfigRow
  // The Playground passes requireActive:false so an admin can test the
  // agent before flipping the master switch on.
  if (requireActive && !row.is_active) return null
  // Defensive: the column is NOT NULL, but a partial write / manual DB
  // edit could leave it empty. Treat a missing key as "not configured"
  // rather than letting decrypt() throw on null.
  if (!row.api_key) return null

  // The embeddings key is optional and independent of the chat key —
  // a corrupt/undecryptable one should downgrade to lexical KB, not
  // take down draft/auto-reply, so decrypt failures are swallowed here.
  let embeddingsApiKey: string | null = null
  if (row.embeddings_api_key) {
    try {
      embeddingsApiKey = decrypt(row.embeddings_api_key)
    } catch {
      // Not silent — a rotated/mismatched ENCRYPTION_KEY here means
      // semantic search quietly stops working, so leave a breadcrumb.
      console.error(
        `[ai config] embeddings key for account ${accountId} could not be decrypted — check ENCRYPTION_KEY; semantic search is disabled until it is re-entered.`,
      )
      embeddingsApiKey = null
    }
  }

  let fallback: AiConfig['fallback'] = null
  if (row.fallback_provider && row.fallback_model && row.fallback_api_key_encrypted) {
    try {
      fallback = {
        provider: row.fallback_provider,
        model: row.fallback_model,
        baseUrl: row.fallback_base_url,
        apiKey: decrypt(row.fallback_api_key_encrypted),
      }
    } catch {
      console.error(`[ai config] fallback key for account ${accountId} could not be decrypted — fallback disabled until re-entered.`)
    }
  }

  return {
    fallback,
    provider: row.provider,
    model: row.model,
    baseUrl: row.base_url,
    apiKey: decrypt(row.api_key),
    systemPrompt: row.system_prompt,
    isActive: row.is_active,
    autoReplyEnabled: row.auto_reply_enabled,
    autoReplyMaxPerConversation: row.auto_reply_max_per_conversation,
    handoffAgentId: row.handoff_agent_id,
    embeddingsApiKey,
    csSystemPrompt: row.cs_system_prompt ?? null,
    salesSystemPrompt: row.sales_system_prompt ?? null,
    leadIntelligenceEnabled: row.lead_intelligence_enabled !== false,
    aiDealThreshold: Math.min(100, Math.max(0, row.ai_deal_threshold ?? 70)),
    operatingHoursEnabled: row.operating_hours_enabled === true,
    operatingTimezone: row.operating_timezone ?? 'Asia/Jakarta',
    operatingHours: row.operating_hours ?? {},
    outsideHoursMode:
      row.outside_hours_mode === 'handoff' || row.outside_hours_mode === 'silent'
        ? row.outside_hours_mode
        : 'message',
    outsideHoursMessage: row.outside_hours_message ?? null,
    handoffSettings: {
      keywords: row.handoff_keywords ?? null,
      answerFirst: row.handoff_answer_first === true,
      message: row.handoff_message ?? null,
      pauseMode:
        row.handoff_pause_mode === '1h' || row.handoff_pause_mode === '6h' || row.handoff_pause_mode === '24h'
          ? row.handoff_pause_mode
          : 'manual',
      notifyEnabled: row.handoff_notify_enabled === true,
      notifyNumber: row.handoff_notify_number ?? null,
      dashboardUrl: row.handoff_dashboard_url ?? null,
    },
  }
}

/**
 * Load + decrypt just the embeddings key, independent of `is_active`.
 * Used by the knowledge-base ingest routes so the KB gets embedded (and
 * semantic search works) whenever an embeddings key is present, even if
 * the assistant's master switch is currently off.
 *
 * Returns `{ key, corrupt }`: `key` is null when there's no key OR it
 * can't be decrypted; `corrupt` distinguishes those cases so callers can
 * warn ("a key is set but unusable") rather than silently indexing
 * lexical-only and reporting success.
 */
export async function loadEmbeddingsKey(
  accountId: string,
): Promise<{ key: string | null; corrupt: boolean }> {
  const { data, error } = await supabaseAdmin()
    .from('ai_configs')
    .select('embeddings_api_key')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error || !data?.embeddings_api_key) return { key: null, corrupt: false }
  try {
    return { key: decrypt(data.embeddings_api_key), corrupt: false }
  } catch {
    console.error(
      `[ai config] embeddings key for account ${accountId} could not be decrypted — check ENCRYPTION_KEY.`,
    )
    return { key: null, corrupt: true }
  }
}
