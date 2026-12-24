import { NextResponse } from 'next/server'
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { CATALOG_CODE_RE, CATALOG_COLUMNS, DEFAULT_CATALOG } from '@/lib/ai/catalog'

/**
 * GET /api/ai/catalog — list catalog items (any member).
 * Seeds the 7 default packages on first load for an account.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_catalog_items')
      .select(CATALOG_COLUMNS)
      .eq('account_id', accountId)
      .order('sort_order', { ascending: true })
    if (error) {
      console.error('[ai/catalog GET] error:', error)
      return NextResponse.json({ error: 'Gagal memuat katalog.' }, { status: 500 })
    }
    if ((data ?? []).length === 0) {
      const { data: seeded, error: seedError } = await supabase
        .from('ai_catalog_items')
        .insert(DEFAULT_CATALOG.map((item) => ({ ...item, account_id: accountId })))
        .select(CATALOG_COLUMNS)
        .order('sort_order', { ascending: true })
      if (seedError) {
        // Non-admin first load: RLS blocks seeding; return defaults
        // read-only so the catalog still shows. Admin load will seed.
        console.error('[ai/catalog GET] seed error:', seedError)
        return NextResponse.json({ items: DEFAULT_CATALOG.map((i) => ({ ...i, id: i.code })) })
      }
      return NextResponse.json({ items: seeded ?? [] })
    }
    return NextResponse.json({ items: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/ai/catalog (admin+) — add a catalog item. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-catalog:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const code = typeof body?.code === 'string' ? body.code.trim().toLowerCase() : ''
    const title = typeof body?.title === 'string' ? body.title.trim() : ''
    if (!CATALOG_CODE_RE.test(code) || !title) {
      return NextResponse.json(
        { error: 'Kode (huruf kecil/angka/-/_) dan judul wajib diisi.' },
        { status: 400 },
      )
    }
    const url = (v: unknown) =>
      typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : null

    const { data, error } = await supabase
      .from('ai_catalog_items')
      .insert({
        account_id: accountId,
        code,
        title,
        flyer_url: url(body?.flyer_url),
        itinerary_url: url(body?.itinerary_url),
        is_active: body?.is_active !== false,
        sort_order: Number.isFinite(body?.sort_order) ? Math.floor(body.sort_order) : 99,
      })
      .select(CATALOG_COLUMNS)
      .single()
    if (error) {
      const dup = error.code === '23505'
      console.error('[ai/catalog POST] error:', error)
      return NextResponse.json(
        { error: dup ? 'Kode sudah dipakai katalog lain.' : 'Gagal menyimpan katalog.' },
        { status: dup ? 409 : 500 },
      )
    }
    return NextResponse.json({ item: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}
