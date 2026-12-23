import { describe, expect, it } from 'vitest';
import { keywordTriggerMatches } from './keyword-match';

describe('keywordTriggerMatches', () => {
  it('matches exact, contains, and word modes', () => {
    expect(
      keywordTriggerMatches({ keywords: ['harga'], match_type: 'exact' }, 'Harga'),
    ).toBe(true);
    expect(
      keywordTriggerMatches({ keywords: ['harga'], match_type: 'exact' }, 'harga paket'),
    ).toBe(false);
    expect(
      keywordTriggerMatches({ keywords: ['harga'], match_type: 'contains' }, 'cek harga ya'),
    ).toBe(true);
    expect(
      keywordTriggerMatches({ keywords: ['hi'], match_type: 'word' }, 'this one'),
    ).toBe(false);
  });

  it('matches starts_with at the beginning, ignoring leading spaces and case', () => {
    const cfg = { keywords: ['daftar'], match_type: 'starts_with' as const };
    expect(keywordTriggerMatches(cfg, 'Daftar umroh Januari')).toBe(true);
    expect(keywordTriggerMatches(cfg, '  daftar sekarang')).toBe(true);
    expect(keywordTriggerMatches(cfg, 'mau daftar umroh')).toBe(false);
    expect(keywordTriggerMatches(cfg, 'pendaftaran dibuka')).toBe(false);
  });

  it('respects case_sensitive and empty configs', () => {
    expect(
      keywordTriggerMatches(
        { keywords: ['Daftar'], match_type: 'starts_with', case_sensitive: true },
        'daftar umroh',
      ),
    ).toBe(false);
    expect(keywordTriggerMatches({ keywords: [], match_type: 'contains' }, 'halo')).toBe(false);
    expect(keywordTriggerMatches(null, 'halo')).toBe(false);
    expect(keywordTriggerMatches({ keywords: ['halo'], match_type: 'contains' }, '')).toBe(false);
  });
});
