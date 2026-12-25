import { after } from 'next/server'
import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge } from './knowledge'
import { generateReply } from './generate'
import { buildSystemPrompt } from './defaults'
import { absoluteMediaUrl, DEFAULT_CATALOG } from './catalog'
import { buildHandoffSummary } from './handoff'
import { notifyAiAlert } from './notify'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import { buildLeadAnalysisPrompt, parseLeadIntelligence, routePersona, type AiPersona } from './lead-intelligence'
import { applyLeadIntelligence } from './lead-actions'
import type { AiConfig, ChatMessage } from './types'
import {
  engineSendMedia,
  engineSendText,
  loadAccountMetaCredentials,
} from '@/lib/flows/meta-send'
import { sendTypingIndicator } from '@/lib/whatsapp/meta-api'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import {
  isWithinOperatingHours,
  outsideHoursMode,
} from './operating-hours'
import { shouldSendPackageMedia, stripMediaPromise } from './media-dedupe'
import {
  attachImageToMessages,
  resolveInboundImageDataUrl,
  type InboundImage,
} from './vision'
import { keywordOnCooldown, keywordTriggerMatches } from '@/lib/automations/keyword-match'
import {
  handoffPauseExpired,
  handoffPausedUntil,
  matchHandoffKeyword,
  normalizeNotifyNumber,
  renderHandoffMessage,
  type HandoffSettings,
} from './handoff-settings'
import {
  HOT_HANDOFF_MESSAGE, UNKNOWN_HANDOFF_MESSAGE, logUnansweredReport,
  looksUncertain, shouldHotHandoff,
} from './unanswered'
import { enqueuePendingReply, processDuePendingReplies, shouldEnqueueRetry, type PendingRow } from './pending-replies'
import { openWaSendText } from '@/lib/whatsapp/openwa'
import { sendTextMessage } from '@/lib/whatsapp/meta-api'
import {
  configTransport,
  resolveOpenWaForConversation,
  type WhatsAppConfigRow,
} from '@/lib/whatsapp/transport'
import type { KeywordMatchTriggerConfig } from '@/types'

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
  /** Meta's wamid of the customer message we're replying to. When set,
   *  a typing indicator (which also marks it read) is shown while the
   *  reply is generated. Optional so older callers keep working. */
  inboundMessageId?: string
  /** Plain text of the inbound, used to decide whether a keyword
   *  automation actually matches (classic chatbot wins only then). */
  inboundText?: string
  /** Customer-sent image/sticker on this inbound, for vision. */
  inboundImage?: InboundImage
  /** Injectable clock for operating-hours tests. */
  now?: Date
  /** Retry dari antrean pending: jangan enqueue ulang, laporkan outcome. */
  isPendingRetry?: boolean
}

