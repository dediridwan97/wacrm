import { describe, expect, it } from 'vitest'
import {
  attachImageToMessages,
  base64ToDataUrl,
  imageBytesToDataUrl,
  sniffImageMime,
} from './vision'
import { chatMessageText, messagesHaveImage, stripImages } from './types'
import { mergeConsecutive } from './providers/shared'

// 1x1 transparent PNG
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII='

describe('vision image normalization', () => {
  it('sniffs png/jpeg/webp magic bytes', () => {
    expect(sniffImageMime(Buffer.from(PNG_B64, 'base64'))).toBe('image/png')
    expect(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(
      sniffImageMime(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])),
    ).toBe('image/webp')
    expect(sniffImageMime(Buffer.from('not an image'))).toBeNull()
  })

  it('passes a small png through as data url', async () => {
    const url = await base64ToDataUrl(PNG_B64, 'image/png')
    expect(url).toBe(`data:image/png;base64,${PNG_B64}`)
  })

  it('converts webp sticker to png via sharp', async () => {
    const sharp = (await import('sharp')).default
    const webp = await sharp({
      create: { width: 8, height: 8, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } },
    })
      .webp()
      .toBuffer()
    const url = await imageBytesToDataUrl(webp, 'image/webp')
    expect(url?.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('rejects non-image bytes', async () => {
    expect(await imageBytesToDataUrl(Buffer.from('hello world'), 'image/png')).toBeNull()
    expect(await base64ToDataUrl('aGVsbG8=', 'image/jpeg')).toBeNull()
  })
})

describe('attachImageToMessages', () => {
  it('rides on the last user turn, replacing the placeholder', () => {
    const out = attachImageToMessages(
      [
        { role: 'user', content: 'halo kak' },
        { role: 'assistant', content: 'wa alaikum salam kak' },
        { role: 'user', content: '[image]' },
      ],
      'data:image/png;base64,AAA',
      { kind: 'image', caption: '[image]' },
    )
    expect(messagesHaveImage(out)).toBe(true)
    expect(chatMessageText(out[2])).toContain('mengirim gambar')
    expect(stripImages(out)[2].content).toContain('mengirim gambar')
  })

  it('keeps a real caption as the text part', () => {
    const out = attachImageToMessages(
      [{ role: 'user', content: 'ini bukti transfernya kak' }],
      'data:image/jpeg;base64,AAA',
      { kind: 'image', caption: 'ini bukti transfernya kak' },
    )
    expect(chatMessageText(out[0])).toBe('ini bukti transfernya kak')
  })

  it('creates a user turn for a first-message sticker', () => {
    const out = attachImageToMessages([], 'data:image/png;base64,AAA', { kind: 'sticker' })
    expect(out).toHaveLength(1)
    expect(chatMessageText(out[0])).toContain('stiker')
  })

  it('mergeConsecutive never merges image turns into text', () => {
    const merged = mergeConsecutive([
      { role: 'user', content: 'satu' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'dua' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
        ],
      },
    ])
    expect(merged).toHaveLength(2)
    expect(messagesHaveImage(merged)).toBe(true)
  })
})
