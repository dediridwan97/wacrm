// Keyword matching for the classic chatbot / keyword_match automation
// trigger. Kept in its own module so the AI auto-reply can ask "does a
// classic trigger match this message?" without importing the whole
// automation engine.

import type { KeywordMatchTriggerConfig } from '@/types'

/** Letter, digit or underscore in any script — the "inside a word" test. */
const WORD_CHAR = '[\\p{L}\\p{N}_]'

/**
 * Whole-word keyword test, behind `match_type: 'word'` (issue #409 — a
 * one-letter keyword under `contains` fires on every message containing
 * that letter, e.g. "k" on "thanks").
 *
 * Deliberately NOT `\b`, which is defined against `[A-Za-z0-9_]` and so
 * breaks two cases that matter for WhatsApp traffic:
 *
 *   - A keyword carrying punctuation: `/\bhi!\b/` demands a word character
 *     after the "!", so it never matches "say hi!".
 *   - Any non-Latin script: every character of "안녕" is a non-word
 *     character to `\b`, so `/\b안녕\b/` matches nothing at all.
 *
 * Unicode-aware lookarounds handle both. Note this really is word-based:
 * it won't find "안녕" inside "안녕하세요", because a language that doesn't
 * delimit words with spaces has no word edge there. That's what `contains`
 * is for, and it stays the default.
 */
export function matchesWholeWord(
  text: string,
  keyword: string,
  caseSensitive = false,
): boolean {
  if (!keyword) return false
  // The keyword is account-supplied free text, so metacharacters have to
  // be literal — otherwise "(" is an unterminated group and RegExp throws.
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(
    `(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`,
    caseSensitive ? 'u' : 'iu',
  )
  return pattern.test(text)
}

/**
 * Does a keyword_match trigger config match this inbound text?
 * Modes: `exact` (whole message), `contains` (substring, default),
 * `starts_with` (message begins with the keyword, leading spaces
 * ignored — the classic chatbot "diawali" mode), `word` (whole word).
 */
export function keywordTriggerMatches(
  cfg: KeywordMatchTriggerConfig | null | undefined,
  text: string,
): boolean {
  if (!cfg?.keywords || cfg.keywords.length === 0) return false
  if (!text) return false
  if (cfg.match_type === 'word') {
    return cfg.keywords.some((raw) =>
      matchesWholeWord(text, raw, cfg.case_sensitive),
    )
  }
  const haystack = cfg.case_sensitive ? text : text.toLowerCase()
  return cfg.keywords.some((raw) => {
    const k = cfg.case_sensitive ? raw : raw.toLowerCase()
    if (cfg.match_type === 'exact') return haystack === k
    if (cfg.match_type === 'starts_with') {
      return haystack.trimStart().startsWith(k.trim())
    }
    return haystack.includes(k)
  })
}
