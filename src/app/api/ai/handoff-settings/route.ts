import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { HANDOFF_PAUSE_MODES, normalizeNotifyNumber } from '@/lib/ai/handoff-settings'

const COLS =
  'handoff_keywords, handoff_answer_first, handoff_message, handoff_pause_mode, handoff_notify_enabled, handoff_notify_number, handoff_dashboard_url'

/** GET — pengaturan pengalihan ke CS (menu Butuh CS), member boleh baca. */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const { data, error } = await supabaseAdmin()
      .from('ai_configs').select(COLS).eq('account_id', accountId).maybeSingle()
    if (error) throw error
    return NextResponse.json({
      configured: !!data,
      keywords: data?.handoff_keywords ?? '',
      answer_first: data?.handoff_answer_first === true,
      message: data?.handoff_message ?? '',
      pause_mode: data?.handoff_pause_mode ?? 'manual',
      notify_enabled: data?.handoff_notify_enabled === true,
      notify_number: data?.handoff_notify_number ?? '',
      dashboard_url: data?.handoff_dashboard_url ?? '',
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST — simpan pengaturan (admin+). Menempel di baris ai_configs. */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Body tidak valid' }, { status: 400 })
    }
    const pauseMode = body.pause_mode ?? 'manual'
    if (!HANDOFF_PAUSE_MODES.includes(pauseMode)) {
      return NextResponse.json({ error: 'Pilihan jeda tidak valid' }, { status: 400 })
    }
    const notifyEnabled = body.notify_enabled === true
    const notifyNumber = normalizeNotifyNumber(
      typeof body.notify_number === 'string' ? body.notify_number : '',
    )
    if (notifyEnabled && !notifyNumber) {
      return NextResponse.json(
        { error: 'Nomor WhatsApp CS wajib diisi dengan kode negara bila notifikasi aktif' },
        { status: 400 },
      )
    }
    const dashboardUrl =
      typeof body.dashboard_url === 'string' && body.dashboard_url.trim()
        ? body.dashboard_url.trim().replace(/\/$/, '')
        : null
    if (dashboardUrl && !/^https?:\/\//.test(dashboardUrl)) {
      return NextResponse.json({ error: 'Alamat dashboard harus diawali http:// atau https://' }, { status: 400 })
    }
    const { data: existing } = await supabaseAdmin()
      .from('ai_configs').select('id').eq('account_id', accountId).maybeSingle()
    if (!existing) {
      return NextResponse.json(
        { error: 'Atur Agen AI terlebih dahulu di menu Agen AI, lalu simpan pengaturan ini.' },
        { status: 400 },
      )
    }
    const { error } = await supabaseAdmin().from('ai_configs').update({
      handoff_keywords:
        typeof body.keywords === 'string' && body.keywords.trim()
          ? body.keywords.trim().slice(0, 2000) : null,
      handoff_answer_first: body.answer_first === true,
      handoff_message:
        typeof body.message === 'string' && body.message.trim()
          ? body.message.trim().slice(0, 1000) : null,
      handoff_pause_mode: pauseMode,
      handoff_notify_enabled: notifyEnabled,
      handoff_notify_number: notifyNumber,
      handoff_dashboard_url: dashboardUrl,
    }).eq('account_id', accountId)
    if (error) throw error
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
