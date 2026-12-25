// ============================================================
// Inbound OpenWA -> pipeline LabbaikWA yang sama dengan webhook
// Meta: kontak/konversasi yang sama, insert idempoten, lalu
// dispatch Flows -> automations (chatbot klasik/keyword) -> AI
// auto-reply dengan urutan dan aturan konsumsi yang sama seperti
// processMessage di api/whatsapp/webhook/route.ts.
//
// Perbedaan jujur dari jalur Meta:
// - Media masuk tidak disimpan/dicerminkan (OpenWA mengirim base64
//   inline); caption/teksnya dicatat, media_url kosong, dan base64
//   gambar/stiker diteruskan sekali ke AI vision.
// - Tidak ada interactive_reply_id (tombol dirender sebagai teks).
// - Grup/status/channel/fromMe diabaikan di mapOpenWaInbound.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  mapOpenWaAckStatus,
  mapOpenWaInbound,
  openWaFetchMessageMedia,
  type OpenWaConfig,
  type OpenWaWebhookEvent,
} from '@/lib/whatsapp/openwa';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound';
import { reopenClosedConversation } from '@/lib/conversations/reopen';
import {
  resumeAwaitingReply,
  runAutomationsForTrigger,
} from '@/lib/automations/engine';
import { dispatchInboundToFlows } from '@/lib/flows/engine';
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';
import { applyMessageStatus } from '@/lib/whatsapp/message-status-sync';
import {
  applyBroadcastRecipientStatus,
  flagBroadcastReply,
} from '@/lib/whatsapp/broadcast-recipient-webhook';

export async function processOpenWaEvent(
  db: SupabaseClient,
  accountId: string,
  configOwnerUserId: string,
  evt: OpenWaWebhookEvent,
  gateway?: OpenWaConfig | null,
  deviceId?: string | null
): Promise<void> {
  if (evt.event === 'message.ack' || evt.event === 'message.failed') {
    const status = mapOpenWaAckStatus(evt.data?.status);
    const messageId =
      typeof evt.data?.messageId === 'string'
        ? evt.data.messageId
        : typeof evt.data?.id === 'string'
          ? evt.data.id
          : null;
    if (status && messageId) {
      await applyMessageStatus(db, accountId, {
        wamid: messageId,
        status,
        failure: status === 'failed' ? { code: 0, title: 'OpenWA delivery failed', details: null } : null,
        statusAt: new Date().toISOString(),
      }).catch((err) =>
        console.error('[openwa webhook] status apply failed:', err)
      );
      await applyBroadcastRecipientStatus(db, accountId, {
        whatsappMessageId: messageId,
        status,
        occurredAt: new Date().toISOString(),
        failure:
          status === 'failed'
            ? { code: 0, title: 'OpenWA delivery failed', details: null }
            : null,
      }).catch(() => undefined);
    }
    return;
  }

  const inbound = mapOpenWaInbound(evt);
  if (!inbound) return;

  const resolved = await resolveConversationByPhone(
    db,
    accountId,
    `+${inbound.phone}`,
    inbound.pushName
  );
  const { conversationId, contactId } = resolved;

  // Catat perangkat/session terakhir kontak ini menghubungi, agar
  // balasan AI/manual keluar dari nomor yang sama.
  await db
    .from('conversations')
    .update({
      openwa_session_id: evt.sessionId,
      ...(deviceId ? { whatsapp_device_id: deviceId } : {}),
    })
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .then(({ error }) => {
      if (error) console.error('[openwa webhook] stamp device failed:', error);
    });

  if (resolved.conversationCreated) {
    await dispatchWebhookEvent(db, accountId, 'conversation.created', {
      conversation_id: conversationId,
      contact_id: contactId,
    });
  }

  const receivedAt = new Date(inbound.timestampSeconds * 1000).toISOString();
  const { data: insertedRows, error: msgError } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: conversationId,
        sender_type: 'customer',
        content_type: inbound.contentType,
        content_text: inbound.text,
        media_url: null,
        media_type: inbound.mediaMimeType,
        message_id: inbound.messageId,
        status: 'delivered',
        created_at: receivedAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    )
    .select('id');
  if (msgError) {
    console.error('[openwa webhook] message insert failed:', msgError);
    return;
  }
  if (!insertedRows || insertedRows.length === 0) return; // replay

  const { data: conversation } = await db
    .from('conversations')
    .select('*')
    .eq('id', conversationId)
    .maybeSingle();
  const isFirstInboundMessage = conversation
    ? await claimFirstInboundMessage(db, conversation, receivedAt)
    : false;

  await db.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversationId,
    p_last_message_text: inbound.text,
  });
  if (conversation) await reopenClosedConversation(db, conversation);
  await flagBroadcastReply(db, accountId, contactId).catch(() => undefined);

  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId,
    conversationId,
    message: {
      kind: 'text',
      text: inbound.text,
      meta_message_id: inbound.messageId,
    },
    isFirstInboundMessage,
  });
  const flowConsumed = flowResult.consumed;
  const automationConsumed = flowConsumed
    ? false
    : await resumeAwaitingReply({
        accountId,
        contactId,
        context: {
          message_text: inbound.text,
          conversation_id: conversationId,
        },
      });
  const contentConsumed = flowConsumed || automationConsumed;

  const triggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
  )[] = [];
  if (!contentConsumed) triggers.push('new_message_received', 'keyword_match');
  if (resolved.contactCreated) triggers.unshift('new_contact_created');
  if (isFirstInboundMessage) triggers.unshift('first_inbound_message');
  for (const triggerType of triggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId,
      context: {
        message_text: inbound.text,
        conversation_id: conversationId,
      },
    }).catch((err) => console.error('[openwa automations] dispatch failed:', err));
  }

  if (!contentConsumed && (inbound.text.trim() || inbound.mediaKind)) {
    // Vision media: inline base64 when present; when the gateway
    // shed it from the webhook (omitted marker / nested shape we
    // could not read), fetch the bytes per-message instead of
    // letting the AI answer a generic "[sticker]".
    let mediaBase64 = inbound.mediaBase64;
    let mediaMimeType = inbound.mediaMimeType;
    if (inbound.mediaKind) {
      let fetched = false;
      if (!mediaBase64 && gateway) {
        const got = await openWaFetchMessageMedia(gateway, {
          chatId: inbound.chatId,
          messageId: inbound.messageId,
        }).catch(() => null);
        if (got) {
          mediaBase64 = got.base64;
          mediaMimeType = got.mimeType ?? mediaMimeType;
          fetched = true;
        }
      }
      // Shape-only debug: key paths and flags, never values/base64.
      console.info('[openwa vision] media payload', {
        kind: inbound.mediaKind,
        hasMedia: inbound.hasMedia,
        omitted: inbound.mediaOmitted,
        inline: Boolean(inbound.mediaBase64),
        fetched,
        shape: inbound.mediaShape,
      });
    }
    await dispatchInboundToAiReply({
      accountId,
      conversationId,
      contactId,
      configOwnerUserId,
      inboundMessageId: inbound.messageId,
      inboundText: inbound.text,
      inboundImage: inbound.mediaKind
        ? {
            kind: inbound.mediaKind,
            mimeType: mediaMimeType,
            base64: mediaBase64,
            caption: inbound.text,
          }
        : undefined,
    });
  }

  await dispatchWebhookEvent(db, accountId, 'message.received', {
    conversation_id: conversationId,
    contact_id: contactId,
    whatsapp_message_id: inbound.messageId,
    content_type: inbound.contentType,
    text: inbound.text,
  });
}
