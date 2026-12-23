import { describe, expect, it, vi } from 'vitest'
import {
  extractWebsiteText,
  importWebsiteKnowledge,
  validateWebsiteUrl,
  WebsiteImportError,
} from './knowledge-website'
import { isPrivateOrReservedIp } from '@/lib/webhooks/ssrf'

const PAGE = `<!doctype html><html><head><title>Paket Umroh Januari &amp; Februari</title>
<style>.x{color:red}</style><script>alert(1)</script></head>
<body><header>Menu navigasi situs</header><nav>Beranda Paket Kontak</nav>
<main><h1>Paket Umroh Januari</h1>
<p>Berangkat 13 Januari 2027 bersama Almaz Tour, hotel dekat Masjidil Haram.</p>
<ul><li>Maskapai Saudia</li><li>Hotel Makkah 300 meter</li></ul>
<p>Harga mulai Rp32.900.000 &mdash; sudah termasuk visa &amp; perlengkapan.</p>
<p>Hubungi CS untuk cek sisa seat dan jadwal manasik sebelum keberangkatan.</p></main>
<footer>Copyright footer yang tidak boleh ikut</footer></body></html>`

describe('extractWebsiteText', () => {
  it('extracts title + main text, drops boilerplate, decodes entities', () => {
    const out = extractWebsiteText(PAGE, 'https://example.com/paket')
    expect(out.title).toBe('Paket Umroh Januari & Februari')
    expect(out.content).toContain('Berangkat 13 Januari 2027')
    expect(out.content).toContain('- Maskapai Saudia')
    expect(out.content).toContain('Rp32.900.000 — sudah termasuk visa & perlengkapan')
    expect(out.content).not.toContain('Menu navigasi')
    expect(out.content).not.toContain('Copyright footer')
    expect(out.content).not.toContain('alert')
  })
  it('rejects JS-shell pages with no readable text', () => {
    expect(() =>
      extractWebsiteText('<html><body><div id="root"></div><script src="/app.js"></script></body></html>', 'https://example.com/'),
    ).toThrowError(expect.objectContaining({ code: 'empty_content' }))
  })
})

describe('validateWebsiteUrl', () => {
  it('accepts public http/https and strips fragment', () => {
    expect(validateWebsiteUrl('https://example.com/paket#harga').toString()).toBe('https://example.com/paket')
    expect(validateWebsiteUrl('http://example.com:80/a').port).toBe('')
  })
  it.each([
    'ftp://example.com/file',
    'https://user:pass@example.com/',
    'bukan url',
    '',
  ])('rejects invalid %s', (u) => {
    expect(() => validateWebsiteUrl(u)).toThrowError(
      expect.objectContaining({ code: 'invalid_url' }),
    )
  })
  it.each([
    'http://localhost/admin',
    'http://foo.localhost/',
    'http://server.local/',
    'http://db.internal/',
    'https://example.com:8443/',
    'http://example.com:8080/',
  ])('blocks non-public %s', (u) => {
    expect(() => validateWebsiteUrl(u)).toThrowError(
      expect.objectContaining({ code: 'blocked_url' }),
    )
  })
})

describe('IP classification (shared SSRF guard)', () => {
  it.each([
    '127.0.0.1', '10.0.0.5', '172.16.1.1', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1',
    'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '2001:db8::1',
    '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::',
  ])('blocks %s', (ip) => expect(isPrivateOrReservedIp(ip)).toBe(true))
  it.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])(
    'allows public %s',
    (ip) => expect(isPrivateOrReservedIp(ip)).toBe(false),
  )
})

function htmlResponse(body = PAGE, init: ResponseInit = {}) {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    ...init,
  })
}

describe('importWebsiteKnowledge', () => {
  it('imports a page through injected fetch + deliverability check', async () => {
    const fetchPage = vi.fn(async () => htmlResponse())
    const out = await importWebsiteKnowledge('https://example.com/paket', {
      fetchPage,
      isDeliverable: async () => true,
    })
    expect(out.title).toContain('Paket Umroh')
    expect(out.sourceUrl).toBe('https://example.com/paket')
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('blocks hosts resolving to private addresses before fetching', async () => {
    const fetchPage = vi.fn(async () => htmlResponse())
    await expect(
      importWebsiteKnowledge('https://evil.example.com/', {
        fetchPage,
        isDeliverable: async () => false,
      }),
    ).rejects.toMatchObject({ code: 'blocked_url' })
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('re-validates every redirect hop and blocks redirect to internal', async () => {
    const fetchPage = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
    )
    await expect(
      importWebsiteKnowledge('https://example.com/redir', {
        fetchPage,
        // Deliverable check passes the first hop, fails the metadata IP hop.
        isDeliverable: async (u) => !u.includes('169.254'),
      }),
    ).rejects.toMatchObject({ code: 'blocked_url' })
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('follows a benign redirect and reports the final URL as source', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: '/paket-baru' } }))
      .mockResolvedValueOnce(htmlResponse())
    const out = await importWebsiteKnowledge('https://example.com/paket', {
      fetchPage,
      isDeliverable: async () => true,
    })
    expect(out.sourceUrl).toBe('https://example.com/paket-baru')
  })

  it('rejects non-HTML content types (PDF must use PDF import)', async () => {
    await expect(
      importWebsiteKnowledge('https://example.com/file.pdf', {
        fetchPage: async () =>
          new Response('%PDF-1.7', { headers: { 'content-type': 'application/pdf' } }),
        isDeliverable: async () => true,
      }),
    ).rejects.toMatchObject({ code: 'unsupported_content' })
  })

  it('rejects oversized pages by declared length and by actual bytes', async () => {
    await expect(
      importWebsiteKnowledge('https://example.com/big', {
        fetchPage: async () =>
          htmlResponse(PAGE, { headers: { 'content-type': 'text/html', 'content-length': '99999999' } }),
        isDeliverable: async () => true,
      }),
    ).rejects.toMatchObject({ code: 'too_large' })

    await expect(
      importWebsiteKnowledge('https://example.com/big2', {
        fetchPage: async () => htmlResponse(`<html><body>${'x'.repeat(3_100_000)}</body></html>`),
        isDeliverable: async () => true,
      }),
    ).rejects.toMatchObject({ code: 'too_large' })
  })

  it('maps fetch failures and HTTP errors to fetch_failed', async () => {
    await expect(
      importWebsiteKnowledge('https://example.com/down', {
        fetchPage: async () => { throw new Error('ECONNRESET') },
        isDeliverable: async () => true,
      }),
    ).rejects.toBeInstanceOf(WebsiteImportError)
    await expect(
      importWebsiteKnowledge('https://example.com/404', {
        fetchPage: async () => new Response('nope', { status: 404 }),
        isDeliverable: async () => true,
      }),
    ).rejects.toMatchObject({ code: 'fetch_failed' })
  })
})
