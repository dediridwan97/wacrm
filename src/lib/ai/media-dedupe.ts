/**
 * Flyer/itinerary dedupe: a package's media is sent once per
 * conversation. Follow-up questions about the same package get a
 * text answer only; a different package code sends its own media,
 * and an explicit re-request ("kirim lagi", "kirim ulang", "ulang")
 * in the customer's latest message allows a resend.
 */
const RESEND_RE =
  /\b(kirim\s*(lagi|ulang)|ulang(i|kan)?|resend|send\s+again)\b/i

export function isExplicitMediaResend(inboundText?: string | null): boolean {
  return !!inboundText && RESEND_RE.test(inboundText)
}

export function shouldSendPackageMedia(args: {
  code: string
  sentCodes: readonly string[] | null | undefined
  inboundText?: string | null
}): boolean {
  if (isExplicitMediaResend(args.inboundText)) return true
  return !(args.sentCodes ?? []).includes(args.code)
}

/**
 * When media is deduped away, drop the model's "saya kirim flyer..."
 * promise sentences so the text does not claim an attachment that is
 * not coming.
 */
export function stripMediaPromise(text: string): string {
  const sentences = text.split(/(?<=[.!?])\s+/)
  const kept = sentences.filter(
    (s) => !/\b(kirim|mengirim|terlampir|lampirkan)\b[^.!?]*\b(flyer|brosur|itinerary|pdf|foto)\b/i.test(s),
  )
  const joined = kept.join(' ').trim()
  return joined || text.trim()
}
