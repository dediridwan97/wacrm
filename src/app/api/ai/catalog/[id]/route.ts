import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { CATALOG_CODE_RE, CATALOG_COLUMNS } from '@/lib/ai/catalog'

type Params = { params: Promise<{ id: string }> }

/** PATCH /api/ai/catalog/[id] (admin+) — update a catalog item. */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-catalog:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = await request.json().catch(() => null)
    const update: Record<string, unknown> = {}
    if (typeof body?.code === 'string') {
      const code = body.code.trim().toLowerCase()
      if (!CATALOG_CODE_RE.test(code)) {
        return NextResponse.json({ error: 'Kode tidak valid.' }, { status: 400 })
      }
      update.code = code
    }
    if (typeof body?.title === 'string') {
      if (!body.title.trim()) {
        return NextResponse.json({ error: 'Judul tidak boleh kosong.' }, { status: 400 })
      }
      update.title = body.title.trim()
    }
    for (const k of ['flyer_url', 'itinerary_url'] as const) {
      if (k in (body ?? {})) {
        update[k] =
          typeof body[k] === 'string' && body[k].trim()
            ? body[k].trim().slice(0, 1000)
            : null
      }
    }
    if ('is_active' in (body ?? {})) update.is_active = body.is_active === true
    if (Number.isFinite(body?.sort_order)) update.sort_order = Math.floor(body.sort_order)
    if (Object.keys(update).length === 0) {
      return NextResponse.json({ error: 'Tidak ada yang diubah.' }, { status: 400 })
    }

    const { data, error } = await supabase
      .from('ai_catalog_items')
      .update(update)
      .eq('account_id', accountId)
      .eq('id', id)
      .select(CATALOG_COLUMNS)
      .maybeSingle()
    if (error) {
      const dup = error.code === '23505'
      console.error('[ai/catalog PATCH] error:', error)
      return NextResponse.json(
        { error: dup ? 'Kode sudah dipakai katalog lain.' : 'Gagal menyimpan katalog.' },
        { status: dup ? 409 : 500 },
      )
    }
    if (!data) return NextResponse.json({ error: 'Katalog tidak ditemukan.' }, { status: 404 })
    return NextResponse.json({ item: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE /api/ai/catalog/[id] (admin+). */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { id } = await params
    const { error } = await supabase
      .from('ai_catalog_items')
      .delete()
      .eq('account_id', accountId)
      .eq('id', id)
    if (error) {
      console.error('[ai/catalog DELETE] error:', error)
      return NextResponse.json({ error: 'Gagal menghapus katalog.' }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
