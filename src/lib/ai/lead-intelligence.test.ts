import { describe, expect, it } from 'vitest'
import { leadTagName, parseLeadIntelligence, routePersona } from './lead-intelligence'
import { shouldCreateDeal } from './lead-actions'

describe('routePersona', () => {
  it('routes buying signals to sales', () => {
    expect(routePersona([{ role: 'user', content: 'Berapa harga paket umroh Januari? Masih ada seat?' }])).toBe('sales')
  })
  it('routes support to cs', () => {
    expect(routePersona([{ role: 'user', content: 'Saya mau komplain, paspor saya bagaimana?' }])).toBe('cs')
  })
  it('defaults to cs without signals', () => {
    expect(routePersona([{ role: 'user', content: 'Assalamualaikum' }])).toBe('cs')
  })
})

describe('parseLeadIntelligence', () => {
  it('parses fenced JSON and clamps score/pax', () => {
    const out = parseLeadIntelligence('```json\n{"intent":"buy","lead_score":140,"summary":"Siap daftar","qualification":{"product_interest":"Umroh Januari","planned_departure":"Januari","pax":2.9,"origin_city":"Cianjur","budget":null,"document_readiness":"paspor ada"},"next_action":"Kirim detail","handoff_reason":null}\n```', 'sales')
    expect(out?.leadScore).toBe(100)
    expect(out?.qualification.pax).toBe(2)
    expect(out?.qualification.budget).toBeNull()
  })
  it('rejects garbage and missing score', () => {
    expect(parseLeadIntelligence('no json', 'cs')).toBeNull()
    expect(parseLeadIntelligence('{"intent":"x"}', 'cs')).toBeNull()
  })
})

describe('lead actions decisions', () => {
  it('tag buckets', () => {
    expect(leadTagName(70)).toBe('ai-lead-hot')
    expect(leadTagName(40)).toBe('ai-lead-warm')
    expect(leadTagName(39)).toBe('ai-lead-cold')
  })
  it('deal only for qualified sales', () => {
    const base = { intent: 'buy', summary: '', qualification: {}, nextAction: null, handoffReason: null }
    expect(shouldCreateDeal({ ...base, persona: 'sales', leadScore: 70 }, 70)).toBe(true)
    expect(shouldCreateDeal({ ...base, persona: 'sales', leadScore: 69 }, 70)).toBe(false)
    expect(shouldCreateDeal({ ...base, persona: 'cs', leadScore: 99 }, 70)).toBe(false)
  })
})
