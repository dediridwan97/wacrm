import { describe, expect, it } from 'vitest'
import { extractPdfKnowledge, PdfImportError } from './knowledge-pdf'

/** Build a minimal one-page text PDF with a correct xref table. */
function buildTextPdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
  const stream =
    'BT /F1 14 Tf 56 780 Td ' +
    lines.map((l, i) => `${i ? '0 -22 Td ' : ''}(${esc(l)}) Tj`).join(' ') +
    ' ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefAt = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`
  return new TextEncoder().encode(pdf)
}

describe('extractPdfKnowledge', () => {
  it('extracts text from a real text-based PDF', async () => {
    const bytes = buildTextPdf([
      'Paket Umroh Januari 2027',
      'Harga mulai Rp32.900.000 termasuk visa dan perlengkapan.',
      'Hotel Makkah 300 meter dari Masjidil Haram.',
    ])
    const out = await extractPdfKnowledge(bytes, 'paket-januari.pdf')
    expect(out.content).toContain('Paket Umroh Januari 2027')
    expect(out.content).toContain('Rp32.900.000')
    expect(out.title).toBe('paket januari')
    expect(out.pages).toBe(1)
    expect(out.truncated).toBe(false)
  })

  it('rejects non-PDF bytes and empty input', async () => {
    await expect(
      extractPdfKnowledge(new TextEncoder().encode('hello'), 'x.pdf'),
    ).rejects.toMatchObject({ code: 'pdf_invalid' })
    await expect(extractPdfKnowledge(new Uint8Array(0), 'x.pdf')).rejects.toMatchObject({
      code: 'pdf_invalid',
    })
  })

  it('rejects oversized PDFs before parsing', async () => {
    const big = new Uint8Array(10_000_001)
    big.set(new TextEncoder().encode('%PDF-1.4'))
    await expect(extractPdfKnowledge(big, 'big.pdf')).rejects.toMatchObject({
      code: 'pdf_too_large',
    })
  })

  it('reports scanned/image PDFs (no text layer) honestly', async () => {
    const bytes = buildTextPdf(['x'])
    await expect(extractPdfKnowledge(bytes, 'scan.pdf')).rejects.toMatchObject({
      code: 'pdf_no_text',
    })
  })

  it('maps encrypted and corrupt PDFs to clear errors via parser injection', async () => {
    const header = new TextEncoder().encode('%PDF-1.4 fake')
    await expect(
      extractPdfKnowledge(header, 'locked.pdf', async () => {
        const e = new Error('No password given')
        e.name = 'PasswordException'
        throw e
      }),
    ).rejects.toMatchObject({ code: 'pdf_encrypted' })
    await expect(
      extractPdfKnowledge(header, 'broken.pdf', async () => {
        throw new Error('Invalid PDF structure')
      }),
    ).rejects.toBeInstanceOf(PdfImportError)
  })

  it('caps pages/chars and flags truncation', async () => {
    const header = new TextEncoder().encode('%PDF-1.4 fake')
    const out = await extractPdfKnowledge(header, 'long.pdf', async () => ({
      text: 'Isi paket umroh. '.repeat(20_000),
      totalPages: 250,
      metadataTitle: 'Katalog 2027',
    }))
    expect(out.title).toBe('Katalog 2027')
    expect(out.pages).toBe(100)
    expect(out.totalPages).toBe(250)
    expect(out.truncated).toBe(true)
    expect(out.content.length).toBeLessThanOrEqual(200_000)
  })
})
