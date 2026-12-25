import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import { validateAiCredentials } from '@/lib/ai/validate'
import { embedTexts } from '@/lib/ai/embeddings'
import { AiError, type AiProvider } from '@/lib/ai/types'
import { normalizeOpenAiCompatibleBaseUrl } from '@/lib/ai/providers/openai-compatible'
import { canReuseStoredAiKey } from '@/lib/ai/stored-key'
import { getT } from '@/lib/i18n/translate'
import {
  isValidTimezone,
  validateOperatingHours,
  OUTSIDE_HOURS_MODES,
} from '@/lib/ai/operating-hours'

const t = getT('Api')

function bad(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/**
 * GET /api/ai/config
 *
 * Any member may read the config so the inbox/settings can reflect
 * whether AI is set up. The encrypted key is NEVER returned — only a
 * `has_key` flag; the settings form shows a masked placeholder.
 */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()

    const { data, error } = await supabaseAdmin()
      .from('ai_configs')
      // `api_key` is selected only to derive `has_key` — it is stripped
      // out below and never returned to the client.
      .select(
        'provider, model, base_url, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id, api_key, embeddings_api_key, cs_system_prompt, sales_system_prompt, lead_intelligence_enabled, ai_deal_threshold, operating_hours_enabled, operating_timezone, operating_hours, outside_hours_mode, outside_hours_message, fallback_provider, fallback_model, fallback_base_url, fallback_api_key_encrypted',
      )
      .eq('account_id', accountId)
      .maybeSingle()

    if (error) {
      console.error('[ai/config GET] fetch error:', error)
      return NextResponse.json(
        { error: t('ai.loadConfigFailed') },
        { status: 500 },
      )
    }

    if (!data) return NextResponse.json({ configured: false })
    // The keys are selected only to derive the has_* flags; neither is
    // returned to the client.
    const { api_key, embeddings_api_key, fallback_api_key_encrypted, ...safe } = data
    return NextResponse.json({
      configured: true,
      has_key: !!api_key,
      has_embeddings_key: !!embeddings_api_key,
      has_fallback_key: !!fallback_api_key_encrypted,
      ...safe,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/config  (admin+)
 *
 * Upsert the account's AI config. Validates the key with the provider
 * before persisting (mirrors the WhatsApp config verifying with Meta
 * first), then stores the key AES-256-GCM-encrypted. When `api_key` is
 * omitted the existing stored key is reused (the form sends it only
 * when the user re-enters it).
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ai-config:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return bad(t('common.invalidRequestBody'))

    const provider = body.provider as AiProvider
    if (provider !== 'openai' && provider !== 'anthropic' && provider !== 'openai_compatible' && provider !== 'meta_muse' && provider !== 'gemini') {
      return bad(t('ai.providerInvalid'))
    }
    const model = typeof body.model === 'string' ? body.model.trim() : ''
    if (!model) return bad(t('ai.modelRequired'))

    const baseUrlProvided = 'base_url' in body
    const requestedBaseUrl = typeof body.base_url === 'string' ? body.base_url.trim() : ''

    const systemPrompt =
      typeof body.system_prompt === 'string' && body.system_prompt.trim()
        ? body.system_prompt.trim()
        : null
    const csSystemPrompt = typeof body.cs_system_prompt === 'string' && body.cs_system_prompt.trim() ? body.cs_system_prompt.trim() : null
    const salesSystemPrompt = typeof body.sales_system_prompt === 'string' && body.sales_system_prompt.trim() ? body.sales_system_prompt.trim() : null
    const leadIntelligenceEnabled = body.lead_intelligence_enabled !== false
    let aiDealThreshold = Number(body.ai_deal_threshold)
    if (!Number.isFinite(aiDealThreshold)) aiDealThreshold = 70
    aiDealThreshold = Math.min(100, Math.max(0, Math.floor(aiDealThreshold)))
    // Operating hours (migration 079). Only touched when the form sends
    // the fields, so partial saves never wipe the schedule.
    let operatingHours: Record<string, unknown> | null = null
    if ('operating_hours' in body) {
      const validated = validateOperatingHours(body.operating_hours)
      if (!validated.ok) return bad(validated.error)
      operatingHours = validated.schedule
    }
    const operatingTimezone =
      typeof body.operating_timezone === 'string' && body.operating_timezone.trim()
        ? body.operating_timezone.trim()
        : 'Asia/Jakarta'
    if ('operating_timezone' in body && !isValidTimezone(operatingTimezone)) {
      return bad('operating_timezone is not a valid timezone')
    }
    if (
      'outside_hours_mode' in body &&
      !(OUTSIDE_HOURS_MODES as readonly string[]).includes(body.outside_hours_mode)
    ) {
      return bad('outside_hours_mode must be message, handoff, or silent')
    }
    const outsideHoursMessage =
      typeof body.outside_hours_message === 'string' && body.outside_hours_message.trim()
        ? body.outside_hours_message.trim().slice(0, 1000)
        : null
    if (
      body.operating_hours_enabled === true &&
      body.outside_hours_mode === 'message' &&
      'outside_hours_message' in body &&
      !outsideHoursMessage
    ) {
      return bad('outside_hours_message is required when outside-hours mode is message')
    }
    const isActive = body.is_active === true
    const autoReplyEnabled = body.auto_reply_enabled === true

    let maxPer = Number(body.auto_reply_max_per_conversation)
    if (!Number.isFinite(maxPer)) maxPer = 3
    maxPer = Math.min(999, Math.max(0, Math.floor(maxPer))) // 0 = unlimited

    // Handoff routing target for auto-reply. A non-empty string must be a
    // member of this account (else the conversation would be assigned to a
    // stranger); an empty string / null means "leave unassigned" (the
    // shared queue). Absent → left unchanged on update below.
    const rawHandoff =
      typeof body.handoff_agent_id === 'string' ? body.handoff_agent_id.trim() : ''
    const handoffProvided = 'handoff_agent_id' in body
    let handoffAgentId: string | null = null
    if (rawHandoff) {
      const { data: member } = await supabase
        .from('profiles')
        .select('user_id')
        .eq('account_id', accountId)
        .eq('user_id', rawHandoff)
        .maybeSingle()
      if (!member) return bad(t('ai.handoffNotMember'))
      handoffAgentId = rawHandoff
    }

    const rawKey = typeof body.api_key === 'string' ? body.api_key.trim() : ''

    // Embeddings key (optional, for semantic KB search): a non-empty
    // string sets/replaces it; an explicit null clears it; absent leaves
    // it unchanged. The form only sends it when the admin edits it.
    const rawEmbeddingsKey =
      typeof body.embeddings_api_key === 'string'
        ? body.embeddings_api_key.trim()
        : ''
    const clearEmbeddingsKey = body.embeddings_api_key === null

    // Model cadangan (089): hanya disentuh bila form mengirim field-nya.
    // fallback_provider kosong/null = hapus cadangan.
    const fallbackProvided = 'fallback_provider' in body
    const fallbackProviderRaw = typeof body.fallback_provider === 'string' ? body.fallback_provider.trim() : ''
    const fallbackModel = typeof body.fallback_model === 'string' ? body.fallback_model.trim() : ''
    const fallbackBaseRaw = typeof body.fallback_base_url === 'string' ? body.fallback_base_url.trim() : ''
    const rawFallbackKey = typeof body.fallback_api_key === 'string' ? body.fallback_api_key.trim() : ''
    if (fallbackProvided && fallbackProviderRaw && !['openai','anthropic','openai_compatible','meta_muse','gemini'].includes(fallbackProviderRaw)) {
      return bad(t('ai.providerInvalid'))
    }

    // Reuse the stored key when the form didn't send a fresh one.
    const { data: existing } = await supabaseAdmin()
      .from('ai_configs')
      .select('id, provider, model, base_url, api_key, fallback_provider, fallback_model, fallback_base_url, fallback_api_key_encrypted')
      .eq('account_id', accountId)
      .maybeSingle()

    let apiKeyPlain: string
    let baseUrl: string | null = null
    if (provider === 'openai_compatible') {
      const candidate = baseUrlProvided
        ? requestedBaseUrl
        : existing?.provider === 'openai_compatible'
          ? (existing.base_url ?? '').trim()
          : ''
      if (!candidate) return bad(t('ai.baseUrlRequired'))
      try {
        normalizeOpenAiCompatibleBaseUrl(candidate)
      } catch (err) {
        return bad(err instanceof AiError ? err.message : t('ai.baseUrlInvalid'))
      }
      baseUrl = candidate
    }
    if (rawKey) {
      apiKeyPlain = rawKey
    } else if (existing?.api_key && canReuseStoredAiKey(existing, provider, baseUrl)) {
      try {
        apiKeyPlain = decrypt(existing.api_key)
      } catch {
        return bad(t('ai.storedKeyReenter'))
      }
    } else {
      return bad(t('ai.apiKeyRequired'))
    }

    // Only spend a provider round-trip when the credentials that affect
    // reachability actually changed. A save that just flips a toggle or
    // edits the system prompt on an existing, already-validated config
    // skips the call — no wasted token/latency on the account's key.
    const credentialsChanged =
      !existing ||
      rawKey !== '' ||
      provider !== existing.provider ||
      model !== existing.model ||
      baseUrl !== (existing.base_url ?? null)

    if (credentialsChanged) {
      try {
        await validateAiCredentials({
          provider,
          model,
          apiKey: apiKeyPlain,
          baseUrl,
          systemPrompt,
          isActive,
          autoReplyEnabled,
          autoReplyMaxPerConversation: maxPer,
          handoffAgentId: null,
          embeddingsApiKey: null,
          csSystemPrompt: null,
          salesSystemPrompt: null,
          leadIntelligenceEnabled: true,
          aiDealThreshold: 70,
        })
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: err.message, code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] validation error:', err)
        return bad(t('ai.validateWithProviderFailed'))
      }
    }

    // Validate a new embeddings key before storing (a cheap 1-input
    // embed), same "verify before save" discipline as the chat key.
    if (rawEmbeddingsKey) {
      try {
        await embedTexts(rawEmbeddingsKey, ['ping'])
      } catch (err) {
        if (err instanceof AiError) {
          return NextResponse.json(
            { error: t('ai.embeddingsKeyError', { message: err.message }), code: err.code },
            { status: 400 },
          )
        }
        console.error('[ai/config POST] embeddings validation error:', err)
        return bad(t('ai.validateEmbeddingsFailed'))
      }
    }

    const encryptedKey = rawKey ? encrypt(rawKey) : null
    const shared: Record<string, unknown> = {
      provider,
      model,
      base_url: baseUrl,
      system_prompt: systemPrompt,
      is_active: isActive,
      auto_reply_enabled: autoReplyEnabled,
      auto_reply_max_per_conversation: maxPer,
    }
    if ('cs_system_prompt' in body) shared.cs_system_prompt = csSystemPrompt
    if ('sales_system_prompt' in body) shared.sales_system_prompt = salesSystemPrompt
    if ('lead_intelligence_enabled' in body) shared.lead_intelligence_enabled = leadIntelligenceEnabled
    if ('ai_deal_threshold' in body) shared.ai_deal_threshold = aiDealThreshold
    if ('operating_hours_enabled' in body)
      shared.operating_hours_enabled = body.operating_hours_enabled === true
    if ('operating_timezone' in body) shared.operating_timezone = operatingTimezone
    if (operatingHours) shared.operating_hours = operatingHours
    if ('outside_hours_mode' in body) shared.outside_hours_mode = body.outside_hours_mode
    if ('outside_hours_message' in body)
      shared.outside_hours_message = outsideHoursMessage
    // Only touch the handoff target when the form actually sent the field,
    // so a partial save (e.g. flipping a toggle) doesn't wipe it.
    if (handoffProvided) shared.handoff_agent_id = handoffAgentId
    if (rawEmbeddingsKey) {
      shared.embeddings_api_key = encrypt(rawEmbeddingsKey)
    } else if (clearEmbeddingsKey) {
      shared.embeddings_api_key = null
    }

    if (fallbackProvided) {
      if (!fallbackProviderRaw) {
        shared.fallback_provider = null
        shared.fallback_model = null
        shared.fallback_base_url = null
        shared.fallback_api_key_encrypted = null
      } else {
        const fbProvider = fallbackProviderRaw as AiProvider
        if (!fallbackModel) return bad(t('ai.modelRequired'))
        let fbBaseUrl: string | null = null
        if (fbProvider === 'openai_compatible') {
          const candidate = fallbackBaseRaw || (existing?.fallback_provider === 'openai_compatible' ? (existing.fallback_base_url ?? '') : '')
          if (!candidate) return bad(t('ai.baseUrlRequired'))
          try { normalizeOpenAiCompatibleBaseUrl(candidate) } catch (err) {
            return bad(err instanceof AiError ? err.message : t('ai.baseUrlInvalid'))
          }
          fbBaseUrl = candidate
        }
        let fbKeyPlain = rawFallbackKey
        if (!fbKeyPlain && existing?.fallback_api_key_encrypted && existing.fallback_provider === fbProvider && (existing.fallback_base_url ?? null) === fbBaseUrl) {
          try { fbKeyPlain = decrypt(existing.fallback_api_key_encrypted) } catch { return bad(t('ai.storedKeyReenter')) }
        }
        if (!fbKeyPlain) return bad(t('ai.apiKeyRequired'))
        const fbChanged = !existing || rawFallbackKey !== '' || fbProvider !== existing.fallback_provider || fallbackModel !== existing.fallback_model || fbBaseUrl !== (existing.fallback_base_url ?? null)
        if (fbChanged) {
          try {
            await validateAiCredentials({
              provider: fbProvider, model: fallbackModel, apiKey: fbKeyPlain, baseUrl: fbBaseUrl,
              systemPrompt: null, isActive, autoReplyEnabled, autoReplyMaxPerConversation: maxPer,
              handoffAgentId: null, embeddingsApiKey: null, csSystemPrompt: null, salesSystemPrompt: null,
              leadIntelligenceEnabled: true, aiDealThreshold: 70,
            })
          } catch (err) {
            if (err instanceof AiError) return NextResponse.json({ error: err.message, code: err.code }, { status: 400 })
            return bad(t('ai.validateWithProviderFailed'))
          }
        }
        shared.fallback_provider = fbProvider
        shared.fallback_model = fallbackModel
        shared.fallback_base_url = fbBaseUrl
        if (rawFallbackKey) shared.fallback_api_key_encrypted = encrypt(rawFallbackKey)
        else if (!existing?.fallback_api_key_encrypted) shared.fallback_api_key_encrypted = encrypt(fbKeyPlain)
      }
    }

    if (existing) {
      const { error: upErr } = await supabaseAdmin()
        .from('ai_configs')
        .update(encryptedKey ? { ...shared, api_key: encryptedKey } : shared)
        .eq('account_id', accountId)
      if (upErr) {
        console.error('[ai/config POST] update error:', upErr)
        return NextResponse.json(
          { error: t('ai.saveConfigFailed') },
          { status: 500 },
        )
      }
    } else {
      const { error: insErr } = await supabaseAdmin().from('ai_configs').insert({
        account_id: accountId,
        created_by: userId,
        api_key: encryptedKey, // guaranteed non-null: rawKey required when no existing row
        ...shared,
      })
      if (insErr) {
        console.error('[ai/config POST] insert error:', insErr)
        return NextResponse.json(
          { error: t('ai.saveConfigFailed') },
          { status: 500 },
        )
      }
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/ai/config  (admin+)
 *
 * Removes the account's AI config (turns everything off and forgets the
 * key). Also used to recover from a corrupted encrypted key.
 */
export async function DELETE() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { error } = await supabase
      .from('ai_configs')
      .delete()
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/config DELETE] error:', error)
      return NextResponse.json(
        { error: t('ai.deleteConfigFailed') },
        { status: 500 },
      )
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