export type AiDispatchOutcome = 'sent' | 'skipped' | 'failed_retryable' | 'failed'

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<AiDispatchOutcome> {
  const {
    accountId,
    conversationId,
    contactId,
    configOwnerUserId,
    inboundMessageId,
    inboundText,
    inboundImage,
  } = args
  const now = args.now ?? new Date()
  const t0 = Date.now()
  const lap = (stage: string) => console.info(`[ai timing] ${stage} ${Date.now() - t0}ms conv=${conversationId}`)

  try {
    const db = supabaseAdmin()

    const config = await loadAiConfig(accountId)
    lap('config')
    if (!config || !config.autoReplyEnabled) return 'skipped'

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    // Pre-LLM lookups in parallel: auto-responders, conversation
    // gates, transcript, and transport (for the typing indicator).
    const [autoRespondersRes, convRes, messages, transportRes] =
      await Promise.all([
        db
          .from('automations')
          .select('id, trigger_type, trigger_config')
          .eq('account_id', accountId)
          .eq('is_active', true)
          .in('trigger_type', ['new_message_received', 'keyword_match'])
          .limit(50),
        db
          .from('conversations')
          .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count, ai_sent_media_codes, ai_paused_until, ai_handoff_taken_at, last_message_text, ai_lead_score, ai_hot_handoff_at')
          .eq('id', conversationId)
          .maybeSingle(),
        buildConversationContext(db, conversationId),
        db
          .from('whatsapp_config')
          .select('transport')
          .eq('account_id', accountId)
          .maybeSingle(),
      ])
    const autoResponders = autoRespondersRes.data
    const conv = convRes.data
    const transport = (transportRes.data as { transport?: string } | null)?.transport
    let deterministicWins = false
    const keywordChecks = await Promise.all(
      (autoResponders ?? []).map(async (row) => {
        if (row.trigger_type === 'new_message_received') return true
        if (inboundText == null) return true
        if (!keywordTriggerMatches(row.trigger_config as KeywordMatchTriggerConfig, inboundText)) return false
        // Keyword on its 6h cooldown will not fire, so the AI answers instead of silence.
        return !(await keywordOnCooldown(row.id, contactId, now))
      }),
    )
    deterministicWins = keywordChecks.some(Boolean)

    if (convRes.error || !conv) return 'skipped'
    if (conv.assigned_agent_id) return 'skipped' // a human owns this thread
    if (conv.ai_autoreply_disabled) {
      // Jeda berdurasi (menu Butuh CS): antrean yang belum diambil CS
      // kembali ke AI setelah jedanya habis. Sudah diambil/ditugaskan
      // tidak pernah otomatis kembali.
      if (handoffPauseExpired({
        pausedUntil: conv.ai_paused_until,
        assignedAgentId: conv.assigned_agent_id,
        takenAt: conv.ai_handoff_taken_at,
        now,
      })) {
        await db.from('conversations').update({
          ai_autoreply_disabled: false, ai_handoff_summary: null,
          ai_handoff_at: null, ai_paused_until: null,
        }).eq('id', conversationId)
        conv.ai_autoreply_disabled = false
      } else return 'skipped' // handed off / turned off here
    }

    // Lead hot prospek (skor >= 70): langsung ke manusia, sekali per
    // percakapan (klaim ai_hot_handoff_at kondisional = dedupe).
    if (shouldHotHandoff({
      score: conv.ai_lead_score, alreadyHandedOffAt: conv.ai_hot_handoff_at,
      assignedAgentId: conv.assigned_agent_id,
      autoreplyDisabled: conv.ai_autoreply_disabled,
    }) && await claimHotHandoff(db, conversationId, now)) {
      await performHandoff(db, {
        accountId, conversationId, contactId, configOwnerUserId, config, now,
        summary: `Lead hot prospek (skor ${conv.ai_lead_score}) dialihkan langsung ke manusia.`,
        customerText: null, modelText: HOT_HANDOFF_MESSAGE,
        lastMessage: inboundText ?? latestUserMessage(messages),
      })
      return 'sent'
    }

    // Kata/topik pengalihan tambahan dari menu Butuh CS menang atas
    // chatbot klasik: topik ini memang diminta langsung ke manusia.
    const handoffSettings = config.handoffSettings
    const keywordHit = matchHandoffKeyword(
      handoffSettings?.keywords,
      inboundText ?? latestUserMessage(messages),
    )
    if (keywordHit && handoffSettings && !handoffSettings.answerFirst) {
      await performHandoff(db, {
        accountId, conversationId, contactId, configOwnerUserId, config, now,
        summary: `Dialihkan otomatis: pesan mengandung frasa "${keywordHit}".`,
        customerText: null, // pesan pengalihan baku/kustom
        lastMessage: inboundText ?? latestUserMessage(messages),
      })
      return 'skipped'
    }
    if (deterministicWins) return 'skipped'
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound).
    if (config.autoReplyMaxPerConversation > 0 && conv.ai_reply_count >= config.autoReplyMaxPerConversation) return 'skipped' // 0 = unlimited

    // Operating-hours gate: outside service hours the AI does not
    // answer. What happens instead is the account's choice — a
    // holding message (once per conversation per 12h), a handoff to
    // the configured human, or silence. The 24h window is open here
    // because the customer just wrote in, so the holding message is
    // a normal session reply, never a template blast.
    if (!isWithinOperatingHours(config, now)) {
      await handleOutsideOperatingHours(db, {
        accountId,
        conversationId,
        contactId,
        configOwnerUserId,
        config,
        now,
      })
      return 'skipped'
    }

    if (messages.length === 0 && !inboundImage) return 'skipped'

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return 'skipped'
    }

    // Every gate has passed — we're committed to attempting a reply, so
    // show the customer "typing…" (and mark their message read) while the
    // retrieval + LLM round trips run. Meta clears the indicator after
    // 25 s or when our reply lands, whichever is first, so there's
    // nothing to undo on the handoff / no-text path. Strictly
    // best-effort: a failed indicator must never cost us the reply.
    // Typing indicator is Meta-only; on OpenWA it would fail against
    // missing Meta credentials and only add latency. Fire-and-forget
    // either way — never block retrieval/LLM on a cosmetic call.
    if (inboundMessageId && transport !== 'openwa') {
      void showTypingIndicator(db, accountId, inboundMessageId)
    }

    // Vision prep + knowledge retrieval in parallel (independent).
    const [dataUrl, knowledge] = await Promise.all([
      inboundImage
        ? resolveInboundImageDataUrl(db, inboundImage).catch(() => null)
        : Promise.resolve(null),
      retrieveKnowledge(db, accountId, config, latestUserMessage(messages)),
    ])
    lap('knowledge')
    let visionMessages = messages
    if (inboundImage) {
      if (dataUrl) {
        visionMessages = attachImageToMessages(messages, dataUrl, inboundImage)
      } else {
        console.warn('[ai vision] inbound image could not be prepared; text-only reply')
        if (visionMessages.length === 0) {
          visionMessages = [{ role: 'user', content: inboundImage.kind === 'sticker' ? '[sticker]' : '[image]' }]
        }
      }
    }

    const persona = routePersona(visionMessages)
    const personaPrompt = persona === 'sales' ? config.salesSystemPrompt : config.csSystemPrompt
    const systemPrompt = buildSystemPrompt({
      userPrompt: [config.systemPrompt, personaPrompt].filter(Boolean).join('\n\n') || null,
      mode: 'auto_reply',
      knowledge,
      persona,
      hasImage: !!inboundImage,
    })

    let generated
    try {
      generated = await generateReply({
        config,
        systemPrompt,
        messages: visionMessages,
        maxOutputTokens: 700,
      })
    } catch (genErr) {
      // Provider down (429/5xx/timeout): antrekan, dibalas cron setelah pulih.
      if (shouldEnqueueRetry(genErr)) {
        if (!args.isPendingRetry) {
          await enqueuePendingReply(db, {
            accountId, conversationId, contactId, configOwnerUserId,
            inboundMessageId: inboundMessageId ?? null,
            inboundText: inboundText ?? latestUserMessage(messages),
            error: genErr, now,
          })
        }
        return 'failed_retryable'
      }
      throw genErr
    }
    const { text, handoff, unknown, usage } = generated
    lap('llm')

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    // Tidak paham: sentinel model, atau pengetahuan kosong dan balasan
    // hanya menunda/mengecek. Langsung dialihkan + dicatat di Laporan AI.
    const question = inboundText ?? latestUserMessage(messages)
    const uncertain = !keywordHit && !handoff && knowledge.length === 0 &&
      looksUncertain(text) && question.trim().length >= 8
    if (unknown || uncertain || (handoff && !text) || !text) {
      await logUnansweredReport(db, {
        accountId, conversationId, contactId, question,
        reason: unknown ? 'tidak_paham' : uncertain ? 'tanpa_pengetahuan' : 'tanpa_jawaban',
      })
    }
    if (handoff || unknown || uncertain || !text || keywordHit) {
      // Model tidak bisa/tidak boleh menjawab, atau frasa pengalihan
      // cocok (mode jawab-dulu): jeda AI di thread ini, rutekan ke CS,
      // catat ringkasan, beri tahu pelanggan + CS.
      const summary = buildHandoffSummary({
        messages: visionMessages,
        replyCount: conv.ai_reply_count ?? 0,
      })
      await performHandoff(db, {
        accountId, conversationId, contactId, configOwnerUserId, config, now,
        summary: keywordHit
          ? `Dialihkan otomatis: pesan mengandung frasa "${keywordHit}". ${summary}`
          : unknown || uncertain
            ? `Pertanyaan tidak dipahami AI, dialihkan ke manusia dan dicatat di Laporan AI: "${question.slice(0, 200)}". ${summary}`
            : summary,
        // Mode jawab-dulu: fakta dari AI dikirim, lalu pesan pengalihan.
        // Selain itu pesan kustom (bila ada) menggantikan teks model.
        customerText: keywordHit && text ? text : null,
        modelText: unknown || uncertain ? UNKNOWN_HANDOFF_MESSAGE : text || null,
        lastMessage: inboundText ?? latestUserMessage(messages),
      })
      scheduleLeadAnalysis(db, { accountId, conversationId, contactId, configOwnerUserId, config, messages, persona, handedOff: true })
      return 'sent'
    }

    if (
      inboundMessageId &&
      (await hasNewerInbound(db, conversationId, inboundMessageId))
    ) {
      return 'skipped'
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return 'skipped'
    }
    if (claimed !== true) return 'skipped'

    const mediaMatch = text.match(/\[\[KIRIM:([a-z0-9][a-z0-9_-]*)\]\]/)
    // Dedupe: same package media only once per conversation, unless
    // the customer explicitly asks to resend. A different package
    // code still sends. Text is always sent, marker stripped.
    const sendMedia =
      !!mediaMatch &&
      shouldSendPackageMedia({
        code: mediaMatch[1],
        sentCodes: conv.ai_sent_media_codes,
        inboundText: inboundText ?? latestUserMessage(messages),
      })
    let cleanText = text.replace(/\[\[KIRIM:[a-z0-9_-]+\]\]/g, '').trim()
    if (mediaMatch && !sendMedia) cleanText = stripMediaPromise(cleanText)
    // Catalog lookup overlaps the text send instead of following it.
    const catalogPromise = mediaMatch && sendMedia
      ? db.from('ai_catalog_items').select('title, flyer_url, itinerary_url')
          .eq('account_id', accountId).eq('code', mediaMatch[1]).eq('is_active', true).maybeSingle()
      : null
    await engineSendText({
      accountId,
      userId: configOwnerUserId,
      conversationId,
      contactId,
      text: cleanText,
      aiGenerated: true,
    })
    lap('sent')
    if (mediaMatch && sendMedia) {
      const code = mediaMatch[1]
      const base = process.env.NEXT_PUBLIC_SITE_URL || 'https://wacrm-alpha-bice.vercel.app'
      // Catalog row wins; hardcoded public/paket paths are the fallback
      // for accounts whose catalog has not been seeded yet.
      const { data: item } = catalogPromise ? await catalogPromise : { data: null }
      const fallback = DEFAULT_CATALOG.find((i) => i.code === code)
      const title = item?.title ?? fallback?.title ?? code
      const flyer = item ? item.flyer_url : fallback?.flyer_url
      const itinerary = item ? item.itinerary_url : fallback?.itinerary_url
      // Separate tries: a flyer failure must not block the itinerary PDF.
      let mediaSent = false
      if (flyer) {
        try {
          await engineSendMedia({ accountId, userId: configOwnerUserId, conversationId, contactId, kind: 'image', link: absoluteMediaUrl(flyer, base), caption: `Flyer paket ${title} ya kak.` })
          mediaSent = true
        } catch (mediaErr) {
          console.error('[ai auto-reply] flyer send failed:', mediaErr)
        }
      }
      if (itinerary) {
        try {
          await engineSendMedia({ accountId, userId: configOwnerUserId, conversationId, contactId, kind: 'document', link: absoluteMediaUrl(itinerary, base), filename: `Itinerary ${title}.pdf`, caption: `Ini itinerary lengkapnya ya kak.` })
          mediaSent = true
        } catch (mediaErr) {
          console.error('[ai auto-reply] itinerary send failed:', mediaErr)
        }
      }
      // Persist only after a successful send, so a failed media can
      // still be retried on the next reply. Idempotent append RPC.
      if (mediaSent) {
        const { error: dedupeErr } = await db.rpc('append_ai_sent_media_code', {
          p_conversation_id: conversationId,
          p_code: code,
        })
        if (dedupeErr) {
          console.error('[ai auto-reply] media dedupe persist failed:', dedupeErr)
        }
      }
    }
    scheduleLeadAnalysis(db, {
      accountId, conversationId, contactId, configOwnerUserId, config,
      messages: [...messages, { role: 'assistant', content: text }],
      persona, handedOff: false,
    })
    return 'sent'
  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
    return 'failed'
  }
}

