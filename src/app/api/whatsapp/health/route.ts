import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getPhoneNumberHealth } from '@/lib/whatsapp/meta-api'
import {
  parseMessagingLimit,
  parseQualityRating,
  type PhoneHealth,
} from '@/lib/whatsapp/phone-health'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=300' }

function reply(body: PhoneHealth) {
  return NextResponse.json(body, { headers: CACHE_HEADERS })
}

const CACHE_TTL_MS = 15 * 60 * 1000

const EMPTY: Omit<PhoneHealth, 'state'> = {
  displayPhoneNumber: null,
  quality: 'UNKNOWN',
  limit: null,
  checkedAt: null,
}

export async function GET() {
  try {
    const { accountId, userId } = await getCurrentAccount()

    const limit = checkRateLimit(`whatsapp-health:${userId}`, RATE_LIMITS.whatsappHealth)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: config } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('phone_number_id, access_token, status, quality_rating, messaging_limit_tier, last_health_check_at')
      .eq('account_id', accountId)
      .maybeSingle()

    if (!config || config.status !== 'connected' || !config.phone_number_id) {
      return reply({ state: 'disconnected', ...EMPTY })
    }

    // Serve the migration-079 cache while it is fresh so opening the
    // dashboard does not call Meta every time. The display number is
    // not cached, so a cache hit simply omits it.
    const checkedAt = config.last_health_check_at
      ? new Date(config.last_health_check_at)
      : null
    const cacheFresh =
      checkedAt != null &&
      !Number.isNaN(checkedAt.getTime()) &&
      Date.now() - checkedAt.getTime() < CACHE_TTL_MS &&
      (config.quality_rating != null || config.messaging_limit_tier != null)
    if (cacheFresh) {
      return reply({
        state: 'connected',
        displayPhoneNumber: null,
        quality: parseQualityRating(config.quality_rating),
        limit: parseMessagingLimit(config.messaging_limit_tier),
        checkedAt: checkedAt.toISOString(),
      })
    }

    try {
      const info = await getPhoneNumberHealth({
        phoneNumberId: config.phone_number_id,
        accessToken: decrypt(config.access_token),
      })
      const now = new Date()
      // Best-effort cache write; a failure here must not fail the read.
      await supabaseAdmin()
        .from('whatsapp_config')
        .update({
          quality_rating: info.quality_rating ?? null,
          messaging_limit_tier:
            info.whatsapp_business_manager_messaging_limit ?? null,
          last_health_check_at: now.toISOString(),
        })
        .eq('account_id', accountId)
        .then(
          () => {},
          () => {},
        )
      return reply({
        state: 'connected',
        displayPhoneNumber: info.display_phone_number ?? null,
        quality: parseQualityRating(info.quality_rating),
        limit: parseMessagingLimit(info.whatsapp_business_manager_messaging_limit),
        checkedAt: now.toISOString(),
      })
    } catch (err) {
      console.error('[whatsapp/health] lookup failed:', err instanceof Error ? err.message : err)
      // Stale cache beats no information, as long as its age is shown.
      if (checkedAt && (config.quality_rating != null || config.messaging_limit_tier != null)) {
        return reply({
          state: 'connected',
          displayPhoneNumber: null,
          quality: parseQualityRating(config.quality_rating),
          limit: parseMessagingLimit(config.messaging_limit_tier),
          checkedAt: checkedAt.toISOString(),
        })
      }
      return reply({ state: 'unavailable', ...EMPTY })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
