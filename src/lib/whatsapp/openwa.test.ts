import { describe, expect, it, vi } from 'vitest';
import { createHmac } from 'crypto';
import {
  chatIdToPhone,
  mapOpenWaAckStatus,
  mapOpenWaInbound,
  normalizeOpenWaBaseUrl,
  openWaSendMedia,
  openWaSendText,
  phoneToChatId,
  renderInteractiveAsText,
  verifyOpenWaSignature,
  type OpenWaConfig,
} from './openwa';

const config: OpenWaConfig = {
  baseUrl: 'http://localhost:2785/',
  apiKey: 'owa_test_key',
  sessionId: 'labbaikwa',
};

describe('openwa helpers', () => {
  it('normalizes base url and chat ids', () => {
    expect(normalizeOpenWaBaseUrl('http://localhost:2785/api/')).toBe(
      'http://localhost:2785'
    );
    expect(phoneToChatId('+62 812-3456-7890')).toBe('6281234567890@c.us');
    expect(chatIdToPhone('6281234567890@c.us')).toBe('6281234567890');
    expect(chatIdToPhone('120363@g.us')).toBeNull();
    expect(chatIdToPhone('123@lid')).toBeNull();
  });

  it('renders interactive options as numbered text', () => {
    const text = renderInteractiveAsText({
      bodyText: 'Pilih paket',
      options: ['Reguler', 'Plus'],
    });
    expect(text).toContain('1. Reguler');
    expect(text).toContain('2. Plus');
  });
});

describe('openwa send (mock)', () => {
  it('posts send-text with X-API-Key and chatId', async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({ messageId: 'true_6281@c.us_ABC', timestamp: 1 })
    );
    const r = await openWaSendText(
      config,
      { to: '+6281234567890', text: 'Assalamualaikum' },
      fetchFn as never
    );
    expect(r.messageId).toBe('true_6281@c.us_ABC');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'http://localhost:2785/api/sessions/labbaikwa/messages/send-text'
    );
    expect((init.headers as Record<string, string>)['X-API-Key']).toBe(
      'owa_test_key'
    );
    expect(JSON.parse(init.body as string)).toEqual({
      chatId: '6281234567890@c.us',
      text: 'Assalamualaikum',
    });
  });

  it('posts send-image with url + caption', async () => {
    const fetchFn = vi.fn(async () => Response.json({ messageId: 'm1' }));
    await openWaSendMedia(
      config,
      {
        to: '6281234567890',
        kind: 'image',
        url: 'https://example.com/a.jpg',
        caption: 'Hotel',
      },
      fetchFn as never
    );
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/messages/send-image');
    expect(JSON.parse(init.body as string).caption).toBe('Hotel');
  });

  it('surfaces OpenWA errors incl. pacing code', async () => {
    const fetchFn = vi.fn(async () =>
      Response.json(
        { statusCode: 429, message: 'pacing', code: 'SEND_PACING_LIMITED' },
        { status: 429 }
      )
    );
    await expect(
      openWaSendText(config, { to: '6281', text: 'x' }, fetchFn as never)
    ).rejects.toMatchObject({ status: 429, code: 'SEND_PACING_LIMITED' });
  });
});

describe('openwa webhook mapping', () => {
  it('verifies HMAC signature', () => {
    const body = JSON.stringify({ event: 'message.received' });
    const secret = 'secret-minimal-16-char';
    const sig =
      'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    expect(verifyOpenWaSignature(body, sig, secret)).toBe(true);
    expect(verifyOpenWaSignature(body, 'sha256=deadbeef', secret)).toBe(false);
    expect(verifyOpenWaSignature(body, null, secret)).toBe(false);
  });

  it('maps individual inbound text', () => {
    const mapped = mapOpenWaInbound({
      event: 'message.received',
      sessionId: 'labbaikwa',
      data: {
        id: 'false_6281234567890@c.us_X',
        from: '6281234567890@c.us',
        chatId: '6281234567890@c.us',
        body: 'Info umroh Januari',
        type: 'text',
        timestamp: 1766500000,
        isGroup: false,
        kind: 'individual',
        fromMe: false,
        contact: { pushName: 'Jamaah' },
      },
    });
    expect(mapped).toMatchObject({
      phone: '6281234567890',
      text: 'Info umroh Januari',
      contentType: 'text',
      pushName: 'Jamaah',
    });
  });

  it('ignores group, fromMe, and lid without senderPhone', () => {
    const base = {
      event: 'message.received',
      sessionId: 's',
      data: { id: 'm', body: 'x', type: 'text', timestamp: 1 },
    };
    expect(
      mapOpenWaInbound({ ...base, data: { ...base.data, isGroup: true, from: '1@g.us' } })
    ).toBeNull();
    expect(
      mapOpenWaInbound({ ...base, data: { ...base.data, fromMe: true, from: '6281@c.us' } })
    ).toBeNull();
    expect(
      mapOpenWaInbound({ ...base, data: { ...base.data, from: '999@lid' } })
    ).toBeNull();
    expect(
      mapOpenWaInbound({
        ...base,
        data: { ...base.data, from: '999@lid', senderPhone: '6281234567890' },
      })?.phone
    ).toBe('6281234567890');
  });

  it('maps ack statuses', () => {
    expect(mapOpenWaAckStatus('delivered')).toBe('delivered');
    expect(mapOpenWaAckStatus('read')).toBe('read');
    expect(mapOpenWaAckStatus('failed')).toBe('failed');
    expect(mapOpenWaAckStatus('pending')).toBe('sent');
    expect(mapOpenWaAckStatus('played')).toBeNull();
  });
});