/** Cron: balas antrean pending yang provider-nya sudah pulih. */
export async function processAiPendingReplies(now: Date = new Date()) {
  return processDuePendingReplies(async (row: PendingRow) => {
    if (!row.config_owner_user_id) return 'skipped'
    return dispatchInboundToAiReply({
      accountId: row.account_id,
      conversationId: row.conversation_id,
      contactId: row.contact_id,
      configOwnerUserId: row.config_owner_user_id,
      inboundMessageId: row.inbound_message_id ?? undefined,
      inboundText: row.inbound_text ?? undefined,
      now,
      isPendingRetry: true,
    })
  }, now)
}


/**
 * Satu pintu pengalihan AI -> CS (model, kata kunci, jawab-dulu):
 * jeda AI sesuai pengaturan, antrean Butuh CS, penugasan, notifikasi
 * in-app, pesan ke pelanggan, dan notifikasi WhatsApp ke nomor CS
 * (sekali per pengalihan). Tidak pernah throw.
 */
async function performHandoff(
  db: ReturnType<typeof supabaseAdmin>,
  args: {
    accountId: string; conversationId: string; contactId: string
    configOwnerUserId: string; config: AiConfig; now: Date
    summary: string
    /** Teks fakta AI yang dikirim sebelum pesan pengalihan. */
    customerText: string | null
    /** Teks model; dipakai bila tidak ada pesan pengalihan kustom. */
    modelText?: string | null
    lastMessage?: string | null
  },
): Promise<void> {
  const settings: HandoffSettings = args.config.handoffSettings ?? {
    keywords: null, answerFirst: false, message: null, pauseMode: 'manual',
    notifyEnabled: false, notifyNumber: null, dashboardUrl: null,
  }
  const pausedUntil = handoffPausedUntil(settings.pauseMode, args.now)
  await db.from('conversations').update({
    ai_autoreply_disabled: true,
    ai_handoff_summary: args.summary,
    ai_handoff_at: args.now.toISOString(),
    ai_handoff_taken_at: null,
    ai_paused_until: pausedUntil?.toISOString() ?? null,
  }).eq('id', args.conversationId)
  if (args.config.handoffAgentId) {
    await db.from('conversations')
      .update({ assigned_agent_id: args.config.handoffAgentId })
      .eq('id', args.conversationId).is('assigned_agent_id', null)
  }
  await notifyAiAlert(db, {
    accountId: args.accountId, conversationId: args.conversationId,
    contactId: args.contactId, type: 'ai_handoff',
    title: 'Butuh CS: percakapan dialihkan dari AI',
    body: args.summary.slice(0, 300),
    recipientUserId: args.config.handoffAgentId,
  })

  // Placeholder {nama}/{cs}/{nomor} untuk pesan pengalihan.
  const [{ data: contact }, csProfile] = await Promise.all([
    db.from('contacts').select('name, phone').eq('id', args.contactId).maybeSingle(),
    args.config.handoffAgentId
      ? db.from('profiles').select('full_name').eq('user_id', args.config.handoffAgentId).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  const transferText = settings.message?.trim()
    ? renderHandoffMessage(settings.message, {
        nama: contact?.name, cs: csProfile.data?.full_name, nomor: contact?.phone,
      })
    : args.customerText
      ? renderHandoffMessage(null, { nama: contact?.name })
      : args.modelText || renderHandoffMessage(null, { nama: contact?.name })

  for (const text of [args.customerText, transferText]) {
    if (!text) continue
    try {
      await engineSendText({
        accountId: args.accountId, userId: args.configOwnerUserId,
        conversationId: args.conversationId, contactId: args.contactId,
        text, aiGenerated: true,
      })
    } catch (sendErr) {
      console.error('[ai auto-reply] handoff reply send failed:', sendErr)
    }
  }

  await notifyCsOnWhatsApp(db, args, settings, contact)
}

/** Notifikasi WA ke nomor CS khusus, sekali per pengalihan (dedupe
 *  lewat ai_handoff_notified_at yang diklaim kondisional). */
async function notifyCsOnWhatsApp(
  db: ReturnType<typeof supabaseAdmin>,
  args: { accountId: string; conversationId: string; now: Date; lastMessage?: string | null },
  settings: HandoffSettings,
  contact: { name?: string | null; phone?: string | null } | null,
): Promise<void> {
  const to = settings.notifyEnabled ? normalizeNotifyNumber(settings.notifyNumber) : null
  if (!to) return
  try {
    const { data: claimed } = await db.from('conversations')
      .update({ ai_handoff_notified_at: args.now.toISOString() })
      .eq('id', args.conversationId)
      .or(`ai_handoff_notified_at.is.null,ai_handoff_notified_at.lt.${args.now.toISOString()}`)
      .select('id')
    if (!claimed || claimed.length === 0) return // sudah dinotifikasi

    const base = (settings.dashboardUrl?.trim() ||
      process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/$/, '')
    const link = base ? `\nBuka percakapan: ${base}/inbox?c=${args.conversationId}` : ''
    const text =
      `Butuh CS: percakapan dialihkan dari AI.\n` +
      `Pelanggan: ${contact?.name || '-'} (${contact?.phone || '-'})\n` +
      `Pesan terakhir: ${(args.lastMessage || '-').slice(0, 300)}${link}`

    const { data: config } = await db.from('whatsapp_config')
      .select('*').eq('account_id', args.accountId).maybeSingle()
    if (!config) throw new Error('whatsapp_config tidak ada')
    const row = config as WhatsAppConfigRow
    if (configTransport(row) === 'openwa') {
      const openWa = await resolveOpenWaForConversation(db, row, args.conversationId)
      if (!openWa) throw new Error('OpenWA belum lengkap')
      await openWaSendText(openWa, { to, text })
    } else {
      if (!row.phone_number_id || !row.access_token) throw new Error('Meta belum lengkap')
      const { decrypt } = await import('@/lib/whatsapp/encryption')
      await sendTextMessage({
        phoneNumberId: row.phone_number_id,
        accessToken: decrypt(row.access_token), to, text,
      })
    }
  } catch (err) {
    // Gagal kirim: lepas klaim agar pengalihan berikutnya bisa mencoba.
    await db.from('conversations')
      .update({ ai_handoff_notified_at: null }).eq('id', args.conversationId)
    console.error('[ai auto-reply] CS WhatsApp notify failed:', err)
  }
}


/** Klaim dedupe pengalihan lead hot: hanya pemenang yang mengalihkan. */
async function claimHotHandoff(
  db: ReturnType<typeof supabaseAdmin>, conversationId: string, now: Date,
): Promise<boolean> {
  const { data } = await db.from('conversations')
    .update({ ai_hot_handoff_at: now.toISOString() })
    .eq('id', conversationId).is('ai_hot_handoff_at', null)
    .select('id')
  return !!data && data.length > 0
}

async function handleOutsideOperatingHours(
  db: ReturnType<typeof supabaseAdmin>,
  args: {
    accountId: string
    conversationId: string
    contactId: string
    configOwnerUserId: string
    config: AiConfig
    now: Date
  },
): Promise<void> {
  const mode = outsideHoursMode(args.config)
  if (mode === 'silent') return
  if (mode === 'handoff') {
    // Route to the configured human (never stomp an assignment). The
    // AI is not disabled for the thread: once the human unassigns or
    // resolves it, operating hours decide again on the next inbound.
    if (args.config.handoffAgentId) {
      await db
        .from('conversations')
        .update({ assigned_agent_id: args.config.handoffAgentId })
        .eq('id', args.conversationId)
        .is('assigned_agent_id', null)
    }
    await notifyAiAlert(db, {
      accountId: args.accountId, conversationId: args.conversationId,
      contactId: args.contactId, type: 'ai_handoff',
      title: 'Pesan di luar jam operasional',
      body: 'Jamaah menulis di luar jam layanan dan diteruskan ke manusia.',
      recipientUserId: args.config.handoffAgentId,
    })
    return
  }
  const text = args.config.outsideHoursMessage?.trim()
  if (!text) return
  // Once per conversation per 12 hours: a customer writing five
  // messages at 2am gets one holding reply, not five.
  const since = new Date(args.now.getTime() - 12 * 60 * 60 * 1000).toISOString()
  const { data: recent } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', args.conversationId)
    .eq('content_text', text)
    .neq('sender_type', 'customer')
    .gte('created_at', since)
    .limit(1)
  if (recent && recent.length > 0) return
  await engineSendText({
    accountId: args.accountId,
    userId: args.configOwnerUserId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    text,
    aiGenerated: false,
  })
}

async function hasNewerInbound(
  db: ReturnType<typeof supabaseAdmin>,
  conversationId: string,
  inboundMessageId: string,
): Promise<boolean> {
  const { data, error } = await db
    .from('messages')
    .select('message_id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error || !data || data.length === 0) return false
  return data[0].message_id !== inboundMessageId
}

/**
 * Best-effort "typing…" for the inbound we're about to answer. Swallows
 * every failure (no WhatsApp config, bad token, Meta 4xx) with a warning
 * — the indicator is cosmetic, the reply is not.
 */
async function showTypingIndicator(
  db: ReturnType<typeof supabaseAdmin>,
  accountId: string,
  inboundMessageId: string,
): Promise<void> {
  try {
    const { phoneNumberId, accessToken } = await loadAccountMetaCredentials(
      db,
      accountId,
    )
    await sendTypingIndicator({
      phoneNumberId,
      accessToken,
      messageId: inboundMessageId,
    })
  } catch (err) {
    console.warn('[ai auto-reply] typing indicator failed (continuing):', err)
  }
}

const LEAD_ANALYSIS_DEBOUNCE_MS = 5 * 60 * 1000
const leadAnalysisLastRun = new Map<string, number>()

/**
 * Lead analysis is internal-only, so it must never sit in the reply
 * path: schedule it with Next `after()` (runs after the webhook
 * response, nested inside the webhook's own after block), falling
 * back to fire-and-forget outside a request context. Debounced per
 * conversation (5 min, in-memory) so a chatty thread does not pay a
 * second LLM call per message.
 */
function scheduleLeadAnalysis(
  db: ReturnType<typeof supabaseAdmin>,
  args: Parameters<typeof analyzeLeadBestEffort>[1],
): void {
  if (!args.config.leadIntelligenceEnabled) return
  const nowMs = Date.now()
  const last = leadAnalysisLastRun.get(args.conversationId) ?? 0
  if (nowMs - last < LEAD_ANALYSIS_DEBOUNCE_MS) return
  leadAnalysisLastRun.set(args.conversationId, nowMs)
  if (leadAnalysisLastRun.size > 1000) {
    for (const [id, ts] of leadAnalysisLastRun) {
      if (nowMs - ts >= LEAD_ANALYSIS_DEBOUNCE_MS) leadAnalysisLastRun.delete(id)
    }
  }
  const run = () =>
    analyzeLeadBestEffort(db, args).catch((err) =>
      console.error('[ai lead-intelligence] scheduled analysis failed:', err),
    )
  try {
    after(run)
  } catch {
    void run()
  }
}

/** Second, internal-only model call. Never throws, never messages the customer. */
async function analyzeLeadBestEffort(
  db: ReturnType<typeof supabaseAdmin>,
  args: {
    accountId: string; conversationId: string; contactId: string
    configOwnerUserId: string; config: AiConfig; messages: ChatMessage[]
    persona: AiPersona; handedOff: boolean
  },
): Promise<void> {
  if (!args.config.leadIntelligenceEnabled) return
  try {
    const { text, usage } = await generateReply({
      config: args.config,
      systemPrompt: buildLeadAnalysisPrompt(args.persona),
      messages: args.messages.slice(-8),
      maxOutputTokens: 300,
    })
    void logAiUsage(db, {
      accountId: args.accountId, conversationId: args.conversationId,
      mode: 'lead_analysis', provider: args.config.provider,
      model: args.config.model, usage,
    })
    const intel = parseLeadIntelligence(text, args.persona)
    if (!intel) return
    await applyLeadIntelligence(db, {
      accountId: args.accountId, conversationId: args.conversationId,
      contactId: args.contactId, ownerUserId: args.configOwnerUserId,
      intel, dealThreshold: args.config.aiDealThreshold,
      handoffReason: args.handedOff ? (intel.handoffReason ?? 'AI handed off to a human') : intel.handoffReason,
    })
    // Baru menjadi hot prospek: segera alihkan ke manusia (sekali saja).
    if (!args.handedOff && intel.leadScore >= 70) {
      const now = new Date()
      const { data: conv } = await db.from('conversations')
        .select('assigned_agent_id, ai_autoreply_disabled, ai_hot_handoff_at')
        .eq('id', args.conversationId).maybeSingle()
      if (conv && shouldHotHandoff({
        score: intel.leadScore, alreadyHandedOffAt: conv.ai_hot_handoff_at,
        assignedAgentId: conv.assigned_agent_id,
        autoreplyDisabled: conv.ai_autoreply_disabled,
      }) && await claimHotHandoff(db, args.conversationId, now)) {
        await performHandoff(db, {
          accountId: args.accountId, conversationId: args.conversationId,
          contactId: args.contactId, configOwnerUserId: args.configOwnerUserId,
          config: args.config, now,
          summary: `Lead hot prospek (skor ${intel.leadScore}) dialihkan langsung ke manusia. ${intel.summary || ''}`.trim(),
          customerText: null, modelText: HOT_HANDOFF_MESSAGE,
          lastMessage: latestUserMessage(args.messages),
        })
      }
    }
  } catch (err) {
    console.error('[ai lead-intelligence] analysis failed (reply unaffected):', err)
  }
}
