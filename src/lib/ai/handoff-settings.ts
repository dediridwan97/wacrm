// Pengaturan pengalihan AI -> CS (menu Butuh CS). Fungsi murni agar
// mudah diuji; dipakai auto-reply dan API pengaturan.

export type HandoffPauseMode = 'manual' | '1h' | '6h' | '24h'
export const HANDOFF_PAUSE_MODES: HandoffPauseMode[] = ['manual', '1h', '6h', '24h']

export interface HandoffSettings {
  /** Frasa pemicu tambahan, satu per baris (atau pisah koma). */
  keywords: string | null
  /** AI menjawab fakta yang pasti dulu, baru mengalihkan. */
  answerFirst: boolean
  /** Pesan ke pelanggan saat dialihkan; kosong = bawaan. */
  message: string | null
  pauseMode: HandoffPauseMode
  notifyEnabled: boolean
  notifyNumber: string | null
  dashboardUrl: string | null
}

export const DEFAULT_HANDOFF_MESSAGE =
  'Baik kak, saya teruskan ke tim CS kami ya. Mohon ditunggu sebentar, nanti dibantu langsung oleh CS.'

/** Pecah daftar frasa: per baris atau koma, buang yang terlalu pendek. */
export function parseHandoffKeywords(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length >= 3)
}

/** Frasa pertama yang cocok (contains, case-insensitive), atau null. */
export function matchHandoffKeyword(
  raw: string | null | undefined,
  text: string | null | undefined,
): string | null {
  if (!text) return null
  const hay = text.toLowerCase()
  for (const kw of parseHandoffKeywords(raw)) {
    if (hay.includes(kw)) return kw
  }
  return null
}

export function renderHandoffMessage(
  template: string | null | undefined,
  vars: { nama?: string | null; cs?: string | null; nomor?: string | null },
): string {
  const base = template?.trim() ? template.trim() : DEFAULT_HANDOFF_MESSAGE
  return base
    .replaceAll('{nama}', vars.nama?.trim() || 'kak')
    .replaceAll('{cs}', vars.cs?.trim() || 'tim CS')
    .replaceAll('{nomor}', vars.nomor?.trim() || '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** Kapan AI boleh jalan lagi; null = sampai CS mengembalikan manual. */
export function handoffPausedUntil(mode: HandoffPauseMode, now: Date): Date | null {
  const hours = mode === '1h' ? 1 : mode === '6h' ? 6 : mode === '24h' ? 24 : 0
  return hours ? new Date(now.getTime() + hours * 3600_000) : null
}

/**
 * Jeda berdurasi hanya berlaku untuk antrean yang belum diambil CS.
 * Sudah diambil/ditugaskan -> AI tetap diam sampai dikembalikan manual.
 */
export function handoffPauseExpired(args: {
  pausedUntil: string | null | undefined
  assignedAgentId: string | null | undefined
  takenAt: string | null | undefined
  now: Date
}): boolean {
  if (!args.pausedUntil || args.assignedAgentId || args.takenAt) return false
  return new Date(args.pausedUntil).getTime() <= args.now.getTime()
}

export function normalizeNotifyNumber(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '')
  return digits.length >= 9 ? digits : null
}
