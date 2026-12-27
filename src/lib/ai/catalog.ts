/** Product catalog items the AI can send as flyer + itinerary media. */

export interface CatalogItem {
  id: string
  code: string
  title: string
  flyer_url: string | null
  itinerary_url: string | null
  is_active: boolean
  sort_order: number
}

export const CATALOG_COLUMNS =
  'id, code, title, flyer_url, itinerary_url, is_active, sort_order'

/** Default packages seeded on first catalog load; media in public/paket. */
export const DEFAULT_CATALOG: Omit<CatalogItem, 'id'>[] = [
  { code: 'feb21', title: '21 Februari 2027 Itikaf Smart Direct', flyer_url: '/paket/feb21.jpg', itinerary_url: '/paket/feb21.pdf', is_active: true, sort_order: 1 },
  { code: 'feb25', title: '25 Februari 2027 Itikaf 21 Hari', flyer_url: '/paket/feb25.jpg', itinerary_url: '/paket/feb25.pdf', is_active: true, sort_order: 2 },
  { code: 'feb27', title: '27 Februari 2027 Super Hemat Itikaf Bus 2', flyer_url: '/paket/feb27.jpg', itinerary_url: '/paket/feb27.pdf', is_active: true, sort_order: 3 },
  { code: 'feb28sh', title: '28 Februari 2027 Super Hemat Itikaf', flyer_url: '/paket/feb28sh.jpg', itinerary_url: '/paket/feb28sh.pdf', is_active: true, sort_order: 4 },
  { code: 'feb28light', title: '28 Februari 2027 Light Itikaf', flyer_url: '/paket/feb28light.jpg', itinerary_url: '/paket/feb28light.pdf', is_active: true, sort_order: 5 },
  { code: 'mar11', title: '11 Maret 2027 Super Hemat Syawal', flyer_url: '/paket/mar11.jpg', itinerary_url: '/paket/mar11.pdf', is_active: true, sort_order: 6 },
  { code: 'mar14', title: '14 Maret 2027 Liburan Syawal', flyer_url: '/paket/mar14.jpg', itinerary_url: '/paket/mar14.pdf', is_active: true, sort_order: 7 },
]

export const CATALOG_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** Relative /paket/... paths become absolute against the site origin. */
export function absoluteMediaUrl(url: string, base: string): string {
  return url.startsWith('http') ? url : `${base.replace(/\/+$/, '')}${url.startsWith('/') ? '' : '/'}${url}`
}
