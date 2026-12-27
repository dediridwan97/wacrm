/**
 * Legacy outbound catalog media was persisted without media_url
 * (engineSendMedia dropped the link), so the inbox rendered
 * "Foto tidak tersedia" for flyers that WhatsApp actually delivered.
 * The caption carries the package title ("Flyer paket <title> ya kak."),
 * which is enough to recover the public /paket/<code>.jpg preview for
 * those old rows. New rows store media_url and never hit this path.
 */
const FLYER_BY_CAPTION: Array<{ match: RegExp; url: string }> = [
  { match: /21 Februari/i, url: "/paket/feb21.jpg" },
  { match: /25 Februari/i, url: "/paket/feb25.jpg" },
  { match: /27 Februari/i, url: "/paket/feb27.jpg" },
  { match: /28 Februari.*Light/i, url: "/paket/feb28light.jpg" },
  { match: /28 Februari/i, url: "/paket/feb28sh.jpg" },
  { match: /11 Maret/i, url: "/paket/mar11.jpg" },
  { match: /14 Maret/i, url: "/paket/mar14.jpg" },
];

export function catalogFlyerFallbackUrl(
  contentType: string,
  contentText: string | null | undefined,
): string | null {
  if (contentType !== "image" || !contentText) return null;
  if (!/flyer paket/i.test(contentText)) return null;
  return FLYER_BY_CAPTION.find((f) => f.match.test(contentText))?.url ?? null;
}
