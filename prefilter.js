import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getHeader, EMAIL_RE } from './unwrap.js'

export const FILTER_REASONS = ['stoplist_domain', 'noreply_sender', 'automated_header', 'body_too_short', 'no_contact_signal']

export const NOREPLY_RE = /^(no-?reply|do-?not-?reply|bounce|mailer-daemon|postmaster|notifications?|alerts?|billing|invoice)/i

export const SIGNAL_WORDS_RE = /\b(quote|pricing|price|budget|proposal|hire|project|available|interested|demo|call|meeting|partnership|collaborate)\b/i

export const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?(\d{2,4}(?:[\s.-]?\d{2,4}){2,4})/

export function hasPhoneNumber(text) {
  const re = new RegExp(PHONE_RE.source, 'g')
  let m
  while ((m = re.exec(String(text ?? ''))) !== null) {
    const digits = m[0].replace(/\D/g, '').length
    const separators = new Set(m[1].replace(/\d/g, ''))
    if (digits >= 9 && digits <= 15 && separators.size <= 1) return true
  }
  return false
}

export function loadStoplist(db, filePath) {
  const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
  const target = filePath ?? path.join(repoRoot, 'stoplist.txt')
  if (!fs.existsSync(target)) return 0
  const text = fs.readFileSync(target, 'utf8')
  const insert = db.prepare("INSERT OR IGNORE INTO stoplist (domain, reason) VALUES (?, 'stoplist.txt')")
  const tx = db.transaction(lines => {
    let inserted = 0
    for (let raw of lines) {
      const line = raw.replace(/#.*$/, '').trim().toLowerCase()
      if (line === '') continue
      inserted += insert.run(line).changes
    }
    return inserted
  })
  return tx(text.split(/\r?\n/))
}

export function hasContactSignal(bodyClean, realFromAddress) {
  const text = String(bodyClean ?? '')
  if (text.includes('?')) return true
  if (SIGNAL_WORDS_RE.test(text)) return true
  if (hasPhoneNumber(text)) return true
  const real = (realFromAddress ?? '').toLowerCase()
  const re = new RegExp(EMAIL_RE.source, 'gi')
  let m
  while ((m = re.exec(text)) !== null) {
    if (m[0].toLowerCase() !== real) return true
  }
  return false
}

export function isAutomated(rawHeaders) {
  if (/^(bulk|list|junk)$/i.test(getHeader(rawHeaders, 'Precedence') ?? '')) return true
  if (getHeader(rawHeaders, 'List-Unsubscribe') !== null) return true
  const auto = getHeader(rawHeaders, 'Auto-Submitted')
  if (auto !== null && !/^no$/i.test(auto)) return true
  if (getHeader(rawHeaders, 'X-Autoreply') !== null) return true
  return false
}

export function filterReason(row, stopSet) {
  if (stopSet.has((row.real_from_domain || '').toLowerCase())) return 'stoplist_domain'
  const address = row.real_from_address || ''
  const at = address.lastIndexOf('@')
  const local = at === -1 ? '' : address.slice(0, at)
  if (NOREPLY_RE.test(local)) return 'noreply_sender'
  if (isAutomated(row.raw_headers)) return 'automated_header'
  if ((row.body_clean || '').trim().length < 40) return 'body_too_short'
  if (!hasContactSignal(row.body_clean, row.real_from_address)) return 'no_contact_signal'
  return null
}

export function prefilterReady(db) {
  const stopSet = new Set(db.prepare('SELECT domain FROM stoplist').all().map(r => r.domain.toLowerCase()))
  const rows = db.prepare("SELECT id, real_from_address, real_from_domain, body_clean, raw_headers FROM emails WHERE stage = 'ready' ORDER BY id ASC").all()
  const setFiltered = db.prepare("UPDATE emails SET stage = 'filtered', filter_reason = ? WHERE id = ? AND stage = 'ready'")
  const counts = { processed: rows.length, filtered: 0, passed: 0, stoplist_domain: 0, noreply_sender: 0, automated_header: 0, body_too_short: 0, no_contact_signal: 0, error: 0 }
  for (const row of rows) {
    try {
      const reason = filterReason(row, stopSet)
      if (reason) {
        setFiltered.run(reason, row.id)
        counts.filtered++
        counts[reason]++
      } else {
        counts.passed++
      }
    } catch (err) {
      counts.error++
      console.error(`prefilter: error on email ${row.id}: ${err.message}`)
    }
  }
  return counts
}
